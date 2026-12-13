// The heavy parts of the face models, as WebAssembly SIMD kernels: matrix products (1x1 convolutions,
// and other convolutions after im2col), depthwise 3x3 convolutions, max pooling, nearest upsampling,
// elementwise addition and the final dense layer. Bias and ReLU/PReLU are applied as results are
// stored. Float32, NCHW, batch 1. No libc: everything here is plain loops.
//
// Built by scripts/build-wasm.mjs (clang --target=wasm32 -msimd128 -O3 -c); the object file is a
// valid module that imports its memory and exports these functions.

#include <wasm_simd128.h>

#define EXPORT(name) __attribute__((export_name(name)))

enum { ACT_NONE = 0, ACT_RELU = 1, ACT_PRELU = 2 };

static inline v128_t act4(v128_t a, int act, v128_t k) {
  if (act == ACT_RELU) return wasm_f32x4_pmax(a, wasm_f32x4_splat(0.0f));
  if (act == ACT_PRELU) return wasm_v128_bitselect(a, wasm_f32x4_mul(a, k), wasm_f32x4_gt(a, wasm_f32x4_splat(0.0f)));
  return a;
}

static inline float act1(float a, int act, float k) {
  if (act == ACT_RELU) return a > 0.0f ? a : 0.0f;
  if (act == ACT_PRELU) return a > 0.0f ? a : a * k;
  return a;
}

// out[m][n] = act(bias[m] + sum_k w[m][k] * x[k][n]) for m < M, n < N.
// x is K x N (an input with N pixels per channel, or an im2col matrix), w is M x K.
// Four output rows and eight columns are accumulated in registers over all of K.
EXPORT("gemm")
void gemm(const float* x, const float* w, const float* bias, float* out, int K, int M, int N, int act, const float* slope) {
  int m = 0;
  for (; m + 4 <= M; m += 4) {
    const float *w0 = w + m * K, *w1 = w0 + K, *w2 = w1 + K, *w3 = w2 + K;
    float *o0 = out + m * N, *o1 = o0 + N, *o2 = o1 + N, *o3 = o2 + N;
    const float b0 = bias[m], b1 = bias[m + 1], b2 = bias[m + 2], b3 = bias[m + 3];
    const float s0 = act == ACT_PRELU ? slope[m] : 0.0f, s1 = act == ACT_PRELU ? slope[m + 1] : 0.0f;
    const float s2 = act == ACT_PRELU ? slope[m + 2] : 0.0f, s3 = act == ACT_PRELU ? slope[m + 3] : 0.0f;
    const v128_t k0 = wasm_f32x4_splat(s0), k1 = wasm_f32x4_splat(s1), k2 = wasm_f32x4_splat(s2), k3 = wasm_f32x4_splat(s3);
    int n = 0;
    for (; n + 8 <= N; n += 8) {
      v128_t a0 = wasm_f32x4_splat(b0), c0 = a0;
      v128_t a1 = wasm_f32x4_splat(b1), c1 = a1;
      v128_t a2 = wasm_f32x4_splat(b2), c2 = a2;
      v128_t a3 = wasm_f32x4_splat(b3), c3 = a3;
      const float* xk = x + n;
      for (int k = 0; k < K; k++, xk += N) {
        const v128_t xa = wasm_v128_load(xk), xb = wasm_v128_load(xk + 4);
        const v128_t q0 = wasm_f32x4_splat(w0[k]), q1 = wasm_f32x4_splat(w1[k]);
        const v128_t q2 = wasm_f32x4_splat(w2[k]), q3 = wasm_f32x4_splat(w3[k]);
        a0 = wasm_f32x4_add(a0, wasm_f32x4_mul(xa, q0)); c0 = wasm_f32x4_add(c0, wasm_f32x4_mul(xb, q0));
        a1 = wasm_f32x4_add(a1, wasm_f32x4_mul(xa, q1)); c1 = wasm_f32x4_add(c1, wasm_f32x4_mul(xb, q1));
        a2 = wasm_f32x4_add(a2, wasm_f32x4_mul(xa, q2)); c2 = wasm_f32x4_add(c2, wasm_f32x4_mul(xb, q2));
        a3 = wasm_f32x4_add(a3, wasm_f32x4_mul(xa, q3)); c3 = wasm_f32x4_add(c3, wasm_f32x4_mul(xb, q3));
      }
      wasm_v128_store(o0 + n, act4(a0, act, k0)); wasm_v128_store(o0 + n + 4, act4(c0, act, k0));
      wasm_v128_store(o1 + n, act4(a1, act, k1)); wasm_v128_store(o1 + n + 4, act4(c1, act, k1));
      wasm_v128_store(o2 + n, act4(a2, act, k2)); wasm_v128_store(o2 + n + 4, act4(c2, act, k2));
      wasm_v128_store(o3 + n, act4(a3, act, k3)); wasm_v128_store(o3 + n + 4, act4(c3, act, k3));
    }
    for (; n < N; n++) {
      float a0 = b0, a1 = b1, a2 = b2, a3 = b3;
      for (int k = 0; k < K; k++) {
        const float v = x[k * N + n];
        a0 += w0[k] * v; a1 += w1[k] * v; a2 += w2[k] * v; a3 += w3[k] * v;
      }
      o0[n] = act1(a0, act, s0); o1[n] = act1(a1, act, s1); o2[n] = act1(a2, act, s2); o3[n] = act1(a3, act, s3);
    }
  }
  for (; m < M; m++) {
    const float* wm = w + m * K;
    float* o = out + m * N;
    const float s = act == ACT_PRELU ? slope[m] : 0.0f;
    for (int n = 0; n < N; n++) {
      float a = bias[m];
      for (int k = 0; k < K; k++) a += wm[k] * x[k * N + n];
      o[n] = act1(a, act, s);
    }
  }
}

// The patches a KH x KW convolution reads, laid out as a (C*KH*KW) x (OH*OW) matrix for gemm.
// Pixels outside the input (the padding) read as zero.
EXPORT("im2col")
void im2col(const float* x, float* col, int C, int H, int W, int KH, int KW, int sh, int sw, int pt, int pl, int OH, int OW) {
  const int plane = OH * OW;
  for (int c = 0; c < C; c++) {
    for (int ky = 0; ky < KH; ky++) {
      for (int kx = 0; kx < KW; kx++) {
        float* row = col + ((c * KH + ky) * KW + kx) * plane;
        for (int oy = 0; oy < OH; oy++) {
          const int iy = oy * sh + ky - pt;
          float* r = row + oy * OW;
          if (iy < 0 || iy >= H) {
            for (int ox = 0; ox < OW; ox++) r[ox] = 0.0f;
            continue;
          }
          const float* src = x + (c * H + iy) * W;
          for (int ox = 0; ox < OW; ox++) {
            const int ix = ox * sw + kx - pl;
            r[ox] = (ix >= 0 && ix < W) ? src[ix] : 0.0f;
          }
        }
      }
    }
  }
}

// Depthwise 3x3 convolution (one filter per channel), stride 1 or 2. `pad` is scratch for one padded
// channel: (H + pt + pb) * (W + pl + pr) + 8 floats.
EXPORT("dw3x3")
void dw3x3(const float* x, const float* w, const float* bias, float* out, float* pad, int C, int H, int W, int stride,
           int pt, int pl, int pb, int pr, int OH, int OW, int act, const float* slope) {
  const int Hp = H + pt + pb, Wp = W + pl + pr;
  for (int i = Hp * Wp; i < Hp * Wp + 8; i++) pad[i] = 0.0f; // vector loads may read a little past the end
  for (int c = 0; c < C; c++) {
    for (int i = 0; i < pt * Wp; i++) pad[i] = 0.0f;
    for (int i = (pt + H) * Wp; i < Hp * Wp; i++) pad[i] = 0.0f;
    for (int y = 0; y < H; y++) {
      float* r = pad + (y + pt) * Wp;
      const float* s = x + (c * H + y) * W;
      for (int i = 0; i < pl; i++) r[i] = 0.0f;
      for (int i = 0; i < W; i++) r[pl + i] = s[i];
      for (int i = pl + W; i < Wp; i++) r[i] = 0.0f;
    }
    const float* f = w + c * 9;
    const float b = bias[c], k = act == ACT_PRELU ? slope[c] : 0.0f;
    const v128_t vb = wasm_f32x4_splat(b), vk = wasm_f32x4_splat(k);
    const v128_t f0 = wasm_f32x4_splat(f[0]), f1 = wasm_f32x4_splat(f[1]), f2 = wasm_f32x4_splat(f[2]);
    const v128_t f3 = wasm_f32x4_splat(f[3]), f4 = wasm_f32x4_splat(f[4]), f5 = wasm_f32x4_splat(f[5]);
    const v128_t f6 = wasm_f32x4_splat(f[6]), f7 = wasm_f32x4_splat(f[7]), f8 = wasm_f32x4_splat(f[8]);
    float* o = out + c * OH * OW;
    for (int oy = 0; oy < OH; oy++) {
      const float* r0 = pad + oy * stride * Wp;
      const float* r1 = r0 + Wp;
      const float* r2 = r1 + Wp;
      float* orow = o + oy * OW;
      int ox = 0;
      if (stride == 1) {
        for (; ox + 4 <= OW; ox += 4) {
          v128_t a = vb;
          a = wasm_f32x4_add(a, wasm_f32x4_mul(f0, wasm_v128_load(r0 + ox)));
          a = wasm_f32x4_add(a, wasm_f32x4_mul(f1, wasm_v128_load(r0 + ox + 1)));
          a = wasm_f32x4_add(a, wasm_f32x4_mul(f2, wasm_v128_load(r0 + ox + 2)));
          a = wasm_f32x4_add(a, wasm_f32x4_mul(f3, wasm_v128_load(r1 + ox)));
          a = wasm_f32x4_add(a, wasm_f32x4_mul(f4, wasm_v128_load(r1 + ox + 1)));
          a = wasm_f32x4_add(a, wasm_f32x4_mul(f5, wasm_v128_load(r1 + ox + 2)));
          a = wasm_f32x4_add(a, wasm_f32x4_mul(f6, wasm_v128_load(r2 + ox)));
          a = wasm_f32x4_add(a, wasm_f32x4_mul(f7, wasm_v128_load(r2 + ox + 1)));
          a = wasm_f32x4_add(a, wasm_f32x4_mul(f8, wasm_v128_load(r2 + ox + 2)));
          wasm_v128_store(orow + ox, act4(a, act, vk));
        }
      } else if (stride == 2) {
#define EVEN(p) wasm_i32x4_shuffle(wasm_v128_load(p), wasm_v128_load((p) + 4), 0, 2, 4, 6)
        for (; ox + 4 <= OW; ox += 4) {
          const int i = ox * 2;
          v128_t a = vb;
          a = wasm_f32x4_add(a, wasm_f32x4_mul(f0, EVEN(r0 + i)));
          a = wasm_f32x4_add(a, wasm_f32x4_mul(f1, EVEN(r0 + i + 1)));
          a = wasm_f32x4_add(a, wasm_f32x4_mul(f2, EVEN(r0 + i + 2)));
          a = wasm_f32x4_add(a, wasm_f32x4_mul(f3, EVEN(r1 + i)));
          a = wasm_f32x4_add(a, wasm_f32x4_mul(f4, EVEN(r1 + i + 1)));
          a = wasm_f32x4_add(a, wasm_f32x4_mul(f5, EVEN(r1 + i + 2)));
          a = wasm_f32x4_add(a, wasm_f32x4_mul(f6, EVEN(r2 + i)));
          a = wasm_f32x4_add(a, wasm_f32x4_mul(f7, EVEN(r2 + i + 1)));
          a = wasm_f32x4_add(a, wasm_f32x4_mul(f8, EVEN(r2 + i + 2)));
          wasm_v128_store(orow + ox, act4(a, act, vk));
        }
#undef EVEN
      }
      for (; ox < OW; ox++) {
        const int i = ox * stride;
        float a = b + f[0] * r0[i] + f[1] * r0[i + 1] + f[2] * r0[i + 2] + f[3] * r1[i] + f[4] * r1[i + 1] + f[5] * r1[i + 2] +
                  f[6] * r2[i] + f[7] * r2[i + 1] + f[8] * r2[i + 2];
        orow[ox] = act1(a, act, k);
      }
    }
  }
}

EXPORT("maxpool")
void maxpool(const float* x, float* out, int C, int H, int W, int KH, int KW, int sh, int sw, int OH, int OW) {
  for (int c = 0; c < C; c++) {
    for (int oy = 0; oy < OH; oy++) {
      for (int ox = 0; ox < OW; ox++) {
        float best = x[(c * H + oy * sh) * W + ox * sw];
        for (int ky = 0; ky < KH; ky++) {
          const float* r = x + (c * H + oy * sh + ky) * W + ox * sw;
          for (int kx = 0; kx < KW; kx++) best = r[kx] > best ? r[kx] : best;
        }
        out[(c * OH + oy) * OW + ox] = best;
      }
    }
  }
}

// Nearest-neighbour resize, asymmetric coordinates, floor rounding.
EXPORT("upsample")
void upsample(const float* x, float* out, int C, int H, int W, int OH, int OW) {
  for (int c = 0; c < C; c++) {
    for (int y = 0; y < OH; y++) {
      int sy = (int)(((long long)y * H) / OH);
      if (sy > H - 1) sy = H - 1;
      const float* src = x + (c * H + sy) * W;
      float* dst = out + (c * OH + y) * OW;
      for (int v = 0; v < OW; v++) {
        int sx = (int)(((long long)v * W) / OW);
        dst[v] = src[sx > W - 1 ? W - 1 : sx];
      }
    }
  }
}

EXPORT("add")
void add(const float* a, const float* b, float* out, int n) {
  int i = 0;
  for (; i + 4 <= n; i += 4) wasm_v128_store(out + i, wasm_f32x4_add(wasm_v128_load(a + i), wasm_v128_load(b + i)));
  for (; i < n; i++) out[i] = a[i] + b[i];
}

// An activation on its own, in place: per channel of `plane` values.
EXPORT("activate")
void activate(float* x, int C, int plane, int act, const float* slope) {
  for (int c = 0; c < C; c++) {
    float* p = x + c * plane;
    const float k = act == ACT_PRELU ? slope[c] : 0.0f;
    const v128_t vk = wasm_f32x4_splat(k);
    int i = 0;
    for (; i + 4 <= plane; i += 4) wasm_v128_store(p + i, act4(wasm_v128_load(p + i), act, vk));
    for (; i < plane; i++) p[i] = act1(p[i], act, k);
  }
}

// out[j] = sum_k a[k] * B[j][k] + c[j] (a dense layer with B stored row per output, as Gemm transB=1).
EXPORT("dense")
void dense(const float* a, const float* B, const float* c, float* out, int K, int N) {
  for (int j = 0; j < N; j++) {
    const float* row = B + j * K;
    v128_t s0 = wasm_f32x4_splat(0.0f), s1 = s0;
    int k = 0;
    for (; k + 8 <= K; k += 8) {
      s0 = wasm_f32x4_add(s0, wasm_f32x4_mul(wasm_v128_load(a + k), wasm_v128_load(row + k)));
      s1 = wasm_f32x4_add(s1, wasm_f32x4_mul(wasm_v128_load(a + k + 4), wasm_v128_load(row + k + 4)));
    }
    v128_t s = wasm_f32x4_add(s0, s1);
    float t = wasm_f32x4_extract_lane(s, 0) + wasm_f32x4_extract_lane(s, 1) + wasm_f32x4_extract_lane(s, 2) + wasm_f32x4_extract_lane(s, 3);
    for (; k < K; k++) t += a[k] * row[k];
    out[j] = t + (c ? c[j] : 0.0f);
  }
}
