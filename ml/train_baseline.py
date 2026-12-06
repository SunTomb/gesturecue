"""Train the reproducible YOLOv8n HaGRID baseline on one GPU.

All caller-provided locations are deliberately absolute on the NAS so that a
detached tmux session does not depend on a login shell or a home-directory
Ultralytics configuration.
"""
from __future__ import annotations

import argparse
import csv
import json
import os
import platform
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

import yaml


PROJECT_ROOT = Path(os.environ.get("GESTURE_PROJECT_ROOT", Path(__file__).resolve().parents[1]))
# Must be set before importing ultralytics: it otherwise writes ~/.config.
os.environ.setdefault("YOLO_CONFIG_DIR", str(PROJECT_ROOT / "cache" / "ultralytics"))
os.environ.setdefault("MPLCONFIGDIR", str(PROJECT_ROOT / "cache" / "matplotlib"))

from ultralytics import YOLO  # noqa: E402
from ultralytics.models.yolo.detect.train import DetectionTrainer  # noqa: E402


class Map5095Trainer(DetectionTrainer):
    """Use only validation mAP50-95 for both best.pt and early stopping.

    Ultralytics 8.3.0 normally mixes mAP50 and mAP50-95 in ``fitness``.  This
    project explicitly selects by mAP50-95, so the override also ensures that
    its patience counter and serialized ``best.pt`` have the same criterion.
    """

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        # Ray Tune reporting is unrelated to these standalone training runs.
        # Ultralytics 8.3 references a private Ray API absent in newer Ray.
        self.callbacks["on_fit_epoch_end"] = [
            fn for fn in self.callbacks["on_fit_epoch_end"]
            if fn.__module__ != "ultralytics.utils.callbacks.raytune"
        ]
        # Ultralytics resume restores checkpoint arguments and intentionally
        # ignores cache overrides.  This opt-in keeps optimizer/model/epoch
        # state intact while allowing a NAS I/O recovery to use RAM cache.
        if os.environ.get("GESTURE_CACHE_RAM") == "1":
            self.args.cache = "ram"
        if os.environ.get("GESTURE_WORKERS"):
            self.args.workers = int(os.environ["GESTURE_WORKERS"])

    def validate(self):
        metrics = self.validator(self)
        selection_metric = float(metrics["metrics/mAP50-95(B)"])
        metrics.pop("fitness", None)
        if self.best_fitness is None or self.best_fitness < selection_metric:
            self.best_fitness = selection_metric
        return metrics, selection_metric


class BrightnessMotionTrainer(Map5095Trainer):
    def preprocess_batch(self, batch):
        from brightness_motion import augment_batch

        light, motion = augment_batch(batch, self.epoch, self.args.seed)
        if getattr(self, "_policy_epoch", None) != self.epoch:
            self._policy_epoch = self.epoch
            print(f"Photometric epoch {self.epoch + 1}: first batch "
                  f"{len(batch['im_file'])} images, brightness={light}, motion={motion}", flush=True)
        return super().preprocess_batch(batch)


def shell_text(command: list[str]) -> str:
    try:
        return subprocess.check_output(command, text=True, stderr=subprocess.STDOUT).strip()
    except (OSError, subprocess.CalledProcessError) as exc:
        return f"unavailable: {exc}"


def validate_data_yaml(path: Path) -> dict[str, object]:
    """Reject a run if the dataset class order diverges from the web contract."""
    config = yaml.safe_load(path.read_text(encoding="utf-8"))
    names = config.get("names") if isinstance(config, dict) else None
    if isinstance(names, list):
        class_map = {index: str(name) for index, name in enumerate(names)}
    elif isinstance(names, dict):
        class_map = {int(index): str(name) for index, name in names.items()}
    else:
        raise ValueError("data.yaml must contain a list or mapping named 'names'")
    expected = {0: "like", 1: "dislike", 2: "one", 3: "other"}
    if class_map != expected:
        raise ValueError(f"Unexpected class contract: {class_map}; expected {expected}")
    return config


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--data", type=Path, required=True)
    parser.add_argument("--weights", type=Path, default=PROJECT_ROOT / "weights" / "yolov8n.pt")
    parser.add_argument("--project", type=Path, default=PROJECT_ROOT / "runs")
    parser.add_argument("--name", default="baseline_yolov8n_416_adamw_seed42")
    parser.add_argument("--device", default="0", help="Index within CUDA_VISIBLE_DEVICES")
    parser.add_argument("--epochs", type=int, default=60)
    parser.add_argument("--batch", type=int, default=16)
    parser.add_argument("--photometric", choices=["baseline", "brightness-motion"], default="baseline")
    parser.add_argument("--resume", type=Path, help="Resume exact optimizer/EMA state from a last.pt checkpoint")
    args = parser.parse_args()

    if not args.data.is_file():
        raise FileNotFoundError(args.data)
    if not args.weights.is_file():
        raise FileNotFoundError(args.weights)
    if args.resume is not None and not args.resume.is_file():
        raise FileNotFoundError(args.resume)
    data_config = validate_data_yaml(args.data)
    args.project.mkdir(parents=True, exist_ok=True)
    (PROJECT_ROOT / "cache" / "ultralytics").mkdir(parents=True, exist_ok=True)
    (PROJECT_ROOT / "cache" / "matplotlib").mkdir(parents=True, exist_ok=True)

    run_dir = args.project / args.name
    if args.photometric != "baseline" and args.name == "baseline_yolov8n_416_adamw_seed42":
        parser.error("Use a separate --name for the photometric run")
    manifest = {
        "started_at_utc": datetime.now(timezone.utc).isoformat(),
        "python": sys.version,
        "platform": platform.platform(),
        "data_yaml": str(args.data.resolve()),
        "data_yaml_sha256": shell_text(["sha256sum", str(args.data)]),
        "data_paths": {key: data_config.get(key) for key in ("path", "train", "val", "test")},
        "class_map": {"0": "like", "1": "dislike", "2": "one", "3": "other"},
        "weights": str(args.weights.resolve()),
        "resume_from": str(args.resume.resolve()) if args.resume else None,
        "weights_sha256": shell_text(["sha256sum", str(args.weights)]),
        "nvidia_smi_before": shell_text(["nvidia-smi"]),
        "training": {
            "architecture": "YOLOv8n COCO-pretrained",
            "imgsz": 416,
            "batch": args.batch,
            "epochs_max": args.epochs,
            "optimizer": "AdamW",
            "lr0": 0.001,
            "weight_decay": 0.0005,
            "warmup_epochs": 3.0,
            "cos_lr": True,
            "patience": 12,
            "selection_metric": "validation metrics/mAP50-95(B) only",
            "seed": 42,
            "rect": False,
            "amp": True,
            "hsv_h": 0.0,
            "hsv_s": 0.0,
            "hsv_v": 0.0,
            "mosaic": 0.0,
            "mixup": 0.0,
            "copy_paste": 0.0,
            "close_mosaic": 0,
            "device": args.device,
        },
    }
    run_dir.mkdir(parents=True, exist_ok=True)
    manifest["photometric"] = args.photometric
    trainer = Map5095Trainer
    if args.photometric == "brightness-motion":
        from brightness_motion import POLICY
        manifest["photometric_policy"] = POLICY
        trainer = BrightnessMotionTrainer
    manifest["loader"] = {"workers": int(os.environ.get("GESTURE_WORKERS", "8")),
                          "cache": "ram" if os.environ.get("GESTURE_CACHE_RAM") == "1" else False}
    manifest_path = run_dir / ("resume_manifest.json" if args.resume else "training_manifest.json")
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")

    model = YOLO(str(args.resume or args.weights))
    model.train(
        trainer=trainer,
        data=str(args.data),
        imgsz=416,
        epochs=args.epochs,
        batch=args.batch,
        optimizer="AdamW",
        lr0=0.001,
        weight_decay=0.0005,
        warmup_epochs=3.0,
        cos_lr=True,
        patience=12,
        seed=42,
        deterministic=True,
        rect=False,
        amp=True,
        cache=False,
        workers=8,
        hsv_h=0.0,
        hsv_s=0.0,
        hsv_v=0.0,
        mosaic=0.0,
        mixup=0.0,
        copy_paste=0.0,
        close_mosaic=0,
        fliplr=0.5,
        flipud=0.0,
        degrees=0.0,
        translate=0.1,
        scale=0.25,
        project=str(args.project),
        name=args.name,
        exist_ok=True,
        device=args.device,
        save=True,
        save_period=5,
        plots=True,
        verbose=True,
        pretrained=True,
        resume=str(args.resume) if args.resume else False,
    )
    results_csv = run_dir / "results.csv"
    if results_csv.is_file():
        with results_csv.open(newline="") as handle:
            rows = [
                {str(key).strip(): value.strip() for key, value in row.items() if key is not None}
                for row in csv.DictReader(handle)
            ]
        if rows:
            best_row = max(rows, key=lambda row: float(row["metrics/mAP50-95(B)"]))
            manifest["best_checkpoint_selection"] = {
                "checkpoint": str(run_dir / "weights" / "best.pt"),
                "criterion": "validation metrics/mAP50-95(B) only",
                "epoch": int(float(best_row["epoch"])),
                "value": float(best_row["metrics/mAP50-95(B)"]),
            }
    manifest["finished_at_utc"] = datetime.now(timezone.utc).isoformat()
    manifest["nvidia_smi_after"] = shell_text(["nvidia-smi"])
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")


if __name__ == "__main__":
    main()
