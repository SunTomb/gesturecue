"""Compute COCO-style AP for browser predictions on the fixed validation subset."""
from __future__ import annotations

import argparse
import json
from pathlib import Path


PROJECT = Path(__file__).resolve().parents[2]
LABELS = ("like", "dislike", "one", "other")
THRESHOLDS = tuple(round(0.5 + index * 0.05, 2) for index in range(10))


def iou(left: list[float], right: list[float]) -> float:
    x1, y1 = max(left[0], right[0]), max(left[1], right[1])
    x2, y2 = min(left[2], right[2]), min(left[3], right[3])
    overlap = max(0.0, x2 - x1) * max(0.0, y2 - y1)
    union = ((left[2] - left[0]) * (left[3] - left[1]) +
             (right[2] - right[0]) * (right[3] - right[1]) - overlap)
    return overlap / union if union else 0.0


def ap_101(recall: list[float], precision: list[float]) -> float:
    envelope = precision[:]
    for index in range(len(envelope) - 2, -1, -1):
        envelope[index] = max(envelope[index], envelope[index + 1])
    return sum(max((envelope[index] for index, value in enumerate(recall) if value >= target), default=0.0)
               for target in (point / 100 for point in range(101))) / 101


def public_path(path: Path) -> str:
    try:
        return path.resolve().relative_to(PROJECT).as_posix()
    except ValueError:
        return path.name


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--predictions", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--labels", type=Path, default=PROJECT / "data" / "hagrid" / "labels" / "val")
    args = parser.parse_args()
    report = json.loads(args.predictions.read_text(encoding="utf-8"))
    truth: dict[str, list[tuple[int, list[float]]]] = {}
    for row in report["rows"]:
        boxes = []
        for line in (args.labels / f"{Path(row['image']).stem}.txt").read_text(encoding="utf-8").splitlines():
            class_id, cx, cy, width, height = map(float, line.split())
            boxes.append((int(class_id), [(cx - width / 2) * row["width"], (cy - height / 2) * row["height"],
                                         (cx + width / 2) * row["width"], (cy + height / 2) * row["height"]]))
        truth[row["image"]] = boxes
    counts = {name: sum(label == index for boxes in truth.values() for label, _ in boxes)
              for index, name in enumerate(LABELS)}
    result: dict[str, object] = {"metric": "COCO-style 101-point AP on fixed val_fixed_30 subset",
        "sampleCount": len(report["rows"]), "groundTruthInstances": counts,
        "source": public_path(args.predictions), "perClass": []}
    maps, ap50s = [], []
    for class_id, name in enumerate(LABELS):
        predictions = sorted(((row["image"], detection["score"], detection["xyxy"])
            for row in report["rows"] for detection in row["detections"] if detection["classId"] == class_id),
            key=lambda item: item[1], reverse=True)
        aps = []
        for threshold in THRESHOLDS:
            matched, tp, fp = {image: set() for image in truth}, [], []
            for image, _, box in predictions:
                best, index = max(((iou(box, target), index) for index, (label, target) in enumerate(truth[image])
                    if label == class_id and index not in matched[image]), default=(0.0, -1))
                if best >= threshold: matched[image].add(index); tp.append(1); fp.append(0)
                else: tp.append(0); fp.append(1)
            hits = misses = 0; recall = []; precision = []
            for hit, miss in zip(tp, fp, strict=True):
                hits += hit; misses += miss; recall.append(hits / counts[name] if counts[name] else 0.0)
                precision.append(hits / (hits + misses))
            aps.append(ap_101(recall, precision))
        ap50s.append(aps[0]); maps.append(sum(aps) / len(aps))
        result["perClass"].append({"classId": class_id, "className": name, "instances": counts[name],
                                   "AP50": aps[0], "AP50-95": maps[-1]})
    result["mAP50"] = sum(ap50s) / len(ap50s); result["mAP50-95"] = sum(maps) / len(maps)
    result["predictionCount"] = sum(len(row["detections"]) for row in report["rows"])
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(result, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
