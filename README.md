# GestureCue

GestureCue turns a webcam into presentation and mouse controls. A four-class YOLOv8n runs locally in Chrome through ONNX Runtime Web. Thumbs up/down advance or rewind slides. In mouse mode, point with an index finger, dwell on a button to click, or hold thumbs down and move the hand vertically to scroll.

## Run on Windows

Open the [one-finger mouse demo](https://suntomb.github.io/gesturecue/?mode=mouse&aim=hover&reach=short). The pointer follows your hand throughout. Dwell anywhere on the same button for 0.8 seconds to click once. Move to another button to start a new dwell. In the camera preview the green dot marks the tracked box centre; reaching the dashed top or bottom line moves the pointer to the corresponding viewport edge. Vertical travel is adjustable. Mouse mode uses index-finger dwell for all clicks. For large hands initially classified as other, the live mouse demo checks a smaller view with the same YOLOv8n and maps the box back to camera coordinates.

Install Python, Node.js/npm and Google Chrome. From the repository root:

```powershell
npm.cmd ci --prefix web
npm.cmd run vendor --prefix web
python start_local.py
```

Open [the local presenter](http://127.0.0.1:8765/), enable the webcam, and keep the whole hand in frame. WebGPU is preferred, with a single-threaded WASM fallback. The model is included at `web/model/gesture.onnx`. For desktop-wide mouse control, run `npm.cmd ci --prefix qa`, double-click `start_desktop_mouse.cmd`, then explicitly enable the system mouse in its dedicated Chrome window. Physical Escape disarms it. [Desktop implementation](desktop/README.md) · [Recording guide](演示录制与真人试用指南.md)

## Reproduce detection and control experiments

Both matched model sizes completed 60 epochs. Revalidation of the best checkpoints on the same 1,115 original validation images yielded mAP50–95 of **0.8358 for YOLOv8n** (2.69M parameters, epoch 60) and **0.8533 for YOLOv8s** (9.84M parameters, epoch 55). Both used 416 px, batch 16 and FP32 for this evaluation. The browser demo uses the separately trained, tested YOLOv8n deployment checkpoint. [Paired validation results](results/final-model/model-size-validation.json) · [YOLOv8s training curve](results/final-model/yolov8s-matched-training.csv)

To reproduce the size comparison, train one baseline per architecture with the corresponding COCO initialization and the same training arguments. Run the paired evaluator with both best checkpoints and `--conditions clean --model YOLOv8n=... --model YOLOv8s=...`. Pass its JSON and the two training CSVs to `ml/summarize_model_size.py` to regenerate the compact comparison.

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

### Frozen-checkpoint input-size verification

The same SHA-256-verified deployed checkpoint was exported at fixed 320 and 416 square inputs, then evaluated on the full 1,115-image validation split. The ONNX exports were also run directly through single-thread ONNX Runtime Web WASM in an isolated headless Chrome on the same fixed 30-image validation subset. These are offline validation measurements; they do not modify the deployed `web/model/gesture.onnx` or request a camera.

| Input | Full-val mAP50 | Full-val mAP50–95 | Fixed-30 browser mAP50–95 | WASM median | WASM p95 |
|---|---:|---:|---:|---:|---:|
| 320 | 0.9674 | 0.7762 | 0.7906 | 168.9 ms | 179.4 ms |
| 416 | 0.9870 | 0.8134 | 0.8349 | 296.4 ms | 317.5 ms |

416 gained 0.0371 full-validation mAP50–95, while its median browser processing time was 75.5% higher. The record, validation summaries, and portable reproduction scripts are in [the resolution report](results/resolution/REPORT.md) and [resolution QA folder](qa/resolution/README.md). No alternative ONNX exports, dataset images, camera recordings, or personal videos are published.

For the control ablation, regenerate the data as above, install QA dependencies and run:

```powershell
npm.cmd ci --prefix qa
npm.cmd test --prefix web
node qa/control_ablation.mjs
```

The same detected sequence produced 117 repeated commands under per-frame triggering. Release locking with a brief dropout allowance produced one correct event for each of four annotated intentions and no repeats. This is a controlled image replay. A separate personal webcam trial produced pages 1 → 2 → 3 → 2 at about 10 displayed FPS, with tracking loss near the face or when the hand was partly out of frame. [Event-level experiment](results/control-ablation/REPORT.md) · [Web mouse replay](results/mouse-camera-replay.json)

The training-format weights for the deployed detector are in `weights/deployed-best.pt`. Evaluation scripts, lightweight experiment records and the frozen web model are included here. Camera frames and personal recordings stay with the operator. [Data and third-party software](THIRD_PARTY.md)
