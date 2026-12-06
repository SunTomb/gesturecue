"""Export and validate the existing frozen checkpoint at one fixed input size.

This offline validation experiment never opens a camera or changes the deployed
browser model. Generated ONNX files and detailed local logs are Git-ignored.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
from pathlib import Path


PROJECT = Path(__file__).resolve().parents[2]
os.environ.setdefault("YOLO_CONFIG_DIR", str(PROJECT / ".cache" / "resolution-yolo"))
os.environ.setdefault("MPLCONFIGDIR", str(PROJECT / ".cache" / "resolution-matplotlib"))

import onnx  # noqa: E402
import torch  # noqa: E402
import ultralytics  # noqa: E402
from ultralytics import YOLO  # noqa: E402


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def public_path(path: Path) -> str:
    try:
        return path.resolve().relative_to(PROJECT).as_posix()
    except ValueError:
        return path.name


def count_validation_images(config: Path) -> int:
    import yaml
    parsed = yaml.safe_load(config.read_text(encoding="utf-8"))
    root = Path(parsed["path"])
    if not root.is_absolute():
        root = (config.parent / root).resolve()
    value = parsed["val"]
    directories = [root / item for item in value] if isinstance(value, list) else [root / value]
    suffixes = {".jpg", ".jpeg", ".png", ".bmp", ".webp"}
    return sum(1 for directory in directories if directory.is_dir()
               for item in directory.rglob("*") if item.suffix.lower() in suffixes)


def scalar(value):
    return float(value) if value is not None else None


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--weights", type=Path, default=PROJECT / "weights" / "deployed-best.pt")
    parser.add_argument("--data", type=Path, default=PROJECT / "data" / "hagrid" / "data.yaml")
    parser.add_argument("--output-dir", type=Path, default=PROJECT / "results" / "resolution")
    parser.add_argument("--size", type=int, required=True, choices=(320, 416))
    parser.add_argument("--batch", type=int, default=8)
    args = parser.parse_args()
    if not args.weights.is_file() or not args.data.is_file():
        raise FileNotFoundError("Prepare the HaGRID dataset and provide the trained weights before running validation")
    output_dir = args.output_dir.resolve()
    output_dir.mkdir(parents=True, exist_ok=True)
    model = YOLO(str(args.weights.resolve()))
    exported = Path(model.export(format="onnx", imgsz=args.size, batch=1, dynamic=False,
                                 simplify=False, half=False, opset=17, verbose=False))
    target = output_dir / f"gesture-{args.size}.onnx"
    if exported.resolve() != target.resolve():
        shutil.move(str(exported), str(target))
    graph = onnx.load(str(target))
    onnx.checker.check_model(graph)
    metrics = model.val(data=str(args.data.resolve()), imgsz=args.size, rect=False, batch=args.batch,
                        workers=0, device="cpu", plots=False, save_json=False,
                        project=str(output_dir), name=f"val-{args.size}", exist_ok=True, verbose=False)
    report = {
        "experiment": "frozen-checkpoint-resolution",
        "checkpoint": public_path(args.weights), "checkpoint_sha256": sha256(args.weights),
        "data": public_path(args.data),
        "onnx": public_path(target), "onnx_sha256": sha256(target),
        "input": [{"name": item.name, "shape": [dim.dim_value for dim in item.type.tensor_type.shape.dim]}
                  for item in graph.graph.input],
        "export": {"imgsz": args.size, "batch": 1, "dynamic": False, "fp32": True,
                   "opset": 17, "nms_embedded": False},
        "environment": {"python": os.sys.version, "torch": torch.__version__,
                        "ultralytics": ultralytics.__version__, "device": "cpu"},
        "validation": {
            "split": "val", "images": count_validation_images(args.data.resolve()),
            "overall": {key.strip(): scalar(value) for key, value in metrics.results_dict.items()},
            "per_class": [
                {"classId": int(index), "className": str(metrics.names[index]),
                 "AP50": scalar(metrics.box.ap50[index]), "AP50-95": scalar(metrics.box.ap[index])}
                for index in range(len(metrics.box.ap))
            ],
        },
    }
    report_path = output_dir / f"export-validation-{args.size}.json"
    report_path.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
