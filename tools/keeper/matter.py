#!/usr/bin/env python3
"""Paints the matter of the keeper's rooms: python3 tools/keeper/matter.py FOLDER

Wallpapers, painted and wet wood, worn metal, the rug, what is seen in the window and the frames. All of it is drawn here
over the photographed oak and plaster of the other games; pieces.py wraps it round the models, which carry it with them.
Every picture but the last few tiles.
"""
import math
import pathlib
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFilter

OUT = pathlib.Path(sys.argv[1])
OUT.mkdir(parents=True, exist_ok=True)
PHOTO = pathlib.Path(__file__).parents[2] / "public/demos/textures"
N = 512
rng = np.random.default_rng(7)


def photo(name, size=N):
    return np.asarray(Image.open(PHOTO / f"{name}.jpg").convert("RGB").resize((size, size), Image.LANCZOS)).astype(float) / 255


def clouds(size=N, base=4, octaves=5, stretch=(1, 1), seed=0):
    """Smooth noise from 0 to 1 that tiles."""
    r = np.random.default_rng(seed)
    out, weight = np.zeros((size, size)), 1.0
    y, x = np.mgrid[0:size, 0:size] / size
    for o in range(octaves):
        ny, nx = base * stretch[0] * 2 ** o, base * stretch[1] * 2 ** o
        g = r.random((ny, nx))
        fy, fx = y * ny, x * nx
        iy, ix = fy.astype(int), fx.astype(int)
        ty, tx = fy - iy, fx - ix
        ty, tx = ty * ty * (3 - 2 * ty), tx * tx * (3 - 2 * tx)
        a = g[iy % ny, ix % nx] * (1 - tx) + g[iy % ny, (ix + 1) % nx] * tx
        b = g[(iy + 1) % ny, ix % nx] * (1 - tx) + g[(iy + 1) % ny, (ix + 1) % nx] * tx
        out += weight * (a * (1 - ty) + b * ty)
        weight *= 0.5
    return (out - out.min()) / np.ptp(out)


def rgb(h):
    return np.array([h >> 16, h >> 8 & 255, h & 255]) / 255


def step(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def put(name, a, quality=90):
    Image.fromarray((np.clip(a, 0, 1) * 255).astype("u1")).save(OUT / f"{name}.jpg", quality=quality)


def relief(name, height, strength=2.0):
    dx = (np.roll(height, -1, 1) - np.roll(height, 1, 1)) * strength
    dy = (np.roll(height, -1, 0) - np.roll(height, 1, 0)) * strength
    n = np.dstack([-dx, dy, np.ones_like(dx)])
    put(name, n / np.linalg.norm(n, axis=-1, keepdims=True) * 0.5 + 0.5, 92)


def mix(a, b, t):
    t = np.asarray(t)[..., None] if np.ndim(t) == 2 else t
    return a * (1 - t) + b * t


oak, plaster = photo("oak"), photo("plaster")
grain = oak.mean(-1)
grain = np.clip((grain - grain.mean()) / grain.std() * 0.16 + 0.5, 0, 1)
fine = clouds(base=8, octaves=6, stretch=(1, 16), seed=3)

# ---------------------------------------------------------------------------------------------------- wood
# The grain runs along v.
wood = lambda dark, light, k=1.0: mix(rgb(dark), rgb(light), np.clip(0.5 + (grain - 0.5) * 1.5 * k + (fine - 0.5) * 0.5, 0, 1))
wear = clouds(base=3, octaves=6, stretch=(1, 3), seed=11)
for i, (dark, light) in enumerate(((0x6B4224, 0xB98350), (0x7A4D2B, 0xC99560), (0x5D3A20, 0xA87345))):
    put(f"floor{i}", wood(dark, light) * (0.86 + 0.2 * wear[..., None]))
for i, (dark, light) in enumerate(((0x8A5A30, 0xD9A464), (0x9A6737, 0xE4B274), (0x7C4F2A, 0xCB9556))):
    put(f"teak{i}", wood(dark, light, 1.15) * (0.9 + 0.14 * wear[..., None]))
put("mahogany", wood(0x4A1D10, 0x9C4A28, 1.3))
put("walnut", wood(0x2E1B10, 0x6B452B, 1.2))
creak = wood(0x4B2417, 0x96523A, 1.3)
cracks = step(0.80, 0.9, clouds(base=2, octaves=6, stretch=(1, 14), seed=21))
put("creak", mix(creak * (0.72 + 0.4 * wear[..., None]), rgb(0x1A0C08), cracks * 0.75))
# Soaked: the same teak gone dark and cold, a film of water lying along the planks, and a few beads of light on it.
damp = wood(0x4A3426, 0x9C7850, 1.25) * rgb(0xD6E0E8)
film = step(0.35, 0.9, clouds(base=4, octaves=4, stretch=(1, 6), seed=33))
beads = step(0.80, 0.9, clouds(base=20, octaves=3, stretch=(1, 2), seed=37)) * film
put("wet", mix(mix(damp, rgb(0x8FB6C8), 0.12 + film * 0.34), rgb(0xE6F4F8), beads * 0.4))


def painted(name, colour, bare=0.62, seed=5):
    """Paint over wood, gone where hands and feet have been."""
    n = clouds(base=3, octaves=7, stretch=(1, 4), seed=seed)
    chip = step(bare, bare + 0.03, n * 0.8 + fine * 0.25)
    coat = rgb(colour) * (0.86 + 0.24 * grain[..., None]) * (0.92 + 0.14 * clouds(base=2, octaves=4, seed=seed + 1)[..., None])
    rim = step(bare - 0.03, bare, n * 0.8 + fine * 0.25) - chip
    put(name, mix(mix(coat, wood(0x5A3A22, 0xA07449), chip), coat * 0.75, np.clip(rim, 0, 1) * 0.5))


painted("paint_white", 0xDDD2BC, 0.86, 5)
painted("paint_sage", 0x7C9A80, 0.72, 8)
painted("paint_green", 0x3E6B55, 0.74, 12)
painted("paint_navy", 0x2C4F68, 0.78, 15)

# ---------------------------------------------------------------------------------------------------- wallpaper
S = 4 * N


def aged(paper, seed):
    """Yellowed a little, faded in clouds, and laid in strips."""
    old = clouds(base=2, octaves=5, seed=seed)
    paper = paper * (0.84 + 0.16 * old[..., None]) * (0.55 + 0.55 * plaster.mean(-1, keepdims=True))
    paper = mix(paper, paper * rgb(0xE8CFA0), 0.25 * step(0.55, 0.9, clouds(base=2, octaves=4, seed=seed + 3)))
    paper[:, :2] *= 0.86
    paper[:, 2:4] *= 1.05
    return paper


def canvas(colour):
    im = Image.new("RGB", (S, S), tuple(int(c * 255) for c in rgb(colour)))
    return im, ImageDraw.Draw(im)


def leaf(d, x, y, a, long, wide, colour):
    c, s = math.cos(a), math.sin(a)
    side = [(t / 10, math.sin(math.pi * (t / 10) ** 0.8) * wide / 2) for t in range(11)]
    pts = [(u * long, w) for u, w in side] + [(u * long, -w) for u, w in side[::-1]]
    for ox in (-S, 0, S):
        for oy in (-S, 0, S):
            d.polygon([(x + ox + u * c - w * s, y + oy + u * s + w * c) for u, w in pts], fill=colour)


def dot(d, x, y, r, colour):
    for ox in (-S, 0, S):
        for oy in (-S, 0, S):
            d.ellipse([x + ox - r, y + oy - r, x + ox + r, y + oy + r], fill=colour)


def flower(d, x, y, r, petal, heart, turn=0.0, petals=5):
    for i in range(petals):
        leaf(d, x, y, turn + math.tau * i / petals, r, r * 0.72, petal)
    dot(d, x, y, r * 0.24, heart)


# The kitchen: ticking stripes on cream, and sprigs of red flowers climbing between them.
im, d = canvas(0xE9CF9A)
for k in range(4):
    x = S * (k + 0.5) / 4
    d.rectangle([x - 78, 0, x + 78, S], fill="#dcbb80")
    for o in (-92, 92):
        d.rectangle([x + o - 5, 0, x + o + 5, S], fill="#7f9a78")
for k in range(4):
    x = S * k / 4
    for j in range(4):
        y = S * (j + (0.5 if k % 2 else 0)) / 4
        way = 1 if (j + k) % 2 else -1
        for i in range(16):
            t = i / 15
            dot(d, x + way * 46 * math.sin(t * math.pi * 1.6), y + 160 - 300 * t, 6, "#6f8f68")
        for t, side in ((0.2, 1), (0.36, -1), (0.55, 1), (0.72, -1)):
            leaf(d, x + way * 46 * math.sin(t * math.pi * 1.6), y + 160 - 300 * t, -math.pi / 2 + side * 0.95, 78, 34, "#7f9f74")
        flower(d, x + way * 46 * math.sin(math.pi * 1.6), y - 142, 62, "#c4553f", "#f0c869", j)
        flower(d, x + way * 30, y + 40, 36, "#d98a6a", "#f6e2a8", j + 1)
put("paper_kitchen", aged(np.asarray(im.filter(ImageFilter.GaussianBlur(1.5)).resize((N, N), Image.LANCZOS)) / 255, 41))

# The bedroom: an ogee lattice in two blues, with a gull or a star in each of its eyes.
y, x = np.mgrid[0:S, 0:S] / S
curve = 0.125 * np.cos(math.tau * y * 2)
gap = np.minimum(np.abs(((x * 2 + curve * 2) % 1) - 0.25), np.abs(((x * 2 - curve * 2 + 0.5) % 1) - 0.25))
im, d = canvas(0x000000)
line = step(0.034, 0.028, gap) - 0.75 * step(0.016, 0.011, gap)
ground = mix(rgb(0x5E7F9C), rgb(0x6C8DA8), clouds(S // 4, base=4, octaves=3, seed=44).repeat(4, 0).repeat(4, 1))
paper = Image.fromarray((np.clip(mix(ground, rgb(0xC9D6D6), np.clip(line, 0, 1) * 0.8), 0, 1) * 255).astype("u1"))
d = ImageDraw.Draw(paper)
for i in range(2):
    for j in range(4):
        cx, cy = S * (i + (0.25 if j % 2 == 0 else 0.75)) / 2, S * (j * 0.25)
        if (i + j) % 2 == 0:
            for side in (-1, 1):
                for ox in (0, S):
                    for oy in (0, S):
                        pts = [(cx - ox + side * u * 150, cy + oy - S * (oy > 0) * 0 - 60 * math.sin(math.pi * min(1, u * 1.15)) + 44 * u) for u in np.linspace(0, 1, 16)]
                        back = [(cx - ox + side * u * 150, cy + oy - 60 * math.sin(math.pi * min(1, u * 1.15)) + 44 * u + 30 * (1 - u)) for u in np.linspace(1, 0, 16)]
                        d.polygon(pts + back, fill="#eef2ea")
            leaf(d, cx, cy - 12, math.pi / 2, 74, 34, "#eef2ea")
        else:
            for r, colour in ((96, "#e8d9a0"), (52, "#f6ecc4")):
                for ox in (0, S):
                    for oy in (0, S):
                        d.polygon([(cx - ox + (r if k % 2 == 0 else r * 0.42) * math.sin(math.tau * k / 10), cy + oy - (r if k % 2 == 0 else r * 0.42) * math.cos(math.tau * k / 10)) for k in range(10)], fill=colour)
        for a in range(8):
            dot(d, cx + 190 * math.cos(math.tau * a / 8) * 0.8, cy + 190 * math.sin(math.tau * a / 8), 8, "#a9bfcb")
put("paper_bedroom", aged(np.asarray(paper.filter(ImageFilter.GaussianBlur(1.5)).resize((N, N), Image.LANCZOS)) / 255, 47))

# ---------------------------------------------------------------------------------------------------- cloth, rope, metal
y, x = np.mgrid[0:N, 0:N]
weave = 0.82 + 0.18 * (np.sin(x * math.tau / 8) * np.sin(y * math.tau / 8 + (x // 8 % 2) * math.pi)) + 0.12 * (clouds(base=32, octaves=2, seed=50) - 0.5)
u, v = x / N, y / N
green, cream, red, gold = rgb(0x35674E), rgb(0xE9DDBE), rgb(0xA23E30), rgb(0xD0A24A)
rug = np.broadcast_to(green, (N, N, 3)).copy()
for a, b, colour in ((0.02, 0.07, cream), (0.08, 0.12, red), (0.13, 0.15, cream), (0.85, 0.87, cream), (0.88, 0.92, red), (0.93, 0.98, cream)):
    rug[(u >= a) & (u < b)] = colour
for edge_ in (0.2, 0.8):
    tri = np.abs(((v * 8) % 1) - 0.5) * 0.1
    rug[np.abs(u - edge_) < 0.012 + tri] = gold
diamond = np.abs(u - 0.5) / 0.24 + np.abs(((v * 2) % 1) - 0.5) / 0.46
for size, colour in ((1.0, cream), (0.84, red), (0.6, cream), (0.46, green), (0.2, gold)):
    rug[diamond < size] = colour
put("rug", rug * weave[..., None] * (0.88 + 0.2 * clouds(base=3, octaves=4, seed=52)[..., None]))
relief("rug_relief", weave, 3)
linen = mix(rgb(0xF2E9D6), rgb(0xB65A48), step(0.03, 0.02, np.abs((u * 4) % 1 - 0.5)) * 0.9) * weave[..., None]
put("linen_red", linen)
put("linen_blue", mix(rgb(0xF0EEE6), rgb(0x5F87A6), step(0.05, 0.04, np.abs((u * 4) % 1 - 0.5)) * 0.9) * weave[..., None])
twist = 0.5 + 0.5 * np.sin((x * 3 + y) * math.tau / 64)
put("rope", mix(rgb(0x7A5A30), rgb(0xDCBB82), twist) * (0.85 + 0.25 * clouds(base=24, octaves=3, seed=55)[..., None]))
scuff = clouds(base=4, octaves=7, seed=60)
rust = step(0.66, 0.84, clouds(base=9, octaves=6, seed=61))
brushed = clouds(base=4, octaves=6, stretch=(1, 24), seed=62)


def metal(name, colour, worn, amount=1.0):
    put(name, mix(rgb(colour) * (0.8 + 0.35 * scuff[..., None]) * (0.92 + 0.14 * brushed[..., None]), rgb(worn) * (0.6 + 0.7 * scuff[..., None]), rust * amount))


metal("iron", 0x4A5250, 0x7A4A30, 0.7)
metal("brass", 0xD2A048, 0x7C5A24, 0.45)
metal("oil_red", 0xA5382A, 0x4F3226, 0.9)
# Tread plate: raised lozenges, one way then the other.
height = np.zeros((N, N))
for i in range(8):
    for j in range(8):
        cx, cy = (i + 0.5) * N / 8, (j + 0.5) * N / 8
        a = math.pi / 4 if (i + j) % 2 else -math.pi / 4
        dx, dy = x - cx, y - cy
        p, q = dx * math.cos(a) + dy * math.sin(a), -dx * math.sin(a) + dy * math.cos(a)
        height = np.maximum(height, step(1.0, 0.72, np.sqrt((p / 26) ** 2 + (q / 8) ** 2)))
tread = rgb(0x6F7F7C) * (0.72 + 0.4 * scuff[..., None])
tread = mix(tread, rgb(0xB9C4BE), height * 0.55 * (0.5 + scuff * 0.7))
shade = np.roll(height, 4, 0) * (1 - height)
put("tread", mix(mix(tread, rgb(0x6B4430), rust * 0.55 * (1 - height)), rgb(0x1E2624), shade * 0.55))
relief("tread_relief", height * 1.2 + scuff * 0.12, 4)
# Whitewashed brick.
rows = 12
row = (v * rows).astype(int)
bu, bv = (u * 6 + 0.5 * (row % 2)) % 1, (v * rows) % 1
joint = np.minimum(np.minimum(bu, 1 - bu) * 2, np.minimum(bv, 1 - bv))
brick = step(0.04, 0.12, joint + (scuff - 0.5) * 0.05)
tone = np.random.default_rng(3).random((rows, 7))[row, ((u * 6 + 0.5 * (row % 2)) % 6).astype(int)]
put("whitewash", mix(rgb(0xA9A298), rgb(0xEFEBE0), brick) * (0.86 + 0.1 * tone[..., None] + 0.1 * scuff[..., None]))
put("redwash", mix(rgb(0x5E241B), rgb(0xA8402F), brick) * (0.82 + 0.16 * tone[..., None] + 0.16 * scuff[..., None]))
relief("brick_relief", brick, 3)

# ---------------------------------------------------------------------------------------------------- pictures
W, H = 512, 384
yy, xx = np.mgrid[0:H, 0:W]
xx, yy = xx / W, yy / H


def scene(horizon, high, low, sea, seed):
    n = np.asarray(Image.fromarray((clouds(base=2, octaves=5, stretch=(3, 1), seed=seed) * 255).astype("u1")).resize((W, H))) / 255
    out = mix(rgb(high), rgb(low), step(0, horizon, yy))
    out = mix(out, rgb(0xFFE9C8), step(0.52, 0.8, n) * 0.55 * step(0, 0.15, horizon - yy))
    waves = 0.5 + 0.5 * np.sin(yy * 260 + 9 * n + 4 * np.sin(xx * 14 + yy * 40))
    water = mix(rgb(sea) * 0.75, rgb(low) * 0.9, waves * 0.45 * step(1.05, horizon, yy))
    return np.where((yy > horizon)[..., None], water, out)


def paint(name, base, draw=None):
    im = Image.fromarray((np.clip(base, 0, 1) * 255).astype("u1"))
    if draw:
        draw(ImageDraw.Draw(im))
    im = im.filter(ImageFilter.MedianFilter(5)).filter(ImageFilter.GaussianBlur(0.6))
    a = np.asarray(im) / 255
    strokes = np.asarray(Image.fromarray((clouds(base=10, octaves=4, stretch=(1, 3), seed=9) * 255).astype("u1")).resize((W, H))) / 255
    put(name, a * (0.9 + 0.2 * strokes[..., None]), 90)


def sails(d):
    d.polygon([(250, 60), (250, 255), (150, 255)], fill="#f3ead2")
    d.polygon([(262, 90), (262, 255), (340, 255)], fill="#8c6bb0")
    d.line([(256, 50), (256, 272)], fill="#4a2f1c", width=6)
    d.polygon([(140, 268), (350, 268), (318, 306), (172, 306)], fill="#7a3626")
    d.rectangle([140, 264, 350, 272], fill="#e8d3a2")


def tower(d):
    d.polygon([(0, 384), (0, 290), (120, 240), (300, 250), (420, 320), (440, 384)], fill="#5d5a4a")
    d.polygon([(180, 250), (240, 250), (230, 95), (190, 95)], fill="#efe9da")
    for t in (120, 185):
        d.rectangle([185, t, 236, t + 26], fill="#b2442f")
    d.rectangle([182, 84, 238, 95], fill="#2f3a3a")
    d.rectangle([194, 58, 226, 84], fill="#ffe08a")
    d.polygon([(188, 58), (232, 58), (210, 34)], fill="#7a2c22")
    d.polygon([(226, 62), (512, 20), (512, 120), (226, 80)], fill="#f2dfa0")


def gulls(d):
    for x, y, r in ((130, 110, 60), (250, 70, 42), (350, 140, 70)):
        d.line([(x - r, y - r * 0.2), (x - r * 0.4, y - r * 0.5), (x, y), (x + r * 0.4, y - r * 0.5), (x + r, y - r * 0.2)], fill="#fbf8ef", width=9, joint="curve")


paint("picture_boat", scene(0.62, 0x5E8FB0, 0xEBD3A8, 0x2F6478, 71), sails)
paint("picture_tower", scene(0.7, 0x2E4468, 0xC98A6A, 0x24465C, 72), tower)
paint("picture_gulls", scene(0.72, 0x7FA9BE, 0xE9DFC2, 0x4C8496, 73), gulls)
paint("window_kitchen", scene(0.6, 0x4F7192, 0xFFC98A, 0x3F6B80, 74))
paint("window_bedroom", scene(0.6, 0x2B3A62, 0xD98F7C, 0x2C4664, 75))
print(len(list(OUT.glob("*.jpg"))), "pictures")
