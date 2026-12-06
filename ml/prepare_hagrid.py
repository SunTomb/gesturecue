#!/usr/bin/env python3
"""Build a reproducible, user-disjoint YOLO dataset from HaGRID sample-30k.

The input is cj-mills/hagrid-sample-30k-384p.zip.  Its parquet annotation
uses normalized [left, top, width, height] boxes.  Output labels are fixed:
like=0, dislike=1, one=2, other=3.  All non-command annotated hands become
``other``; a deterministic cap avoids letting the sixteen distractor gestures
overwhelm the three command gestures.
"""
from __future__ import annotations

import argparse
import ast
import hashlib
import json
import math
import os
import random
import shutil
import sys
import zipfile
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

import pandas as pd
from PIL import Image, ImageDraw

SEED = 42
COMMAND = {"like": 0, "dislike": 1, "one": 2}
NAMES = {0: "like", 1: "dislike", 2: "one", 3: "other"}
SPLITS = ("train", "val", "test")


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def stable_fraction(value: str) -> float:
    return int(hashlib.sha256(f"{SEED}:{value}".encode()).hexdigest()[:16], 16) / 2**64


def parse_cell(value: Any) -> list:
    """Accept parquet's native list values and stringified legacy variants."""
    if value is None or (isinstance(value, float) and pd.isna(value)):
        return []
    if isinstance(value, (list, tuple)):
        return list(value)
    # pyarrow/pandas versions may materialize nested parquet columns as NumPy
    # arrays instead of Python lists.
    if hasattr(value, "tolist"):
        converted = value.tolist()
        return converted if isinstance(converted, list) else [converted]
    try:
        return list(json.loads(value))
    except Exception:
        try:
            return list(ast.literal_eval(value))
        except Exception:
            return []


def safe_extract(archive: Path, destination: Path) -> None:
    destination.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(archive) as zf:
        root = destination.resolve()
        for info in zf.infolist():
            target = (destination / info.filename).resolve()
            if os.path.commonpath((str(root), str(target))) != str(root):
                raise RuntimeError(f"unsafe archive member: {info.filename}")
        zf.extractall(destination)


def load_annotations(extracted: Path) -> pd.DataFrame:
    matches = list(extracted.rglob("annotations_df.parquet"))
    if len(matches) != 1:
        raise RuntimeError(f"expected exactly one annotations_df.parquet under {extracted}, got {matches}")
    frame = pd.read_parquet(matches[0])
    if not {"bboxes", "labels", "user_id"}.issubset(frame.columns):
        raise RuntimeError(f"unexpected annotation schema: {frame.columns.tolist()}")
    frame = frame.reset_index().rename(columns={frame.index.name or "index": "source_id"})
    if "source_id" not in frame:
        frame = frame.rename(columns={frame.columns[0]: "source_id"})
    frame["source_id"] = frame["source_id"].astype(str)
    return frame


def image_index(extracted: Path) -> dict[str, Path]:
    indexed: dict[str, Path] = {}
    for path in extracted.rglob("*"):
        if path.suffix.lower() in {".jpg", ".jpeg", ".png"}:
            # HaGRID UUID basenames are globally unique.  Refuse ambiguity rather
            # than silently selecting a class-folder copy.
            if path.stem in indexed:
                raise RuntimeError(f"duplicate image stem in archive: {path.stem}")
            indexed[path.stem] = path
    return indexed


def audit_annotation_json(extracted: Path, frame: pd.DataFrame, paths: dict[str, Path]) -> dict:
    """Record the bundled JSON annotation evidence without assuming its schema.

    Releases of the sample have used both a dataframe parquet and an
    ``ann_train_val.json`` companion.  The parquet remains the authoritative
    source for conversion, while this check proves that JSON ids agree with the
    physical image set when the companion is present.
    """
    result: dict[str, Any] = {"files": []}
    parquet_ids = set(frame["source_id"].astype(str))
    for path in sorted(extracted.rglob("*.json")):
        relative = path.relative_to(extracted)
        # HaGRID stores the actual files as ann_train_val/call.json,
        # ann_train_val/like.json, ...; the annotation marker is therefore
        # often in the parent directory rather than the filename itself.
        if not any("ann" in component.lower() for component in relative.parts):
            continue
        entry: dict[str, Any] = {"path": str(relative), "bytes": path.stat().st_size}
        try:
            payload = json.loads(path.read_text(encoding="utf-8"))
            # Normal HaGRID JSON is keyed by image UUID.  Some exporters group
            # those UUIDs under gesture keys; inspect both shapes.
            ids: set[str] = set()
            if isinstance(payload, dict):
                ids.update(str(k) for k in payload if str(k) in parquet_ids)
                for value in payload.values():
                    if isinstance(value, dict):
                        ids.update(str(k) for k in value if str(k) in parquet_ids)
            entry.update({"parsed": True, "matching_parquet_ids": len(ids),
                          "matching_physical_images": sum(i in paths for i in ids)})
        except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
            entry.update({"parsed": False, "error": type(exc).__name__})
        result["files"].append(entry)
    return result


def row_labels(row: pd.Series) -> tuple[list[tuple[int, tuple[float, float, float, float], str]], Counter]:
    labels, boxes = parse_cell(row.labels), parse_cell(row.bboxes)
    result, audit = [], Counter()
    if len(labels) != len(boxes):
        audit["label_box_count_mismatch_rows"] += 1
    for original, box in zip(labels, boxes):
        if hasattr(box, "tolist"):
            box = box.tolist()
        if not isinstance(box, (list, tuple)) or len(box) != 4:
            audit["malformed_boxes"] += 1
            continue
        try:
            x, y, w, h = map(float, box)
        except (TypeError, ValueError):
            audit["non_numeric_boxes"] += 1
            continue
        if not all(math.isfinite(v) for v in (x, y, w, h)):
            audit["non_finite_boxes"] += 1
            continue
        # The source uses normalized top-left boxes.  Clip conservatively and
        # reject degenerate boxes before converting to YOLO centre coordinates.
        x1, y1 = max(0.0, x), max(0.0, y)
        x2, y2 = min(1.0, x + w), min(1.0, y + h)
        if x2 <= x1 or y2 <= y1:
            audit["degenerate_or_out_of_bounds_boxes"] += 1
            continue
        original = str(original)
        cls = COMMAND.get(original, 3)
        result.append((cls, ((x1 + x2) / 2, (y1 + y2) / 2, x2 - x1, y2 - y1), original))
    return result, audit


def choose_records(frame: pd.DataFrame, paths: dict[str, Path], other_cap: int) -> tuple[list[dict], Counter]:
    candidates = []
    missing_images = 0
    row_audit: Counter = Counter()
    for _, row in frame.iterrows():
        source_id = str(row.source_id).strip()
        user_id = str(row.user_id).strip()
        if not source_id or source_id.lower() == "nan":
            missing_images += 1
            continue
        if not user_id or user_id.lower() == "nan":
            stats_user_missing = True
        else:
            stats_user_missing = False
        image = paths.get(source_id)
        if image is None:
            missing_images += 1
            continue
        labels, audit = row_labels(row)
        row_audit.update(audit)
        if stats_user_missing:
            row_audit["missing_user_id_rows"] += 1
            continue
        if not labels:
            row_audit["rows_without_valid_boxes"] += 1
            continue
        commands = {cls for cls, _, _ in labels if cls != 3}
        candidates.append({"id": source_id, "user_id": user_id, "image": image, "labels": labels,
                           "has_command": bool(commands), "commands": commands})
    command_records = [r for r in candidates if r["has_command"]]
    distractors = sorted((r for r in candidates if not r["has_command"]), key=lambda r: hashlib.sha256((str(SEED) + r["id"]).encode()).hexdigest())
    selected = command_records + distractors[:other_cap]
    stats = Counter({"annotation_rows": len(frame), "images_missing_for_annotation": missing_images,
                     "command_images": len(command_records), "pure_distractor_candidates": len(distractors),
                     "pure_distractor_selected": min(other_cap, len(distractors))})
    stats.update(row_audit)
    return selected, stats


def remove_hash_duplicates(records: list[dict]) -> tuple[list[dict], int]:
    unique, hashes = [], set()
    for record in sorted(records, key=lambda r: r["id"]):
        digest = sha256_file(record["image"])
        if digest in hashes:
            continue
        hashes.add(digest)
        record["sha256"] = digest
        unique.append(record)
    return unique, len(records) - len(unique)


def assign_splits(records: list[dict]) -> None:
    """Assign whole users with fixed hash thresholds (about 70/15/15)."""
    for record in records:
        f = stable_fraction(record["user_id"])
        record["split"] = "train" if f < .70 else "val" if f < .85 else "test"


def write_record(record: dict, output: Path) -> None:
    split, source = record["split"], record["image"]
    image_dest = output / "images" / split / f"{record['id']}{source.suffix.lower()}"
    label_dest = output / "labels" / split / f"{record['id']}.txt"
    image_dest.parent.mkdir(parents=True, exist_ok=True)
    label_dest.parent.mkdir(parents=True, exist_ok=True)
    if not image_dest.exists():
        try:
            os.link(source, image_dest)
        except OSError:
            shutil.copy2(source, image_dest)
    with label_dest.open("w", encoding="utf-8", newline="\n") as f:
        for cls, (cx, cy, w, h), _ in record["labels"]:
            f.write(f"{cls} {cx:.7f} {cy:.7f} {w:.7f} {h:.7f}\n")
    record["output_image"] = image_dest


def validate_and_report(records: list[dict], output: Path, source: dict, prep_stats: Counter) -> dict:
    by_split, boxes, original_other = defaultdict(list), Counter(), Counter()
    users, hashes = defaultdict(set), defaultdict(set)
    invalid = []
    for r in records:
        by_split[r["split"]].append(r)
        users[r["split"]].add(r["user_id"])
        hashes[r["split"]].add(r["sha256"])
        for cls, (cx, cy, w, h), original in r["labels"]:
            boxes[f"{r['split']}/{NAMES[cls]}"] += 1
            if cls == 3:
                original_other[original] += 1
            if not (0 < w <= 1 and 0 < h <= 1 and 0 <= cx <= 1 and 0 <= cy <= 1 and cx-w/2 >= -1e-7 and cy-h/2 >= -1e-7 and cx+w/2 <= 1+1e-7 and cy+h/2 <= 1+1e-7):
                invalid.append(r["id"])
    user_overlap = {f"{a}_{b}": len(users[a] & users[b]) for i, a in enumerate(SPLITS) for b in SPLITS[i+1:]}
    hash_overlap = {f"{a}_{b}": len(hashes[a] & hashes[b]) for i, a in enumerate(SPLITS) for b in SPLITS[i+1:]}
    # A fixed 30-image validation set: balance command labels first, then fill
    # remaining slots with a deterministic shuffled validation pool.
    val = by_split["val"]
    sample, chosen = [], set()
    for cls in range(4):
        pool = [r for r in val if any(x[0] == cls for x in r["labels"])]
        pool.sort(key=lambda r: hashlib.sha256(("sample42:" + r["id"]).encode()).hexdigest())
        # Exact 30: eight command examples each, six pure/other examples.
        # A record already selected for another class is skipped and backfilled
        # from the same class pool, preserving coverage under multi-hand images.
        quota = 8 if cls < 3 else 6
        added = 0
        for r in pool:
            if added >= quota:
                break
            if r["id"] not in chosen:
                sample.append(r); chosen.add(r["id"]); added += 1
    for r in sorted(val, key=lambda r: hashlib.sha256(("fill42:" + r["id"]).encode()).hexdigest()):
        if len(sample) >= 30: break
        if r["id"] not in chosen:
            sample.append(r); chosen.add(r["id"])
    sample_classes = {x[0] for r in sample for x in r["labels"]}
    if len(sample) != 30 or sample_classes != set(NAMES):
        raise RuntimeError(f"fixed validation list must contain exactly 30 images and all four labels; got {len(sample)} images, {sample_classes}")
    manifests = output / "manifests"; manifests.mkdir(parents=True, exist_ok=True)
    for split in SPLITS:
        with (manifests / f"{split}.tsv").open("w", encoding="utf-8", newline="\n") as f:
            f.write("id\tuser_id\tsha256\timage\tlabels\n")
            for r in sorted(by_split[split], key=lambda x: x["id"]):
                f.write(f"{r['id']}\t{r['user_id']}\t{r['sha256']}\t{r['output_image'].relative_to(output).as_posix()}\t" +
                        json.dumps([NAMES[x[0]] for x in r["labels"]]) + "\n")
    with (manifests / "val_fixed_30.txt").open("w", encoding="utf-8", newline="\n") as f:
        f.write("# relative to dataset root; generated with seed 42; includes all four labels\n")
        f.writelines(r["output_image"].relative_to(output).as_posix() + "\n" for r in sample)
    report = {
        "created_utc": datetime.now(timezone.utc).isoformat(), "seed": SEED, "labels": NAMES,
        "source": source, "selection": dict(prep_stats),
        "images_per_split": {s: len(by_split[s]) for s in SPLITS},
        "users_per_split": {s: len(users[s]) for s in SPLITS}, "boxes_per_split_and_class": dict(sorted(boxes.items())),
        "other_source_gesture_boxes": dict(sorted(original_other.items())),
        "user_id_intersections": user_overlap, "image_sha256_intersections": hash_overlap,
        "invalid_yolo_boxes": len(invalid), "fixed_validation_sample": {"path": "manifests/val_fixed_30.txt", "count": len(sample),
            "class_boxes": dict(Counter(NAMES[x[0]] for r in sample for x in r["labels"]))},
    }
    (output / "dataset_summary.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    lines = ["# HaGRID preparation quality report", "", f"Seed: `{SEED}`", "", "## Split sizes", "",
             "|split|images|users|", "|---|---:|---:|"]
    lines += [f"|{s}|{len(by_split[s])}|{len(users[s])}|" for s in SPLITS]
    lines += ["", "## Leakage checks", "", f"- user_id intersections: `{user_overlap}`", f"- image SHA-256 intersections: `{hash_overlap}`",
              f"- invalid YOLO boxes: `{len(invalid)}`", "", "## Fixed browser/Python validation list", "",
              "`manifests/val_fixed_30.txt` contains 30 validation images with all four labels."]
    (output / "quality_report.md").write_text("\n".join(lines) + "\n", encoding="utf-8")
    return report


def make_previews(records: list[dict], output: Path) -> None:
    preview = output / "previews"; preview.mkdir(exist_ok=True)
    for split in ("train", "val"):
        for cls in range(4):
            candidates = [r for r in records if r["split"] == split and any(x[0] == cls for x in r["labels"])]
            if not candidates: continue
            r = sorted(candidates, key=lambda x: x["id"])[0]
            with Image.open(r["output_image"]) as image:
                canvas = image.convert("RGB"); draw = ImageDraw.Draw(canvas)
                W, H = canvas.size
                for actual, (cx, cy, w, h), _ in r["labels"]:
                    color = (50, 220, 70) if actual == cls else (255, 180, 0)
                    draw.rectangle(((cx-w/2)*W, (cy-h/2)*H, (cx+w/2)*W, (cy+h/2)*H), outline=color, width=max(2, W//180))
                    draw.text(((cx-w/2)*W, max(0, (cy-h/2)*H-15)), NAMES[actual], fill=color)
                canvas.save(preview / f"{split}_{NAMES[cls]}.jpg", quality=95)


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--raw-zip", type=Path, required=True)
    p.add_argument("--output", type=Path, required=True)
    p.add_argument("--extract-dir", type=Path, default=None)
    p.add_argument("--other-image-cap", type=int, default=1700, help="pure distractor frames retained (default: ~one command class)")
    p.add_argument("--yaml-path", help="dataset root written to data.yaml; defaults to the local output directory")
    p.add_argument("--resume", action="store_true", help="complete manifests/reports in an existing deterministic output directory")
    p.add_argument("--refresh-json-audit", action="store_true", help="refresh only the JSON/parquet evidence in an existing summary")
    p.add_argument("--force-extract", action="store_true")
    args = p.parse_args()
    archive, output = args.raw_zip.resolve(), args.output.resolve()
    if not archive.is_file(): p.error(f"missing archive: {archive}")
    extract = (args.extract_dir or archive.parent / "hagrid-sample-30k-384p").resolve()
    if args.force_extract or not list(extract.rglob("annotations_df.parquet")):
        safe_extract(archive, extract)
    source = {"dataset": "cj-mills/hagrid-sample-30k-384p", "archive": str(archive), "archive_sha256": sha256_file(archive),
              "archive_bytes": archive.stat().st_size, "license": "CC-BY-SA-4.0"}
    frame, paths = load_annotations(extract), image_index(extract)
    source["json_annotation_audit"] = audit_annotation_json(extract, frame, paths)
    if args.refresh_json_audit:
        summary_path = output / "dataset_summary.json"
        if not summary_path.is_file():
            raise RuntimeError(f"cannot refresh missing summary: {summary_path}")
        summary = json.loads(summary_path.read_text(encoding="utf-8"))
        summary["source"] = source
        summary_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(json.dumps(source["json_annotation_audit"], ensure_ascii=False, indent=2))
        return 0
    records, stats = choose_records(frame, paths, args.other_image_cap)
    records, duplicates = remove_hash_duplicates(records); stats["image_hash_duplicates_removed"] = duplicates
    assign_splits(records)
    if output.exists() and any(output.iterdir()) and not args.resume:
        raise RuntimeError(f"refusing to overwrite non-empty output directory: {output}")
    output.mkdir(parents=True, exist_ok=True)
    for r in records: write_record(r, output)
    report = validate_and_report(records, output, source, stats)
    if any(report["user_id_intersections"].values()) or any(report["image_sha256_intersections"].values()) or report["invalid_yolo_boxes"]:
        raise RuntimeError("quality gate failed; see dataset_summary.json")
    make_previews(records, output)
    yaml_root = args.yaml_path or output.resolve().as_posix()
    (output / "data.yaml").write_text("path: " + json.dumps(yaml_root, ensure_ascii=False) + "\ntrain: images/train\nval: images/val\ntest: images/test\nnames:\n" + "\n".join(f"  {i}: {n}" for i, n in NAMES.items()) + "\n", encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
