"""Package the browser demo, including inference binaries for offline use."""
from pathlib import Path
import zipfile


ROOT = Path(__file__).resolve().parents[1]
OUTPUT = ROOT / "output" / "GestureCue-离线演示.zip"
WEB = ROOT / "web"


def main():
    OUTPUT.parent.mkdir(exist_ok=True)
    files = [path for pattern in ("*.html", "*.css", "*.js", "model/*", "vendor/*")
             for path in WEB.glob(pattern) if path.is_file()]
    files += [ROOT / "start_local.py", ROOT / "docs/演示录制与真人试用指南.md", ROOT / "THIRD_PARTY.md",
              ROOT / "convert_demo_to_mp4.cmd", ROOT / "qa/verify_demo_video.py",
              ROOT / "qa/real_demo_trials.template.csv", ROOT / "demo-recordings/README.md",
              *sorted((ROOT / "licenses").glob("*.txt"))]
    required = ["index.html", "model/gesture.onnx", "vendor/ort.webgpu.min.mjs",
                "vendor/ort.wasm.min.mjs", "vendor/ort-wasm-simd-threaded.jsep.wasm",
                "vendor/ort-wasm-simd-threaded.wasm", "vendor/ONNX-Runtime.txt"]
    assert all(WEB / name in files for name in required)
    temp = OUTPUT.with_suffix(".part")
    with zipfile.ZipFile(temp, "w", zipfile.ZIP_DEFLATED, compresslevel=5) as bundle:
        for file in files:
            bundle.write(file, Path("GestureCue") / file.relative_to(ROOT))
        bundle.writestr("GestureCue/使用说明.txt",
                        "先完整解压。在 GestureCue 文件夹打开终端，执行 python start_local.py。\r\n"
                        "在 Chrome 打开 http://127.0.0.1:8765/，点击「启用摄像头」。\r\n"
                        "Python 仅用于提供本机静态服务；浏览器推理运行库和模型已包括在内。\r\n"
                        "切换「演示」或「鼠标」即可练习。可在网页上录制当前标签页。\r\n"
                        "源码和 Windows 系统鼠标入口：https://github.com/SunTomb/gesturecue\r\n")
    with zipfile.ZipFile(temp) as bundle:
        assert bundle.testzip() is None
    temp.replace(OUTPUT)
    print(OUTPUT.name, OUTPUT.stat().st_size)


if __name__ == "__main__":
    main()
