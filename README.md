# GestureCue · 实时手势演示控制系统

GestureCue 用普通摄像头控制幻灯片和鼠标。竖起食指可以移动光标，停在按钮上可以单击；演示者也可以直接用拇指翻页。手势检测在浏览器内完成，视频帧保留在本机。

**[打开在线演示](https://suntomb.github.io/gesturecue/)** · [直接试用鼠标模式](https://suntomb.github.io/gesturecue/?mode=mouse&reach=short) · [真人演示录制指南](docs/演示录制与真人试用指南.md)

## 手势怎么用

| 手势 | 演示模式 | 鼠标模式 |
| --- | --- | --- |
| 竖食指 | 移动讲解指针 | 移动光标。在同一按钮上停留 0.8 秒，触发一次左键单击 |
| 竖拇指 | 前进一页。放下手再举起，可继续翻页 | — |
| 倒拇指 | 返回上一页 | 在舒适的高度稳住手，下移向下滚动，上移向上滚动，回到起始高度时暂停 |

鼠标模式下，摄像头预览中的绿点标出手部检测框的中心。绿点到达白色虚线框的边缘时，光标也能到达页面边缘。在肩旁操作时，可把「指针活动区」设为预览左侧或右侧。「上下移动幅度」调小后，较小的动作就能覆盖整个页面；调大后，更容易微调光标。食指与面部重叠、手掌出画时可能漏检。

## 在 Windows 上运行

准备好 Chrome、Python 和带 npm 的 Node.js。在仓库根目录运行以下命令。前两条用于首次下载浏览器推理库，后续直接启动 Python 服务即可。

```powershell
npm.cmd ci --prefix web
npm.cmd run vendor --prefix web
python start_local.py
```

打开本机演示页，点击「启用摄像头」，允许 Chrome 使用摄像头。网页优先使用 WebGPU，设备不支持时会回退到单线程 WASM。仓库已包含部署用的 ONNX 模型。[本机演示](http://127.0.0.1:8765/) · [浏览器推理实现](web/README.md)

要用手势操作其他 Windows 应用，先运行 `npm.cmd ci --prefix qa`，再双击 `start_desktop_mouse.cmd`。在专用 Chrome 窗口开启摄像头并点击「启用系统鼠标」。桌面单击按光标在同一位置停留的时间触发，按物理 **Esc** 可暂停。[桌面控制说明](desktop/README.md)

## 数据、模型与实验

使用 HaGRID 的 30k/384p 子集，将标注映射为竖拇指、倒拇指、竖食指、其他手势四类。按拍摄者划分出 4,882 张训练图、1,115 张验证图和 996 张测试图。部署模型为 YOLOv8n，输入 416 × 416，训练使用 AdamW、batch 16、种子 42。最终权重依据验证集选择，封存测试集用于最终评估。[数据划分与质量检查](results/dataset_quality_report.md) · [逐轮训练记录](results/baseline-results.csv) · [权重选择记录](results/baseline-checkpoint-selection.json)

| 实验 | 结果 |
| --- | --- |
| 部署模型 | 独立验证 mAP50–95 为 **0.8336**。封存测试集 Precision **0.9747**、Recall **0.9629**、mAP50 **0.9857**、mAP50–95 **0.8283**。[测试记录](results/final-model/deployed_yolov8n_sealed_test.json) |
| 亮度与运动模糊增强 | 同一训练配置下，增强使暗光叠加模糊时的验证 mAP50–95 提高 **2.22 个百分点**，原图下降 **0.63 个百分点**。[四种光照与模糊条件的对照](results/photometric/comparison.md) |
| 模型规模 | 配对训练的 YOLOv8n 和 YOLOv8s 在原图验证集上分别达到 **0.8358** 和 **0.8533**。该组实验与部署模型的训练分别记录。[规模对照](results/final-model/model-size-validation.json) |
| 输入分辨率 | 固定权重，在同一组 30 张图上使用 Chrome 单线程 WASM。输入从 416 降至 320 后，中位耗时从 **296.4 ms** 降至 **168.9 ms**；对应的完整验证集定位精度也有所下降。[分辨率对照](results/resolution/REPORT.md) |
| 连续动作 | 含四次翻页意图的固定回放中，逐帧触发产生 117 次额外重复；稳定确认、松手解锁和短时丢手宽限结合后，四次均只触发一次。本人摄像头试用的页序为 **1 → 2 → 3 → 2**，当时页面显示约 **10 FPS**。[控制消融](results/control-ablation/REPORT.md) · [鼠标模式回放](results/mouse-camera-replay-hover.json) |

## 复现实验

1. 下载 HaGRID 原始 ZIP，保存到 `data/raw/hagrid-sample-30k-384p.zip`。数据准备使用 Python、pandas、PyArrow 和 Pillow。[数据集下载与许可](https://huggingface.co/datasets/cj-mills/hagrid-sample-30k-384p)
2. 在新的工作目录执行下面的数据准备命令，生成四类 YOLO 标签、按人划分的清单和数据配置。
3. 训练使用匹配 CUDA 环境的 PyTorch、torchvision 和 Ultralytics。亮度与模糊对照使用 Python 3.10、PyTorch 2.5.1、CUDA 12.1、Ultralytics 8.3.0、NumPy 1.26.4 和 OpenCV 4.11.0.86。将 COCO 预训练权重保存为 `weights/yolov8n.pt`。[官方初始权重](https://github.com/ultralytics/assets/releases/download/v8.3.0/yolov8n.pt)

```powershell
$dataset = Join-Path (Get-Location) 'data/hagrid'
python ml/prepare_hagrid.py --raw-zip data/raw/hagrid-sample-30k-384p.zip --output $dataset --yaml-path $dataset
```

在同一张 GPU 上依次运行以下命令，两组训练共享数据划分、初始权重和超参数。最后一条命令在相同验证图上评估两组权重。Linux 下也可以用 `bash ml/run_photometric_pair.sh 0` 启动配对实验，参数是 GPU 编号。

```powershell
$env:GESTURE_CACHE_RAM = '1'
$env:GESTURE_WORKERS = '0'
python ml/train_baseline.py --data data/hagrid/data.yaml --weights weights/yolov8n.pt --project runs --name baseline --photometric baseline --device 0 --epochs 60 --batch 16
python ml/train_baseline.py --data data/hagrid/data.yaml --weights weights/yolov8n.pt --project runs --name enhanced --photometric brightness-motion --device 0 --epochs 60 --batch 16
python ml/eval_augmentation_pair.py --data data/hagrid/data.yaml --model matched_baseline=runs/baseline/weights/best.pt --model brightness_motion=runs/enhanced/weights/best.pt --device 0 --output-dir runs/paired-evaluation
```

部署模型的训练格式权重位于 `weights/deployed-best.pt`，浏览器模型位于 `web/model/gesture.onnx`。如需复核已冻结权重的测试成绩，运行以下命令，新结果写入 `runs/`。

```powershell
python ml/evaluate_sealed_test.py --weights weights/deployed-best.pt --data data/hagrid/data.yaml --selection results/baseline-checkpoint-selection.json --output runs/repeat-sealed-test.json --device 0
```

## 验证与离线打包

运行 `npm.cmd test --prefix web` 可检查输入预处理、检测框解码、翻页防重复、食指悬停和滚轮逻辑。启动本机网页、安装 `qa` 依赖后，运行 `node qa/hover_click_ui.cjs` 可在 Chrome 中验证悬停单击和指针边界。浏览器回归测试使用模拟输入，真人演示使用实际摄像头。

在浏览器推理库准备好后，运行 `python delivery/package_offline.py` 会生成 `output/GestureCue-离线演示.zip`。解压后运行包内的 `python start_local.py` 即可离线演示。

## 目录

| 路径 | 内容 |
| --- | --- |
| `web/`、`desktop/` | 网页、ONNX 推理、手势控制与 Windows 输入桥接 |
| `ml/`、`weights/` | 数据准备、训练、模型导出、评估和部署权重 |
| `qa/`、`results/` | 验证脚本、训练曲线、消融实验和指标记录 |
| `docs/`、`delivery/` | 使用指南和离线打包工具 |
| `licenses/` | 第三方软件许可及声明 |

HaGRID 提供数据，Ultralytics 提供检测网络和训练框架，ONNX Runtime Web 执行浏览器推理。本项目实现了四类手势映射、按人划分、配对评估、同手跟踪、翻页防重复、食指悬停和桌面鼠标桥接。[第三方来源与具体用途](THIRD_PARTY.md)
