"""Evaluate a validation-selected detector once on the HaGRID sealed test split.

The evaluator refuses any split other than ``test`` and writes only
repository-relative paths when an input resides in this checkout. It neither
selects nor tunes a model from test measurements.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from datetime import datetime, timezone
from pathlib import Path

import yaml


PROJECT_ROOT = Path(os.environ.get("GESTURE_PROJECT_ROOT", Path(__file__).resolve().parents[1])).resolve()
os.environ.setdefault("YOLO_CONFIG_DIR", str(PROJECT_ROOT / "cache" / "ultralytics"))
os.environ.setdefault("MPLCONFIGDIR", str(PROJECT_ROOT / "cache" / "matplotlib"))

from ultralytics import YOLO  # noqa: E402


def sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def public_path(path: Path) -> str:
    """Return a checkout-relative POSIX path, never a machine-specific path."""
    try:
        return path.resolve().relative_to(PROJECT_ROOT).as_posix()
    except ValueError:
        return path.name


def normalized_names(config: dict) -> dict[int, str]:
    names = config.get("names")
    if isinstance(names, list):
        result = {i: str(value) for i, value in enumerate(names)}
    elif isinstance(names, dict):
        result = {int(key): str(value) for key, value in names.items()}
    else:
        raise ValueError("data YAML must declare class names")
    expected = {0: "like", 1: "dislike", 2: "one", 3: "other"}
    if result != expected:
        raise ValueError(f"unexpected class order {result}; expected {expected}")
    return result


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--weights", type=Path, required=True)
    parser.add_argument("--data", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--selection", type=Path, required=True,
                        help="JSON created before this sealed-test invocation")
    parser.add_argument("--device", default="0")
    parser.add_argument("--imgsz", type=int, default=416)
    args = parser.parse_args()

    if not args.weights.is_file() or not args.data.is_file() or not args.selection.is_file():
        raise FileNotFoundError("weights, data YAML, and pre-test selection record are required")
    selection = json.loads(args.selection.read_text(encoding="utf-8"))
    weight_hash = sha256(args.weights)
    if str(selection.get("checkpoint_sha256", "")).lower() != weight_hash:
        raise RuntimeError("weights SHA-256 differs from the checkpoint fixed before test evaluation")

    config = yaml.safe_load(args.data.read_text(encoding="utf-8"))
    if not isinstance(config, dict) or not config.get("test"):
        raise ValueError("data YAML has no sealed test split")
    if Path(str(config["test"])).as_posix() == Path(str(config.get("val", ""))).as_posix():
        raise RuntimeError("data YAML test and validation paths are identical")
    names = normalized_names(config)

    args.output.parent.mkdir(parents=True, exist_ok=True)
    artifacts = args.output.parent / (args.output.stem + "_artifacts")
    lock = {
        "purpose": "one-shot sealed test evaluation; no test-driven model selection",
        "started_at_utc": datetime.now(timezone.utc).isoformat(),
        "split": "test",
        "weights": public_path(args.weights),
        "weights_sha256": weight_hash,
        "selection_record": public_path(args.selection),
        "selection_record_sha256": sha256(args.selection),
        "selection": selection,
        "data": public_path(args.data),
        "data_sha256": sha256(args.data),
        "data_test": config["test"],
        "data_val": config["val"],
        "class_map": {str(key): value for key, value in names.items()},
        "imgsz": args.imgsz,
        "rect": False,
        "device": str(args.device),
    }
    args.output.with_suffix(".lock.json").write_text(json.dumps(lock, indent=2) + "\n", encoding="utf-8")

    metrics = YOLO(str(args.weights)).val(
        data=str(args.data), split="test", imgsz=args.imgsz, rect=False, device=args.device,
        project=str(args.output.parent), name=artifacts.name, exist_ok=True, plots=True, verbose=True,
    )
    report = {
        **lock,
        "finished_at_utc": datetime.now(timezone.utc).isoformat(),
        "overall": {key.strip(): float(value) for key, value in metrics.results_dict.items()},
        "per_class": [
            {"classId": int(class_id), "className": str(name),
             "AP50": float(metrics.box.ap50[class_id]), "AP50-95": float(metrics.box.maps[class_id])}
            for class_id, name in metrics.names.items()
        ],
        "confusion_matrix": {
            "labels": [str(metrics.names[i]) for i in range(len(metrics.names))] + ["background"],
            "matrix": metrics.confusion_matrix.matrix.tolist(),
            "orientation": "rows=predicted classes plus background; columns=true classes plus background",
        },
        "artifacts": public_path(artifacts),
    }
    temporary = args.output.with_suffix(args.output.suffix + ".tmp")
    temporary.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    temporary.replace(args.output)
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
