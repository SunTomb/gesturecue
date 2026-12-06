# GestureCue

GestureCue turns a webcam into presentation and mouse controls. A four-class YOLOv8n runs locally in Chrome through ONNX Runtime Web. Thumbs up/down advance or rewind slides. In mouse mode, point with an index finger, switch to thumbs up to click, or hold thumbs down and move the hand vertically to scroll.

## Run on Windows

Install Python, Node.js/npm and Google Chrome. From the repository root:

```powershell
npm.cmd ci --prefix web
npm.cmd run vendor --prefix web
python start_local.py
```

Open [the local presenter](http://127.0.0.1:8765/), enable the webcam, and keep the whole hand in frame. WebGPU is preferred, with a single-threaded WASM fallback. The model is included at `web/model/gesture.onnx`. For desktop-wide mouse control, run `npm.cmd ci --prefix qa`, double-click `start_desktop_mouse.cmd`, then explicitly enable the system mouse in its dedicated Chrome window. Physical Escape disarms it. [Desktop implementation](desktop/README.md) · [Recording guide](演示录制与真人试用指南.md)

## Reproduce detection and control experiments

Download the original ZIP from the [HaGRID 30k/384p dataset](https://huggingface.co/datasets/cj-mills/hagrid-sample-30k-384p). The experiment used Python 3.10, Ultralytics 8.3.0, PyTorch 2.5.1 + CUDA 12.1 and a single A100 for the matched training arms. Install PyTorch/torchvision for your CUDA version, plus `ultralytics==8.3.0`, `numpy==1.26.4`, `opencv-python==4.11.0.86`, `pandas`, `pyarrow`, `pillow`, `pyyaml`, `onnx` and `matplotlib` in an isolated Python environment.

```powershell
$dataset = Join-Path (Get-Location) 'data/hagrid'
python ml/prepare_hagrid.py --raw-zip data/raw/hagrid-sample-30k-384p.zip --output $dataset --yaml-path $dataset
```

Place the [official YOLOv8n COCO initializer](https://github.com/ultralytics/assets/releases/download/v8.3.0/yolov8n.pt) at `weights/yolov8n.pt`. Its SHA-256 is `31e20dde3def09e2cf938c7be6fe23d9150bbbe503982af13345706515f2ef95`. Use the same GPU, seed and dataset for both arms:

```powershell
$env:GESTURE_CACHE_RAM = '1'
$env:GESTURE_WORKERS = '0'
python ml/train_baseline.py --data data/hagrid/data.yaml --weights weights/yolov8n.pt --project runs --name baseline --photometric baseline --device 0 --epochs 60 --batch 16
python ml/train_baseline.py --data data/hagrid/data.yaml --weights weights/yolov8n.pt --project runs --name enhanced --photometric brightness-motion --device 0 --epochs 60 --batch 16
python ml/eval_augmentation_pair.py --data data/hagrid/data.yaml --device 0 --model matched_baseline=runs/baseline/weights/best.pt --model brightness_motion=runs/enhanced/weights/best.pt --output-dir runs/paired-evaluation
```

The four-class training set contains 4,882 images; validation and test contain 1,115 and 996. Subjects and image hashes are disjoint. On paired validation, extra brightness and blur changed mAP50–95 by −0.63 percentage points on clean images, +0.13 on dark images, +1.84 on motion blur and +2.22 on dark + blur. The deployed checkpoint was established separately and achieved 0.83356 mAP50–95 on clean validation. [Paired results](results/photometric/comparison.md) · [Checkpoint selection](results/baseline-checkpoint-selection.json)

The validation-selected deployed checkpoint was evaluated once on the held-out 996-image test split at 416 × 416: precision 0.97471, recall 0.96291, mAP50 0.98572, and mAP50–95 **0.82830**. This sealed-test result did not participate in model selection. The published record uses repository-relative paths and contains no frames, recordings, local directories, or credentials. [Sealed-test record](results/final-model/deployed_yolov8n_sealed_test.json) · [Evaluator](ml/evaluate_sealed_test.py)

To repeat the test only after checkpoint selection is fixed, provide a locally prepared HaGRID test split and an appropriate CUDA device:

```powershell
python ml/evaluate_sealed_test.py --weights weights/deployed-best.pt --data data/hagrid/data.yaml --selection results/baseline-checkpoint-selection.json --output results/final-model/repeat-sealed-test.json --device 0
```

For the control ablation, regenerate the data as above, install QA dependencies and run:

```powershell
npm.cmd ci --prefix qa
npm.cmd test --prefix web
node qa/control_ablation.mjs
```

The same detected sequence produced 117 repeated commands under per-frame triggering. Release locking with a brief dropout allowance produced one correct event for each of four annotated intentions and no repeats. This is a controlled image replay. A separate personal webcam trial produced pages 1 → 2 → 3 → 2 at about 10 displayed FPS, with tracking loss near the face or when the hand was partly out of frame. [Event-level experiment](results/control-ablation/REPORT.md) · [Web mouse replay](results/mouse-camera-replay.json)

The training-format weights for the deployed detector are in `weights/deployed-best.pt`. Evaluation scripts, lightweight experiment records and the frozen web model are included here. Camera frames and personal recordings stay with the operator. [Data and third-party software](THIRD_PARTY.md)
