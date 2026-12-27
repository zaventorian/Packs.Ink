"""
Build scanner/art.bin: every card's artwork as phone-scale ORB features, for the
whole-catalog picture search in scanner-art-worker.js (the format is documented
there).

    python scripts/scanner/fetch_cards.py          # card list + art, as for build_index.py
    python scripts/scanner/build_art_index.py [F]  # about 8 minutes on a laptop

Two things decide whether this works, both measured on 361 real scans (2026-12-26):

  * The art is shrunk to the size a phone frame shows it (260 px wide). Features
    taken from the sharp 700 px art are details no camera frame resolves: the right
    card came first 4% of the time, against 97% at 260 px.
  * F features a card, chosen by REPEATABILITY: each candidate feature is looked for
    again in simulated phone photos of the card (tilt, blur, uneven light, glare,
    noise, JPEG) and the ones found most often are kept.

A Location goes in twice, as the portrait image Lorcast serves and turned upright.
"""
from __future__ import annotations

import json
import os
import struct
import sys
import time
import zlib
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

HERE = Path(__file__).resolve().parent
DATA = HERE / "data"
IMGDIRS = [DATA / "img"] + [Path(p) for p in os.environ.get("SCANNER_IMG_DIRS", "").split(";") if p]
OUT = HERE.parent.parent / "scanner" / "art.bin"
W0 = 260        # portrait card width; scanner-worker.js FOCUS_ART_W is the query's side of this
CAND = 400      # features considered per card
SIMS = 5
FULL = (420, 586)


def prep(g):
    return cv2.createCLAHE(2.5, (8, 8)).apply(g)


def simulate(g, rng):
    """One fake phone photo of the card, and the homography from W0-scale px to it."""
    h, w = g.shape
    s = rng.uniform(.65, 1.1) * W0 / min(w, h)
    ow, oh, pad = int(w * s), int(h * s), 30
    j = .045 * min(ow, oh)
    src = np.float32([[0, 0], [w, 0], [w, h], [0, h]])
    dst = np.float32([[0, 0], [ow, 0], [ow, oh], [0, oh]]) + pad + rng.uniform(-j, j, (4, 2)).astype(np.float32)
    H = cv2.getPerspectiveTransform(src, dst)
    im = cv2.warpPerspective(g, H, (ow + 2 * pad, oh + 2 * pad), flags=cv2.INTER_AREA, borderValue=40).astype(np.float32)
    im = cv2.GaussianBlur(im, (0, 0), rng.uniform(.5, 1.4))
    yy, xx = np.mgrid[0:im.shape[0], 0:im.shape[1]].astype(np.float32)
    th = rng.uniform(0, np.pi)
    u = (xx * np.float32(np.cos(th)) + yy * np.float32(np.sin(th))) / im.shape[0]
    im *= rng.uniform(.35, .95) + rng.uniform(0, .4) * u
    for _ in range(rng.integers(0, 3)):
        im += rng.uniform(60, 190) * np.exp(-((u - rng.uniform(0, 1.2)) / rng.uniform(.02, .09)) ** 2)
    im += rng.normal(0, rng.uniform(1, 5), im.shape)
    im = np.clip(im, 0, 255).astype(np.uint8)
    im = cv2.imdecode(cv2.imencode(".jpg", im, [1, int(rng.uniform(55, 90))])[1], 0)
    return prep(im), H @ np.diag([min(w, h) / W0, min(w, h) / W0, 1.])


def entry(g, seed, f):
    """(w, h, desc[f,16], xya[f,3]) for one upright grey card image."""
    s = W0 / min(g.shape)
    b = cv2.resize(g, (round(g.shape[1] * s), round(g.shape[0] * s)), interpolation=cv2.INTER_AREA)
    b = prep(cv2.GaussianBlur(b, (0, 0), .6))
    kp, d = cv2.ORB_create(CAND).detectAndCompute(b, None)
    h, w = b.shape
    P = np.float32([k.pt for k in kp])
    hit = np.zeros(len(kp))
    rng = np.random.default_rng(seed)
    for _ in range(SIMS):
        im, H = simulate(g, rng)
        k2, d2 = cv2.ORB_create(500).detectAndCompute(im, None)
        if d2 is None:
            continue
        X = np.c_[P, np.ones(len(P))] @ H.T
        near = np.abs((X[:, :2] / X[:, 2:]).astype(np.float32)[:, None] - np.float32([k.pt for k in k2])[None]).max(-1) < 4
        r, c = np.nonzero(near)
        ham = np.bitwise_count(d.view(np.uint64)[r] ^ d2.view(np.uint64)[c]).sum(-1)
        ok = np.zeros(len(kp), bool)
        ok[r[ham < 60]] = True
        hit += ok
    # ties keep ORB's own order, which is strongest-first within each pyramid level
    o = np.argsort(-hit, kind="stable")[:f]
    desc, xya = np.zeros((f, 16), np.uint8), np.zeros((f, 3), np.uint8)
    desc[:len(o)] = d[o, :16]
    A = np.float32([k.angle for k in kp])
    xya[:len(o)] = np.c_[P[o, 0] / w * 255, P[o, 1] / h * 255, (A[o] * 256 / 360) % 256].round().clip(0, 255)
    return w, h, desc, xya


def work(a):
    cards, f = a
    cv2.setNumThreads(1)
    out = []
    for c in cards:
        im = Image.open(c["path"]).convert("RGBA")
        bg = Image.new("RGBA", im.size, "white")     # the art is transparent outside its corners
        g = cv2.cvtColor(np.asarray(Image.alpha_composite(bg, im).convert("RGB")), cv2.COLOR_RGB2GRAY)
        loc = "Location" in (c.get("card_type") or "")
        views = [g] if not loc else [g, cv2.rotate(g, cv2.ROTATE_90_CLOCKWISE)] if g.shape[0] > g.shape[1] else [g, cv2.rotate(g, cv2.ROTATE_90_COUNTERCLOCKWISE)]
        for v in views:
            v = cv2.resize(v, FULL if v.shape[0] > v.shape[1] else FULL[::-1], interpolation=cv2.INTER_AREA)
            out.append((c["id"],) + entry(v, zlib.crc32(c["id"].encode()), f))
    return out


def main() -> None:
    f = int(sys.argv[1]) if len(sys.argv) > 1 else 150
    shipped = {c["id"] for c in json.loads((OUT.parent / "index.json").read_text(encoding="utf-8"))["cards"]}
    cards = []
    for c in json.loads((DATA / "cards.json").read_text(encoding="utf-8")):
        p = next((d / f"{c['id']}.avif" for d in IMGDIRS if (d / f"{c['id']}.avif").exists()), None)
        if p:
            cards.append({**c, "path": str(p)})
        else:
            print("no art, left out:", c["id"], c["name"])
    print(f"{len(cards)} cards ({len(shipped - {c['id'] for c in cards})} of index.json's have no art here)", flush=True)
    t = time.time()
    with ProcessPoolExecutor(max(1, (os.cpu_count() or 4) - 3)) as ex:
        R = sum(ex.map(work, [(cards[i:i + 25], f) for i in range(0, len(cards), 25)]), [])
    head = json.dumps({"n": len(R), "f": f, "w": W0, "ids": [r[0] for r in R], "ws": [r[1] for r in R], "hs": [r[2] for r in R]},
                      separators=(",", ":")).encode()
    xya = np.concatenate([r[4] for r in R])
    body = np.concatenate([r[3] for r in R]).tobytes() + xya[:, 0].tobytes() + xya[:, 1].tobytes() + xya[:, 2].tobytes()
    blob = b"ART1" + struct.pack("<I", len(head)) + head
    blob += b"\0" * (-len(blob) % 4)
    OUT.write_bytes(blob + body)
    print(f"wrote {OUT}: {len(R)} entries, {f} features each, {OUT.stat().st_size / 1e6:.1f} MB, {time.time() - t:.0f}s")


if __name__ == "__main__":
    main()
