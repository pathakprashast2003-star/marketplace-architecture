"""Test images for the upload shrink tests (tests/test_image_shrink.py). Seeded, so every run makes the same files.

    python3 tests/fixtures/make_images.py      # writes tests/fixtures/img/*

The tests call make() themselves when a file is missing, so the (large) images need not be committed.
"""
import os

import numpy as np
from PIL import Image

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "img")
NAMES = ["big.jpg", "big.webp", "small.jpg", "alpha.png", "corrupt.jpg", "noise9mb.png", "big9mb.jpg",
         "exif6.jpg", "lowq.jpg"]


def _photo(w, h, seed, noise=40):
    """A gradient with some grain: compresses like a photo, not like a flat colour."""
    rng = np.random.default_rng(seed)
    x = np.linspace(0, 255, w, dtype=np.float32)
    y = np.linspace(0, 255, h, dtype=np.float32)[:, None]
    base = np.stack([np.broadcast_to(x, (h, w)), np.broadcast_to(y, (h, w)), (x + y) / 2], axis=-1)
    grain = rng.normal(0, noise, (h, w, 3)).astype(np.float32)
    return Image.fromarray(np.clip(base + grain, 0, 255).astype(np.uint8), "RGB")


def make():
    os.makedirs(OUT, exist_ok=True)
    p = lambda n: os.path.join(OUT, n)
    _photo(4000, 3000, 1, noise=10).save(p("big.jpg"), quality=90)
    _photo(3000, 2000, 2, noise=10).save(p("big.webp"), quality=90)
    _photo(800, 600, 3).save(p("small.jpg"), quality=90)
    # RGBA with a fully transparent left third
    rgba = _photo(2400, 1600, 4, noise=2).convert("RGBA")
    a = np.full((1600, 2400), 255, np.uint8)
    a[:, :800] = 0
    rgba.putalpha(Image.fromarray(a, "L"))
    rgba.save(p("alpha.png"))
    # a JPEG header and then zeros: no frame, so no browser can decode it (random bytes can hold real markers)
    rng = np.random.default_rng(5)
    with open(p("corrupt.jpg"), "wb") as f:
        f.write(b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00" + b"\x00" * 200_000)
    # over 8 MB and already under 2000px: nothing to shrink, so it is refused
    Image.fromarray(rng.integers(0, 256, (1800, 1800, 3), dtype=np.uint8), "RGB").save(p("noise9mb.png"))
    # over 8 MB but 6000px wide: shrinks to well under 8 MB
    _photo(6000, 4500, 6, noise=14).save(p("big9mb.jpg"), quality=90)
    # Stored 3000x2000 with EXIF Orientation 6 (rotate 90 deg clockwise to show): shown 2000x3000,
    # red top half, blue bottom half.
    shown = Image.new("RGB", (2000, 3000), (220, 30, 30))
    shown.paste((30, 30, 220), (0, 1500, 2000, 3000))
    stored = shown.rotate(90, expand=True)          # counter-clockwise; Orientation 6 turns it back
    exif = Image.Exif()
    exif[0x0112] = 6
    stored.save(p("exif6.jpg"), quality=90, exif=exif.tobytes())
    # 2400px but very low quality: a quality-0.85 copy at 2000px is bigger, so the original is kept
    _photo(2400, 1800, 7, noise=50).save(p("lowq.jpg"), quality=5)
    return OUT


def ensure():
    if not all(os.path.isfile(os.path.join(OUT, n)) for n in NAMES):
        make()
    return OUT


if __name__ == "__main__":
    make()
    for n in NAMES:
        print(n, os.path.getsize(os.path.join(OUT, n)))
