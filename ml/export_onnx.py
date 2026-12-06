"""Export a fixed-shape FP32 ONNX model and record its provenance."""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path


PROJECT_ROOT = Path(os.environ.get("GESTURE_PROJECT_ROOT", Path(__file__).resolve().parents[1]))
os.environ.setdefault("YOLO_CONFIG_DIR", str(PROJECT_ROOT / "cache" / "ultralytics"))
os.environ.setdefault("MPLCONFIGDIR", str(PROJECT_ROOT / "cache" / "matplotlib"))

import onnx  # noqa: E402
from ultralytics import YOLO  # noqa: E402


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--weights", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    if not args.weights.is_file():
        raise FileNotFoundError(args.weights)
    args.output.parent.mkdir(parents=True, exist_ok=True)

    model = YOLO(str(args.weights))
    exported = Path(model.export(format="onnx", imgsz=416, batch=1, dynamic=False, simplify=False, half=False, opset=17))
    if exported.resolve() != args.output.resolve():
        args.output.write_bytes(exported.read_bytes())
    graph = onnx.load(str(args.output))
    onnx.checker.check_model(graph)
    metadata = {
        "weights": str(args.weights.resolve()),
        "weights_sha256": sha256(args.weights),
        "onnx": str(args.output.resolve()),
        "onnx_sha256": sha256(args.output),
        "input": [{"name": item.name, "shape": [dim.dim_value for dim in item.type.tensor_type.shape.dim]} for item in graph.graph.input],
        "output": [{"name": item.name, "shape": [dim.dim_value for dim in item.type.tensor_type.shape.dim]} for item in graph.graph.output],
        "export": {"imgsz": 416, "batch": 1, "dynamic": False, "fp32": True, "opset": 17, "nms_embedded": False},
    }
    args.output.with_suffix(args.output.suffix + ".json").write_text(json.dumps(metadata, indent=2) + "\n")
    print(json.dumps(metadata, indent=2))


if __name__ == "__main__":
    main()
