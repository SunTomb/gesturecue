# Frozen-checkpoint input-resolution comparison

Both exports were created from the same SHA-256-verified frozen checkpoint at
`weights/deployed-best.pt`:
`a59fa2a7ef47e26bb78aea5ba28f64d989f6f490091936250fd33f8b6356424c`.
They are fixed-shape FP32 ONNX (opset 17, no embedded NMS). The checkpoint was
evaluated at each input size on all 1,115 images of the HaGRID `val` split;
the exports were then exercised directly in Chrome on the fixed 30-image
subset. Generated ONNX files and datasets are deliberately not in this repo.

| Input | ONNX SHA-256 | Full-val mAP50 | Full-val mAP50-95 | Fixed-30 browser mAP50-95 | Chrome WASM median | Chrome WASM p95 |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 320 | `d5c3d33d339bc112d90a04fe36189362bbf9cb2b5a8cdc55e445e051faaa77ba` | 0.9674 | 0.7762 | 0.7906 | 168.9 ms | 179.4 ms |
| 416 | `2971815e33141240c44f520444b93ee3d587b19bd2692b08f9e769d978fddb06` | 0.9870 | 0.8134 | 0.8349 | 296.4 ms | 317.5 ms |

The Chrome measurements use the same 30 images listed in
`data/hagrid/manifests/val_fixed_30.txt`, an ephemeral `127.0.0.1` server and
an isolated headless Chrome profile. Inference is single-thread ONNX Runtime
Web WASM. Timed work is letterbox, RGB/NCHW conversion, ONNX execution, decode
and class-aware NMS; one warm-up per image is excluded. No camera API,
foreground tab, existing Chrome profile or deployed web model was used.

The fixed-30 browser metric is COCO-style 101-point AP at confidence 0.25 and
NMS IoU 0.45 over 42 ground-truth instances. It verifies the browser execution
path but is not a substitute for the full-val Ultralytics metric. See
[`full-validation-summary.json`](full-validation-summary.json) and
[`browser-wasm-summary.json`](browser-wasm-summary.json) for portable result
records; rerun with [`qa/resolution`](../../qa/resolution/README.md).

At this CPU/WASM measurement point, 416 gains 0.0371 full-val mAP50-95
(+0.0443 on the fixed browser subset) while its median browser processing time
is 75.5% higher than 320. 320 is the latency-oriented choice; 416 is the
accuracy-oriented choice.
