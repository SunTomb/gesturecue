# 手势演示控制台

在 `web/` 中执行：

```powershell
npm install
npm run vendor
npm run serve
```

打开 `http://127.0.0.1:8765/`。页面及 ONNX Runtime 均从本地文件加载，不使用 CDN。将导出的 FP32 模型置于 `model/gesture.onnx`；模型尚未到位时，页面会保留摄像头错误/加载状态，绝不伪造检测框或手势。

可选的 `model/baseline.json` 格式：`{"epochs":[{"epoch":1,"map50":0.1,"map5095":0.05}],"split":"val"}`。只有该文件存在且数据完整时，第三页才渲染验证曲线。

## 给自动化测试的 API

`window.GestureDemo` 提供 `GestureInference`、`inferSource`、`startCamera`、`stopCamera`、`setPage`、`processDetections` 和 `getState`。核心模块也可直接 ESM import：

```js
const detector = new GestureInference({ modelUrl: './model/gesture.onnx', wasmPath: './vendor/' });
await detector.initialize();
const detections = await inferSource(detector, imageData, width, height);
```

`inferSource` 接收原始 `ImageData`（或 RGBA buffer）及原图宽高；摄像头同样调用此 API。返回 `{classId, label, score, box}` 数组，`box` 是未镜像原图像素坐标。`letterboxRgba` 为共享的 416 双线性预处理。`#slide-index` 是确定页码文本，控件选择器记录在 `app.js` 顶部。

运行 `npm test` 可验证 letterbox、输出解码与“长按仅触发一次”的控制回归。
