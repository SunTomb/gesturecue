"""Combine a paired clean validation and both training curves into a portable record."""
import argparse
import csv
import hashlib
import json
from pathlib import Path


def training_curve(path):
    with path.open(encoding="utf-8-sig", newline="") as stream:
        rows = [{key.strip(): value.strip() for key, value in row.items()}
                for row in csv.DictReader(stream)]
    best = max(rows, key=lambda row: float(row["metrics/mAP50-95(B)"]))
    return {"epochs_completed": int(rows[-1]["epoch"]), "selection_epoch": int(best["epoch"]),
            "training_csv_sha256": hashlib.sha256(path.read_bytes()).hexdigest()}


def summarize(paired, n_curve, s_curve):
    clean = paired["conditions"]["clean"]
    inventory = clean["inventory"]
    assert inventory["derived_image_tree_sha256"] == paired["source_inventory"]["image_tree_sha256"]
    assert inventory["label_tree_sha256"] == paired["source_inventory"]["label_tree_sha256"]
    count = inventory["image_count"]
    settings = {"imgsz": 416, "batch": 16, "split": "val", "half": False, "workers": 0,
                "rect": False, "dataset_rect": False, "dataset_length": count}
    models = {}
    for name, params, curve in (("YOLOv8n", 2690988, n_curve), ("YOLOv8s", 9840508, s_curve)):
        run = clean["models"][name]
        if any(run["actual_validator_configuration"].get(k) != v for k, v in settings.items()):
            raise ValueError(f"Unexpected validation settings for {name}")
        models[name] = {"parameters": params, **training_curve(curve),
                        "weights_sha256": run["weights_sha256"], "overall": run["overall"],
                        "per_class": run["per_class"]}
    return {"description": "Independent evaluation of both selected checkpoints on the original validation images.",
            "split": "val", "images": count, "instances": sum(inventory["instance_count_by_class_id"].values()),
            "imgsz": 416, "batch": 16, "protocol": settings, "sealed_test_used": False,
            "validation_manifest_sha256": inventory["validation_manifest_sha256"],
            "software": {k: paired["software"][k] for k in ("torch", "ultralytics", "opencv")},
            "models": models}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("paired", type=Path, help="eval_augmentation_pair.py report, --conditions clean")
    parser.add_argument("n_curve", type=Path)
    parser.add_argument("s_curve", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    record = summarize(json.loads(args.paired.read_bytes()), args.n_curve, args.s_curve)
    args.output.write_text(json.dumps(record, indent=2) + "\n", encoding="utf-8")
