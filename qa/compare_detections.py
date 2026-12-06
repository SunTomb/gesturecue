"""Compare independent PyTorch and browser detections in original-image coordinates."""

import argparse
import json
from pathlib import Path
from statistics import median


def box_iou(a, b):
    width = max(0, min(a[2], b[2]) - max(a[0], b[0]))
    height = max(0, min(a[3], b[3]) - max(a[1], b[1]))
    intersection = width * height
    area_a = max(0, a[2] - a[0]) * max(0, a[3] - a[1])
    area_b = max(0, b[2] - b[0]) * max(0, b[3] - b[1])
    union = area_a + area_b - intersection
    return intersection / union if union else 0


def index_rows(path):
    rows = json.loads(path.read_text(encoding="utf-8"))
    indexed = {Path(row["image"]).name: row["detections"] for row in rows}
    if len(rows) != len(indexed):
        raise ValueError(f"Duplicate images in {path}")
    return indexed


def compare(reference, browser, confidence):
    if not reference or reference.keys() != browser.keys():
        raise ValueError("Both runs must contain exactly the same nonempty image set.")
    matches, missing, extra = [], [], []
    per_image = {}
    for image, original in reference.items():
        ref = [d for d in original if d["score"] >= confidence]
        actual = [d for d in browser[image] if d["score"] >= confidence]
        candidates = [
            (box_iou(a["xyxy"], b["xyxy"]), i, j)
            for i, a in enumerate(ref) for j, b in enumerate(actual)
            if a["classId"] == b["classId"]
        ]
        used_ref, used_actual = set(), set()
        for iou, i, j in sorted(candidates, reverse=True):
            if iou < 0.5 or i in used_ref or j in used_actual:
                continue
            used_ref.add(i)
            used_actual.add(j)
            matches.append((iou, abs(ref[i]["score"] - actual[j]["score"])))
        per_image[image] = [len(ref), len(actual), len(used_ref)]
        missing.extend([image, d] for i, d in enumerate(ref) if i not in used_ref)
        extra.extend([image, d] for j, d in enumerate(actual) if j not in used_actual)
    return {
        "confidence": confidence, "images": len(reference), "matched_boxes": len(matches),
        "missing_boxes": missing, "extra_boxes": extra,
        "median_iou": median(i for i, _ in matches) if matches else None,
        "min_iou": min((i for i, _ in matches), default=None),
        "max_score_delta": max((d for _, d in matches), default=None),
        "per_image_reference_browser_matched": per_image,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("reference", type=Path)
    parser.add_argument("browser", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    reference, browser = index_rows(args.reference), index_rows(args.browser)
    if len(reference) != 30:
        parser.exit(1, "Expected the 30 fixed validation images.\n")
    report = {
        "all": compare(reference, browser, 0.25),
        "high_confidence": compare(reference, browser, 0.6),
    }
    args.output.write_text(json.dumps(report, indent=2), encoding="utf-8")
    for subset, stats in report.items():
        print(subset, stats["matched_boxes"], "matched,", len(stats["missing_boxes"]),
              "missing,", len(stats["extra_boxes"]), "extra; median IoU", stats["median_iou"])
    high = report["high_confidence"]
    matched = high["matched_boxes"]
    unmatched = len(high["missing_boxes"]) + len(high["extra_boxes"])
    agreement = 2 * matched / (2 * matched + unmatched) if matched else 0
    if agreement < 0.95 or high["median_iou"] < 0.9:
        raise SystemExit("Coordinate or inference divergence. Inspect the unmatched boxes in the report.")
