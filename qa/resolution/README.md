# 输入分辨率对照实验

固定部署权重 `weights/deployed-best.pt`，分别导出 320 × 320 和 416 × 416 的 ONNX，并在同一份 HaGRID 验证集上评估。浏览器测速使用独立启动的无界面 Chrome 和单线程 WASM。

按[项目首页](../../README.md)准备数据集和 Python 环境，在项目根目录执行以下命令。脚本直接读取数据准备步骤生成的 `data/hagrid/data.yaml`。每次导出和评估的文件都写入 `results/resolution/`。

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

Python 评估覆盖全部 1,115 张验证图。浏览器读取固定的 30 张验证图，记录推理耗时，再由评估脚本计算 101 点插值 AP。完整验证集与小样本测速的结果分别列在[分辨率实验报告](../../results/resolution/REPORT.md)中。
