"""Paired robustness validation for gesture YOLO models.

This evaluates only labelled validation originals. It writes deterministic
val-only derivatives under the caller's result directory, with read-only links
to original labels, so source data and shared Ultralytics caches stay untouched.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import platform
import shutil
import sys
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

import cv2
import numpy as np
import torch
import ultralytics
import yaml
from ultralytics import YOLO


IMAGE_SUFFIXES = {".bmp", ".jpeg", ".jpg", ".png", ".webp"}
CONDITIONS = {
    "clean": {"operation": "identity"},
    "dark_gain060": {"operation": "global_gain", "gain": 0.60},
    "motion_blur_k5": {"operation": "directional_motion_blur", "kernel_size": 5, "angle_degrees": 0, "border": "reflect101"},
    "dark_gain060_motion_blur_k5": {"operation": "global_gain_then_directional_motion_blur", "gain": 0.60, "kernel_size": 5, "angle_degrees": 0, "border": "reflect101"},
}


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def image_files(root: Path) -> list[Path]:
    return sorted(path for path in root.rglob("*") if path.is_file() and path.suffix.lower() in IMAGE_SUFFIXES)


def tree_digest(files: list[Path], root: Path) -> str:
    digest = hashlib.sha256()
    for path in files:
        digest.update(path.relative_to(root).as_posix().encode("utf-8"))
        digest.update(b"\0")
        digest.update(sha256_file(path).encode("ascii"))
        digest.update(b"\n")
    return digest.hexdigest()


def manifest_digest(files: list[Path], root: Path, *, strip_suffix: bool = False) -> str:
    """Hash the complete paired split list, independently of pixel bytes."""
    digest = hashlib.sha256()
    for path in files:
        relative = path.relative_to(root)
        if strip_suffix:
            relative = relative.with_suffix("")
        digest.update(relative.as_posix().encode("utf-8"))
        digest.update(b"\n")
    return digest.hexdigest()


def label_for(image: Path, image_root: Path, label_root: Path) -> Path:
    return label_root / image.relative_to(image_root).with_suffix(".txt")


def inventory(image_root: Path, label_root: Path) -> dict:
    images = image_files(image_root)
    if not images:
        raise RuntimeError(f"No validation images found in {image_root}")
    labels: list[Path] = []
    missing: list[str] = []
    classes: Counter[int] = Counter()
    for image in images:
        label = label_for(image, image_root, label_root)
        if not label.is_file():
            missing.append(label.relative_to(label_root).as_posix())
            continue
        labels.append(label)
        for line_number, line in enumerate(label.read_text(encoding="utf-8").splitlines(), start=1):
            if not line.strip():
                continue
            fields = line.split()
            if len(fields) != 5:
                raise RuntimeError(f"Invalid YOLO label field count: {label}:{line_number}")
            try:
                class_id = int(fields[0])
                values = [float(value) for value in fields[1:]]
            except ValueError as error:
                raise RuntimeError(f"Invalid YOLO label values: {label}:{line_number}") from error
            if class_id < 0 or any(not np.isfinite(value) for value in values):
                raise RuntimeError(f"Invalid YOLO label values: {label}:{line_number}")
            classes[class_id] += 1
    if missing:
        raise RuntimeError(f"{len(missing)} images have no paired label; examples: {', '.join(missing[:5])}")
    return {
        "image_count": len(images), "label_count": len(labels),
        "instance_count_by_class_id": {str(key): value for key, value in sorted(classes.items())},
        "validation_manifest_sha256": manifest_digest(images, image_root),
        "validation_stem_manifest_sha256": manifest_digest(images, image_root, strip_suffix=True),
        "image_tree_sha256": tree_digest(images, image_root),
        "label_tree_sha256": tree_digest(labels, label_root),
    }


def transform(image: np.ndarray, condition: str) -> np.ndarray:
    if condition in {"dark_gain060", "dark_gain060_motion_blur_k5"}:
        image = cv2.convertScaleAbs(image, alpha=0.60, beta=0)
    if condition in {"motion_blur_k5", "dark_gain060_motion_blur_k5"}:
        kernel = np.zeros((5, 5), dtype=np.float32)
        kernel[2, :] = 0.2
        image = cv2.filter2D(image, -1, kernel, borderType=cv2.BORDER_REFLECT_101)
    return image


def write_yaml(path: Path, root: Path, names: dict) -> None:
    # Ultralytics check_det_dataset requires train and val keys.  This file is
    # val-only: train intentionally aliases the derivative validation images.
    path.write_text(yaml.safe_dump({"path": str(root), "train": "images", "val": "images", "names": names}, sort_keys=False), encoding="utf-8")


def hardlink_or_copy(source: Path, destination: Path) -> str:
    """Materialize a read-only input under results without modifying source data."""
    destination.parent.mkdir(parents=True, exist_ok=True)
    try:
        os.link(source, destination)
        return "hardlink"
    except OSError:
        shutil.copy2(source, destination)
        return "copy"


def prepare_derivative(condition: str, source_images: Path, source_labels: Path, derivatives: Path, names: dict) -> tuple[Path, dict]:
    destination = derivatives / condition
    image_destination = destination / "images"
    label_link = destination / "labels"
    marker = destination / "condition.json"
    expected = {
        "schema_version": 3,
        "condition": condition,
        "parameters": CONDITIONS[condition],
        "derived_image_format": "source_bytes_hardlink_or_copy" if condition == "clean" else "lossless_png",
        "labels_materialization": "hardlink_or_copy",
        "source_validation_stem_manifest_sha256": manifest_digest(image_files(source_images), source_images, strip_suffix=True),
    }
    valid_existing = marker.is_file() and label_link.is_dir() and not label_link.is_symlink()
    if valid_existing:
        try:
            valid_existing = json.loads(marker.read_text(encoding="utf-8")) == expected
        except json.JSONDecodeError:
            valid_existing = False
    if not valid_existing:
        if destination.exists():
            shutil.rmtree(destination)
        image_destination.mkdir(parents=True)
        source_files = image_files(source_images)
        outputs = [
            image_destination / (image.relative_to(source_images) if condition == "clean" else image.relative_to(source_images).with_suffix(".png"))
            for image in source_files
        ]
        if len(set(outputs)) != len(outputs):
            raise RuntimeError("Source validation filenames collide after conversion to PNG")
        for original, output in zip(source_files, outputs):
            if condition == "clean":
                hardlink_or_copy(original, output)
            else:
                output.parent.mkdir(parents=True, exist_ok=True)
                decoded = cv2.imread(str(original), cv2.IMREAD_COLOR)
                if decoded is None or not cv2.imwrite(str(output), transform(decoded, condition)):
                    raise RuntimeError(f"Could not transform {original}")
        for source_label in sorted(source_labels.rglob("*.txt")):
            hardlink_or_copy(source_label, label_link / source_label.relative_to(source_labels))
        marker.write_text(json.dumps(expected, indent=2) + "\n", encoding="utf-8")
    data_yaml = destination / "data.yaml"
    write_yaml(data_yaml, destination, names)
    result = inventory(image_destination, label_link)
    result["derived_image_tree_sha256"] = result.pop("image_tree_sha256")
    result["isolated_labels_directory"] = str(label_link)
    result["derived_image_format"] = expected["derived_image_format"]
    return data_yaml, result


def parse_model(value: str) -> tuple[str, Path]:
    if "=" not in value:
        raise argparse.ArgumentTypeError("--model must be LABEL=/absolute/path/to/weights.pt")
    label, weights = value.split("=", 1)
    if not label or not weights:
        raise argparse.ArgumentTypeError("--model must be LABEL=/absolute/path/to/weights.pt")
    return label, Path(weights)


def json_value(value):
    """Reduce Ultralytics/torch values to JSON-safe evidence values."""
    if isinstance(value, (str, int, float, bool)) or value is None:
        return value
    if isinstance(value, (list, tuple)):
        return [json_value(item) for item in value]
    return str(value)


def make_limited_data_yaml(data_yaml: Path, output_dir: Path, condition: str, max_images: int) -> Path:
    """Make a val-list data YAML for a CPU smoke test without touching data."""
    output_dir = output_dir.resolve()
    config = yaml.safe_load(data_yaml.read_text(encoding="utf-8"))
    root = Path(config["path"])
    val_path = Path(config["val"])
    image_root = val_path if val_path.is_absolute() else root / val_path
    selected = image_files(image_root)[:max_images]
    if len(selected) != max_images:
        raise RuntimeError(f"Requested {max_images} smoke images but only found {len(selected)} in {image_root}")
    output_dir.mkdir(parents=True, exist_ok=True)
    list_path = output_dir / f"{condition}_{max_images}_images.txt"
    list_path.write_text("\n".join(str(path.resolve()) for path in selected) + "\n", encoding="utf-8")
    limited_yaml = output_dir / f"{condition}_{max_images}_data.yaml"
    write_yaml(limited_yaml, root, config["names"])
    limited = yaml.safe_load(limited_yaml.read_text(encoding="utf-8"))
    limited["train"] = str(list_path)
    limited["val"] = str(list_path)
    limited_yaml.write_text(yaml.safe_dump(limited, sort_keys=False), encoding="utf-8")
    return limited_yaml


def evaluate(model_label: str, weights: Path, data_yaml: Path, output_dir: Path, device: str, condition: str, max_images: int | None) -> dict:
    # Do not key by weights.stem: both formal checkpoints are named best.pt.
    artifacts = output_dir / "artifacts" / model_label / condition
    model = YOLO(str(weights))
    val_kwargs = {
        "data": str(data_yaml), "imgsz": 416, "rect": False, "split": "val", "device": device,
        "cache": False, "project": str(artifacts.parent), "name": artifacts.name, "exist_ok": True,
        "plots": True, "verbose": True, "batch": 16, "workers": 0, "half": False,
    }
    # Ultralytics 8.3 returns metrics but does not retain the validator on YOLO.
    # Pass a factory (not an instance) through its native YOLO.val path so its
    # internal argument merge remains authoritative while we retain the actual
    # validator/dataloader that it created.
    captured = {}
    validator_class = model._smart_load("validator")

    def validator_factory(*factory_args, **factory_kwargs):
        validator_instance = validator_class(*factory_args, **factory_kwargs)
        captured["validator"] = validator_instance
        return validator_instance

    metrics = model.val(validator=validator_factory, **val_kwargs)
    validator = captured["validator"]
    dataset = validator.dataloader.dataset
    actual = {
        key: json_value(getattr(validator.args, key, None))
        for key in ("imgsz", "rect", "split", "device", "cache", "batch", "workers", "half")
    }
    actual.update({
        "validator_device": str(getattr(validator, "device", "unknown")),
        "dataset_rect": json_value(getattr(dataset, "rect", None)),
        "dataset_imgsz": json_value(getattr(dataset, "imgsz", None)),
        "dataset_length": len(dataset),
    })
    overall = {key.strip(): float(value) for key, value in metrics.results_dict.items()}
    per_class = []
    for class_id, class_name in metrics.names.items():
        precision, recall, ap50, ap5095 = metrics.box.class_result(class_id)
        per_class.append({"classId": int(class_id), "className": str(class_name), "precision": float(precision), "recall": float(recall), "AP50": float(ap50), "AP50-95": float(ap5095)})
    return {
        "weights": str(weights.resolve()), "weights_sha256": sha256_file(weights), "data": str(data_yaml.resolve()),
        "requested_validation_overrides": {"imgsz": 416, "rect": False, "split": "val", "device": str(device), "cache": False, "batch": 16, "workers": 0, "half": False, "max_images": max_images},
        "actual_validator_configuration": actual,
        "overall": overall, "per_class": per_class, "artifacts": str(artifacts),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, required=True)
    parser.add_argument("--model", type=parse_model, action="append", help="LABEL=/path/to/best.pt; repeatable")
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--device", required=True)
    parser.add_argument("--conditions", nargs="+", choices=sorted(CONDITIONS), default=sorted(CONDITIONS))
    parser.add_argument("--max-images", type=int, help="Create a val-list limited evaluation; CPU smoke only, omit for formal 1115-image evidence.")
    parser.add_argument("--prepare-only", action="store_true", help="Generate and validate paired derivatives without loading a model or GPU.")
    args = parser.parse_args()
    args.output_dir = args.output_dir.resolve()
    args.model = args.model or []
    if args.max_images is not None and args.max_images < 1:
        raise SystemExit("--max-images must be positive")
    if not args.prepare_only and not args.model:
        raise SystemExit("At least one --model is required unless --prepare-only is used")
    if len({label for label, _ in args.model}) != len(args.model):
        raise SystemExit("Model labels must be unique")
    for _, weights in args.model:
        if not weights.is_file():
            raise SystemExit(f"Weights not found: {weights}")
    config = yaml.safe_load(args.data.read_text(encoding="utf-8"))
    root = Path(config["path"])
    source_images = root / config["val"]
    source_labels = root / "labels" / Path(config["val"]).name
    if config.get("test") and Path(config["test"]).name == Path(config["val"]).name:
        raise RuntimeError("Source data.yaml val and test resolve to the same split")
    source = inventory(source_images, source_labels)
    args.output_dir.mkdir(parents=True, exist_ok=True)
    report = {
        "created_utc": datetime.now(timezone.utc).isoformat(),
        "purpose": "paired validation robustness ablation; labelled validation originals only, never sealed test",
        "source_data": str(args.data.resolve()), "source_validation_images": str(source_images.resolve()), "source_validation_labels": str(source_labels.resolve()),
        "source_inventory": source,
        "software": {"python": sys.version, "platform": platform.platform(), "torch": torch.__version__, "cuda_available": torch.cuda.is_available(), "ultralytics": ultralytics.__version__, "opencv": cv2.__version__},
        "conditions": {},
    }
    for condition in args.conditions:
        # Every condition, including clean, receives an isolated result-local
        # images/labels tree so Ultralytics label-cache files cannot touch the
        # shared source dataset or training caches.
        data_yaml, condition_inventory = prepare_derivative(
            condition, source_images, source_labels, args.output_dir / "val_derivatives", config["names"]
        )
        if (
            condition_inventory["label_tree_sha256"] != source["label_tree_sha256"]
            or condition_inventory["image_count"] != source["image_count"]
            or condition_inventory["validation_stem_manifest_sha256"] != source["validation_stem_manifest_sha256"]
        ):
            raise RuntimeError(f"Paired-data integrity failure for {condition}")
        row = {"parameters": CONDITIONS[condition], "inventory": condition_inventory, "models": {}}
        if not args.prepare_only:
            evaluation_data_yaml = data_yaml
            if args.max_images is not None:
                evaluation_data_yaml = make_limited_data_yaml(data_yaml, args.output_dir / "smoke_manifests", condition, args.max_images)
            for label, weights in args.model:
                print(f"\n=== evaluating model={label} condition={condition} ===", flush=True)
                row["models"][label] = evaluate(label, weights, evaluation_data_yaml, args.output_dir, args.device, condition, args.max_images)
        report["conditions"][condition] = row
        report_path = args.output_dir / "augmentation_pair_report.json"
        temporary = report_path.with_suffix(".json.tmp")
        temporary.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
        temporary.replace(report_path)
    report_path = args.output_dir / "augmentation_pair_report.json"
    if not args.prepare_only and {label for label, _ in args.model} == {"matched_baseline", "brightness_motion"}:
        from summarize_photometric import write_summary

        write_summary(report, args.output_dir)
    print(json.dumps(report, indent=2))
    print(f"Report SHA256: {sha256_file(report_path)}")


if __name__ == "__main__":
    main()
