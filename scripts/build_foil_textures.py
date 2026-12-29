"""
build_foil_textures.py - draws the foil patterns behind the Foil switch (foil/tex/*.webp).

Every pattern is generated here from noise and simple shapes, after what the real foils look
like (vertical strips for Tinsel, dots for Glitter, lore diamonds for the Iconics ...). Nothing
is taken from the official viewer's textures. Grey pictures, which styles.css colours; only the
Iconics' lore shapes carry their own.

  python scripts/build_foil_textures.py [name ...]      # same seeds, same pictures

Changed one? Bump ?v= on the foil/tex/ addresses in styles.css.
"""
import colorsys
import os
import sys
from concurrent.futures import ProcessPoolExecutor

import numpy as np
from PIL import Image, ImageDraw
from scipy.ndimage import gaussian_filter, map_coordinates

OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "foil", "tex")
W, H = 600, 840


def noise(seed, sx, sy, w=W, h=H):
    """Smooth noise 0..1, wrapping at the edges; sx / sy = blob size across / down."""
    n = gaussian_filter(np.random.default_rng(seed).standard_normal((h, w)), (sy, sx), mode="wrap")
    return (np.argsort(np.argsort(n, axis=None)) / n.size).reshape(h, w)


def warp(img, dx, dy):
    y, x = np.mgrid[0:H, 0:W].astype(float)
    return map_coordinates(img, [y + dy, x + dx], order=1, mode="wrap")


def step(v, lo, hi):
    t = np.clip((v - lo) / (hi - lo), 0, 1)
    return t * t * (3 - 2 * t)


def vertical_wave():
    s = .65 * noise(1, 5, 260) + .35 * noise(2, 2, 200)
    bend = 75 * np.sin(np.linspace(0, 2 * np.pi, H))[:, None] + 90 * (noise(3, 150, 130) - .5)
    return step(warp(s, bend, 0), .22, .8)


def sea_wave():
    s = .75 * noise(4, 240, 9) + .25 * noise(5, 160, 4)
    bend = 34 * np.sin(np.linspace(0, 4 * np.pi, W))[None, :] + 120 * (noise(6, 90, 90) - .5)
    return step(warp(s, 0, bend), .3, .72)


def calendar_wave():
    return .35 + .65 * step(.6 * noise(7, 90, 3) + .4 * noise(8, 150, 1.6), .28, .74)


def tinsel():
    rng, out, x = np.random.default_rng(9), np.zeros((H, W)), 0
    while x < W:
        w = int(rng.integers(3, 13))
        out[:, x:x + w] = rng.random() ** .8
        x += w
    return np.clip(out * (.45 + .75 * noise(10, 5, 130)), 0, 1)


def magma():
    n = .7 * noise(11, 26, 19) + .22 * noise(12, 8, 7) + .08 * noise(13, 2.5, 2.5)
    return .15 + .25 * step(n, .3, .36) + .22 * noise(14, 30, 30) + .4 * step(n, .62, .66)


def lava():
    n = .62 * noise(15, 34, 6) + .38 * noise(16, 13, 2.4)
    big = np.asarray(Image.fromarray((n * 255).astype("uint8")).resize((1200, 1200)).rotate(42, Image.BICUBIC), float) / 255
    n = big[180:180 + H, 300:300 + W]
    grain = np.random.default_rng(17).random((H, W))
    return .16 + .2 * n + step(n, .5, .54) * (.3 + .35 * grain)


def free_form():
    n = warp(noise(18, 38, 38), 130 * (noise(19, 60, 60) - .5), 130 * (noise(20, 60, 60) - .5))
    return (.5 + .5 * np.sin(n * 5.2 * np.pi)) ** 1.2


def tempest():
    """Fine hairs drawn along a swirling field: grain smeared along its direction."""
    a = 4.5 * np.pi * noise(21, 75, 75)
    g, out = np.random.default_rng(22).random((H, W)), np.zeros((H, W))
    for sgn in (1, -1):
        y, x = np.mgrid[0:H, 0:W].astype(float)
        for _ in range(16):
            t = map_coordinates(a, [y, x], order=1, mode="wrap")
            x += sgn * 1.4 * np.cos(t); y += sgn * 1.4 * np.sin(t)
            out += map_coordinates(g, [y, x], order=1, mode="wrap")
    return step(out / 32, .42, .6)


def pillars():
    y, x = np.mgrid[0:H, 0:W].astype(float)
    u = x + y * .55
    return np.clip(.1 + .9 * np.maximum(np.sin(u / 7.5), 0) ** 5 + .5 * np.maximum(np.sin(u / 4.9 + 1), 0) ** 3, 0, 1)


def draw(size, base, paint, ss=4, mode="L"):
    im = Image.new(mode, (size[0] * ss, size[1] * ss), base)
    paint(ImageDraw.Draw(im), ss)
    return np.asarray(im.resize(size, Image.LANCZOS), float) / 255


def glitter():
    rng = np.random.default_rng(23)

    def paint(d, s):
        d.rectangle([0, 0, W * s, H * s], fill=70)
        for x, y, v in rng.random((26000, 3)):  # scattered, not a grid: a grid shows
            d.ellipse([x * W * s - 1.9 * s, y * H * s - 1.9 * s, x * W * s + 1.9 * s, y * H * s + 1.9 * s], fill=int(40 + 215 * v ** 2.2))
    return draw((W, H), 10, paint)


def lore():
    """The Iconics: lore diamonds, long-tailed stars and strings of beads, thinly scattered.
    Each has its own colour on near-black foil, so the light passing over (styles.css) picks
    out some and dims others."""
    bare = (38, 38, 38)
    rng, placed = np.random.default_rng(24), []

    def shape(cx, cy, w, up, down, pinch):
        pts = []
        for (ax, ay), (bx, by) in zip([(0, -up), (w, 0), (0, down), (-w, 0)], [(w, 0), (0, down), (-w, 0), (0, -up)]):
            mx, my = (ax + bx) * pinch, (ay + by) * pinch
            for t in np.linspace(0, 1, 14):
                pts.append((cx + (1 - t) ** 2 * ax + 2 * t * (1 - t) * mx + t * t * bx,
                            cy + (1 - t) ** 2 * ay + 2 * t * (1 - t) * my + t * t * by))
        return pts

    def shade():
        return tuple(int(255 * v) for v in colorsys.hsv_to_rgb(rng.random(), rng.uniform(.45, .9), rng.uniform(.6, 1)))

    def paint(d, s):
        def poly(cx, cy, w, up, down, pinch, fill):
            for ox in (-W, 0, W):
                for oy in (-H, 0, H):
                    if -60 < cx + ox < W + 60 and -80 < cy + oy < H + 80:
                        d.polygon([(x * s, y * s) for x, y in shape(cx + ox, cy + oy, w, up, down, pinch)], fill=fill)

        def free(x, y, r):
            for px, py, pr in placed:
                dx, dy = abs(x - px), abs(y - py)
                if (min(dx, W - dx) ** 2 + (min(dy, H - dy) * .8) ** 2) ** .5 < r + pr:
                    return False
            placed.append((x, y, r))
            return True

        for kind, n, r in (("big", 26, 27), ("star", 34, 20), ("beads", 42, 17), ("line", 22, 16), ("small", 110, 10)):
            made = tries = 0
            while made < n and tries < 6000:
                tries += 1
                x, y = rng.uniform(0, W), rng.uniform(0, H)
                if not free(x, y, r):
                    continue
                made += 1
                k, f = rng.uniform(.8, 1.2), shade()
                if kind == "big":
                    poly(x, y, 17 * k, 24 * k, 20 * k, .34, f)
                    poly(x, y, 5 * k, 7 * k, 6 * k, .4, bare)
                elif kind == "star":
                    poly(x, y, 12 * k, 27 * k, 14 * k, .17, f)
                elif kind == "line":
                    poly(x, y, 12 * k, 20 * k, 15 * k, .26, f)
                    poly(x, y + .5, 8.4 * k, 13.5 * k, 10.5 * k, .26, bare)
                elif kind == "small":
                    poly(x, y, 6.5 * k, 9 * k, 8 * k, .38, f)
                else:
                    m, down = int(rng.integers(5, 10)), rng.random() < .7
                    for i in range(m):
                        t = i / (m - 1) if down else 1 - i / (m - 1)
                        q = 1.5 + 3 * t
                        poly(x, y - 27 + 54 * i / (m - 1), q, q * 1.25, q * 1.25, .5, shade())
    return draw((W, H), bare, paint, 3, "RGB")


def save(f):
    p = os.path.join(OUT, f.__name__.replace("_", "-") + ".webp")
    fine = f in (tempest, glitter)  # all edges: at the others' quality they are 200 KB
    Image.fromarray((np.clip(f(), 0, 1) * 255).round().astype("uint8")).convert("RGB").save(p, quality=28 if fine else 62, method=6)
    return f"{f.__name__:14} {os.path.getsize(p) / 1024:6.1f} KB"


if __name__ == "__main__":
    os.makedirs(OUT, exist_ok=True)
    with ProcessPoolExecutor(4) as pool:
        fs = (vertical_wave, sea_wave, calendar_wave, tinsel, magma, lava, free_form, tempest, pillars, glitter, lore)
        for line in pool.map(save, [f for f in fs if not sys.argv[1:] or f.__name__ in sys.argv[1:]]):
            print(line)
