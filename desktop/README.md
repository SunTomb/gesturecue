# Windows 桌面鼠标模式

在仓库根目录运行 `npm.cmd ci --prefix qa`，然后双击 `start_desktop_mouse.cmd`。也可以执行 `node desktop/desktop_launcher.cjs`。启动器使用已安装的 Chrome、独立的临时浏览器配置和随机的本机端口，加载同一套 `web/` 页面。需要选择 Python 解释器时，可设置 `GESTURE_DESKTOP_PYTHON` 为其可执行文件路径。

## 操作

开启摄像头后点击「启用系统鼠标」。竖起食指移动光标，在目标位置保持 0.8 秒可单击；倒拇指上下移手可以滚动当前应用。按物理 **Esc** 随时暂停，即使焦点已经切换到其他窗口也能生效。

建议把 Chrome 的摄像头预览和要控制的窗口并排放置，便于观察识别状态。启动器会降低后台限流的影响。锁屏、UAC 安全桌面和 Windows 的焦点策略会限制系统输入。

## 页面与 Windows 如何通信

专用页面通过 Playwright 的 `window.gestureDesktopInput(command)` 绑定调用本机 Python 子进程。子进程在启用后使用 Windows `SendInput`。启动器将该绑定限制在专用页面的主框架内。

| 指令 | 参数和效果 |
| --- | --- |
| `arm`、`disarm` | 启用或暂停系统鼠标 |
| `move`、`click` | `x` 和 `y` 为 0 到 1 的归一化屏幕坐标 |
| `wheel` | `steps` 为 −120 到 120 的整数，正值向下滚动 |

每次调用返回 `armed` 状态，必要时附带 `reason`。物理 Esc 暂停后，页面通过 `gesture-desktop-status` 和 `gesture-desktop-paused` 事件接收状态变化。

## 验证接口

在仓库根目录执行 `node desktop/test_adapter.cjs`。测试在独立的 Chrome 中调用同一绑定，并让 Python 子进程以 `--diagnostic` 模式检查移动、单击、滚轮和暂停指令。测试期间鼠标保持由操作者控制。
