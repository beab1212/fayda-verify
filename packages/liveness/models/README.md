# Face models

Two ONNX models from the [OpenCV Zoo](https://github.com/opencv/opencv_zoo), unmodified. They are loaded from this directory at run time.

| File | Model | Licence | SHA-256 |
|---|---|---|---|
| `yunet.onnx` | YuNet face detector, the 2023mar release (fixed 640×640 input declared; run here at any size that is a multiple of 32) | MIT, below | `8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4` |
| `sface.onnx` | SFace face recogniser, the 2021dec release (MobileFaceNet trained with the SFace loss), float32 | Apache-2.0, the same text as this package's `LICENSE` | `0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79` |

Sources: [models/face_detection_yunet](https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet) and [models/face_recognition_sface](https://github.com/opencv/opencv_zoo/tree/main/models/face_recognition_sface).

## Credits

- YuNet: Wei Wu, Hanyang Peng, Shiqi Yu. *YuNet: A Tiny Millisecond-level Face Detector*. Machine Intelligence Research 20(5), 656–665, 2023. Trained in [libfacedetection.train](https://github.com/ShiqiYu/libfacedetection.train).
- SFace: *SFace: Sigmoid-Constrained Hypersphere Loss for Robust Face Recognition* ([arXiv:2205.12010](https://arxiv.org/abs/2205.12010), [code](https://github.com/zhongyy/SFace)). Contributed to the OpenCV Zoo by Yaoyao Zhong, converted to ONNX by Chengrui Wang.

## YuNet licence

```
MIT License

Copyright (c) 2020 Shiqi Yu <shiqi.yu@gmail.com>

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
