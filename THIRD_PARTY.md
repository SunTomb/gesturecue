# Third-party materials in GestureCue

| Component | Source and version | Use in this project |
|---|---|---|
| HaGRID data | [HaGRID](https://github.com/hukenovs/hagrid), [CJ Mills 30k/384p distribution](https://huggingface.co/datasets/cj-mills/hagrid-sample-30k-384p), CC BY-SA 4.0 as marked on the subset | Four-class remapping, participant-disjoint split and annotated examples. The full image collection is obtained separately. Dataset-derived example images retain [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). |
| Ultralytics YOLOv8 | [v8.3.0](https://github.com/ultralytics/ultralytics/tree/v8.3.0), [AGPL-3.0](licenses/Ultralytics-AGPL.txt) | COCO-initialized network, loss, training and export. The project fine-tunes the detector on HaGRID, selects weights by validation mAP50–95 and implements a brightness/blur training variant. The distributed ONNX is derived from this model. |
| ONNX Runtime Web | [npm v1.23.2](https://www.npmjs.com/package/onnxruntime-web/v/1.23.2), [MIT](licenses/ONNX-Runtime.txt) | JavaScript and WebAssembly runtime used by the inference page. The static distribution carries a copy of its license and notices. |
| Playwright | [Microsoft Playwright](https://github.com/microsoft/playwright), [Apache-2.0](https://github.com/microsoft/playwright/blob/main/LICENSE) | Chrome integration tests and the optional Windows desktop bridge. The npm lockfile pins the installed release. |

The project implements the dataset preparation, experiment scripts, browser preprocessing and postprocessing, gesture-to-command mapping, Windows adapter, recording controls and event-level evaluation. See the source files and experiment records for implementation details.
