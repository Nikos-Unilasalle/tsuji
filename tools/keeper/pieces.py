"""What The Keeper's Memory is made of besides its Tripo models, cut in Blender as the pieces of the other boards are.

    python3 tools/keeper/matter.py FOLDER
    Blender -b --factory-startup -P tools/keeper/pieces.py -- FOLDER [name …]

Floors and things are squares of a Tile Board: 1 m a side, their top at 0. The four rooms go round a whole board: they are
opened up like a doll's house, since one looks in from above and from the south.
"""
import math
import pathlib
import sys

import bmesh
import bpy
from mathutils import Matrix, Vector

arguments = sys.argv[sys.argv.index("--") + 1:]
MATTER, names = pathlib.Path(arguments[0]).resolve(), arguments[1:]
sys.path.insert(0, str(pathlib.Path(__file__).parents[1] / "models"))
# Its helpers only: a name it does not know keeps it from saving its own pieces again.
sys.argv = [*sys.argv[:1], "--", "none"]
import pieces as kit  # noqa: E402
from pieces import faces_uv, join, keep, lathe, slab  # noqa: E402

kit.only = names
bpy.ops.wm.read_factory_settings(use_empty=True)
save = kit.save
known = {}


def m(picture, relief=None, rough=0.7, tint=0xFFFFFF, glow=0.0, metal=0.0, size=512):
    """A material wrapped in one of matter.py's pictures, or in a photograph of the other games ("oak", "plaster")."""
    key = (picture, relief, rough, tint, glow, metal, size)
    if key not in known:
        at = lambda name: None if name is None else str(MATTER / name) if (MATTER / f"{name}.jpg").exists() else name
        known[key] = made = kit.matter(picture, tint, at(picture), at(relief), rough, metal, size=size)
        if glow:
            tree = made.node_tree
            image = next(n for n in tree.nodes if n.type == "TEX_IMAGE")
            tree.links.new(image.outputs["Color"], tree.nodes["Principled BSDF"].inputs["Emission Color"])
            tree.nodes["Principled BSDF"].inputs["Emission Strength"].default_value = glow
    return known[key]


class Thing:
    """Parts and the materials they are made of, put together at the end."""

    def __init__(self):
        self.parts, self.matter = [], []

    def add(self, bm, material):
        if material not in self.matter:
            self.matter.append(material)
        for f in bm.faces:
            f.material_index = self.matter.index(material)
        self.parts.append(bm)
        return bm

    def plank(self, size, at, material, axis=0, edge=0.008, turn=None, scale=0.8, shift=(0, 0)):
        """A piece of wood whose grain runs along `axis`."""
        bm = slab(size, (0, 0, 0), edge)
        layer = bm.loops.layers.uv.verify()
        for f in bm.faces:
            out = max(range(3), key=lambda i: abs(f.normal[i]))
            rest = [i for i in range(3) if i != out]
            along = axis if axis in rest else rest[1]
            across = next(i for i in rest if i != along)
            for loop in f.loops:
                loop[layer].uv = loop.vert.co[across] * scale + shift[0], loop.vert.co[along] * scale + shift[1]
        if turn:
            bmesh.ops.rotate(bm, matrix=Matrix.Rotation(turn[1], 3, turn[0]), verts=bm.verts)
        bmesh.ops.translate(bm, vec=at, verts=bm.verts)
        return self.add(bm, material)

    def flat(self, size, at, material, edge=0.0, scale=1.0, shift=(0, 0)):
        """A block that takes its picture straight on from each side, where it stands in the room."""
        bm = slab(size, at, edge)
        faces_uv(bm, scale, shift)
        return self.add(bm, material)

    def turned(self, profile, at, material, steps=24, lie=None, scale=1.5):
        """Turned on the lathe; the picture goes round it."""
        bm = lathe(profile, steps)
        layer = bm.loops.layers.uv.verify()
        for f in bm.faces:
            angles = [math.atan2(l.vert.co.y, l.vert.co.x) / math.tau for l in f.loops]
            for loop, a in zip(f.loops, angles):
                r = math.hypot(loop.vert.co.x, loop.vert.co.y)
                if len(f.loops) > 4 or r < 0.001:
                    loop[layer].uv = loop.vert.co.x * scale, loop.vert.co.y * scale
                else:
                    loop[layer].uv = (a + (1 if max(angles) - a > 0.5 else 0)) * 2, loop.vert.co.z * scale
        if lie:
            bmesh.ops.rotate(bm, matrix=Matrix.Rotation(math.pi / 2, 3, lie), verts=bm.verts)
        bmesh.ops.translate(bm, vec=at, verts=bm.verts)
        return self.add(bm, material)

    def picture(self, wide, tall, at, material):
        """A picture on the north wall."""
        bm = bmesh.new()
        corners = [bm.verts.new((at[0] + x * wide / 2, at[1], at[2] + z * tall / 2)) for x, z in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
        f = bm.faces.new(corners)
        layer = bm.loops.layers.uv.verify()
        for loop, uv in zip(f.loops, ((0, 0), (1, 0), (1, 1), (0, 1))):
            loop[layer].uv = uv
        return self.add(bm, material)

    def skin(self, rings, material, scale=0.8, lying=True):
        """From one closed line to the next, each (points, height). `lying`: the grain follows the line."""
        bm = bmesh.new()
        layer = bm.loops.layers.uv.verify()
        lines = [[bm.verts.new((x, y, z)) for x, y in points] for points, z in rings]
        n, across = len(lines[0]), 0.0
        length = [0.0]
        for i in range(n):
            length.append(length[-1] + (lines[0][i].co - lines[0][(i + 1) % n].co).length)
        for a, b in zip(lines, lines[1:]):
            wide = sum((p.co - q.co).length for p, q in zip(a, b)) / n
            for i in range(n):
                j = (i + 1) % n
                f = bm.faces.new((a[i], a[j], b[j], b[i]))
                for loop, (u, v) in zip(f.loops, ((across, length[i]), (across, length[i + 1]), (across + wide, length[i + 1]), (across + wide, length[i]))):
                    loop[layer].uv = (u * scale, v * scale) if lying else (v * scale, u * scale)
            across += wide
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
        return self.add(bm, material)

    def tube(self, points, r, material, closed=True, sides=8, scale=2.0):
        """A rope, a rail: a round thing along points in space."""
        bm = bmesh.new()
        layer = bm.loops.layers.uv.verify()
        pts, n = [Vector(p) for p in points], len(points)
        rings, length = [], [0.0]
        for i, p in enumerate(pts):
            a, b = pts[(i - 1) % n] if closed or i else p, pts[(i + 1) % n] if closed or i < n - 1 else p
            along = (b - a).normalized()
            side = along.cross(Vector((0, 0, 1))).normalized() if abs(along.z) < 0.95 else Vector((1, 0, 0))
            up = side.cross(along)
            rings.append([bm.verts.new(p + (side * math.cos(math.tau * k / sides) + up * math.sin(math.tau * k / sides)) * r) for k in range(sides)])
            length.append(length[-1] + (pts[(i + 1) % n] - p).length)
        for i in range(n if closed else n - 1):
            for k in range(sides):
                f = bm.faces.new((rings[i][k], rings[i][(k + 1) % sides], rings[(i + 1) % n][(k + 1) % sides], rings[(i + 1) % n][k]))
                for loop, (u, v) in zip(f.loops, ((k, i), (k + 1, i), (k + 1, i + 1), (k, i + 1))):
                    loop[layer].uv = u / sides * 0.5, length[v] * scale
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
        return self.add(bm, material)

    def save(self, name, smooth=35):
        if names and name not in names:
            return
        save(name, keep(join(self.parts), name, self.matter, smooth))


FLOOR = [m(f"floor{i}", None, 0.55) for i in range(3)]
TEAK = [m(f"teak{i}", None, 0.5) for i in range(3)]
CREAK, WET = m("creak", None, 0.8), m("wet", None, 0.14)
WALNUT, MAHOGANY, VARNISH = m("walnut", None, 0.55), m("mahogany", None, 0.5), m("mahogany", None, 0.22)
WHITE, SAGE, GREEN, NAVY = (m(f"paint_{c}", None, 0.6) for c in ("white", "sage", "green", "navy"))
IRON, BRASS, OIL = m("iron", None, 0.55), m("brass", None, 0.3, metal=0.35), m("oil_red", None, 0.45)
TREAD, RUG, ROPE = m("tread", "tread_relief", 0.5), m("rug", "rug_relief", 0.98), m("rope", None, 0.95)
GAP = m("walnut", None, 0.95, 0x40342C)
GLAZE = [m("plaster", None, 0.25, c) for c in (0xE9DDC0, 0x6F9AB0, 0xB7533E, 0x8FA872)]
chalk = kit.matter("chalk", 0xFFF6E0, "plaster", None, 0.95, 0, 0.12)
TONES = (0, 2, 1, 0, 1, 2, 1)


def boards(woods, count, lift=0.0, nails=True, seed=0, whole=False):
    """A square of planks lying along x."""
    t, wide = Thing(), 1 / count
    t.plank((1, 1, 0.13), (0, 0, -0.115), GAP, 0, 0)
    for i in range(count):
        y = -0.5 + wide * (i + 0.5)
        up = lift * math.sin(i * 2.3 + 0.7)
        t.plank((0.997, wide - 0.012, 0.05), (0, y, -0.025 + up), woods[TONES[(i + seed) % 7] % len(woods)], 0, 0.005, ("Y", lift * 0.6 * math.cos(i * 1.9)), 1 if whole else 0.8, (y, 0) if whole else (i * 0.37 + seed * 0.29, i * 0.61 + seed * 0.43))
        for x in (-0.45, 0.45) if nails else ():
            for side in (-0.28, 0.28):
                t.turned([(0.008, 0), (0.0001, 0.003)], (x, y + side * wide, up + 0.001), IRON, 8)
    return t


boards(FLOOR, 5).save("keeper_floor")
# The same with other planks: two of a kind side by side would show.
boards(FLOOR, 5, seed=3).save("keeper_floor_b")
boards([CREAK], 4, 0.012).save("keeper_creak")
boards(TEAK, 5, nails=False).save("keeper_deck")
boards(TEAK, 5, nails=False, seed=3).save("keeper_deck_b")
# One picture for the whole square: a pool does not stop at the edge of a plank.
boards([WET], 5, nails=False, whole=True).save("keeper_wet")
t = Thing()
t.flat((0.985, 0.985, 0.12), (0, 0, -0.06), TREAD, 0.012, 1, (0.5, 0.5))
for x in (-0.44, 0.44):
    for y in (-0.44, 0.44):
        t.turned([(0.022, 0), (0.02, 0.008), (0.0001, 0.012)], (x, y, 0), IRON, 6)
t.save("keeper_grid", 40)

t = boards([CREAK], 4)
t.flat((0.97, 0.94, 0.02), (0, 0, 0.011), RUG, 0.006, 1 / 0.97, (0.5, 0.5))
for i in range(32):
    for side in (1, -1):
        t.tube([(-0.47 + 0.0303 * i, side * 0.465, 0.012), (-0.47 + 0.0303 * i + 0.006 * math.sin(i * 5), side * 0.495, 0.006)], 0.005, ROPE, False, 5)
t.save("keeper_rug")

t = Thing()
bm = lathe([(0.17, -0.45), (0.17, 0.45)], 36)
layer = bm.loops.layers.uv.verify()
for f in bm.faces:
    angles = [math.atan2(l.vert.co.y, l.vert.co.x) / math.tau for l in f.loops]
    for loop, a in zip(f.loops, angles):
        loop[layer].uv = loop.vert.co.z / 0.94 + 0.5, a + (1 if max(angles) - a > 0.5 else 0)
bmesh.ops.rotate(bm, matrix=Matrix.Rotation(math.pi / 2, 3, "Y"), verts=bm.verts)
bmesh.ops.translate(bm, vec=(0, 0, 0.17), verts=bm.verts)
t.add(bm, RUG)
for side in (1, -1):
    t.tube([(side * 0.452, (0.014 + 0.148 * i / 100) * math.cos(i / 100 * math.tau * 4.5), 0.17 + (0.014 + 0.148 * i / 100) * math.sin(i / 100 * math.tau * 4.5)) for i in range(101)], 0.009, ROPE, False, 6)
    for off in (-0.014, 0.014):
        t.tube([(side * 0.22 + off, 0.18 * math.cos(math.tau * i / 28), 0.17 + 0.18 * math.sin(math.tau * i / 28)) for i in range(28)], 0.013, ROPE)
t.save("keeper_roll", 60)

# The table: a thick worn top, an apron, four turned legs, a cloth with its bowl.
t = Thing()
for i in range(5):
    t.plank((0.9, 0.172, 0.05), (0, -0.352 + 0.176 * i, 0.6), FLOOR[TONES[i]], 0, 0.01, None, 0.9, (i * 0.3, i * 0.7))
for x, y, w, d, axis in ((0, 0.35, 0.72, 0.03, 0), (0, -0.35, 0.72, 0.03, 0), (0.35, 0, 0.03, 0.72, 1), (-0.35, 0, 0.03, 0.72, 1)):
    t.plank((w, d, 0.1), (x, y, 0.53), WALNUT, axis, 0.006)
for x in (1, -1):
    for y in (1, -1):
        t.turned([(0.03, 0), (0.026, 0.05), (0.036, 0.12), (0.03, 0.2), (0.042, 0.36), (0.034, 0.42), (0.044, 0.45), (0.044, 0.58)], (x * 0.35, y * 0.35, 0), WALNUT, 16)
t.flat((0.34, 0.94, 0.008), (0, 0, 0.629), m("linen_red", None, 0.95), 0.003, 1.4)
for side in (1, -1):
    t.flat((0.34, 0.008, 0.14), (0, side * 0.468, 0.562), m("linen_red", None, 0.95), 0.003, 1.4)
t.turned([(0.04, 0), (0.07, 0.012), (0.105, 0.05), (0.115, 0.075), (0.105, 0.075), (0.08, 0.035), (0.0001, 0.022)], (0, 0.02, 0.634), GLAZE[1], 28)
t.turned([(0.03, 0), (0.042, 0.01), (0.044, 0.075), (0.037, 0.075), (0.034, 0.02), (0.0001, 0.018)], (0.28, -0.2, 0.626), GLAZE[0], 20)
t.save("keeper_table", 40)

# What stands in the way: a barrel, a sea chest, a drum of lamp oil.
t = Thing()
ring = [(0.3, 0.02), (0.335, 0.14), (0.36, 0.28), (0.37, 0.42), (0.36, 0.56), (0.335, 0.7), (0.3, 0.82), (0.275, 0.82)]
bm, layer = bmesh.new(), None
bm.loops.layers.uv.verify()
for k in range(16):
    # A stave of its own width of the picture, a hair away from its neighbours.
    layer = bm.loops.layers.uv.verify()
    lines = [[bm.verts.new((r * math.cos(math.tau * (k + e) / 16), r * math.sin(math.tau * (k + e) / 16), h)) for e in (0.02, 0.5, 0.98)] for r, h in ring]
    for (a, (_, z0)), (b, (_, z1)) in zip(zip(lines, ring), zip(lines[1:], ring[1:])):
        for j in range(2):
            f = bm.faces.new((a[j], a[j + 1], b[j + 1], b[j]))
            for loop, (u, v) in zip(f.loops, ((j, z0), (j + 1, z0), (j + 1, z1), (j, z1))):
                loop[layer].uv = k * 0.37 + u * 0.06, v + k * 0.21
t.add(bm, m("teak2", None, 0.7))
t.turned([(0.28, 0.03), (0.33, 0.4), (0.27, 0.79), (0.0001, 0.791)], (0, 0, -0.01), GAP, 32)
for i in range(6):
    y = -0.225 + 0.09 * i
    t.plank((2 * math.sqrt(0.276 ** 2 - max(0, abs(y) - 0.0) ** 2), 0.084, 0.02), (0, y, 0.795), FLOOR[TONES[i]], 0, 0.004, None, 0.9, (i * 0.4, i * 0.3))
for r, h in ((0.325, 0.1), (0.361, 0.27), (0.361, 0.57), (0.325, 0.74)):
    t.turned([(r - 0.012, h - 0.028), (r + 0.004, h - 0.026), (r + 0.004, h + 0.026), (r - 0.012, h + 0.028)], (0, 0, 0), IRON, 48)
t.save("keeper_barrel", 30)

t = Thing()
for i in range(3):
    t.plank((0.88, 0.54, 0.135), (0, 0, 0.09 + 0.14 * i), GREEN, 0, 0.008, None, 0.8, (i * 0.3, i * 0.45))
for i in range(7):
    a = math.pi * (i + 0.5) / 7
    t.plank((0.9, 0.132, 0.03), (0, 0.27 * math.cos(a), 0.44 + 0.115 * math.sin(a)), GREEN, 0, 0.006, ("X", math.atan2(0.27 * math.cos(a) * 0.43, math.sin(a) * 1.0) * -1), 0.8, (i * 0.23, i * 0.31))
for x in (-0.32, 0.32):
    t.flat((0.06, 0.57, 0.43), (x, 0, 0.225), IRON, 0.006, 2)
    line = [(x, 0.295 * math.cos(math.pi * i / 16), 0.445 + 0.138 * math.sin(math.pi * i / 16)) for i in range(17)]
    for off in (-0.022, 0, 0.022):
        t.tube([(p[0] + off, p[1], p[2]) for p in line], 0.013, IRON, False, 6)
t.flat((0.13, 0.03, 0.15), (0, -0.285, 0.43), BRASS, 0.01, 3)
for side in (1, -1):
    t.tube([(side * 0.47, 0.1 * math.cos(math.pi * i / 10), 0.3 - 0.07 * math.sin(math.pi * i / 10)) for i in range(11)], 0.013, ROPE, False)
t.save("keeper_chest", 40)

t = Thing()
t.turned([(0.33, 0), (0.36, 0.03), (0.36, 0.06), (0.34, 0.08), (0.34, 0.4), (0.36, 0.42), (0.36, 0.46), (0.34, 0.48), (0.34, 0.8), (0.36, 0.82), (0.36, 0.86), (0.3, 0.89), (0.08, 0.93)], (0, 0, 0), OIL, 48, None, 1.0)
t.turned([(0.07, 0.9), (0.07, 0.99), (0.09, 1.0), (0.09, 1.03), (0.0001, 1.05)], (0, 0, 0), BRASS)
t.turned([(0.03, 0), (0.03, 0.12), (0.045, 0.13), (0.0001, 0.15)], (0, -0.33, 0.2), BRASS, 16, "X")
t.turned([(0.342, 0.52), (0.3425, 0.76)], (0, 0, 0), m("linen_red", None, 0.9), 48)
t.save("keeper_drum", 40)


def stroke(points, closed=True, wide=0.022, high=0.008):
    """A line of chalk along points of the floor."""
    bm = bmesh.new()
    n = len(points)
    sides = []
    for i, p in enumerate(points):
        a, b = points[(i - 1) % n] if closed or i else p, points[(i + 1) % n] if closed or i < n - 1 else p
        along = Vector((b[0] - a[0], b[1] - a[1])).normalized()
        across = Vector((-along.y, along.x)) * wide / 2
        sides.append([bm.verts.new((p[0] + s * across.x, p[1] + s * across.y, high)) for s in (1, -1)])
    for i in range(n if closed else n - 1):
        (a, b), (c, d) = sides[i], sides[(i + 1) % n]
        bm.faces.new((a, b, d, c))
    bm.normal_update()
    for f in bm.faces:
        if f.normal.z < 0:
            f.normal_flip()
    return bm


def rounded(w, d, r=0.05, at=(0, 0), steps=5):
    out = []
    for cx, cy, start in ((w / 2 - r, d / 2 - r, 0), (-w / 2 + r, d / 2 - r, 1), (-w / 2 + r, -d / 2 + r, 2), (w / 2 - r, -d / 2 + r, 3)):
        out += [(at[0] + cx + r * math.cos(math.pi / 2 * (start + k / steps)), at[1] + cy + r * math.sin(math.pi / 2 * (start + k / steps))) for k in range(steps + 1)]
    return out


def circle(r, at=(0, 0), steps=40):
    return [(at[0] + r * math.cos(math.tau * i / steps), at[1] + r * math.sin(math.tau * i / steps)) for i in range(steps)]


# Where things used to stand, drawn on the floor as they would be on a plan. North is up.
MARKS = {
    "table": [stroke(rounded(0.86, 0.86), wide=0.03), stroke(rounded(0.7, 0.7)), *[stroke([(-0.35, y), (0.35, y)], False, 0.012) for y in (-0.12, 0.12)]],
    "chair": [stroke(rounded(0.52, 0.46, 0.05, (0, -0.06)), wide=0.03), stroke([(-0.29, 0.27), (0.29, 0.27)], False, 0.06), *[stroke([(-0.18, y), (0.18, y)], False, 0.012) for y in (-0.16, -0.06, 0.04)]],
    "bed": [stroke(rounded(0.78, 0.94), wide=0.03), stroke(rounded(0.52, 0.2, 0.07, (0, 0.28))), stroke([(-0.37, 0.08), (0.37, 0.08)], False)],
    "cradle": [stroke(rounded(0.66, 0.46, 0.08), wide=0.03), *[stroke([(x + 0.05 * math.cos(math.pi * t / 8) * (1 if x > 0 else -1), -0.36 + 0.72 * t / 8) for t in range(9)], False, 0.03) for x in (-0.38, 0.38)],
               stroke([((0.1 if i % 2 == 0 else 0.042) * math.sin(math.tau * i / 10), (0.1 if i % 2 == 0 else 0.042) * math.cos(math.tau * i / 10)) for i in range(10)])],
    "nets": [stroke(rounded(0.86, 0.68, 0.03), wide=0.03), *[stroke([(-0.4 + 0.2 * k, -0.31), (-0.4 + 0.2 * k + 0.2, 0.31)], False, 0.012) for k in range(4)], *[stroke([(-0.2 + 0.2 * k, -0.31), (-0.4 + 0.2 * k, 0.31)], False, 0.012) for k in range(4)]],
    "sail": [stroke([(-0.3, -0.34), (0.32, -0.34), (-0.02, 0.4)], wide=0.03), stroke([(-0.02, 0.4), (-0.02, -0.34)], False, 0.014), stroke([(-0.17, 0.02), (0.13, 0.02)], False, 0.014)],
    "mirror": [stroke(circle(0.36), wide=0.03), stroke(circle(0.26)), stroke([(0.05, 0.16), (0.16, 0.05)], False), stroke(rounded(0.3, 0.1, 0.03, (0, -0.43)))],
}
for name, strokes in MARKS.items():
    save(f"keeper_mark_{name}", keep(join(strokes), name, [chalk], 40))

# ---------------------------------------------------------------------------------------------------- the rooms


def shell(name, paper, trim, window, panels, hole, seed):
    """Three papered walls round a floor of 6 × 5, their tops cut and capped with wood; a window to the north."""
    t, tall, thick = Thing(), 1.78, 0.14
    north = 2.5 + thick / 2 + 0.01
    low, high, top = 0.74, 1.46, tall - 0.18
    paper = m(paper, None, 0.9)
    for a, b in ((-3 - thick, hole[0]), (hole[1], 3 + thick)):
        t.flat((b - a, thick, tall), ((a + b) / 2, north, tall / 2 - 0.18), paper, 0, 0.95)
    middle, wide = (hole[0] + hole[1]) / 2, hole[1] - hole[0]
    t.flat((wide, thick, low + 0.18), (middle, north, (low - 0.18) / 2), paper, 0, 0.95)
    t.flat((wide, thick, top - high), (middle, north, (top + high) / 2), paper, 0, 0.95)
    # The window: what is outside, its bars, its frame, a sill, and curtains on a brass rod.
    t.picture(wide, high - low, (middle, north + 0.04, (low + high) / 2), m(window, None, 0.4, glow=0.55))
    for x, w in ((hole[0], 0.06), (middle, 0.035), (hole[1], 0.06)):
        t.plank((w, 0.17, high - low + 0.1), (x, north - 0.01, (low + high) / 2), trim, 2, 0.008)
    for z, h in ((low, 0.05), ((low + high) / 2 + 0.08, 0.03), (high, 0.07)):
        t.plank((wide + 0.14, 0.17, h), (middle, north - 0.01, z), trim, 0, 0.008)
    t.plank((wide + 0.3, 0.2, 0.045), (middle, north - 0.13, low - 0.03), WALNUT, 0, 0.012)
    t.tube([(hole[0] - 0.32, north - 0.17, high + 0.06), (hole[1] + 0.32, north - 0.17, high + 0.06)], 0.016, BRASS, False, 10)
    cloth = m("linen_red" if panels else "linen_blue", None, 0.95)
    for side, x0 in ((-1, hole[0] - 0.02), (1, hole[1] + 0.02)):
        t.turned([(0.0001, -0.03), (0.032, 0), (0.0001, 0.03)], (x0 + side * 0.31, north - 0.17, high + 0.06), BRASS, 14, "Y")
        bm = bmesh.new()
        layer = bm.loops.layers.uv.verify()
        lines = []
        for j in range(9):
            v = j / 8
            # Tied back at two thirds of the way down.
            pinch = 1 - 0.55 * math.exp(-((v - 0.66) / 0.2) ** 2)
            lines.append([bm.verts.new((x0 + side * (0.28 - (0.28 - 0.36 * u) * pinch) + side * 0.0, north - 0.17 + 0.026 * math.sin(u * math.tau * 4.5) * (0.6 + 0.4 * pinch), high + 0.05 - v * 0.9)) for u in [k / 36 for k in range(37)]])
        for j, (a, b) in enumerate(zip(lines, lines[1:])):
            for k in range(36):
                f = bm.faces.new((a[k], a[k + 1], b[k + 1], b[k]))
                for loop, (u, v) in zip(f.loops, ((k, j), (k + 1, j), (k + 1, j + 1), (k, j + 1))):
                    loop[layer].uv = u / 36 * 0.9, v / 8 * 0.9
        t.add(bm, cloth)
    cut = lambda y: min(1, max(0, (2.5 - y) / 5)) * 0.84
    for side in (-1, 1):
        x = side * (3 + thick / 2 + 0.01)
        bm = t.flat((thick, 5 + thick, tall), (x, thick / 2, tall / 2 - 0.18), paper)
        for v in bm.verts:
            if v.co.z > 0.5:
                v.co.z -= cut(v.co.y)
        faces_uv(bm, 0.95)
        cap = t.plank((thick + 0.06, 5 + thick + 0.04, 0.05), (x, thick / 2, top + 0.02), WALNUT, 1, 0.01)
        rail = t.plank((0.035, 5, 0.05), (side * 2.985, 0, top - 0.06), trim, 1, 0.01)
        for bm in (cap, rail):
            for v in bm.verts:
                v.co.z -= cut(v.co.y)
        t.plank((0.03, 5, 0.13), (side * 2.985, 0, 0.065), trim, 1, 0.008)
        t.plank((thick + 0.06, 5 + 2 * thick, 0.16), (x, thick / 2, -0.25), WALNUT, 1, 0.02)
    t.plank((6 + 2 * thick + 0.06, thick + 0.06, 0.05), (0, north, top + 0.02), WALNUT, 0, 0.01)
    t.plank((6, 0.05, 0.07), (0, 2.485, top - 0.05), trim, 0, 0.015)
    t.plank((6, 0.03, 0.13), (0, 2.487, 0.065), trim, 0, 0.008)
    # The edge one sees from the south: a beam, and the ends of the joists under it.
    t.plank((6 + 2 * thick + 0.06, 0.12, 0.15), (0, -2.565, -0.09), WALNUT, 0, 0.015)
    for i in range(13):
        t.plank((0.12, 0.2, 0.14), (-3 + 0.5 * i, -2.54, -0.24), MAHOGANY, 1, 0.012, None, 0.8, (i * 0.3, 0))
    t.plank((6 + 2 * thick, 5 + thick, 0.1), (0, 0, -0.33), GAP, 0, 0.01)
    if panels:
        for i in range(30):
            t.plank((0.192, 0.022, 0.56), (-2.9 + 0.2 * i, 2.488, 0.4), SAGE, 2, 0.007, None, 0.9, (i * 0.31, i * 0.17))
        t.plank((6, 0.07, 0.045), (0, 2.47, 0.7 - 0.01), trim, 0, 0.012)
        for side in (-1, 1):
            for i in range(25):
                t.plank((0.022, 0.192, 0.56), (side * 2.988, -2.4 + 0.2 * i, 0.4), SAGE, 2, 0.007, None, 0.9, (i * 0.27, i * 0.13))
            t.plank((0.06, 5, 0.045), (side * 2.975, 0, 0.69), trim, 1, 0.012)
        # A shelf with its jars, and two pans under it.
        t.plank((1.5, 0.22, 0.04), (2.0, 2.38, 1.12), WALNUT, 0, 0.01)
        for x in (1.4, 2.6):
            t.plank((0.04, 0.18, 0.14), (x, 2.4, 1.04), WALNUT, 2, 0.01)
        for k, (x, r, h) in enumerate(((1.4, 0.07, 0.2), (1.6, 0.055, 0.15), (1.8, 0.075, 0.12), (2.03, 0.06, 0.22), (2.24, 0.08, 0.16), (2.46, 0.055, 0.19), (2.64, 0.06, 0.13))):
            t.turned([(r * 0.8, 0), (r, 0.02), (r, h * 0.7), (r * 0.6, h * 0.85), (r * 0.66, h * 0.9)], (x, 2.38, 1.14), GLAZE[k % 4], 22)
            t.turned([(r * 0.7, h * 0.9), (r * 0.7, h), (0.0001, h + 0.012)], (x, 2.38, 1.14), WALNUT, 18)
    else:
        for x, z, w, h, what in ((-2.35, 1.12, 0.62, 0.46, "boat"), (-1.45, 1.12, 0.62, 0.46, "tower"), (-0.55, 1.12, 0.62, 0.46, "gulls")):
            for dx, dz, sx, sz, axis in ((0, h / 2, w + 0.05, 0.05, 0), (0, -h / 2, w + 0.05, 0.05, 0), (w / 2, 0, 0.05, h, 2), (-w / 2, 0, 0.05, h, 2)):
                t.plank((sx, 0.04, sz), (x + dx, 2.475, z + dz), VARNISH, axis, 0.012)
            t.picture(w, h, (x, 2.48, z), m(f"picture_{what}", None, 0.6))
        # Pegs by the window, a shawl on one of them.
        t.plank((0.8, 0.03, 0.09), (2.45, 2.485, 1.2), WALNUT, 0, 0.01)
        for x in (2.15, 2.45, 2.75):
            t.turned([(0.014, 0), (0.012, 0.07), (0.022, 0.08), (0.0001, 0.095)], (x, 2.47, 1.2), BRASS, 12, "X")
    t.save(name)


shell("keeper_kitchen", "paper_kitchen", WHITE, "window_kitchen", True, (-0.95, 0.75), 1)
shell("keeper_bedroom", "paper_bedroom", WHITE, "window_bedroom", False, (0.45, 1.65), 2)


def outline(a, b, power, steps=96):
    out = []
    for i in range(steps):
        at = math.tau * i / steps
        c, s = math.cos(at), math.sin(at)
        r = (abs(c / a) ** power + abs(s / b) ** power) ** (-1 / power)
        out.append((r * c, r * s))
    return out


def boat(grow, stem=0.95, steps=96):
    """The line of the boat, wider by `grow`; the bow, to the east, is drawn out by `stem`."""
    return [(x + (stem * max(0, x / 4) ** 5 * max(0, 1 - abs(y) / 2.6) if x > 0 else 0), y) for x, y in outline(4.05 + grow, 2.95 + grow, 3, steps)]


dense = boat(-0.03, steps=1440)


def reach(y):
    """How far the deck goes west and east at y."""
    near = [x for x, yy in dense if abs(yy - y) < 0.02]
    return (min(near), max(near)) if near else None


def planked(t, woods, z, west=-9.0, east=9.0, hidden=False, tone=0):
    """Planks along x up to the line of the boat, cut where those of the board's squares are."""
    for row in range(-15, 15):
        y0, y1 = row * 0.2 - 0.094, row * 0.2 + 0.094
        a, b = reach(y0), reach(y1)
        if not a or not b:
            continue
        # As the planks of a square are numbered, so that one goes on into the other.
        i = (row + 2) % 5
        for cell in range(-5, 6):
            lo, hi = max(cell - 0.4985, west), min(cell + 0.4985, east)
            corners = [(max(lo, a[0]), y0), (min(hi, a[1]), y0), (min(hi, b[1]), y1), (max(lo, b[0]), y1)]
            if corners[1][0] - corners[0][0] < 0.02 or corners[2][0] - corners[3][0] < 0.02:
                continue
            y = (y0 + y1) / 2
            if hidden and abs(cell) <= 3 and abs(y) < 2.5 and not (abs(cell) == 3 and abs(y) > 1.5):
                continue
            bm = bmesh.new()
            layer = bm.loops.layers.uv.verify()
            f = bm.faces.new([bm.verts.new((x, yy, z)) for x, yy in corners])
            for loop in f.loops:
                loop[layer].uv = (loop.vert.co.y - y) * 0.8 + i * 0.37 + tone, (loop.vert.co.x - cell) * 0.8 + i * 0.61
            t.add(bm, woods[TONES[(i + tone) % 7] % len(woods)])


t = Thing()
middle = [(x * 0.01, y * 0.01) for x, y in boat(0)]
t.skin([(boat(0.0), -0.012), (middle, -0.012)], GAP)
planked(t, TEAK, 0.0, hidden=True)
# Inside: two strakes of white paint, a mahogany margin at their foot, and ribs.
t.skin([(boat(-0.16), 0.003), (boat(-0.02), 0.003), (boat(-0.02), 0.03), (boat(-0.16), 0.03), (boat(-0.16), 0.003)], VARNISH)
t.skin([(boat(-0.02), -0.02), (boat(0.02), 0.17)], WHITE)
t.skin([(boat(0.0), 0.17), (boat(0.05), 0.36)], WHITE)
line, inner = boat(0.05), boat(-0.05)
for i in range(0, 96, 3):
    (x, y), (ax, ay), (bx, by) = inner[i], inner[i - 1], inner[(i + 1) % 96]
    bm = t.plank((0.075, 0.055, 0.37), (0, 0, 0), VARNISH, 2, 0.01, None, 0.8, (i * 0.3, 0))
    bmesh.ops.rotate(bm, matrix=Matrix.Rotation(math.atan2(by - ay, bx - ax), 3, "Z"), verts=bm.verts)
    bmesh.ops.translate(bm, vec=(x, y, 0.185), verts=bm.verts)
# The gunwale, varnished, with a brass band and a rope to fend off with.
t.skin([(boat(-0.1), 0.36), (boat(-0.1), 0.405), (boat(-0.08), 0.42), (boat(0.2), 0.42), (boat(0.22), 0.405), (boat(0.22), 0.36), (boat(-0.1), 0.36)], VARNISH)
t.skin([(boat(0.04), 0.4225), (boat(0.075), 0.4225)], BRASS)
t.tube([(x, y, 0.32) for x, y in boat(0.25)], 0.045, ROPE, True, 8, 1.2)
# Outside: strakes lapped one over the next, a white one on top.
at, z = 0.2, 0.36
for k, (narrow, down) in enumerate(((0.03, 0.2), (0.07, 0.24), (0.14, 0.28), (0.26, 0.3), (0.42, 0.3), (0.6, 0.28))):
    stem = lambda n: 0.95 - 0.13 * n
    t.skin([(boat(at, stem(k)), z), (boat(at - narrow * 0.5, stem(k + 0.5)), z - down * 0.5), (boat(at - narrow, stem(k + 1)), z - down), (boat(at - narrow - 0.03, stem(k + 1)), z - down)], WHITE if k == 0 else NAVY)
    at, z = at - narrow - 0.025, z - down
# A little deck at the bow with its beam, a bollard, a coil of rope and a lamp; a seat and the tiller at the stern.
planked(t, [MAHOGANY, VARNISH], 0.3, west=3.72, tone=3)
t.plank((0.09, 4.3, 0.3), (3.69, 0, 0.16), VARNISH, 1, 0.015)
t.turned([(0.09, 0), (0.09, 0.02), (0.055, 0.04), (0.05, 0.16), (0.085, 0.2), (0.085, 0.23), (0.0001, 0.25)], (4.42, 0, 0.3), VARNISH, 20)
t.turned([(0.052, 0.09), (0.058, 0.1), (0.052, 0.11)], (4.42, 0, 0.3), BRASS, 20)
coil = []
for i in range(230):
    a = i / 24 * math.tau
    lap = i / 230 * 3
    r = 0.11 + 0.042 * ((i / 24) % 3.2)
    coil.append((4.02 + r * math.cos(a), 0.72 + r * math.sin(a), 0.335 + 0.045 * int(lap)))
t.tube(coil, 0.024, ROPE, False, 7, 1.6)
t.tube([(4.26, 0.72, 0.33), (4.4, 0.5, 0.33), (4.46, 0.2, 0.36), (4.36, 0.02, 0.42), (4.42, -0.07, 0.42), (4.5, 0.02, 0.43), (4.42, 0.07, 0.44)], 0.022, ROPE, False, 7, 1.6)
t.turned([(0.08, 0), (0.08, 0.02), (0.05, 0.03), (0.055, 0.05)], (4.0, -0.75, 0.3), BRASS, 20)
t.turned([(0.05, 0.05), (0.066, 0.12), (0.05, 0.2)], (4.0, -0.75, 0.3), m("window_kitchen", None, 0.3, 0xFFD9A0, 1.4), 20)
t.turned([(0.06, 0.2), (0.075, 0.21), (0.03, 0.26), (0.02, 0.29), (0.0001, 0.3)], (4.0, -0.75, 0.3), BRASS, 20)
planked(t, [MAHOGANY, VARNISH], 0.26, east=-3.6, tone=3)
t.plank((0.06, 3.9, 0.24), (-3.58, 0, 0.13), VARNISH, 1, 0.012)
t.tube([(-4.15, 0, 0.45), (-3.9, 0, 0.52), (-3.55, 0.03, 0.54), (-3.3, 0.05, 0.53)], 0.028, VARNISH, False, 10)
t.turned([(0.0001, -0.03), (0.036, 0), (0.0001, 0.04)], (-3.28, 0.05, 0.53), BRASS, 14, "Y")
# Two oars shipped along the north side, and the rowlocks.
for k in (0, 1):
    y = 2.72 + 0.1 * k
    t.tube([(-2.1 + 0.25 * k, y, 0.46), (1.5 + 0.25 * k, y + 0.03, 0.46)], 0.024, TEAK[1], False, 10)
    t.plank((0.66, 0.13, 0.022), (1.8 + 0.25 * k, y + 0.03, 0.46), TEAK[1], 0, 0.01)
for x in (-1.6, 1.6):
    for side in (1, -1):
        t.tube([(x + 0.05 * math.cos(math.pi * (1 + i / 10)), side * 2.98, 0.5 + 0.055 * math.sin(math.pi * (1 + i / 10)) + (0.06 if i in (0, 10) else 0)) for i in range(11)], 0.012, BRASS, False)
t.save("keeper_boat")

# The top of the lighthouse, by itself in the dark: plates round the floor, the edge of the gallery and its rails.
gallery = lambda grow: outline(4.0 + grow, 2.95 + grow, 3)
t = Thing()
bm = bmesh.new()
f = bm.faces.new([bm.verts.new((x, y, -0.006)) for x, y in gallery(0.36)])
bm.normal_update()
faces_uv(bm, 1, (0.5, 0.5))
t.add(bm, TREAD)
t.skin([(gallery(0.3), 0.0), (gallery(0.3), 0.05), (gallery(0.37), 0.05), (gallery(0.4), 0.03), (gallery(0.4), -0.18), (gallery(0.2), -0.24)], IRON, 0.8)
t.skin([(gallery(0.402), -0.04), (gallery(0.415), -0.055), (gallery(0.415), -0.085), (gallery(0.402), -0.1)], BRASS)
line = gallery(0.33)
for z, r, what in ((0.24, 0.014, IRON), (0.44, 0.014, IRON), (0.66, 0.032, BRASS)):
    t.tube([(x, y, z) for x, y in line], r, what, True, 10, 1)
for i in range(0, 96, 4):
    t.turned([(0.045, 0.04), (0.045, 0.06), (0.022, 0.08), (0.018, 0.38), (0.03, 0.4), (0.03, 0.42), (0.018, 0.44), (0.018, 0.62), (0.04, 0.65), (0.042, 0.69), (0.0001, 0.73)], (*line[i], 0), BRASS if i % 12 == 0 else IRON, 14)
bm = bmesh.new()
f = bm.faces.new([bm.verts.new((x, y, -0.24)) for x, y in reversed(gallery(0.2))])
bm.normal_update()
faces_uv(bm, 1, (0.5, 0.5))
t.add(bm, IRON)
t.save("keeper_lantern", 40)
