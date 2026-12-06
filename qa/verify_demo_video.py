"""Mechanical ffprobe checks for a user-recorded course-demo MP4.

This validates container, H.264 video, common compatibility pixel format and
the 10--120 second duration requirement.  It cannot establish that the video
contains a real person or real webcam action; that remains a human review.
"""

from __future__ import annotations

import argparse
import json
import shutil
import subprocess
import sys
from pathlib import Path


def probe(path: Path) -> dict:
    executable = shutil.which("ffprobe")
    if not executable:
        raise RuntimeError("ffprobe was not found on PATH")
    command = [
        executable,
        "-v", "error",
        "-show_entries", "format=format_name,duration:stream=codec_type,codec_name,pix_fmt,width,height",
        "-of", "json",
        str(path),
    ]
    completed = subprocess.run(command, check=False, capture_output=True, text=True)
    if completed.returncode:
        raise RuntimeError(completed.stderr.strip() or "ffprobe failed")
    return json.loads(completed.stdout)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("video", type=Path, help="MP4 to inspect")
    args = parser.parse_args()
    path = args.video.resolve()
    if not path.is_file():
        print(f"FAIL: file not found: {path}", file=sys.stderr)
        return 2
    try:
        info = probe(path)
        duration = float(info["format"]["duration"])
    except (KeyError, TypeError, ValueError, RuntimeError) as error:
        print(f"FAIL: cannot probe {path.name}: {error}", file=sys.stderr)
        return 3
    videos = [stream for stream in info.get("streams", []) if stream.get("codec_type") == "video"]
    video = videos[0] if videos else {}
    formats = set((info["format"].get("format_name") or "").split(","))
    errors = []
    if "mov" not in formats and "mp4" not in formats:
        errors.append(f"container is {info['format'].get('format_name')}, not MP4")
    if video.get("codec_name") != "h264":
        errors.append(f"video codec is {video.get('codec_name')}, not h264")
    if video.get("pix_fmt") != "yuv420p":
        errors.append(f"pixel format is {video.get('pix_fmt')}, not yuv420p")
    if int(video.get("width") or 0) < 2 or int(video.get("height") or 0) < 2:
        errors.append("video stream has no usable dimensions")
    if not 10 <= duration <= 120:
        errors.append(f"duration {duration:.3f}s is outside 10--120s")
    print(f"file: {path.name}")
    print(f"duration: {duration:.3f}s")
    print(f"video: {video.get('codec_name')} {video.get('pix_fmt')} {video.get('width')}x{video.get('height')}")
    print(f"container: {info['format'].get('format_name')}")
    if errors:
        print("FAIL: " + "; ".join(errors), file=sys.stderr)
        return 4
    print("PASS: ffprobe mechanical MP4 checks passed.")
    print("NOTE: confirm the actual content is the unedited, user-operated webcam demo before submission.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
