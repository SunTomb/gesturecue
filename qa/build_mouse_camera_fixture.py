"""Build a moving fake-camera clip from real validation photos for mouse-mode QA.

The images are the same fixed HaGRID validation photos used by the browser ONNX
check.  Rather than drawing a synthetic hand, each source photo is translated
inside the 480x360 camera image so that the detected hand's centre follows the
pointer and scroll paths passed on the command line.
"""

import argparse
import json
import subprocess
from pathlib import Path

from PIL import Image


SIZE = (480, 360)
FPS = 12
SAMPLES = {
    "like": "ba00541c-1f53-4246-aa30-e919aafc4f33.jpg",
    "dislike": "18de393a-0c08-4fbc-8969-7d5aa3371da9.jpg",
    "one": "43e1be01-b475-4049-98a6-63dcace91a5c.jpg",
}
CLASS_ID = {"like": 0, "dislike": 1, "one": 2}


def detection_centres(predictions):
    rows = {row["image"]: row for row in json.loads(predictions.read_text("utf-8"))}
    centres = {}
    for gesture, name in SAMPLES.items():
        matches = [d for d in rows.get(name, {}).get("detections", [])
                   if d["classId"] == CLASS_ID[gesture]]
        if not matches:
            raise ValueError(f"{name} has no {gesture} detection in {predictions}")
        best = max(matches, key=lambda d: d["score"])
        x1, y1, x2, y2 = best["xyxy"]
        centres[gesture] = ((x1 + x2) / 2, (y1 + y2) / 2)
    return centres


def positioned_photo(images, gesture, centre, normalized):
    """Translate a full validation photo until the known hand centre is at x/y."""
    source = Image.open(images / SAMPLES[gesture]).convert("RGB")
    scale = min(SIZE[0] / source.width, SIZE[1] / source.height)
    resized = source.resize((round(source.width * scale), round(source.height * scale)))
    hand_x, hand_y = centre
    target_x, target_y = normalized[0] * SIZE[0], normalized[1] * SIZE[1]
    left = round(target_x - hand_x * scale)
    top = round(target_y - hand_y * scale)
    frame = Image.new("RGB", SIZE, (114, 114, 114))
    frame.paste(resized, (left, top))
    return frame.tobytes()


def write_clip(images, centres, pointer, output, hover=False):
    blank = Image.new("RGB", SIZE, (114, 114, 114)).tobytes()
    # Position is in *unmirrored camera* coordinates.  Pointer x must therefore
    # be reflected because the UI maps a mirrored hand box to the viewport.
    pointer_camera = (1 - pointer[0], pointer[1])
    centre = (0.50, 0.50)
    down = (0.50, 0.71)
    up = (0.50, 0.29)
    frames = {"blank": blank}
    for gesture, points in {
        "one": [pointer_camera],
        "like": [pointer_camera],
        "dislike": [centre, down, up],
    }.items():
        for point in points:
            frames[(gesture, point)] = positioned_photo(images, gesture, centres[gesture], point)
    # The long first blank lets camera/model initialization settle.  Like follows
    # a recent one target and is deliberately held beyond 400ms.  Each dislike
    # first establishes its anchor then travels down/up before returning centre.
    timeline = [
        ("blank", None, 5.0),
        ("one", pointer_camera, 1.1),
        ("one" if hover else "like", pointer_camera, 1.0),
        ("blank", None, 0.9),
        ("dislike", centre, 0.8),
        ("dislike", down, 1.1),
        ("dislike", centre, 0.55),
        ("blank", None, 0.8),
        ("dislike", centre, 0.8),
        ("dislike", up, 1.1),
        ("dislike", centre, 0.55),
        ("blank", None, 1.0),
    ]
    command = [
        "ffmpeg", "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24",
        "-s", f"{SIZE[0]}x{SIZE[1]}", "-framerate", str(FPS), "-i", "pipe:0",
        "-pix_fmt", "yuv420p", "-f", "yuv4mpegpipe", str(output),
    ]
    with subprocess.Popen(command, stdin=subprocess.PIPE) as process:
        previous_gesture, previous_point = "blank", None
        for gesture, point, seconds in timeline:
            count = round(seconds * FPS)
            # A translated hand must move frame-to-frame, not teleport.  This
            # keeps the app's IoU tracker on the same command hand while the
            # dislike segment deliberately crosses the wheel threshold.
            interpolate = gesture == previous_gesture and gesture != "blank" and point != previous_point
            for index in range(count):
                if gesture == "blank":
                    image = blank
                elif interpolate:
                    ratio = (index + 1) / count
                    current = tuple(a + (b - a) * ratio for a, b in zip(previous_point, point))
                    image = positioned_photo(images, gesture, centres[gesture], current)
                else:
                    image = frames[(gesture, point)]
                process.stdin.write(image)
            previous_gesture, previous_point = gesture, point
        process.stdin.close()
        if process.wait() != 0:
            raise RuntimeError("ffmpeg failed to build the mouse camera fixture")
    return timeline


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("predictions", type=Path, help="browser ONNX prediction manifest")
    parser.add_argument("images", type=Path, help="validation image directory")
    parser.add_argument("output", type=Path)
    parser.add_argument("--hover", action="store_true", help="Use only the pointing finger for the click segment")
    parser.add_argument("--pointer", nargs=2, type=float, required=True, metavar=("X", "Y"),
                        help="mirrored hand centre normalized to camera; the page maps it to its viewport")
    args = parser.parse_args()
    if not all(0.16 <= value <= 0.84 for value in args.pointer):
        parser.error("pointer must be inside the mouse controller's normalized viewport range")
    args.output.parent.mkdir(parents=True, exist_ok=True)
    centres = detection_centres(args.predictions)
    timeline = write_clip(args.images, centres, tuple(args.pointer), args.output, args.hover)
    print(json.dumps({
        "source_images": SAMPLES,
        "hand_centres_from_onnx_manifest": centres,
        "pointer_hand_normalized": args.pointer,
        "timeline_seconds": [[gesture, list(point) if point else None, seconds]
                             for gesture, point, seconds in timeline],
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
