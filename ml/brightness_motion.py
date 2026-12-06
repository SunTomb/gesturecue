"""Photometric training treatment. All geometry and labels stay with the baseline."""
from hashlib import blake2b
from pathlib import Path

import cv2
import numpy as np
import torch


POLICY = {
    "brightness_probability": 0.50,
    "brightness_gain": [0.65, 1.35],
    "motion_probability": 0.25,
    "motion_lengths": [3, 5],
    "motion_directions": ["horizontal", "vertical", "diagonal", "anti-diagonal"],
    "stage": "training only, after geometric transforms, before normalization",
    "rng": "independent PCG64 keyed by training seed, epoch and image id",
}


def motion_kernels():
    kernels = []
    for length in POLICY["motion_lengths"]:
        horizontal = np.zeros((length, length), np.float32)
        horizontal[length // 2] = 1
        diagonal = np.eye(length, dtype=np.float32)
        kernels.extend(np.ascontiguousarray(line / length)
                       for line in (horizontal, horizontal.T, diagonal, np.fliplr(diagonal)))
    return kernels


KERNELS = motion_kernels()
LEVELS = np.arange(256, dtype=np.float32)


def augment_batch(batch, epoch, seed):
    """Modify only this collated uint8 batch. Never write to cached source images."""
    count_light = count_motion = 0
    for index, filename in enumerate(batch["im_file"]):
        identity = f"{seed}/{epoch}/{Path(filename).stem}".encode()
        rng = np.random.default_rng(int.from_bytes(blake2b(identity, digest_size=8).digest(), "little"))
        light = rng.random() < POLICY["brightness_probability"]
        motion = rng.random() < POLICY["motion_probability"]
        if not (light or motion):
            continue
        chw = batch["img"][index]
        image = np.ascontiguousarray(chw.permute(1, 2, 0).numpy())
        if light:
            gain = rng.uniform(*POLICY["brightness_gain"])
            table = np.clip(np.rint(LEVELS * gain), 0, 255).astype(np.uint8)
            image = cv2.LUT(image, table)
            count_light += 1
        if motion:
            kernel = KERNELS[rng.integers(len(KERNELS))]
            image = cv2.filter2D(image, -1, kernel, borderType=cv2.BORDER_REFLECT_101)
            count_motion += 1
        chw.copy_(torch.from_numpy(image).permute(2, 0, 1))
    return count_light, count_motion
