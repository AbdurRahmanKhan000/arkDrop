#!/usr/bin/env python3
"""Generate arkDrop app icons (PNG sizes + Windows .ico) from the logo design.

The mark is drawn with plain geometry — a droplet carrying an upward arrow —
matching src-tauri/icons/logo.svg. Binary icons are not committed to git;
run this once after cloning:

    python3 tools/generate-icons.py        (needs Pillow: pip install pillow)
"""

import math
import os

from PIL import Image, ImageDraw

AZURE = (15, 108, 189, 255)   # #0F6CBD
WHITE = (255, 255, 255, 255)
SS = 8  # supersampling factor for smooth edges


def droplet_points(size):
    """Sample the droplet outline (unit space 0..64, scaled to size)."""
    # Two cubic beziers from the tip down each side to the round base,
    # approximated from the SVG path.
    def cubic(p0, p1, p2, p3, steps=48):
        pts = []
        for i in range(steps + 1):
            t = i / steps
            u = 1 - t
            x = u**3 * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t**3 * p3[0]
            y = u**3 * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t**3 * p3[1]
            pts.append((x, y))
        return pts

    right = cubic((32, 10), (38, 20), (47, 32), (45.5, 42))
    base = cubic((45.5, 42), (44, 50), (38.5, 54), (32, 54))
    base_l = cubic((32, 54), (25.5, 54), (20, 50), (18.5, 42))
    left = cubic((18.5, 42), (17, 32), (26, 20), (32, 10))
    scale = size / 64.0
    return [(x * scale, y * scale) for x, y in right + base + base_l + left]


def draw_mark(size):
    img = Image.new("RGBA", (size * SS, size * SS), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    s = size * SS
    u = s / 64.0
    d.rounded_rectangle([2 * u, 2 * u, 62 * u, 62 * u], radius=14 * u, fill=AZURE)
    d.polygon(droplet_points(s), fill=WHITE)
    arrow = [(32, 26.5), (39.5, 34), (34.8, 34), (34.8, 45),
             (29.2, 45), (29.2, 34), (24.5, 34)]
    d.polygon([(x * u, y * u) for x, y in arrow], fill=AZURE)
    return img.resize((size, size), Image.LANCZOS)


def main():
    here = os.path.dirname(os.path.abspath(__file__))
    icons = os.path.join(here, "..", "src-tauri", "icons")
    os.makedirs(icons, exist_ok=True)
    master = draw_mark(1024)
    master.save(os.path.join(icons, "icon.png"))
    for name, size in [("32x32.png", 32), ("128x128.png", 128),
                       ("128x128@2x.png", 256), ("icon-512.png", 512)]:
        draw_mark(size).save(os.path.join(icons, name))
    ico_sizes = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]
    master.save(os.path.join(icons, "icon.ico"), format="ICO", sizes=ico_sizes)
    print("Icons written to", os.path.normpath(icons))


if __name__ == "__main__":
    main()
