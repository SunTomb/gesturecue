"""Publish measured validation curves from an Ultralytics results.csv to the local site."""

import argparse
import csv
import json
import math
from pathlib import Path


def read_epochs(csv_path):
    epochs = []
    with csv_path.open(encoding="utf-8-sig", newline="") as stream:
        for row in csv.DictReader(stream):
            values = {k.strip(): v.strip() for k, v in row.items()}
            item = {
                "epoch": int(values["epoch"]),
                "map50": float(values["metrics/mAP50(B)"]),
                "map5095": float(values["metrics/mAP50-95(B)"]),
            }
            if not all(math.isfinite(x) and 0 <= x <= 1 for x in (item["map50"], item["map5095"])):
                raise ValueError(f"Invalid validation metrics at epoch {item['epoch']}")
            if epochs and item["epoch"] <= epochs[-1]["epoch"]:
                raise ValueError("Epochs are not strictly increasing")
            epochs.append(item)
    if not epochs:
        raise ValueError(f"Empty training history: {csv_path}")
    return epochs


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    with_data = {"split": "val", "epochs": read_epochs(args.csv)}
    args.output.parent.mkdir(parents=True, exist_ok=True)
    temporary = args.output.with_suffix(".json.tmp")
    temporary.write_text(json.dumps(with_data, indent=2) + "\n", encoding="utf-8")
    temporary.replace(args.output)
