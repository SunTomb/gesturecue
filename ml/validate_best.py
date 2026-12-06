"""Validate the selected checkpoint and save overall plus per-class AP evidence."""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path


PROJECT_ROOT = Path(os.environ.get("GESTURE_PROJECT_ROOT", Path(__file__).resolve().parents[1]))
os.environ.setdefault("YOLO_CONFIG_DIR", str(PROJECT_ROOT / "cache" / "ultralytics"))
os.environ.setdefault("MPLCONFIGDIR", str(PROJECT_ROOT / "cache" / "matplotlib"))

from ultralytics import YOLO  # noqa: E402


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--weights", type=Path, required=True)
    parser.add_argument("--data", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--device", default="2")
    args = parser.parse_args()
    args.output.parent.mkdir(parents=True, exist_ok=True)

    metrics = YOLO(str(args.weights)).val(
        data=str(args.data), imgsz=416, rect=False, split="val", device=args.device,
        project=str(args.output.parent), name=args.output.stem + "_artifacts", exist_ok=True,
        plots=True, verbose=True,
    )
    names = metrics.names
    ap5095 = metrics.box.maps
    ap50 = metrics.box.ap50
    report = {
        "weights": str(args.weights.resolve()),
        "data": str(args.data.resolve()),
        "imgsz": 416,
        "rect": False,
        "overall": {key.strip(): float(value) for key, value in metrics.results_dict.items()},
        "per_class": [
            {"classId": int(class_id), "className": str(name), "AP50": float(ap50[class_id]), "AP50-95": float(ap5095[class_id])}
            for class_id, name in names.items()
        ],
    }
    temporary = args.output.with_suffix(args.output.suffix + ".tmp")
    temporary.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    temporary.replace(args.output)
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
