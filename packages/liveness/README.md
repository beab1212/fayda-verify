# @fayda-verify/liveness

The face liveness engine behind fayda-verify's `LivenessGateway`, in Node.js only. It needs no Python, no native face library and no cloud service. **Not affiliated with or endorsed by NIDP.**

It asks the person in front of the camera for a few head movements, in an order drawn at random per check and revealed one step at a time. From the frames it decides whether a live person is there, and, given the photo from a verified card's QR code, whether it is that person.

```sh
npm install fayda-verify @fayda-verify/liveness
```

You normally do not call it yourself: `LivenessGateway` (from `fayda-verify`) creates it, and `<fayda-liveness>` (from `@fayda-verify/capture`) is the screen. Setup, the server side, and what it stops and does not stop are in [docs/liveness.md](https://github.com/OWNER/fayda-verify/blob/main/docs/liveness.md).

```js
import { LivenessEngine } from '@fayda-verify/liveness';

const engine = new LivenessEngine({ challenges: 3, threads: 2 });
await engine.ready();                                     // models loaded in the worker threads
const { card } = await engine.card(qrFacePhoto);          // optional: a verified card's face
let step = await engine.start(card);                      // { session, state: 'baseline', total: 3, … }
step = await engine.frame(step.session, jpeg);            // once per camera frame
const verdict = await engine.finish(step.session);        // { live, checks, card_match, … }
await engine.close();
```

## How it works

- **Faces.** YuNet finds faces and five landmarks; SFace turns an aligned face into an embedding. Both are ONNX models from the OpenCV Zoo, shipped unmodified in `models/`: YuNet under MIT, SFace under Apache-2.0. See [models/README.md](models/README.md).
- **The runtime.** It is built in: the ONNX graph is read here, and the arithmetic runs in WebAssembly SIMD kernels.
  - The kernels are in `csrc/kernels.c`, built to `wasm/kernels.wasm` (14 kB, committed).
  - Its outputs match ONNX Runtime to 1 part in 10,000.
  - It runs in worker threads, so a busy engine never blocks your server.
- **Frames.** They are decoded with sharp. Faces are found at the frame's own size (up to `detectSize`, 480 px) and measured as head pose: yaw, pitch and roll from the landmarks, and the eye distance.
- **The rules,** in `src/rules.ts`, pure and tested with synthetic poses:
  - Missed movements are replaced, a couple of times at most.
  - Each movement is measured from the neutral pose just before it.
  - Mirror mix-ups are forgiven twice; a full move of another kind is not.
  - A movement only counts if it was seen happening.
  - A flat picture turned away is caught by its eye distance shrinking while the nose stays put.
  - The same face must be seen in every view.
- **The card.** The QR photo's WebP compression is read from its VP8 header. It picks the SFace thresholds measured on LFW for that photo quality.

| On a modest 8-core laptop | |
|---|---|
| Frame (decode and detection) | 50–80 ms |
| Embedding | 160 ms (about 6 per check) |
| Models loaded per worker | 0.6 s, about 60 MB |
| Honest people confirmed live (simulated, 4,000 untidy people) | 99.7% |
| A looping replay of every movement accepted (simulated) | 0.7% |

It does not stop a real-time deepfake injected as a virtual camera, a good 3D mask, or a coerced person. It has not yet been measured on real phones and webcams at scale.

## Privacy

Frames and card photos are decoded in memory, measured and dropped. A session keeps head poses, timings and face embeddings, never an image, for 3 minutes at most. A card's embedding is kept for 10 minutes at most. Nothing is written to disk, logged or sent anywhere.

## Tests

`npm test` covers:

- the rules, including 4,000 simulated people,
- the runtime against ONNX Runtime's outputs, and against plain arithmetic for every convolution path,
- detection decoding, alignment, the WebP probe, and the engine's API.

Set `FAYDA_FACE_POSES` to a folder of pose photos to also run real faces through the engine (see `test/engine.test.ts`).

Apache-2.0. The models: YuNet (MIT) and SFace (Apache-2.0); see [models/README.md](models/README.md).
