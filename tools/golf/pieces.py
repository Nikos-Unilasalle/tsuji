#!/usr/bin/env python3
"""Builds the minigolf: python3 tools/golf/pieces.py MATTER [name …]

MATTER is what matter.py painted. Two models are for the ball as much as for the eye: golf_felt (what it rolls on, all of
it looking up) and golf_rails (what it bounces off). The others are only to be seen, but for the blades.
"""
import math
import pathlib
import sys

import numpy as np
import shapely

import course as c
import kit
from kit import Thing, turn

kit.MATTER = pathlib.Path(sys.argv[1])
only = sys.argv[2:]
pieces = {}


def piece(make):
    pieces[make.__name__] = make
    return make


UP = np.array([0.0, 1, 0])
LANES = [(c.LANE1, "green", lambda x: np.full(np.shape(x), c.FELT)), (c.LANE2, "rose", c.lane2_height), (c.LANE3A, "blue", lambda x: np.full(np.shape(x), c.FELT)), (c.LANE3B, "blue", lambda x: np.full(np.shape(x), c.FELT))]


# -------------------------------------------------------------------------------------------------- what it rolls on
def loop_path(n=128):
    """Along the looping: where its middle is, and which way is up from it. Going west."""
    t = np.linspace(0, 1, n + 1)
    a, e = t * math.tau, t * t * (3 - 2 * t)
    p = np.stack([c.LOOP_X - c.LOOP_R * np.sin(a), c.FELT + c.LOOP_R - c.LOOP_R * np.cos(a), 11 - c.LOOP_OFF * e], 1)
    return p, np.stack([np.sin(a), np.cos(a), np.zeros_like(a)], 1)


@piece
def golf_felt():
    t = Thing()
    for (shape, colour, height), cup in zip(LANES, [0, 1, None, 2]):
        level = lambda x, z, h=height: h(x)
        if cup is not None:
            hole = c.HOLES[cup]["cup"]
            shape = shape.difference(shapely.Point(hole).buffer(c.CUP, quad_segs=12))
            y = float(height(hole[0]))
            # The cup: its wall looks inwards, its bottom up.
            t.lathe("brass", [(0, y - 0.3), (c.CUP - 0.01, y - 0.3), (c.CUP, y - 0.02), (c.CUP, y)][::-1], 48, (hole[0], 0, hole[1]), turn(math.tau / 96 * 0), 1)
        x0, _, x1, _ = shape.bounds
        cuts = [x0 - 1, *np.linspace(-0.5, 4.7, 44), x1 + 1] if colour == "rose" else [x0 - 1, x1 + 1]
        for a, b in zip(cuts, cuts[1:]):
            part = shape.intersection(shapely.box(a, -40, b, 40))
            if not part.is_empty:
                t.plate(colour, part, level, 0.42, smooth=60)
    p, up = loop_path()
    half = 0.5
    points = np.stack([p + [0, 0, -half], p + [0, 0, half]], 1).reshape(-1, 3)
    run = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(p, axis=0), axis=1))]) * 0.42
    f = kit.grid(len(p), 2)
    n = np.cross(points[f[0, 1]] - points[f[0, 0]], points[f[0, 2]] - points[f[0, 0]])
    t.add("blue", points, np.stack([np.repeat(run, 2), np.tile([0, 0.42], len(p))], 1), f if n[1] > 0 else f[:, ::-1], 60)
    t.save("golf_felt")


# ------------------------------------------------------------------------------------------------ what it bounces off
# A beam of varnished wood, seen from behind it: in at the felt, over, and down outside.
RAIL = [(0, -0.06), (0, 0.155), (0.012, 0.185), (0.035, 0.2), (0.135, 0.2), (0.158, 0.185), (0.17, 0.155), (0.17, -0.1), (0.02, -0.1)]


def edges(shape, leave=None):
    """The outline of a lane as open or closed lines, the lane always on the same side."""
    ring = shapely.geometry.polygon.orient(shape).exterior
    line = ring if leave is None else shapely.line_merge(ring.difference(leave))
    for l in getattr(line, "geoms", [line]):
        closed = l.is_closed
        n = max(8, int(l.length / 0.11))
        pts = np.array([l.interpolate(k / n, normalized=True).coords[0] for k in range(n if closed else n + 1)])
        if closed:
            ahead = np.roll(pts, -1, 0) - np.roll(pts, 1, 0)
        else:
            ahead = np.gradient(pts, axis=0)
        ahead /= np.linalg.norm(ahead, axis=1, keepdims=True)
        out = np.stack([ahead[:, 1], -ahead[:, 0]], 1)
        if shape.buffer(-0.001).contains(shapely.Point(pts[len(pts) // 2] + out[len(pts) // 2] * 0.03)):
            out = -out
        yield pts, out, closed


def along(t, matter, shape, height, profile, leave=None, scale=0.45, seams=None, flip=False):
    for pts, out, closed in edges(shape, leave):
        y = height(pts[:, 0])
        path = np.column_stack([pts[:, 0], y, pts[:, 1]])
        side = np.column_stack([out[:, 0], np.zeros(len(out)), out[:, 1]])
        up = np.tile(UP, (len(path), 1))
        # Which way round the profile is seen depends on which way the line goes.
        ahead = path[1] - path[0]
        drawn = np.asarray(profile, float)
        if (np.dot(np.cross(up[0], ahead), side[0]) > 0) != flip:
            drawn = drawn[::-1]
        drawn = np.vstack([drawn, drawn[:1]])
        if seams is None:
            t.sweep(matter, path, side, up, drawn, scale, closed, smooth=50)
            continue
        # Lengths of timber, a hair apart, none with the same grain.
        whole = np.vstack([path, path[:1]]) if closed else path
        s2, u2 = (np.vstack([v, v[:1]]) if closed else v for v in (side, up))
        long = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(whole, axis=0), axis=1))])
        k = max(1, round(long[-1] / seams))
        for i in range(k):
            a, b = long[-1] * i / k, long[-1] * (i + 1) / k
            at = np.unique(np.concatenate([[a + 0.004, b - 0.004], long[(long > a + 0.02) & (long < b - 0.02)]]))
            w, s, u = (np.stack([np.interp(at, long, v[:, j]) for j in range(3)], 1) for v in (whole, s2, u2))
            s /= np.linalg.norm(s, axis=1, keepdims=True)
            t.sweep(matter, w, s, u, drawn, scale, False, smooth=50, shift=(i * 0.377) % 1)


SLOT = shapely.box(c.BLADES[0] - 0.085, -9, c.BLADES[0] + 0.085, -1)
LOOP_END = shapely.box(c.LOOP_X - 0.02, 0, c.LOOP_X + 0.02, 20)


@piece
def golf_rails():
    t = Thing()
    for (shape, _, height), leave in zip(LANES, [None, SLOT, LOOP_END, LOOP_END]):
        along(t, "rail", shape, height, RAIL, leave, seams=1.7)
        along(t, "beam", shape, height, [(0.012, -0.09), (0.012, 0.17), (0.04, 0.188), (0.13, 0.188), (0.158, 0.16), (0.158, -0.09)], leave)
    # The looping: a rail on each side, and its back of bent planks.
    p, up = loop_path()
    for s in (-1, 1):
        side = np.tile([0, 0, float(s)], (len(p), 1))
        profile = np.array([(0, -0.07), (0, 0.13), (0.015, 0.15), (0.07, 0.15), (0.085, 0.13), (0.085, -0.07), (0, -0.07)])
        ahead = p[1] - p[0]
        if np.dot(np.cross(up[0], ahead), side[0]) > 0:
            profile = profile[::-1]
        t.sweep("rail", p + side * 0.5, side, up, profile, 0.45, smooth=50)
    t.sweep("beam", p, np.tile([0, 0, 1.0], (len(p), 1)), up, np.array([(-0.5, -0.012), (0.5, -0.012), (0.5, -0.05), (-0.5, -0.05), (-0.5, -0.012)]), 0.5, smooth=50)
    n = 32
    for i in range(n):
        a, b = i * 4, i * 4 + 4
        q = p[a:b + 1].copy()
        q[0] += (q[1] - q[0]) * 0.12
        q[-1] += (q[-2] - q[-1]) * 0.12
        t.sweep("beam", q, np.tile([0, 0, 1.0], (len(q), 1)), up[a:b + 1], np.array([(-0.56, -0.03), (0.56, -0.03), (0.56, -0.075), (-0.56, -0.075), (-0.56, -0.03)]), 0.5, smooth=30, shift=i * 0.31)
    t.save("golf_rails")


# --------------------------------------------------------------------------------------------------- what carries them
@piece
def golf_walls():
    """Dry stone under the lanes, the carpentry of the bridge, the mill's foot and its tunnel."""
    t = Thing()
    stone = [(0.02, -0.1), (0.15, -0.1), (0.165, -0.13), (0.21, -0.7), (0.02, -0.7)]
    bridge = shapely.box(c.BRIDGE[0], 7, c.BRIDGE[1], 10.6)
    for (shape, colour, height), leave in zip(LANES, [None, None, LOOP_END, shapely.union(LOOP_END, bridge)]):
        if colour != "rose":
            along(t, "masonry", shape, height, stone, leave, 0.5)
    # Under the slope the wall goes down to the meadow, however high the lane is.
    for pts, out, _ in edges(c.LANE2):
        y = c.lane2_height(pts[:, 0])
        foot = np.where(pts[:, 0] < 5.6, -0.3, 1.0)
        for (d0, e0), (d1, e1) in [((0.15, -0.1), (0.24, None))]:
            a = np.column_stack([pts[:, 0] + out[:, 0] * d0, y + e0, pts[:, 1] + out[:, 1] * d0])
            b = np.column_stack([pts[:, 0] + out[:, 0] * d1, foot, pts[:, 1] + out[:, 1] * d1])
            a, b = np.vstack([a, a[:1]]), np.vstack([b, b[:1]])
            run = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(a, axis=0), axis=1))]) * 0.5
            points = np.stack([a, b], 1).reshape(-1, 3)
            uv = np.stack([np.stack([run, -a[:, 1] * 0.5], 1), np.stack([run, -b[:, 1] * 0.5], 1)], 1).reshape(-1, 2)
            f = kit.grid(len(a), 2)
            g = np.cross(points[f[0, 1]] - points[f[0, 0]], points[f[0, 2]] - points[f[0, 0]])
            t.add("masonry", points, uv, f if g @ [out[0, 0], 0, out[0, 1]] > 0 else f[:, ::-1], 40)
    # The bridge: planks across, two bowed beams, posts in the water.
    x0, x1 = c.BRIDGE
    for i, x in enumerate(np.arange(x0 + 0.1, x1, 0.235)):
        t.block("beam", (0.215, 0.05, 1.62), (x, c.FELT - 0.135, c.B_Z), turn(0.012 * math.sin(i * 7)), 0.012, 0.5, grain=2)
    for s in (-1, 1):
        x = np.linspace(x0 - 0.2, x1 + 0.2, 40)
        bow = c.FELT - 0.3 - 0.5 * ((x - (x0 + x1) / 2) / ((x1 - x0) / 2)) ** 2 * 0.7
        path = np.column_stack([x, bow, np.full(40, c.B_Z + s * 0.62)])
        box = [(-0.07, -0.13), (-0.07, 0.13), (0.07, 0.13), (0.07, -0.13), (-0.07, -0.13)]
        t.sweep("beam", path, np.tile([0, 0, 1.0], (40, 1)), np.tile(UP, (40, 1)), box[::-1], 0.5, smooth=30)
        for x in np.linspace(x0 + 0.9, x1 - 0.9, 5):
            t.lathe("beam", [(0, -2), (0.085, -2), (0.075, 0.02), (0.06, 0.05), (0, 0.06)], 12, (x, c.FELT - 0.1, c.B_Z + s * 0.72), None, 0.8)
        # Rope along the sides, from post to post.
        posts = np.linspace(x0 + 0.3, x1 - 0.3, 7)
        for x in posts:
            t.lathe("rail", [(0, -0.3), (0.04, -0.3), (0.04, 0.5), (0.052, 0.52), (0.052, 0.56), (0.03, 0.6), (0, 0.61)], 12, (x, c.FELT, c.B_Z + s * 0.78), None, 0.8)
        for a, b in zip(posts, posts[1:]):
            for k in range(8):
                u, v = k / 8, (k + 1) / 8
                sag = lambda w: 0.47 - 0.5 * w * (1 - w)
                t.rod("sandrope", (a + (b - a) * u, c.FELT + sag(u), c.B_Z + s * 0.78), (a + (b - a) * v, c.FELT + sag(v), c.B_Z + s * 0.78), 0.016, 6, 3)
    # What holds the looping up.
    for z in (11 + 0.72, c.B_Z - 0.72):
        for x in (-1, 1):
            foot, top = (c.LOOP_X + x * 1.25, -0.25, z), (c.LOOP_X + x * 0.66, c.FELT + 1.5, z)
            t.put(strut(foot, top, 0.11))
        t.block("beam", (1.62, 0.11, 0.09), (c.LOOP_X, c.FELT + 1.02, z), None, 0.015, 0.6)
        t.block("beam", (2.3, 0.12, 0.13), (c.LOOP_X, 0.06, z), None, 0.015, 0.6)
        for x, y in ((-0.8, 1.02), (0.8, 1.02), (-0.98, 0.1), (0.98, 0.1)):
            t.lathe("brass", [(0, 0), (0.035, 0), (0.03, 0.02), (0, 0.025)], 10, (c.LOOP_X + x, c.FELT + y if y > 1 else 0.06, z + math.copysign(0.06, z - 10.4)), turn(math.copysign(math.pi / 2, z - 10.4), "x"), 1)
    # The mill's foot, and the way through it.
    mx, mz = c.MILL
    y = c.TERRACE
    wide, high, deep = 3.9, 2.15, 3.0
    u = np.linspace(0, math.pi, 21)
    arch = [(-0.98, -0.8), *[(-0.98 * math.cos(a), 0.55 + 0.82 * math.sin(a)) for a in u], (0.98, -0.8)]
    wall = shapely.Polygon([(-wide / 2, -0.8), (-wide / 2 + 0.12, high), (wide / 2 - 0.12, high), (wide / 2, -0.8)]).difference(shapely.Polygon(arch))
    facing = turn(math.pi / 2)
    t.slab("masonry", wall, deep, (mx, y, mz), facing, 0.5)
    for end in (-1, 1):
        for k in range(13):
            a = math.pi * k / 12
            r = np.array([-math.cos(a) * (0.98 + 0.13), 0.55 + math.sin(a) * (0.82 + 0.13)])
            t.block("pale", (0.3, 0.255, 0.2), np.array([mx, y, mz]) + facing @ [r[0], r[1], end * (deep / 2 + 0.03)], facing @ turn(math.pi - a, "z"), 0.028, 0.6)
        for side in (-1, 1):
            for k in range(3):
                t.block("pale", (0.3 if k % 2 else 0.36, 0.25, 0.2), np.array([mx, y, mz]) + facing @ [side * 1.12, -0.08 + k * 0.26, end * (deep / 2 + 0.03)], facing, 0.028, 0.6)
            for k in range(8):
                t.block("pale", (0.42 if k % 2 else 0.28, 0.34, 0.28 if k % 2 else 0.42), np.array([mx, y, mz]) + facing @ [side * (wide / 2 - 0.13 - 0.006 * k), -0.5 + k * 0.36, end * (deep / 2 - 0.08)], facing, 0.035, 0.6)
    t.block("pale", (deep + 0.34, 0.13, wide + 0.2), (mx, y + high + 0.06, mz), None, 0.045, 0.5)
    for k in range(11):
        t.block("beam", (deep + 0.24, 0.07, 0.33), (mx, y + high + 0.15, mz + (k - 5) * 0.345), None, 0.014, 0.5)
    # On the side one sees first: a door for the miller, a lamp over it, a window on the other.
    for side in (1, -1):
        face = mz + side * (wide / 2 - 0.02)
        lean = turn(-side * 0.055, "x")
        if side > 0:
            for k in range(5):
                t.block("rail", (0.155, 1.18 + 0.06 * (1 - abs(k - 2) / 2) * 2, 0.07), (mx + (k - 2) * 0.16, y - 0.05 + 0.03 * (1 - abs(k - 2) / 2) * 2, face + 0.02), lean, 0.012, 0.7, grain=1)
            for h in (-0.4, 0.34):
                t.block("iron", (0.74, 0.06, 0.02), (mx, y - 0.02 + h, face + 0.07 - 0.02 * h), lean, 0.006, 1)
            t.lathe("brass", [(0, 0), (0.045, 0), (0.05, 0.03), (0.03, 0.05), (0, 0.055)], 12, (mx + 0.28, y - 0.05, face + 0.06), turn(math.pi / 2, "x"), 1)
            t.block("pale", (1.3, 0.12, 0.5), (mx, y - 0.72, face + 0.2), None, 0.03, 0.6)
        else:
            t.block("rail", (0.72, 0.72, 0.05), (mx, y + 0.35, face), lean, 0.01, 0.7)
        for k in range(7):
            a = math.pi * k / 6
            at = np.array([mx - math.cos(a) * 0.52, y + 0.58 + math.sin(a) * 0.36, face + 0.01 * side])
            t.block("pale", (0.2, 0.27, 0.16), at, turn(math.pi / 2 - a, "z"), 0.025, 0.6)
        for s2 in (-1, 1):
            for k in range(4):
                t.block("pale", (0.24 if k % 2 else 0.3, 0.27, 0.16), (mx + s2 * 0.53, y + 0.42 - k * 0.285, face + 0.02 * side), None, 0.025, 0.6)
        for x in (-1.05, 1.05):
            t.block("masonry", (0.34, 2.0, 0.34), (mx + x, y + 0.1, face + side * 0.06), lean, 0.03, 0.5)
            t.block("pale", (0.4, 0.1, 0.42), (mx + x, y + 1.12, face + side * 0.02), turn(side * 0.5, "x"), 0.02, 0.6)
    # The shaft of the blades, out of the tower.
    t.rod("beam", (mx + 0.6, c.BLADES[1], mz), (c.BLADES[0] - 0.1, c.BLADES[1], mz), 0.13, 14)
    t.rod("brass", (c.BLADES[0] - 0.3, c.BLADES[1], mz), (c.BLADES[0] - 0.2, c.BLADES[1], mz), 0.17, 18)
    t.save("golf_walls")


def strut(a, b, w):
    a, b = np.asarray(a, float), np.asarray(b, float)
    d = b - a
    long = np.linalg.norm(d)
    return Thing().put(Thing().block("beam", (w, long, w), edge=0.014, scale=0.6, grain=1), (a + b) / 2, turn(-math.atan2(d[0], d[1]), "z"))


@piece
def golf_blades():
    """Four sails of patched cloth on ladders of wood, about their hub, facing east."""
    t, arm = Thing(), Thing()
    arm.block("rail", (0.1, c.BLADE - 0.1, 0.1), (0, (c.BLADE + 0.1) / 2, 0), None, 0.015, 0.5, grain=1)
    low, high, wide = 1.15, c.BLADE - 0.06, 0.78
    for z in (wide, wide / 2):
        arm.block("rail", (0.035, high - low, 0.045), (0, (low + high) / 2, z), None, 0.008, 0.7, grain=1)
    for y in np.linspace(low, high, 11):
        arm.block("rail", (0.04, 0.045, wide + 0.06), (0, y - (0.02 if y > 4 else 0), wide / 2), None, 0.008, 0.7, grain=2)
    # The cloth fills a little with the wind.
    n, m = 14, 7
    y, z = np.meshgrid(np.linspace(low + 0.06, high - 0.1, n), np.linspace(0.05, wide - 0.02, m), indexing="ij")
    belly = 0.028 + 0.05 * np.sin((z / wide) * math.pi) * (0.6 + 0.4 * np.sin(y * 9) ** 2)
    points = np.stack([belly, y, z], -1).reshape(-1, 3)
    uv = np.stack([z.ravel() * 1.1, y.ravel() * 0.3], 1)
    f = kit.grid(n, m)
    got = np.cross(points[f[0, 1]] - points[f[0, 0]], points[f[0, 2]] - points[f[0, 0]])
    arm.add("cloth", points, uv, f if got[0] > 0 else f[:, ::-1], 60)
    for k in range(4):
        t.put(arm, spin=turn(k * math.pi / 2, "x"))
    hub = turn(-math.pi / 2, "z")
    t.lathe("rail", [(0, -0.12), (0.26, -0.12), (0.28, -0.08), (0.28, 0.08), (0.24, 0.13), (0, 0.13)], 24, spin=hub, scale=0.8)
    t.lathe("brass", [(0.17, 0.12), (0.17, 0.16), (0.1, 0.2), (0.05, 0.28), (0, 0.3)], 20, spin=hub, scale=1)
    t.save("golf_blades")


@piece
def golf_hull():
    """The same blades as the ball meets them: four plain boards."""
    t = Thing()
    for k in range(4):
        t.put(Thing().block("rail", (0.07, c.BLADE - 0.3, 0.84), (0, (c.BLADE + 0.3) / 2, 0.37), None, 0.004, 0.5), spin=turn(k * math.pi / 2, "x"))
    t.save("golf_hull")


# --------------------------------------------------------------------------------------------------------- small things
@piece
def golf_putter():
    """Its head at the origin, the face towards -z, the shaft up and a little back."""
    t = Thing()
    t.block("iron", (0.34, 0.085, 0.075), (0.02, 0.05, 0.0), None, 0.018, 1)
    t.block("brass", (0.27, 0.05, 0.02), (0.02, 0.05, -0.036), None, 0.006, 1)
    t.rod("iron", (-0.1, 0.08, 0.02), (-0.1, 0.18, 0.03), 0.022, 12)
    t.rod("iron", (-0.1, 0.17, 0.03), (-0.34, 1.42, 0.3), 0.014, 12)
    d = np.array([-0.24, 1.25, 0.27])
    t.rod("rail", np.array([-0.34, 1.42, 0.3]) - d * 0.02, np.array([-0.34, 1.42, 0.3]) + d * 0.32, 0.027, 14, 2)
    t.save("golf_putter")


def flag(n):
    def make():
        t = Thing()
        t.lathe("pole", [(0, -0.28), (0.014, -0.28), (0.012, 1.72), (0.03, 1.74), (0.035, 1.775), (0.02, 1.81), (0, 1.82)], 10, scale=1)
        u, v = np.meshgrid(np.linspace(0, 1, 15), np.linspace(0, 1, 7), indexing="ij")
        long = 0.62
        points = np.stack([0.014 + u * long, 1.68 - v * 0.36 * (1 - 0.35 * u) - 0.03 * u, 0.055 * np.sin(u * 7) * u], -1).reshape(-1, 3)
        t.add(f"flag{n}", points, np.stack([u.ravel(), v.ravel()], 1), kit.grid(15, 7), 60)
        t.save(f"golf_flag{n}")
    make.__name__ = f"golf_flag{n}"
    return piece(make)


for i in (1, 2, 3):
    flag(i)


@piece
def golf_lamp():
    t = Thing()
    t.lathe("iron", [(0, 0), (0.16, 0), (0.16, 0.06), (0.11, 0.1), (0.1, 0.22), (0.055, 0.3), (0.042, 0.4), (0.04, 1.2), (0.06, 1.24), (0.06, 1.28), (0.035, 1.34), (0.032, 2.05), (0.07, 2.1), (0.12, 2.14), (0, 2.15)], 16, scale=1)
    t.lathe("lamp", [(0.07, 2.15), (0.125, 2.47), (0, 2.47)], 6, scale=1, smooth=20)
    for k in range(6):
        a = k * math.tau / 6
        t.rod("iron", (0.08 * math.cos(a), 2.14, 0.08 * math.sin(a)), (0.137 * math.cos(a), 2.48, 0.137 * math.sin(a)), 0.011, 6)
    t.lathe("iron", [(0.17, 2.47), (0.18, 2.5), (0.1, 2.6), (0.05, 2.63), (0.03, 2.7), (0.04, 2.73), (0, 2.79)], 6, scale=1, smooth=25)
    for s in (-1, 1):
        t.rod("iron", (0, 1.92, 0), (s * 0.26, 1.94, 0), 0.016, 8)
        t.lathe("brass", [(0, -0.03), (0.025, 0), (0, 0.03)], 10, (s * 0.27, 1.94, 0))
    t.save("golf_lamp")


@piece
def golf_bench():
    t = Thing()
    for k, z in enumerate((-0.17, -0.055, 0.06, 0.175)):
        t.block("rail", (1.5, 0.035, 0.1), (0, 0.45, z), None, 0.01, 0.6)
    for k, y in enumerate((0.62, 0.74, 0.86)):
        t.block("rail", (1.5, 0.1, 0.03), (0, y, -0.245 - k * 0.03), turn(-0.24, "x"), 0.01, 0.6)
    for x in (-0.62, 0.62):
        for z0, z1 in ((0.22, 0.17), (-0.26, -0.2)):
            t.rod("iron", (x, 0, z0), (x, 0.44, z1), 0.022, 8)
        t.rod("iron", (x, 0.42, -0.2), (x, 0.92, -0.335), 0.02, 8)
        t.rod("iron", (x, 0.42, -0.22), (x, 0.42, 0.2), 0.018, 8)
        a = [(x, 0.44, 0.19), (x, 0.58, 0.2), (x, 0.65, 0.14), (x, 0.66, -0.06), (x, 0.63, -0.25)]
        for p, q in zip(a, a[1:]):
            t.rod("iron", p, q, 0.018, 8)
    t.save("golf_bench")


@piece
def golf_bridge():
    """A humped footbridge along x, 4 m from end to end."""
    t = Thing()
    x = np.linspace(-2, 2, 41)
    hump = lambda v: 0.55 * np.cos(np.asarray(v) * math.pi / 4.2)
    for i, v in enumerate(np.linspace(-1.95, 1.95, 22)):
        slope = -0.55 * math.pi / 4.2 * math.sin(v * math.pi / 4.2)
        t.block("beam", (0.17, 0.05, 1.3), (v, hump(v), 0), turn(math.atan(slope), "z"), 0.012, 0.55, grain=2)
    box = lambda a, b: [(-a, -b), (a, -b), (a, b), (-a, b), (-a, -b)]
    for s in (-1, 1):
        for up, a, b in ((-0.13, 0.05, 0.1), (0.62, 0.045, 0.04), (0.36, 0.022, 0.03)):
            path = np.column_stack([x, hump(x) + up, np.full(41, s * 0.6)])
            t.sweep("rail", path, np.tile([0, 0, 1.0], (41, 1)), np.tile(UP, (41, 1)), box(a, b), 0.5, smooth=30)
        for v in (-1.98, -1.0, 0, 1.0, 1.98):
            end = abs(v) > 1.5
            t.lathe("rail", [(0, -0.3), (0.06, -0.3), (0.055, 0.68 if end else 0.6), (0.075, 0.7 if end else 0.6), (0.075, 0.75 if end else 0.6), (0.05, 0.8 if end else 0.61), (0, 0.84 if end else 0.61)], 12, (v, float(hump(v)), s * 0.6), None, 0.8)
    t.save("golf_bridge")


@piece
def golf_fence():
    """Two lengths of split rail, 3 m."""
    t = Thing()
    for x in (-1.5, 0, 1.5):
        t.lathe("beam", [(0, -0.3), (0.06, -0.3), (0.055, 0.78), (0.04, 0.83), (0, 0.84)], 9, (x, 0, 0.01 * x), turn(0.03 * math.sin(x * 5), "z"), 0.8)
    for y in (0.32, 0.62):
        for x in (-0.75, 0.75):
            t.block("beam", (1.6, 0.075, 0.045), (x, y + 0.02 * math.sin(x * 9 + y * 20), 0.055), turn(0.02 * math.sin(x * 4 + y * 30), "z"), 0.016, 0.5)
    t.save("golf_fence")


@piece
def golf_marks():
    """What is painted or laid on the felt: the rubber mats one starts from, and arrows."""
    t = Thing()
    for hole, (shape, _, height) in zip(c.HOLES, (LANES[0], LANES[1], LANES[2])):
        x, z = hole["tee"]
        y = float(height(x)) + 0.004
        a = math.radians(hole["yaw"])
        ahead, side = np.array([-math.sin(a), -math.cos(a)]), np.array([math.cos(a), -math.sin(a)])
        at = lambda u, v: np.array([x, z]) + ahead * u + side * v
        mat = shapely.Polygon([at(-0.42, -0.36), at(0.42, -0.36), at(0.42, 0.36), at(-0.42, 0.36)]).buffer(0.06)
        t.plate("mat", mat.difference(shapely.Point(x, z).buffer(0.05)), y, 1.4)
        t.plate("chalk", mat.buffer(0.03).difference(mat.buffer(-0.002)), y + 0.001, 1)
        t.plate("chalk", shapely.Point(x, z).buffer(0.05), y + 0.001, 1)
        for k in (1.15, 1.6):
            arrow = shapely.Polygon([at(k, -0.17), at(k + 0.24, 0), at(k, 0.17), at(k + 0.07, 0)])
            if shape.contains(arrow):
                t.plate("chalk", arrow, y, 1)
    for hole in c.HOLES:
        cx, cz = hole["cup"]
        y = c.FELT if hole["name"] != "The Mill" else float(c.lane2_height(cx))
        ring = shapely.Point(cx, cz).buffer(c.CUP + 0.035, quad_segs=16).difference(shapely.Point(cx, cz).buffer(c.CUP, quad_segs=12))
        t.plate("chalk", ring, y + 0.003, 1)
    t.save("golf_marks")


@piece
def golf_path():
    """The flagstones of the walks, a thumb above the grass, their edges broken."""
    t = Thing()
    for line in c.PATH:
        strip = shapely.LineString(line).buffer(0.62)

        def broken(ring):
            pts = np.asarray(shapely.segmentize(ring, 0.25).coords)
            return pts + 0.16 * np.stack([c.fbm(pts[:, 0] * 2.2, pts[:, 1] * 2.2, 50), c.fbm(pts[:, 0] * 2.2, pts[:, 1] * 2.2, 60)], 1)

        shape = shapely.make_valid(shapely.Polygon(broken(strip.exterior), [broken(h) for h in strip.interiors])).difference(shapely.union_all([s.buffer(0.3) for s, *_ in LANES]))
        cells = []
        x0, z0, x1, z1 = shape.bounds
        for x in np.arange(math.floor(x0), x1, 0.5):
            for z in np.arange(math.floor(z0), z1, 0.5):
                q = shape.intersection(shapely.box(x, z, x + 0.5, z + 0.5))
                if q.area > 1e-5:
                    cells.append(q)
        for q in cells:
            for s in getattr(q, "geoms", [q]):
                if s.geom_type == "Polygon":
                    t.plate("flags", s, lambda x, z: c.ground(x, z) + 0.035, 0.36, smooth=60)
    t.save("golf_path")


@piece
def golf_rocks():
    """Boulders where the land breaks: along the cliffs, round the pond, in the creek. Few corners, for there are many."""
    from scipy.spatial import ConvexHull
    r = np.random.default_rng(5)
    t, kinds = Thing(), []
    for k in range(7):
        n = 120
        i = np.arange(n) + 0.5
        phi, theta = np.arccos(1 - 2 * i / n), math.pi * (1 + 5 ** 0.5) * i
        d = np.stack([np.sin(phi) * np.cos(theta), np.cos(phi), np.sin(phi) * np.sin(theta)], 1)
        cuts = r.normal(size=(12, 3))
        cuts /= np.linalg.norm(cuts, axis=1, keepdims=True)
        reach = r.uniform(0.62, 0.95, 12) / np.maximum(d @ cuts.T, 1e-3)
        p = d * (-np.log(np.exp(-np.minimum(reach, 9) * 16).sum(1) + math.exp(-16)) / 16 + 0.03 * np.sin(d @ r.normal(size=3) * 9))[:, None]
        f = ConvexHull(d).simplices
        out = np.einsum("ij,ij->i", np.cross(d[f[:, 1]] - d[f[:, 0]], d[f[:, 2]] - d[f[:, 0]]), d[f].mean(1)) < 0
        f[out] = f[out][:, ::-1]
        kinds.append((p, f))
    lanes = shapely.union_all([s for s, *_ in LANES]).union(shapely.box(5.6, -7.6, 10.6, -2.6))
    paths = shapely.union_all([shapely.LineString(l) for l in c.PATH])
    put = []

    def lay(x, z, size, sink):
        here = shapely.Point(x, z)
        if lanes.distance(here) < size * 0.95 + 0.34 or paths.distance(here) < size + 0.75 or any(math.hypot(x - a, z - b) < (size + s) * 0.62 for a, b, s in put):
            return
        put.append((x, z, size))
        p, f = kinds[r.integers(len(kinds))]
        q = p * [size * r.uniform(0.85, 1.25), size * r.uniform(0.75, 1.1), size * r.uniform(0.85, 1.25)] @ turn(r.uniform(0, math.tau)).T @ turn(r.uniform(-0.35, 0.35), "x").T
        q = q + [x, float(c.ground(x, z)) + size * sink, z]
        g = np.cross(q[f[:, 1]] - q[f[:, 0]], q[f[:, 2]] - q[f[:, 0]])
        axis = np.abs(g).argmax(1)
        w = q[f]
        uv = np.stack([np.where(axis[:, None] == 0, w[..., 2], w[..., 0]), np.where(axis[:, None] == 1, w[..., 2], w[..., 1])], -1)
        t.add("rock", w.reshape(-1, 3), uv.reshape(-1, 2) * 0.5, np.arange(len(f) * 3).reshape(-1, 3), 34)

    def slope(x, z):
        e = 0.35
        return np.hypot(c.ground(x + e, z) - c.ground(x - e, z), c.ground(x, z + e) - c.ground(x, z - e)) / (2 * e)

    x, z = r.uniform(-8, 24, 16000), r.uniform(-25, 0, 16000)
    steep = slope(x, z)
    for a, b, s in zip(x, z, steep):
        here = float(c.ground(a, b))
        if 0.15 < s < 0.8 and max(float(c.ground(a + u, b + v)) for u, v in ((1.1, 0), (-1.1, 0), (0, 1.1), (0, -1.1))) - here > 0.9 and len(put) < 46:
            lay(a, b, 0.25 + 0.75 * r.random() ** 1.5, 0.05)
    for _ in range(900):
        a = r.uniform(0, math.tau)
        far = r.uniform(5, 12)
        px, pz = c.POND[0] + far * math.cos(a), c.POND[1] + far * 1.28 * math.sin(a)
        if -0.45 < float(c.pond_gap(px, pz)) < 0.75:
            lay(px, pz, 0.16 + 0.62 * r.random() ** 2.2, 0.02)
    for _ in range(260):
        k = r.integers(len(c.CREEK) - 1)
        u = r.random()
        (ax, az), (bx, bz) = c.CREEK[k], c.CREEK[k + 1]
        side = r.choice([-1, 1]) * r.uniform(0.75, 1.35)
        long = math.hypot(bx - ax, bz - az)
        lay(ax + (bx - ax) * u - (bz - az) / long * side, az + (bz - az) * u + (bx - ax) / long * side, 0.15 + 0.42 * r.random() ** 1.6, 0.05)
    print(len(put), "boulders")
    t.save("golf_rocks")


@piece
def golf_cliffs():
    """The rock the land breaks into: big worn blocks with cracks between them, all along the steps of the hill."""
    import contourpy
    x, z = np.linspace(-14, 28, 421), np.linspace(-29, 1, 301)
    h = c.ground(*np.meshgrid(x, z))
    t = Thing()
    r = np.random.default_rng(8)
    clear = shapely.union_all([shapely.LineString(c.CREEK).buffer(0.7), shapely.box(3.6, -6.2, 5.4, -3.8), shapely.Point(-9.2, -6).buffer(3.4)])

    def face(line, low, high, seed):
        line = np.asarray(shapely.segmentize(shapely.LineString(line).simplify(0.06), 0.2).coords)
        if len(line) < 12:
            return
        closed = np.hypot(*(line[0] - line[-1])) < 0.01
        # A little smoother than the squares it was read from.
        for _ in range(4):
            line[1:-1] = (line[:-2] + 2 * line[1:-1] + line[2:]) / 4
        ahead = np.gradient(line, axis=0)
        ahead /= np.linalg.norm(ahead, axis=1, keepdims=True)
        out = np.stack([ahead[:, 1], -ahead[:, 0]], 1)
        if float(c.ground(*(line[len(line) // 2] + out[len(line) // 2] * 0.5))) > float(c.ground(*(line[len(line) // 2] - out[len(line) // 2] * 0.5))):
            out = -out
        foot = c.ground(line[:, 0] + out[:, 0] * 1.15, line[:, 1] + out[:, 1] * 1.15) - 0.25
        top = c.ground(line[:, 0] - out[:, 0] * 0.85, line[:, 1] - out[:, 1] * 0.85) + 0.02
        for k in (foot, top):
            for _ in range(5):
                k[1:-1] = (k[:-2] + 2 * k[1:-1] + k[2:]) / 4
        run = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(line, axis=0), axis=1))])
        rows = 15
        v = np.linspace(0, 1, rows)
        s_, v_ = np.meshgrid(run, v, indexing="ij")
        y_ = foot[:, None] + (top - foot)[:, None] * v_
        # Blocks: the nearest of scattered middles, and how near the next one is.
        q = np.stack([s_ / 1.05, y_ / 0.8], -1)
        cell = np.floor(q)
        first, second, which = np.full(s_.shape, 9.0), np.full(s_.shape, 9.0), np.zeros(s_.shape)
        for dx in (-1, 0, 1):
            for dy in (-1, 0, 1):
                i, j = cell[..., 0] + dx, cell[..., 1] + dy
                hx, hy, hz = (np.modf(np.abs(np.sin(i * a + j * b + seed) * 43758.5453))[0] for a, b in ((127.1, 311.7), (269.5, 183.3), (419.2, 371.9)))
                d = np.hypot(q[..., 0] - i - 0.15 - 0.7 * hx, q[..., 1] - j - 0.15 - 0.7 * hy)
                nearer = d < first
                second = np.where(nearer, first, np.minimum(second, d))
                which = np.where(nearer, hz, which)
                first = np.where(nearer, d, first)
        crack = c.smooth(0.0, 0.3, second - first)
        bulge = 0.12 + 0.34 * which + 0.26 * crack - 0.12 * first + 0.1 * c.fbm(s_ * 2.1, y_ * 2.1, seed + 3)
        # It leans back a little, and rolls over into the grass at the top.
        bulge = bulge * (1 - c.smooth(0.86, 1.0, v_)) + 0.34 * (0.5 - v_) - 0.75 * c.smooth(0.84, 1.0, v_)
        p = np.stack([line[:, 0, None] + out[:, 0, None] * bulge, y_ + 0.05 * (1 - v_) * which, line[:, 1, None] + out[:, 1, None] * bulge], -1).reshape(-1, 3)
        f = kit.grid(len(line), rows)
        keep = ~shapely.contains(clear, shapely.points(p[f[:, 0], 0], p[f[:, 0], 2])) & ((top - foot)[f[:, 0] // rows] > 0.75)
        g = np.cross(p[f[:, 1]] - p[f[:, 0]], p[f[:, 2]] - p[f[:, 0]])
        if np.einsum("ij,ij->i", g[:, [0, 2]], out[f[:, 0] // rows]).sum() < 0:
            f = f[:, ::-1]
        t.add("cliff", p, np.stack([s_.ravel() * 0.3, y_.ravel() * 0.3], 1), f[keep], 38)

    lines = contourpy.contour_generator(x, z, h)
    for k, level in enumerate((0.95, 2.55, 4.2)):
        for line in lines.lines(level):
            if shapely.LineString(line).length > 3:
                face(line, 0, 0, k * 11.3 + 1.7)
    t.save("golf_cliffs")


@piece
def golf_scenery():
    """Lamps, benches, fences, a footbridge over the creek: what stands about."""
    made = {n: Thing() for n in ("lamp", "bench", "fence", "bridge")}
    for n in made:
        keep, Thing.save = Thing.save, lambda self, name, made=made, n=n: made.__setitem__(n, self)
        pieces[f"golf_{n}"]()
        Thing.save = keep
    t = Thing()
    stand = lambda what, x, z, yaw=0, lift=0.0: t.put(made[what], (x, float(c.ground(x, z)) + lift, z), turn(math.radians(yaw)))
    for x, z in ((11.7, 15.0), (7.4, 4.4), (-1.5, 8.6), (-3.0, 3.6), (-3.9, 13.4), (19.3, 2.6), (12.9, -7.3), (2.2, -7.2), (-24.3, 7.0), (2.9, 0.1)):
        stand("lamp", x, z)
    for x, z, yaw in ((13.6, 10.2, -95), (3.0, 11.4, 130), (-2.3, 2.1, 100), (17.2, 2.2, -70), (-19.3, 6.5, 150)):
        stand("bench", x, z, yaw)
    for x, z, yaw in ((14.6, 15.4, 78), (15.3, 12.2, 78), (-6.5, 15.2, -12), (-9.9, 15.6, -4), (-13.3, 15.5, 5), (21.3, 1.0, 84), (21.4, -2.4, 92), (-25.6, 8.8, 84), (-25.5, 5.4, 94), (-1.2, -9.3, 0)):
        stand("fence", x, z, yaw)
    (ax, az), (bx, bz) = c.CREEK[2], c.CREEK[3]
    t.put(made["bridge"], ((ax + bx) / 2, 0.1, (az + bz) / 2), turn(math.atan2(-(bx - ax), -(bz - az)) + math.pi))
    # A round shutter on the back of the mill.
    back = turn(math.pi / 2, "z")
    mx, mz = c.MILL
    t.lathe("rail", [(0, 0), (0.62, 0), (0.62, 0.1), (0.52, 0.13), (0.5, 0.09), (0, 0.09)], 28, (mx - 1.18, c.TERRACE + 2.34 + 4.06, mz), back, 0.9)
    t.lathe("brass", [(0.1, 0.09), (0.1, 0.13), (0, 0.15)], 16, (mx - 1.18, c.TERRACE + 2.34 + 4.06, mz), back, 1)
    t.save("golf_scenery")


@piece
def golf_arrow():
    """A dart one long, pointing to -z: it is stretched as the stroke grows."""
    t = Thing()
    for k in range(4):
        z = -0.04 - k * 0.19
        t.plate("gold", shapely.Polygon([(-0.045, z), (0, z - 0.03), (0.045, z), (0.045, z - 0.13), (0, z - 0.16), (-0.045, z - 0.13)]), 0, 1)
    t.plate("gold", shapely.Polygon([(-0.12, -0.78), (0, -1), (0.12, -0.78), (0, -0.83)]), 0, 1)
    t.save("golf_arrow")


# These four are only ever part of golf_scenery.
SMALL = {"golf_lamp", "golf_bench", "golf_fence", "golf_bridge"}
for name, make in pieces.items():
    if name in only or not only and name not in SMALL:
        make()
