#!/usr/bin/env python3
"""The matter of the minigolf: python3 tools/golf/matter.py PHOTOS OUT

PHOTOS holds the Poly Haven pictures (CC0, 1K, NAME_d.jpg and NAME_n.jpg) named in README.md. The felt, the sailcloth, the
ball and the signs are painted here; the photographs are only brought to the light of this garden. Everything tiles.
"""
import math
import pathlib
import sys

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

PHOTOS, OUT = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2])
OUT.mkdir(parents=True, exist_ok=True)


def photo(name, size, kind="d"):
    return np.asarray(Image.open(PHOTOS / f"{name}_{kind}.jpg").convert("RGB").resize((size, size), Image.LANCZOS)).astype(float) / 255


def rgb(h):
    return np.array([h >> 16, h >> 8 & 255, h & 255]) / 255


def smooth(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def clouds(size, base=4, octaves=5, seed=0, stretch=(1, 1)):
    """Smooth noise from 0 to 1 that tiles."""
    r, out, weight = np.random.default_rng(seed), np.zeros((size, size)), 1.0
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


def put(name, a, quality=90):
    Image.fromarray((np.clip(a, 0, 1) * 255).astype("u1")).save(OUT / f"{name}.jpg", quality=quality)


def relief(name, height, strength):
    dx = (np.roll(height, -1, 1) - np.roll(height, 1, 1)) * strength
    dy = (np.roll(height, -1, 0) - np.roll(height, 1, 0)) * strength
    n = np.dstack([-dx, dy, np.ones_like(dx)])
    put(name, n / np.linalg.norm(n, axis=-1, keepdims=True) * 0.5 + 0.5, 92)


def mix(a, b, t):
    t = np.asarray(t)
    return a * (1 - (t[..., None] if t.ndim == 2 else t)) + b * (t[..., None] if t.ndim == 2 else t)


# ------------------------------------------------------------------------------------------------------- the felt
# Short blades of wool and plastic, each drawn: where it stands, how it leans, how much light it catches.
S = 1024
shade, height = Image.new("L", (S, S), 90), Image.new("L", (S, S), 60)
ds, dh = ImageDraw.Draw(shade), ImageDraw.Draw(height)
r = np.random.default_rng(3)
lean = clouds(S, 3, 3, 8)
for i in range(64000):
    x, y = r.random(2) * S
    a = lean[int(y), int(x)] * 5 + r.normal(0, 0.9)
    long, tone = r.uniform(5, 13), int(np.clip(70 + 150 * i / 64000 + r.normal(0, 26), 0, 255))
    dx, dy = math.cos(a) * long, math.sin(a) * long
    for ox in (-S, 0, S):
        for oy in (-S, 0, S):
            if -20 < x + ox < S + 20 and -20 < y + oy < S + 20:
                ds.line([x + ox, y + oy, x + ox + dx, y + oy + dy], fill=tone, width=2)
                dh.line([x + ox, y + oy, x + ox + dx, y + oy + dy], fill=min(255, tone + 20), width=2)
blades = np.asarray(shade.filter(ImageFilter.GaussianBlur(0.5))).astype(float) / 255
relief("felt_n", np.asarray(height.filter(ImageFilter.GaussianBlur(0.8))).astype(float) / 255, 2.2)
worn, patch = clouds(S, 2, 5, 11), clouds(S, 3, 4, 12)
for name, dark, light, dust in (("felt_green", 0x3F7A4C, 0x86B573, 0xC2C994), ("felt_rose", 0xA9607F, 0xDDA0B6, 0xEBCFC8), ("felt_blue", 0x3F7F93, 0x85BBC2, 0xC2DACB)):
    a = mix(rgb(dark) * np.ones((S, S, 3)), rgb(light), smooth(0.1, 0.95, blades))
    a = a * (0.84 + 0.26 * patch[..., None])
    put(name, mix(a, rgb(dust) * (0.6 + 0.6 * blades[..., None]), 0.22 * smooth(0.55, 0.95, worn)))

# ------------------------------------------------------------------------------------------- wood, stone, earth
def tuned(name, source, size, tint, strength, gamma=1.0, lift=0.0, normal=True):
    """A photograph, its light evened out, leaning to a colour."""
    a = photo(source, size) ** gamma
    grey = a.mean(-1, keepdims=True)
    a = mix(a, grey / grey.mean() * rgb(tint), np.float64(strength)) + lift
    put(name, a)
    if normal:
        put(f"{name}_n", photo(source, size, "n"), 92)


tuned("rail", "wood_table_worn", 1024, 0xA87E58, 0.6, 0.72)
# The veins of the wood stand out more once it is varnished.
veins = photo("brown_planks_03", 1024).mean(-1)
veins = (veins - np.asarray(Image.fromarray((veins * 255).astype("u1")).filter(ImageFilter.GaussianBlur(24))).astype(float) / 255)
put("rail", np.asarray(Image.open(OUT / "rail.jpg")).astype(float) / 255 * (1 + 1.5 * np.clip(veins.T, -0.3, 0.2))[..., None])
tuned("beam", "weathered_brown_planks", 1024, 0x9A6A42, 0.5, 0.75)
tuned("plank", "brown_planks_03", 1024, 0xA98460, 0.6, 0.85)
tuned("masonry", "stone_wall", 1024, 0xB9AA92, 0.35, 0.95)
tuned("flags", "stone_pathway", 1024, 0xC9AE88, 0.45, 0.62)
tuned("cliff", "rock_face_03", 1024, 0xB49474, 0.4, 0.66)
tuned("sand", "coast_sand_01", 512, 0xE3CB98, 0.72, 0.8)
tuned("slate", "roof_slates_02", 512, 0x5C7CA0, 0.55, 0.9)
# Turf seen between the blades of grass: leaves and earth, turned to the green of the meadow.
g = photo("leafy_grass", 1024)
grey = g.mean(-1, keepdims=True)
put("turf", mix(g * rgb(0xB0AC62) * 1.5, grey / grey.mean() * rgb(0xA3A255), np.float64(0.75)))

# -------------------------------------------------------------------------------------------------- the sailcloth
n = 512
y, x = np.mgrid[0:n, 0:n] / n
weave = 0.5 + 0.25 * np.sin(x * math.tau * 64) * np.sign(np.sin(y * math.tau * 32)) + 0.25 * np.sin(y * math.tau * 64)
stain = clouds(n, 3, 5, 20)
bands = [0xF2A9C4, 0xFBE3A6, 0xA9E0D0, 0xC9B4EA]
cloth = np.zeros((n, n, 3))
for i, c in enumerate(bands):
    cloth = mix(cloth, rgb(c) * np.ones((n, n, 3)), ((y * 4).astype(int) == i).astype(float))
seam = np.minimum(y * 4 % 1, 1 - y * 4 % 1)
cloth = cloth * (0.82 + 0.12 * weave[..., None] + 0.12 * stain[..., None]) * (0.72 + 0.28 * smooth(0, 0.035, seam))[..., None]
cloth = mix(cloth, np.ones(3), 0.8 * ((seam > 0.035) & (seam < 0.05) & (np.sin(x * math.tau * 24) > 0)).astype(float))
put("sailcloth", cloth)

# ------------------------------------------------------------------------------------------- iron, brass and the ball
metal = clouds(512, 6, 5, 30) * 0.5 + np.random.default_rng(1).random((512, 512)) * 0.12
put("iron", mix(rgb(0x2B3336) * np.ones((512, 512, 3)), rgb(0x55605F), metal) )
relief("iron_n", metal, 3)
put("brass", mix(rgb(0x8C6428) * np.ones((512, 512, 3)), rgb(0xF0CF7E), smooth(0.1, 0.6, metal)))
chalk = clouds(256, 8, 5, 40) * 0.6 + np.random.default_rng(2).random((256, 256)) * 0.4
put("chalky", rgb(0xF6F1E4) * (0.86 + 0.14 * chalk[..., None]))
# The dimples of a golf ball, in rings that shrink towards the poles.
W, H = 1024, 512
v, u = np.mgrid[0:H, 0:W]
lat, lon = (v + 0.5) / H * math.pi, (u + 0.5) / W * math.tau
p = np.dstack([np.sin(lat) * np.cos(lon), np.cos(lat), np.sin(lat) * np.sin(lon)])
k = np.arange(336) + 0.5
phi, theta = np.arccos(1 - 2 * k / 336), math.pi * (1 + 5 ** 0.5) * k
spots = np.stack([np.sin(phi) * np.cos(theta), np.cos(phi), np.sin(phi) * np.sin(theta)], 1)
near = np.full((H, W), -1.0)
for s in spots:
    near = np.maximum(near, p @ s)
gap = np.arccos(np.clip(near, -1, 1))
dimple = -np.sqrt(np.clip(1 - (gap / 0.092) ** 2, 0, 1))
relief("ball_n", dimple, 1.6)
ball = np.ones((H, W, 3)) * rgb(0xFBFAF4) * (1 + 0.1 * dimple[..., None])
band = np.exp(-((lat - math.pi / 2) / 0.05) ** 2)
ball = mix(ball, rgb(0xE8503A), 0.9 * (band > 0.4))
put("ball", ball, 94)

# ------------------------------------------------------------------------------------------------------- the signs
serif = next(f for f in ("/System/Library/Fonts/Supplemental/Georgia Bold.ttf", "/System/Library/Fonts/Supplemental/Times New Roman Bold.ttf") if pathlib.Path(f).exists())
for i, colour in enumerate((0xD94A35, 0xC7467F, 0x2A86A8), 1):
    im = Image.new("RGB", (512, 320), tuple(int(c * 255) for c in rgb(colour)))
    d = ImageDraw.Draw(im)
    d.text((215, 152), str(i), font=ImageFont.truetype(serif, 210), fill=(255, 248, 230), anchor="mm")
    a = np.asarray(im).astype(float) / 255
    yy, xx = np.mgrid[0:320, 0:512]
    a = a * (0.86 + 0.16 * np.sin(xx / 42 + yy / 200)[..., None]) * (0.93 + 0.07 * np.sin(xx * 1.6) * np.sin(yy * 1.6))[..., None]
    put(f"flag{i}", a)
print(sorted(f.name for f in OUT.iterdir()))
