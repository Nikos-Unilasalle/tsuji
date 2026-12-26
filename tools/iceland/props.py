"""The things standing on the island, as Kitbash text. Local coordinates: y up, the front toward +z."""
import math, random


def rnd(seed):
    return random.Random(seed)


def rot(lines, deg, dx=0, dy=0, dz=0):
    """Turn a list of (shape, x, y, z, rest, ry) pieces and move them."""
    a = math.radians(deg)
    out = []
    for l in lines:
        p = l.split()
        x, y, z = map(float, p[1:4])
        nx, nz = x * math.cos(a) + z * math.sin(a), -x * math.sin(a) + z * math.cos(a)
        nums = []
        rest = []
        for w in p[4:]:
            try:
                nums.append(float(w))
            except ValueError:
                rest.append(w)
        while len(nums) < 3:
            nums.append(nums[0] if nums else 1)
        while len(nums) < 6:
            nums.append(0)
        nums[4] += deg
        out.append(" ".join([p[0]] + [f"{v:.3f}" for v in (nx + dx, y + dy, nz + dz)] + [f"{v:.3f}" for v in nums] + rest))
    return out


def jeep():
    body, dark, glass, rust = "#7d8f86", "#22252a", "#33424c", "#5c6a63"
    l = [
        f"box 0 0.78 0  1.62 0.52 3.5  {body}",
        f"box 0 1.02 1.25  1.5 0.12 1.0  -4 0 0  {rust}",
        f"box 0 1.38 -0.45  1.46 0.74 1.9  {body}",
        f"box 0 1.42 0.52  1.34 0.54 0.06  -14 0 0  {glass}",
        f"box 0 1.42 -1.42  1.3 0.5 0.05  {glass}",
        f"box 0.74 1.43 -0.42  0.04 0.46 1.6  {glass}",
        f"box -0.74 1.43 -0.42  0.04 0.46 1.6  {glass}",
        f"box 0 1.78 -0.45  1.52 0.07 1.98  #dfe3de",
        f"box 0 0.62 1.8  1.66 0.2 0.14  {dark}",
        f"box 0 0.62 -1.8  1.66 0.2 0.14  {dark}",
        f"box 0 0.9 1.765  0.86 0.24 0.04  {dark}",
        "cylinder 0.6 0.9 1.76  0.24 0.05 0.24  90 0 0  #fff0c0 glow=0.6",
        "cylinder -0.6 0.9 1.76  0.24 0.05 0.24  90 0 0  #6a6a60",
        f"cylinder 0 1.0 -1.92  0.62 0.2 0.62  90 0 0  {dark}",
        "box 0.3 1.86 -0.5  0.12 0.1 1.8  #3a3a3a", "box -0.3 1.86 -0.5  0.12 0.1 1.8  #3a3a3a",
        "box 0.05 1.98 -0.5  1.0 0.16 0.7  4 8 0  #b8863a",
    ]
    for x in (0.74, -0.74):
        for z in (1.12, -1.12):
            l += [f"cylinder {x} 0.36 {z}  0.74 0.26 0.74  0 0 90  {dark}", f"cylinder {x * 1.14:.2f} 0.36 {z}  0.36 0.06 0.36  0 0 90  #9aa09c"]
    return l


def plane():
    """A stripped DC-3 lying on its belly."""
    a, d = "#a9adac", "#6e7271"
    l = [
        f"cylinder 0 1.05 0.6  2.5 8.6 2.5  90 0 0  {a}",
        f"sphere 0 1.05 4.9  2.5 2.5 3.4  {a}",
        f"cone 0 1.2 -5.6  2.5 4.0 2.5  -90 0 0  {a}",
        f"box 0 0.55 1.4  15 0.22 2.5  0 0 2.5  {a}",
        f"box 6.9 0.95 1.2  2.4 0.18 1.7  0 -10 4  {d}",
        f"box 0 2.4 -6.4  0.18 2.5 1.6  -14 0 0  {a}",
        f"box 0.4 1.6 -6.5  4.4 0.14 1.2  0 0 3  {a}",
        "box 0 1.75 5.05  1.5 0.4 0.9  -18 0 0  #14181b",
        f"cylinder 3 0.7 2.7  1.25 2.1 1.25  90 0 0  {d}",
        f"cylinder -3 0.6 2.7  1.25 2.1 1.25  90 0 0  {d}",
        "cylinder 3 0.7 3.8  1.0 0.12 1.0  90 0 0  #1b1d1e", "cylinder -3 0.6 3.8  1.0 0.12 1.0  90 0 0  #1b1d1e",
        "box -1.24 1.0 -1.2  0.1 1.5 1.0  #101315",
    ]
    l += [f"box {s * 1.235:.2f} 1.35 {z}  0.05 0.34 0.42  #14181b" for s in (1, -1) for z in (0.2, 1.1, 2.0, 2.9, 3.8)]
    l += [f"rock {x} -0.1 {z}  {s} 0.8 {s}  #222226 seed={i}" for i, (x, z, s) in enumerate([(2, -2, 3.2), (-2.4, 3.6, 3), (5, 2.6, 2.4), (-6, 1, 3)])]
    return l


def whale():
    l = ["rock 0 0.2 -3.4  1.5 1.0 2.2  #d9d2c0 seed=4 rough=0.2", "cone 0 0.25 -5.3  1.0 2.4 0.5  -90 0 0  #cfc7b4"]
    for i in range(9):
        z = -1.8 + i * 0.72
        h = 2.3 * math.sin(0.55 + i * 0.27)
        l.append(f"sphere 0 0.12 {z:.2f}  0.4 0.34 0.5  #d9d2c0")
        for s in (1, -1):
            x = 1.05 * math.sin(0.6 + i * 0.25)
            l += [
                f"cylinder {s * x * 0.72:.2f} {h * 0.28:.2f} {z:.2f}  0.13 {h * 0.72:.2f} 0.13  0 0 {-s * 28}  #ddd6c5 taper=0.9",
                f"cylinder {s * x * 0.98:.2f} {h * 0.72:.2f} {z:.2f}  0.11 {h * 0.5:.2f} 0.11  0 0 {s * 12}  #ddd6c5 taper=0.75",
                f"cylinder {s * x * 0.72:.2f} {h * 1.02:.2f} {z:.2f}  0.08 {h * 0.34:.2f} 0.08  0 0 {s * 52}  #e4decf taper=0.5",
            ]
    return l


def organ_cliff():
    c = "#4c4744"
    return [
        f"columns 0 -1 -5  9 3 13 1.15  {c} seed=3", f"columns -10 -1 -3.4  6.5 2 9.5 1.05  {c} seed=8", f"columns 10.5 -1 -3.4  6.5 2 10 1.1  {c} seed=5",
        "columns -4.6 -0.7 2.6  1.9 0.3 1.3 0.72  #3d3936 seed=12", "columns 7.2 -0.7 1.6  2.2 0.3 1.7 0.74  #3d3936 seed=15",
        "rock 13 0 4  2.4 1.6 2  #37332f seed=7 moss=#5f6f35", "rock -14 0 3  3 2.2 2.6  #37332f seed=9 moss=#5f6f35",
    ]


def organ_key(h):
    return [f"hex 0 {h / 2:.2f} 0  1.0 {h} 1.0  0 30 0  #6b625b glow=0", f"hex 0 {h + 0.05:.2f} 0  1.06 0.1 1.06  0 30 0  #8fe0ff glow=2.4"]


def standing_stone():
    return ["rock 0 0.55 0  1.0 1.6 0.85  #55504b seed=21 rough=0.22 moss=#66753a", "torus 0 0.72 0.42  0.46 0.46 0.3  0 0 0  #8fe0ff glow=1.6 tube=0.07"]


def niche(open_):
    return ["rock 0 1.0 0  2.3 2.5 1.5  #45403c seed=33 rough=0.2"] if not open_ else ["rock 1.7 0.4 0.8  1.6 1.0 1.4  #45403c seed=33 rough=0.25", "rock -1.5 0.3 0.9  1.1 0.8 1.2  #45403c seed=34 rough=0.25"]


def sea_stack(h, r, seed):
    """Weathered basalt standing in the surf: columns below, a broken crown, birds' white on the ledges."""
    q = rnd(seed)
    c = "#4a4542"
    l = [f"rock 0 {h * 0.30 - 6:.1f} 0  {r * 2.3:.1f} {h * 0.95:.1f} {r * 1.9:.1f}  {q.uniform(-4, 4):.0f} 0 {q.uniform(-5, 5):.0f}  {c} seed={seed} rough=0.3 detail=3 moss=#8b8f86",
         f"rock {r * 0.25:.1f} {h * 0.62 - 6:.1f} 0  {r * 1.35:.1f} {h * 0.72:.1f} {r * 1.2:.1f}  3 40 -4  {c} seed={seed + 1} rough=0.34 detail=3 moss=#a5a89c",
         f"rock {-r * 0.9:.1f} -4 {r * 0.4:.1f}  {r * 1.2:.1f} {h * 0.5:.1f} {r:.1f}  {c} seed={seed + 2} rough=0.34 detail=2 moss=#8b8f86"]
    for i in range(5):
        a = q.random() * 6.28
        l.append(f"rock {math.cos(a) * r * 1.7:.1f} -0.4 {math.sin(a) * r * 1.5:.1f}  {q.uniform(1.4, 3):.1f} {q.uniform(1, 2.4):.1f} {q.uniform(1.4, 3):.1f}  {c} seed={seed + 5 + i}")
    return l


def turf_house(front="#8d2f28", w=4.2, d=6.4, seed=1):
    turf, stone = "#4d6a2c", "#5d564e"
    l = [
        f"box 0 1.1 0  {w} 2.2 {d}  {stone}",
        f"roof 0 2.95 -0.1  {w + 1.5:.1f} 2.1 {d + 0.5:.1f}  {turf}",
        f"box 0 1.25 {d / 2 + 0.03:.2f}  {w - 0.5:.1f} 2.5 0.14  {front}",
        f"roof 0 3.0 {d / 2 + 0.1:.2f}  {w - 0.35:.1f} 1.75 0.16  {front}",
        f"box 0 1.0 {d / 2 + 0.12:.2f}  0.95 1.95 0.1  #ece5d3",
        f"box 0 0.95 {d / 2 + 0.16:.2f}  0.76 1.76 0.08  #3f5b52",
        f"box 1.18 1.45 {d / 2 + 0.12:.2f}  0.72 0.8 0.08  #ece5d3", f"box 1.18 1.45 {d / 2 + 0.16:.2f}  0.56 0.62 0.06  #ffd68c glow=1.8",
        f"box -1.18 1.45 {d / 2 + 0.12:.2f}  0.72 0.8 0.08  #ece5d3", f"box -1.18 1.45 {d / 2 + 0.16:.2f}  0.56 0.62 0.06  #ffd68c glow=1.8",
        f"box 0 2.95 {d / 2 + 0.2:.2f}  0.5 0.56 0.06  #ffd68c glow=1.8",
        "cylinder 0.8 4.0 -1.2  0.42 0.9 0.42  #6a5f55",
    ]
    r = rnd(seed)
    for s in (1, -1):
        for i in range(6):
            z = -d / 2 + 0.5 + i * (d - 1) / 5
            l.append(f"rock {s * (w / 2 + 0.35):.2f} 0.7 {z:.2f}  1.1 {1.5 + r.random() * 0.5:.2f} 1.35  {stone} seed={i + seed * 9} moss={turf}")
    return l


def church():
    return [
        "box 0 1.5 0  3.4 3 5.4  #26282b", "roof 0 3.9 0  4.1 1.9 5.9  #4d6a2c", "box 0 2.4 3.1  1.5 4.8 1.5  #26282b", "pyramid 0 5.6 3.1  1.7 1.9 1.7  #8d2f28",
        "box 0 6.9 3.1  0.08 0.8 0.08  #f0ead8", "box 0 7.0 3.1  0.4 0.08 0.08  #f0ead8", "box 0 1.1 3.9  0.86 1.9 0.1  #f0ead8", "box 0 2.9 3.9  0.46 0.7 0.1  #ffd68c glow=1.8",
        "box 1.73 1.7 0.8  0.06 0.9 0.5  #ffd68c glow=1.8", "box 1.73 1.7 -1.0  0.06 0.9 0.5  #ffd68c glow=1.8", "box -1.73 1.7 0.8  0.06 0.9 0.5  #ffd68c glow=1.8", "box -1.73 1.7 -1.0  0.06 0.9 0.5  #ffd68c glow=1.8",
    ]


def elf_rock():
    l = ["rock 0 0.6 0  2.6 2.2 2.2  #4f4a45 seed=44 moss=#5f7a33 rough=0.2"]
    for x, h, c in ((-0.36, 0.42, "#c0392b"), (0.05, 0.36, "#e0b23c"), (0.42, 0.4, "#3f7fae")):
        l += [f"box {x} {h / 2 + 0.02:.2f} 1.12  0.25 {h} 0.1  {c}", f"roof {x} {h + 0.1:.2f} 1.1  0.36 0.18 0.24  #5a3b28", f"box {x} {h * 0.62:.2f} 1.18  0.07 0.07 0.02  #ffe2a0 glow=2.5"]
    return l


def fence(n, step=2.0):
    l = []
    for i in range(n):
        l.append(f"box {i * step:.2f} 0.5 0  0.1 1.15 0.1  0 0 {(-1) ** i * 3}  #7a6a56")
        if i < n - 1:
            l += [f"box {(i + 0.5) * step:.2f} {y} 0  {step} 0.07 0.05  0 0 {(-1) ** i * 1.5}  #8a7a64" for y in (0.45, 0.85)]
    return l


def cairn(seed, lamp=False):
    r = rnd(seed)
    l = []
    y = 0
    for i in range(7):
        w = 1.05 - i * 0.12
        h = 0.34 - i * 0.02
        l.append(f"rock {(r.random() - 0.5) * 0.12:.2f} {y + h / 2:.2f} {(r.random() - 0.5) * 0.12:.2f}  {w:.2f} {h * 1.35:.2f} {w * 0.92:.2f}  0 {r.random() * 180:.0f} 0  #6a635b seed={seed * 10 + i} rough=0.18")
        y += h * 0.86
    l.append(f"crystal 0 {y - 0.05:.2f} 0  0.16 0.42 0.16  #9fe6ff glow=2.6")
    return l


def lantern():
    return [
        "box 0 0.85 0  0.09 1.7 0.09  #4b3b2e", "box 0.2 1.66 0  0.5 0.07 0.07  #4b3b2e", "box 0.4 1.55 0  0.03 0.2 0.03  #2c2c2c",
        "hex 0.4 1.28 0  0.26 0.34 0.26  #ffbe5c glow=4", "cone 0.4 1.51 0  0.36 0.14 0.36  #2c2c2c", "cylinder 0.4 1.09 0  0.3 0.05 0.3  #2c2c2c",
        "rock 0 0.05 0  0.8 0.4 0.7  #5a5550 seed=3", "rock 0.35 0.02 0.25  0.5 0.3 0.4  #5a5550 seed=5",
    ]


def troll(seed, gift=False):
    c, m = "#5a534c", "#5f6f35"
    l = [
        f"rock 0 1.5 0  2.0 2.9 1.6  {c} seed={seed} rough=0.24 moss={m}", f"rock 0 3.15 0.35  1.35 1.35 1.3  {c} seed={seed + 1} rough=0.22 moss={m}",
        f"rock 0 3.1 1.05  0.42 0.62 0.55  {c} seed={seed + 2}", f"box 0 3.42 0.98  0.95 0.16 0.24  8 0 0  {c}",
        "sphere 0.26 3.28 0.98  0.13 0.1 0.1  #ffd27a glow=1.6", "sphere -0.26 3.28 0.98  0.13 0.1 0.1  #ffd27a glow=1.6",
        f"rock 0.65 0.4 0.15  0.95 1.1 1.0  {c} seed={seed + 3}", f"rock -0.65 0.4 0.1  0.95 1.1 1.0  {c} seed={seed + 4}",
        f"rock -1.15 1.7 0.1  0.75 1.9 0.75  0 0 -10  {c} seed={seed + 5} moss={m}",
    ]
    if gift:
        l += [f"rock 1.0 1.95 0.75  0.7 0.7 1.8  12 0 0  {c} seed={seed + 6} moss={m}", f"rock 0.95 1.75 1.6  0.62 0.4 0.62  {c} seed={seed + 7}", "cylinder 0.95 2.14 1.62  0.2 0.46 0.2  #3f8f8a", "cylinder 0.95 2.42 1.62  0.17 0.12 0.17  #e9e2d2"]
    else:
        l += [f"rock 1.15 1.7 0.1  0.75 1.9 0.75  0 0 10  {c} seed={seed + 6} moss={m}"]
    return l


def crystals(seed, color, n=9, size=1.0, glow=1.0):
    r = rnd(seed)
    l = []
    for i in range(n):
        a = r.random() * 6.28
        d = r.random() * 0.8 * size
        h = (0.7 + r.random() * 1.6) * size * (1.2 - d / size * 0.6)
        l.append(f"crystal {math.cos(a) * d:.2f} -0.1 {math.sin(a) * d:.2f}  {0.28 * size:.2f} {h:.2f} {0.28 * size:.2f}  {math.sin(a) * d * 38 / size:.0f} 0 {-math.cos(a) * d * 38 / size:.0f}  {color} glow={glow} tip=0.28")
    return l


def shard():
    return ["crystal 0 -0.2 0  0.16 0.5 0.16  8 0 6  #ffe9a8 glow=1.6", "crystal 0.07 -0.18 0.04  0.1 0.32 0.1  -10 40 -20  #fff6d6 glow=1.6", "crystal -0.07 -0.18 0.02  0.1 0.28 0.1  14 80 24  #ffd98a glow=1.6"]


def stone_pedestal(color, glow, shape="rock"):
    l = ["rock 0 0.22 0  1.2 0.75 1.1  #4b4642 seed=61 moss=#5f6f35", "cylinder 0 0.58 0  0.62 0.05 0.62  #3a3632"]
    if shape == "crystal":
        l += [f"crystal 0 0.6 0  0.3 0.62 0.3  0 20 0  {color} glow={glow} tip=0.2", f"crystal 0.13 0.6 0.06  0.18 0.36 0.18  -14 60 -18  {color} glow={glow}", f"crystal -0.13 0.6 0.0  0.16 0.32 0.16  8 10 20  {color} glow={glow}"]
    elif shape == "hex":
        l += [f"hex 0 0.78 0  0.34 0.42 0.34  {color} glow={glow}"]
    else:
        l += [f"rock 0 0.78 0  0.46 0.42 0.42  {color} glow={glow} seed=17"]
    return l


def mud_rim(r, seed):
    q = rnd(seed)
    return [f"rock {math.cos(i / 14 * 6.283) * r:.2f} 0 {math.sin(i / 14 * 6.283) * r:.2f}  {0.9 + q.random() * 0.6:.2f} 0.5 {0.9 + q.random() * 0.5:.2f}  {q.choice(['#d8c69a', '#c99a5a', '#b87a4a', '#e6dcc0'])} seed={i + seed}" for i in range(14)]


def boardwalk(n):
    q = rnd(4)
    return [f"box 0 0.18 {-i * 0.42:.2f}  1.5 0.07 0.36  0 {(q.random() - 0.5) * 3:.1f} 0  {q.choice(['#8b7a63', '#7d6d58', '#958469'])}" for i in range(n)]


WALL = (9.5, 8.0, 1.5)  # half-axes of the pane of ice the ash years are caught in


def ash_wall():
    a, b, c = WALL
    return [f"rock 0 1.6 0  {a * 2} {b * 2} {c * 2}  #8fc9e6 seed=70 rough=0.05 detail=4 glow=0.16"]


def ash_layer(y, color, glow):
    a, b, c = WALL
    l = []
    for i in range(15):
        x = -3.5 + i * 0.5
        yy = y + math.sin(i * 0.7 + y) * 0.09
        z = c * math.sqrt(max(0.05, 1 - (x / a) ** 2 - ((yy - 1.6) / b) ** 2)) * 0.985
        l.append(f"box {x:.2f} {yy:.2f} {z:.2f}  0.56 {0.13 + 0.05 * math.sin(i * 2.1):.2f} 0.16  0 {math.degrees(math.atan2(x * c * c, z * a * a)):.0f} {math.cos(i * 0.7 + y) * 6:.1f}  {color} glow={glow}")
    return l


def stepping_stone(seed):
    return [f"rock 0 0.1 0  3.0 1.9 2.9  #2a2628 seed={seed} rough=0.1", f"cylinder 0 0.92 0  2.4 0.3 2.4  #3a3537"]


def cabin():
    wood, dark = "#5a3d2a", "#3a281c"
    return [
        f"box 0 1.25 0  5.2 2.5 4.0  {wood}", "roof 0 3.2 0  4.9 1.7 6.0  0 90 0  #4d6a2c",
        f"box 0 0.1 2.9  5.4 0.2 2.0  #7c6950", f"box -0.9 1.05 2.03  0.95 1.95 0.08  #b0392e", f"box 1.1 1.35 2.03  1.3 1.0 0.08  #ece5d3", "box 1.1 1.35 2.07  1.12 0.82 0.06  #ffd08a glow=2.4",
        "box -2.63 1.4 0  0.06 0.9 1.2  #ffd08a glow=2.4", "cylinder 1.7 3.9 -0.8  0.34 1.3 0.34  #54504b",
        f"box 2.5 1.1 3.7  0.1 2.1 0.1  {dark}", f"box -2.5 1.1 3.7  0.1 2.1 0.1  {dark}", f"box 0 2.12 3.7  5.2 0.1 0.1  {dark}",
        "sphere -2.2 1.95 3.7  0.2 0.26 0.2  #ffb84d glow=3", "sphere -1.1 1.95 3.7  0.2 0.26 0.2  #ffb84d glow=3", "sphere 0 1.95 3.7  0.2 0.26 0.2  #ffb84d glow=3", "sphere 1.1 1.95 3.7  0.2 0.26 0.2  #ffb84d glow=3", "sphere 2.2 1.95 3.7  0.2 0.26 0.2  #ffb84d glow=3",
        "box -3.4 0.5 1.4  1.2 1.0 1.8  #8a6a48", "cylinder 3.3 0.45 1.2  0.9 0.9 0.9  #6c5038",
    ]


def picnic():
    return [
        "box 0 0.72 0  1.5 0.08 0.8  #8a6d4d", "box 0.6 0.35 0  0.08 0.7 0.6  #6c543a", "box -0.6 0.35 0  0.08 0.7 0.6  #6c543a",
        "box 0 0.42 0.85  1.5 0.07 0.34  #8a6d4d", "box 0.6 0.2 0.85  0.08 0.4 0.3  #6c543a", "box -0.6 0.2 0.85  0.08 0.4 0.3  #6c543a",
        "cylinder -0.35 0.92 0.05  0.18 0.32 0.18  #37506a", "cylinder 0.1 0.82 0.18  0.1 0.12 0.1  #e9e2d2", "cylinder 0.4 0.82 -0.1  0.1 0.12 0.1  #b23a34", "box 0.1 0.78 -0.2  0.3 0.04 0.2  0 20 0  #c9a15a",
    ]


def lighthouse():
    r, w = "#d2452f", "#f2ead9"
    return [
        f"cylinder 0 3.2 0  3.4 6.4 3.4  {r} taper=0.86", f"cylinder 0 7.4 0  2.9 2.0 2.9  {w} taper=0.94", f"cylinder 0 9.4 0  2.7 2.0 2.7  {r} taper=0.94",
        "cylinder 0 10.55 0  3.5 0.3 3.5  #2e3034", "cylinder 0 11.5 0  1.7 1.6 1.7  #ffe6a8 glow=3", "cone 0 12.8 0  2.4 1.1 2.4  #2e3034", "box 0 1.1 1.68  0.9 2.1 0.2  #2e3034",
        "torus 0 11.1 0  3.3 3.3 3.3  90 0 0  #2e3034 tube=0.02", "box 3.2 1.1 -1  3.2 2.2 2.6  #f2ead9", "roof 3.2 2.9 -1  3.1 1.4 3.6  0 90 0  #d2452f",
    ]


def raccoon_den():
    return ["rock 0 1.1 -0.6  4.4 3.0 3.2  #4a4541 seed=81 moss=#5f7a33 rough=0.24", "sphere 0 0.55 0.75  1.5 1.3 0.6  #0c0a0a", "rock 1.3 0.2 1.0  1.0 0.7 0.8  #4a4541 seed=83", "rock -1.4 0.2 0.9  0.9 0.6 0.8  #4a4541 seed=85"]


def rock_variant(seed, color="#4d4843", moss="#5f6f35"):
    return [f"rock 0 0 0  1.5 1.0 1.25  {color} seed={seed} rough=0.34 moss={moss}"]


def fumarole_cone():
    return ["cone 0 0.35 0  2.6 1.1 2.6  #c9a35a", "rock 0.5 0.5 0.2  0.9 0.7 0.8  #e8d27a seed=2", "rock -0.4 0.55 -0.2  0.8 0.6 0.7  #d2b05a seed=6", "cylinder 0 0.86 0  0.5 0.1 0.5  #1c1613"]
