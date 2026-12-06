"""Build a clearly labelled synthetic color-bars fixture for transcode QA.

It must never be used as the course demonstration video.
"""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path


ROOT = Path(__file__).resolve().parent
OUTPUT = ROOT / "fixtures" / "recording-transcode-colorbars.webm"


def main() -> None:
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise SystemExit("ffmpeg was not found on PATH")
    OUTPUT.parent.mkdir(exist_ok=True)
    command = [
        ffmpeg, "-y", "-hide_banner", "-loglevel", "warning",
        "-f", "lavfi", "-i", "smptebars=size=640x360:rate=25",
        "-t", "12", "-an", "-c:v", "libvpx-vp9", "-b:v", "500k", str(OUTPUT),
    ]
    subprocess.run(command, check=True)
    print(f"Created synthetic fixture only: {OUTPUT}")


if __name__ == "__main__":
    main()
