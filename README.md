# GestureCue

基于 YOLOv8n 与浏览器端 ONNX Runtime Web 的实时手势演示与鼠标控制系统。使用普通笔记本摄像头即可隔空翻页、移动光标、悬停单击和滚动页面，所有视觉推理均在浏览器本地完成，画面不上传服务器。

**[打开在线演示](https://suntomb.github.io/gesturecue/)** · [直接进入鼠标模式](https://suntomb.github.io/gesturecue/?mode=mouse&reach=short) · [真人演示录制指南](docs/演示录制与真人试用指南.md)

## 手势说明

| 手势 | 演示模式 | 鼠标模式 |
| --- | --- | --- |
| 竖食指 | 移动讲解指针 | 移动光标；在同一按钮上悬停 0.8 秒触发左键单击 |
| 竖拇指 | 下一页（放下手势后可再次触发） | — |
| 倒拇指 | 上一页 | 稳住记录基准高度，下移向下滚动、上移向上滚动，回到原高度暂停 |

鼠标模式下，预览画面中的绿点代表手部检测框中心，白色虚线框对应整个页面范围——绿点移至虚线边缘时，光标即可触达屏幕边界。侧栏支持将「指针活动区」切到预览左侧或右侧，方便手放在肩旁操作（避免与人脸重叠或手掌出画）；也可按需调整「上下移动幅度」，小幅更易触达页面顶底，大幅更便于精细对准。

## 快速开始（Windows）

本地运行需要 Chrome、Python 以及带 npm 的 Node.js。仓库已附带部署用的 ONNX 模型，首次运行需先拉取前端推理依赖，之后直接启动本地服务即可：

```powershell
npm.cmd ci --prefix web
npm.cmd run vendor --prefix web
python start_local.py
```

启动后访问 [http://127.0.0.1:8765/](http://127.0.0.1:8765/)，点击「启用摄像头」并授予权限。推理后端优先启用 WebGPU，环境不支持时自动回退至单线程 WASM（详见 [浏览器推理实现](web/README.md)）。

如需用手势控制桌面其他 Windows 应用，先执行 `npm.cmd ci --prefix qa`，再双击运行 `start_desktop_mouse.cmd`，在弹出的 Chrome 窗口开启摄像头并点击「启用系统鼠标」。桌面模式下按光标静止停留 0.8 秒触发单击，随时可按 **Esc** 键暂停控制（详见 [桌面控制说明](desktop/README.md)）。

## 数据集与实验结果

数据集取自 HaGRID 30k/384p 子集，映射为竖拇指、倒拇指、竖食指与其他手势四类，并按拍摄者（`user_id`）严格隔离划分为 4,882 张训练图、1,115 张验证图和 996 张独立测试图。部署模型选用 YOLOv8n（输入 `416 × 416`，AdamW，batch 16，随机种子 42），按验证集 mAP50–95 选取最佳权重。

相关记录：[数据划分与质量报告](results/dataset_quality_report.md) · [逐轮训练日志](results/baseline-results.csv) · [权重选择记录](results/baseline-checkpoint-selection.json)

| 实验项目 | 核心结果 |
| --- | --- |
| 部署模型 | 验证集 mAP50–95 **0.8336**；独立测试集 Precision **0.9747**、Recall **0.9629**、mAP50 **0.9857**、mAP50–95 **0.8283**。[测试记录](results/final-model/deployed_yolov8n_sealed_test.json) |
| 光照与运动模糊增强 | 在暗光叠加运动模糊条件下，增强使验证集 mAP50–95 提升 **2.22 个百分点**，原图略有回落（**-0.63 个百分点**）。[对照详情](results/photometric/comparison.md) |
| 模型规模对比 | 同配置下 YOLOv8n 与 YOLOv8s 的原图验证集 mAP50–95 分别为 **0.8358** 和 **0.8533**，综合端侧体积与速度选用 YOLOv8n。[规模对照](results/final-model/model-size-validation.json) |
| 输入分辨率权衡 | Chrome 单线程 WASM 下，输入由 416 降至 320 使单帧中位耗时从 **296.4 ms** 降至 **168.9 ms**，但验证集定位精度相应下降。[分辨率对照](results/resolution/REPORT.md) |
| 连续控制与实机测试 | 含 4 次翻页意图的测试序列中，逐帧触发产生 117 次重复，加入稳定确认、松手解锁与丢手宽限后 4 次均准确单次触发；实机摄像头演示稳定完成 **1 → 2 → 3 → 2** 翻页，端到端帧率约 **10 FPS**。[控制消融](results/control-ablation/REPORT.md) · [鼠标模式回放](results/mouse-camera-replay-hover.json) |

## 训练与复现

1. 下载 [HaGRID 30k/384p 原始压缩包](https://huggingface.co/datasets/cj-mills/hagrid-sample-30k-384p) 放至 `data/raw/hagrid-sample-30k-384p.zip`（需安装 `pandas`、`pyarrow`、`pillow`）。
2. 运行数据准备脚本，生成四类 YOLO 标签、按人划分清单与 `data.yaml`：

```powershell
$dataset = Join-Path (Get-Location) 'data/hagrid'
python ml/prepare_hagrid.py --raw-zip data/raw/hagrid-sample-30k-384p.zip --output $dataset --yaml-path $dataset
```

3. 下载 [YOLOv8n COCO 预训练权重](https://github.com/ultralytics/assets/releases/download/v8.3.0/yolov8n.pt) 至 `weights/yolov8n.pt`（实验训练环境：Python 3.10、PyTorch 2.5.1 + CUDA 12.1、Ultralytics 8.3.0、NumPy 1.26.4、OpenCV 4.11.0.86），在同一张 GPU 上依次运行基线、增强训练与配对评估（Linux 下可直接执行 `bash ml/run_photometric_pair.sh 0`）：

```powershell
$env:GESTURE_CACHE_RAM = '1'
$env:GESTURE_WORKERS = '0'
python ml/train_baseline.py --data data/hagrid/data.yaml --weights weights/yolov8n.pt --project runs --name baseline --photometric baseline --device 0 --epochs 60 --batch 16
python ml/train_baseline.py --data data/hagrid/data.yaml --weights weights/yolov8n.pt --project runs --name enhanced --photometric brightness-motion --device 0 --epochs 60 --batch 16
python ml/eval_augmentation_pair.py --data data/hagrid/data.yaml --model matched_baseline=runs/baseline/weights/best.pt --model brightness_motion=runs/enhanced/weights/best.pt --device 0 --output-dir runs/paired-evaluation
```

部署权重位于 `weights/deployed-best.pt`（对应前端模型 `web/model/gesture.onnx`），复测独立测试集指标可运行：

```powershell
python ml/evaluate_sealed_test.py --weights weights/deployed-best.pt --data data/hagrid/data.yaml --selection results/baseline-checkpoint-selection.json --output runs/repeat-sealed-test.json --device 0
```

## 测试与离线打包

- **单元与前端回归测试**：运行 `npm.cmd test --prefix web` 校验预处理、框解码与状态机逻辑；启动本地服务并安装 `qa` 依赖后，运行 `node qa/hover_click_ui.cjs` 检查悬停单击与边界映射。
- **生成离线演示包**：前端依赖就绪后运行 `python delivery/package_offline.py`，输出 `output/GestureCue-离线演示.zip`，解压后直接运行其中的 `python start_local.py` 即可离线使用。

## 目录结构

| 路径 | 说明 |
| --- | --- |
| `web/`、`desktop/` | 前端演示页、ONNX 浏览器推理、交互状态机与 Windows 桌面鼠标桥接 |
| `ml/`、`weights/` | 数据预处理、训练与对照脚本、ONNX 导出及部署权重 |
| `qa/`、`results/` | 端到端测试脚本、训练日志与消融实验记录 |
| `docs/`、`delivery/` | 操作指南与离线打包脚本 |
| `licenses/` | 第三方开源协议与声明 |

## 致谢与第三方依赖

本项目的数据集基于 HaGRID，检测模型基于 Ultralytics YOLOv8，浏览器端推理基于 ONNX Runtime Web。详细的第三方来源与协议说明见 [THIRD_PARTY.md](THIRD_PARTY.md)。
