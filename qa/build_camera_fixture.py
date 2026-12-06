"""Build a reproducible Chrome fake-camera clip from validation photos (not a user video)."""

import argparse
import json
import subprocess
from pathlib import Path

from PIL import Image, ImageOps


def choose_samples(rows, folder):
    label_folder = folder.parent.parent / "labels" / folder.name
    chosen = {}
    for cls in range(3):
        candidates = []
        for row in rows:
            name = Path(row["image"]).name
            label_file = label_folder / (Path(name).stem + ".txt")
            annotated = {int(line.split()[0]) for line in label_file.read_text().splitlines() if line.strip()}
            if cls not in annotated:
                continue
            detections = [d for d in row["detections"] if d["score"] >= 0.5]
            actions = {d["classId"] for d in detections if d["classId"] < 3}
            if actions == {cls}:
                strongest = max(d["score"] for d in detections if d["classId"] == cls)
                candidates.append((strongest, name))
        if not candidates:
            raise ValueError(f"No unambiguous validation photo for class {cls}")
        chosen[cls] = folder / max(candidates)[1]
    return chosen


def render_photo(path, size):
    frame = Image.new("RGB", size, (114, 114, 114))
    if path:
        with Image.open(path) as photo:
            content = ImageOps.contain(photo.convert("RGB"), size)
        frame.paste(content, ((size[0] - content.width) // 2, (size[1] - content.height) // 2))
    return frame.tobytes()


def write_fixture(chosen, output, fps=12):
    # Explicit release and sustained holds exercise the same camera/controller as the live UI.
    sequence = [(None, 4), (0, 3), (None, 2), (0, 3), (None, 2),
                (1, 3), (None, 2), (2, 3), (None, 2)]
    size = (480, 360)
    frames = {cls: render_photo(path, size) for cls, path in chosen.items()}
    frames[None] = render_photo(None, size)
    command = ["ffmpeg", "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24",
               "-s", f"{size[0]}x{size[1]}", "-framerate", str(fps), "-i", "pipe:0",
               "-pix_fmt", "yuv420p", "-f", "yuv4mpegpipe", str(output)]
    with subprocess.Popen(command, stdin=subprocess.PIPE) as proc:
        for cls, seconds in sequence:
            for _ in range(fps * seconds):
                proc.stdin.write(frames[cls])
        proc.stdin.close()
        if proc.wait() != 0:
            raise RuntimeError("ffmpeg failed to build the camera fixture")
    return sequence


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("predictions", type=Path)
    parser.add_argument("images", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--fixed-images", nargs=3, metavar=("LIKE", "DISLIKE", "ONE"),
                        help="Reuse three photos from the manifest, in gesture order.")
    args = parser.parse_args()
    rows = json.loads(args.predictions.read_text(encoding="utf-8"))
    if args.fixed_images:
        available = {Path(row["image"]).name for row in rows}
        if not all(name in available for name in args.fixed_images):
            parser.error("Each fixed image must be a filename from the prediction manifest.")
        chosen = {cls: args.images / name for cls, name in enumerate(args.fixed_images)}
    else:
        chosen = choose_samples(rows, args.images)
    sequence = write_fixture(chosen, args.output)
    print(json.dumps({"selected_images": {k: v.name for k, v in chosen.items()},
                      "sequence_class_seconds": sequence}, indent=2))
