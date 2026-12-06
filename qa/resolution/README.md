# Frozen-checkpoint resolution verification

These scripts compare the existing `weights/deployed-best.pt` at 320 and 416
pixels. They use only a locally prepared HaGRID validation split. They do not
request a webcam, touch `web/model/gesture.onnx`, access an existing browser,
or control a foreground window. Generated ONNX models and detailed local
prediction logs are ignored by Git.

Prepare the source repository and a local dataset, then run the full-val export
and validation for each size. `data.yaml` is portable and assumes the standard
`data/hagrid` layout created by `ml/prepare_hagrid.py`.

```powershell
npm.cmd ci --prefix qa
npm.cmd ci --prefix web
npm.cmd run vendor --prefix web
python qa/resolution/export_validate.py --size 320
python qa/resolution/export_validate.py --size 416
node qa/resolution/browser_resolution_check.cjs
python qa/resolution/evaluate_browser_predictions.py --predictions results/resolution/fixed-30-browser-wasm-320.json --output results/resolution/fixed-30-browser-wasm-320-metrics.json
python qa/resolution/evaluate_browser_predictions.py --predictions results/resolution/fixed-30-browser-wasm-416.json --output results/resolution/fixed-30-browser-wasm-416-metrics.json
```

`export_validate.py` reports full-validation AP for all 1,115 images. The
browser commands use only the fixed 30-image validation manifest and report
single-thread WASM latency plus a separately computed 101-point AP. Compare
new results to [`results/resolution/REPORT.md`](../../results/resolution/REPORT.md);
the repository records published summaries only, not exports, images, or video.
