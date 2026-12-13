// How well the face in a card's QR code can be compared: the photo is a tiny, heavily compressed WebP,
// and how heavily decides the thresholds. The VP8 quantizer index in the WebP key frame is read
// directly (RFC 6386 section 9) and mapped to one of the conditions measured in the face-match
// experiment on LFW, each with SFace's thresholds at 1%, 0.1% and 0.01% false matches.

export type Condition = 'ied17_q25' | 'ied17_q17' | 'ied14_q0';

/** SFace cosine thresholds per condition and false-match rate (LFW, 29,894 impostor pairs per condition). */
export const SFACE_THRESHOLDS: Readonly<Record<Condition, Readonly<Record<'0.01' | '0.001' | '0.0001', number>>>> = {
  ied17_q25: { '0.01': 0.2902546525001526, '0.001': 0.3664571940898895, '0.0001': 0.4327988624572754 },
  ied17_q17: { '0.01': 0.28827959299087524, '0.001': 0.35765618085861206, '0.0001': 0.4101782441139221 },
  ied14_q0: { '0.01': 0.2616695165634155, '0.001': 0.3271045982837677, '0.0001': 0.3603028655052185 },
};

/** Base and per-segment quantizer indices from a lossy WebP's VP8 key-frame header, or null for anything else. */
export function vp8Quantizer(b: Uint8Array): { base: number; segments: number[] } | null {
  if (b.length < 32 || String.fromCharCode(b[12] as number, b[13] as number, b[14] as number, b[15] as number) !== 'VP8 ') return null;
  const d = b.subarray(20);
  let pos = 12;
  let value = ((d[10] ?? 0) << 8) | (d[11] ?? 0);
  let range = 255;
  let bits = 0;
  const bool = (p: number): number => {
    const split = 1 + (((range - 1) * p) >> 8);
    const big = split << 8;
    let r: number;
    if (value >= big) {
      r = 1;
      range -= split;
      value -= big;
    } else {
      r = 0;
      range = split;
    }
    while (range < 128) {
      value = (value << 1) & 0xffff;
      range <<= 1;
      bits += 1;
      if (bits === 8) {
        bits = 0;
        value |= pos < d.length ? (d[pos] as number) : 0;
        pos += 1;
      }
    }
    return r;
  };
  const lit = (n: number): number => {
    let v = 0;
    for (let i = 0; i < n; i++) v = (v << 1) | bool(128);
    return v;
  };
  const opt = (n: number): number => {
    if (!lit(1)) return 0;
    const v = lit(n);
    return lit(1) ? -v : v;
  };
  lit(1); // colour space
  lit(1); // clamping type
  let segQ: number[] | null = null;
  let segAbs = 0;
  if (lit(1)) {
    const updMap = lit(1);
    const updData = lit(1);
    if (updData) {
      segAbs = lit(1);
      segQ = [opt(7), opt(7), opt(7), opt(7)];
      for (let i = 0; i < 4; i++) opt(6);
    }
    if (updMap) for (let i = 0; i < 3; i++) if (lit(1)) lit(8);
  }
  lit(1); // filter type
  lit(6); // loop filter level
  lit(3); // sharpness
  if (lit(1) && lit(1)) for (let i = 0; i < 8; i++) opt(6);
  lit(2); // partitions
  const yac = lit(7);
  return { base: yac, segments: segQ ? segQ.map((q) => (segAbs ? q : yac + q)) : [yac] };
}

/** The measured condition for a VP8 base quantizer index (0 finest, 127 coarsest). */
export function conditionForQuantizer(base: number): Condition {
  return base >= 115 ? 'ied14_q0' : base >= 77 ? 'ied17_q17' : 'ied17_q25';
}

/** The measured condition closest to this QR photo's compression. Lossless or unknown: the mildest one. */
export function conditionFor(face: Uint8Array): Condition {
  const q = vp8Quantizer(face);
  return q === null ? 'ied17_q25' : conditionForQuantizer(q.base);
}
