"""The plan of the minigolf: where everything is. x goes east, z south, y up; the meadow is about 0.

Shared by pieces.py, which builds it, gen_minigolf.py, which wires it, and the tests, which read the tees and the cups.
"""
import math

import numpy as np
import shapely

BALL, CUP = 0.1, 0.2
FELT = 0.25          # the felt of the meadow, above the grass
TERRACE = 1.75       # the felt in front of the mill
LOOP_R, LOOP_OFF, LOOP_X = 0.72, 1.2, -9.0
MILL = (8.0, -5.0)
BLADES = (10.2, 6.2, -5.0)
BLADE = 4.42
POND = (-15.5, 4.2)

HOLES = [
    dict(name="The Teapot", par=2, felt="green", tee=(9.0, 12.9), cup=(0.8, 1.9), y=FELT, yaw=0),
    dict(name="The Mill", par=3, felt="rose", tee=(14.8, -5.0), cup=(-5.5, -5.75), y=TERRACE, yaw=90),
    dict(name="The Loop", par=3, felt="blue", tee=(-2.2, 11.0), cup=(-21.7, 9.0), y=FELT, yaw=90),
]


def smooth(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def curve(points, step=0.1):
    """A centripetal line through points."""
    p = [np.asarray(q, float) for q in points]
    p = [2 * p[0] - p[1], *p, 2 * p[-1] - p[-2]]
    out = []
    for a, b, c, d in zip(p, p[1:], p[2:], p[3:]):
        n = max(2, int(np.linalg.norm(c - b) / step))
        for t in np.linspace(0, 1, n, endpoint=False):
            out.append(0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t ** 3))
    return np.array([*out, p[-2]])


def rounded(shape, r):
    """Corners taken round, in and out."""
    return shape.buffer(-r, quad_segs=10).buffer(2 * r, quad_segs=10).buffer(-r, quad_segs=10)


S_LINE = curve([(9, 13.7), (9, 9.6), (7.4, 7.4), (4.2, 7.2), (1.5, 6.2), (0.8, 3.6), (0.8, 1.9)])
LANE1 = rounded(shapely.LineString(S_LINE).buffer(1.0, cap_style="flat").union(shapely.Point(0.8, 1.7).buffer(1.6, quad_segs=24)), 0.28)
LANE2 = rounded(shapely.box(-5.3, -5.85, 15.7, -4.15).union(shapely.Point(-5.3, -5).buffer(1.65, quad_segs=24)).union(shapely.Point(14.6, -5).buffer(1.25, quad_segs=24)), 0.24)
B_Z = 11.0 - LOOP_OFF
LANE3A = rounded(shapely.box(LOOP_X - 2, 10.5, -2.0, 11.5).union(shapely.Point(-2.2, 11).buffer(1.05, quad_segs=24)), 0.2).intersection(shapely.box(LOOP_X, 0, 10, 20))
LANE3B = rounded(shapely.box(-21, B_Z - 0.5, LOOP_X + 2, B_Z + 0.5).union(shapely.LineString(curve([(-18.2, B_Z), (-20.2, B_Z - 0.2), (-21.7, 9.0)])).buffer(0.75)).union(shapely.Point(-21.7, 9).buffer(1.75, quad_segs=24)), 0.25).intersection(shapely.box(-30, 0, LOOP_X, 20))
BRIDGE = (-18.9, -10.9)


def lane2_height(x):
    """Down from the terrace to the meadow, without a fold."""
    return FELT + (TERRACE - FELT) * smooth(-0.4, 4.6, np.asarray(x, float))


def noise(x, z, seed):
    def corner(i, j):
        v = np.sin(i * 127.1 + j * 311.7 + seed * 74.7) * 43758.5453
        return (v - np.floor(v)) * 2 - 1
    i, j = np.floor(x), np.floor(z)
    u, v = x - i, z - j
    u, v = u * u * (3 - 2 * u), v * v * (3 - 2 * v)
    return (corner(i, j) * (1 - u) + corner(i + 1, j) * u) * (1 - v) + (corner(i, j + 1) * (1 - u) + corner(i + 1, j + 1) * u) * v


def fbm(x, z, seed, octaves=4):
    return sum(noise(x * 2 ** o, z * 2 ** o, seed + o) * 0.5 ** (o + 1) for o in range(octaves))


def box_gap(x, z, x0, z0, x1, z1, r):
    """How far outside a rounded box: less than 0 inside."""
    dx, dz = np.abs(x - (x0 + x1) / 2) - (x1 - x0) / 2 + r, np.abs(z - (z0 + z1) / 2) - (z1 - z0) / 2 + r
    return np.hypot(np.maximum(dx, 0), np.maximum(dz, 0)) + np.minimum(np.maximum(dx, dz), 0) - r


CREEK = [(1.2, -16.5), (-3.2, -13.6), (-6.4, -11.2), (-8.6, -8.2), (-9.4, -5.0), (-10.4, -2.0)]
PATH = [curve(p, 0.3) for p in ([(12.5, 20), (12.3, 14), (11.6, 9.5), (8.4, 3.8), (4.4, 1.2), (3.4, -1.4), (-2.4, -1.5), (-4.4, 1.4), (-4.2, 6.4), (-0.4, 9.2), (1.6, 13.6), (5.4, 15.9), (12.3, 15.8)], [(12, 9.8), (17.4, 6.4), (18.4, -0.6), (17.6, -5.0)])]


def away(x, z, line):
    line = np.asarray(line, float)
    best, where = np.full(np.shape(x), 1e9), np.zeros(np.shape(x))
    for k, ((ax, az), (bx, bz)) in enumerate(zip(line, line[1:])):
        t = np.clip(((x - ax) * (bx - ax) + (z - az) * (bz - az)) / ((bx - ax) ** 2 + (bz - az) ** 2), 0, 1)
        d = np.hypot(x - ax - t * (bx - ax), z - az - t * (bz - az))
        where = np.where(d < best, (k + t) / (len(line) - 1), where)
        best = np.minimum(best, d)
    return best, where


def pond_gap(x, z):
    a = np.arctan2(z - POND[1], x - POND[0])
    return np.hypot((x - POND[0]) / 1.0, (z - POND[1]) / 1.28) - (6.6 + 0.5 * np.sin(a * 3 + 1) + 0.35 * np.sin(a * 5))


def ground(x, z):
    """The lie of the land."""
    x, z = np.asarray(x, float), np.asarray(z, float)
    h = 0.16 * fbm(x / 7, z / 7, 3)
    far = np.hypot(x + 3, z + 1)
    h = h + smooth(27, 52, far) * (3.4 + 3.2 * fbm(x / 21, z / 21, 9) + 0.07 * (far - 30))
    # The hill of the clock and the great tree, in two steps, and the terrace of the mill in front of it.
    rough = 0.55 * fbm(x / 2.6, z / 2.6, 20)
    hill = box_gap(x, z, -4.5, -24, 23, -8.1, 4.5) + rough
    h = h + (3.35 + 0.35 * fbm(x / 5, z / 5, 21) - h) * (1 - smooth(-0.35, 0.55, hill))
    top = np.hypot((x - 1) / 1.25, z + 19) - 5.2 + rough
    h = h + 1.5 * (1 - smooth(-0.5, 0.7, top))
    terrace = box_gap(x, z, 4.9, -12, 19.6, -2.6, 1.6) + 0.5 * rough
    h = np.where(z > -8.9, np.maximum(h, h + (TERRACE - 0.22 + 0.05 * fbm(x / 2, z / 2, 30) - h) * (1 - smooth(-0.3, 0.45, terrace))), h)
    # The pond, and the creek that falls into it.
    gap = pond_gap(x, z)
    h = h * smooth(-0.2, 2.4, gap) + (-1.35 - 0.3 * fbm(x / 3, z / 3, 40)) * (1 - smooth(-2.6, 0.5, gap)) - 0.1 * (1 - smooth(0, 1.2, gap))
    d, t = away(x, z, CREEK)
    h = h - (0.42 + 0.1 * fbm(x, z, 41)) * (1 - smooth(0.45, 1.25, d))
    # Flat under the lanes, and a hand below the felt.
    for shape, level in ((LANE1, 0.02), (LANE3A, 0.02), (shapely.box(-9.9, 8.9, -8.1, 12), 0.02), (shapely.Point(-21.7, 9).buffer(1.9), 0.02), (shapely.box(-7.1, -6.8, 4.3, -3.2), 0.0)):
        k = 1 - smooth(0.25, 1.5, shapely.distance(shape, shapely.points(x, z)))
        h = h * (1 - k) + level * k
    return h
