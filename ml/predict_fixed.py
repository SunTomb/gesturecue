"""Generate the browser parity reference predictions for a fixed image list."""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path


PROJECT_ROOT = Path(os.environ.get("GESTURE_PROJECT_ROOT", Path(__file__).resolve().parents[1]))
os.environ.setdefault("YOLO_CONFIG_DIR", str(PROJECT_ROOT / "cache" / "ultralytics"))
os.environ.setdefault("MPLCONFIGDIR", str(PROJECT_ROOT / "cache" / "matplotlib"))

from ultralytics import YOLO  # noqa: E402


def image_paths(list_path: Path, data_root: Path) -> list[Path]:
    paths: list[Path] = []
    for line in list_path.read_text(encoding="utf-8").splitlines():
        value = line.strip()
        if value and not value.startswith("#"):
            path = data_root / value
            if not path.is_file():
                raise FileNotFoundError(path)
            paths.append(path)
    if len(paths) != 30:
        raise ValueError(f"Expected exactly 30 fixed validation images, got {len(paths)}")
    return paths


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--weights", type=Path, required=True)
    parser.add_argument("--list", type=Path, required=True)
    parser.add_argument("--data-root", type=Path, default=PROJECT_ROOT / "data" / "hagrid")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--device", default="0")
    args = parser.parse_args()
    paths = image_paths(args.list, args.data_root)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    model = YOLO(str(args.weights))
    predictions = model.predict(
        source=[str(path) for path in paths],
        imgsz=416,
        rect=False,
        conf=0.25,
        iou=0.45,
        device=args.device,
        save=False,
        verbose=False,
        stream=False,
    )
    result_json = []
    for path, result in zip(paths, predictions, strict=True):
        detections = []
        for box in result.boxes:
            detections.append({
                "classId": int(box.cls.item()),
                "score": float(box.conf.item()),
                "xyxy": [float(value) for value in box.xyxy[0].tolist()],
            })
        result_json.append({"image": str(path.relative_to(args.data_root)).replace("\\", "/"), "detections": detections})
    temporary = args.output.with_suffix(args.output.suffix + ".tmp")
    temporary.write_text(json.dumps(result_json, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temporary.replace(args.output)
    print(f"Wrote {len(result_json)} images to {args.output}")


if __name__ == "__main__":
    main()
