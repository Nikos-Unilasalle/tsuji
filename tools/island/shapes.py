"""Stones, pebbles and driftwood of The Island, as Frozen Geometry: positions, normals and colours, three corners to a triangle."""
import math
import random

import numpy as np


def linear(colour):
    """0xRRGGBB as the renderer counts it."""
    c = [((colour >> k) & 255) / 255 for k in (16, 8, 0)]
    return np.array([v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4 for v in c])


def frozen(corners, normals, colours):
    return {"positions": np.concatenate(corners).round(3).ravel().tolist(), "normals": np.concatenate(normals).round(2).ravel().tolist(),
            "colors": np.concatenate(colours).round(3).ravel().tolist(), "index": None}


def cut(faces, n, d):
    """What is left of a convex solid on the near side of a plane, closed again."""
    kept, rim = [], []
    for face in faces:
        out = []
        for a, b in zip(face, face[1:] + face[:1]):
            da, db = a @ n - d, b @ n - d
            if da <= 0:
                out.append(a)
            if (da < 0 < db) or (db < 0 < da):
                p = a + (b - a) * (da / (da - db))
                out.append(p)
                rim.append(p)
        if len(out) > 2:
            kept.append(out)
    if len(rim) > 2:
        middle = sum(rim) / len(rim)
        u = np.cross(n, [0.3, 0.9, 0.2])
        u /= np.linalg.norm(u)
        v = np.cross(n, u)
        rim.sort(key=lambda p: math.atan2((p - middle) @ v, (p - middle) @ u))
        kept.append([p for i, p in enumerate(rim) if np.linalg.norm(p - rim[i - 1]) > 1e-6])
    return [f for f in kept if len(f) > 2]


def block(q, size, sides=22):
    """A block of basalt: a box knocked off at every corner. Its faces are flat, and of all sizes."""
    signs = [(-1, -1), (1, -1), (1, 1), (-1, 1)]
    faces = []
    for axis in range(3):
        for s in (-1, 1):
            face = []
            for a, b in signs[:: s]:
                p = np.zeros(3)
                p[axis], p[(axis + 1) % 3], p[(axis + 2) % 3] = s, a, b
                face.append(p)
            faces.append(face)
    for _ in range(sides):
        n = np.array([q.gauss(0, 1), q.gauss(0.15, 0.8), q.gauss(0, 1)])
        n /= np.linalg.norm(n)
        faces = cut(faces, n, q.uniform(0.8, 1.22))
    return [[p * np.array(size) / 2 for p in f] for f in faces]


def stones(seed, blocks, colour=0x5D5754, lichen=0x7C7F52):
    """Blocks, each (size, place, turn). Every face has a tone of its own, those that look up a little lichen."""
    q = random.Random(seed)
    corners, normals, colours = [], [], []
    for size, place, turn in blocks:
        a = math.radians(turn)
        spin = np.array([[math.cos(a), 0, math.sin(a)], [0, 1, 0], [-math.sin(a), 0, math.cos(a)]])
        for face in block(q, size):
            face = [spin @ p + place for p in face]
            n = np.cross(face[1] - face[0], face[2] - face[0])
            if np.linalg.norm(n) < 1e-9:
                continue
            n /= np.linalg.norm(n)
            if n @ (sum(face) / len(face) - np.array(place)) < 0:
                n, face = -n, face[::-1]
            tone = linear(colour) * q.uniform(0.72, 1.25)
            tone = tone + (linear(lichen) - tone) * max(0, n[1] - 0.55) * q.uniform(0, 1.3)
            for i in range(1, len(face) - 1):
                corners.append(np.array([face[0], face[i], face[i + 1]]))
                normals.append(np.array([n] * 3))
                colours.append(np.array([tone] * 3))
    return frozen(corners, normals, colours)


def ball():
    """32 triangles of a sphere."""
    x, y, z = np.eye(3)
    out = []
    for a in (x, -x):
        for b in (y, -y):
            for c in (z, -z):
                t = [a, b, c] if np.linalg.det([a, b, c]) > 0 else [a, c, b]
                m = [(t[i] + t[(i + 1) % 3]) / math.sqrt(2) for i in range(3)]
                out += [[t[0], m[0], m[2]], [m[0], t[1], m[1]], [m[2], m[1], t[2]], m]
    return np.array(out)


def pebbles(seed, count, radius):
    """A patch of rolled pebbles, sorted by nobody: small ones between the large."""
    q = random.Random(seed)
    unit = ball().reshape(-1, 3)
    corners, normals, colours = [], [], []
    for _ in range(count):
        a, r = q.uniform(0, math.tau), radius * math.sqrt(q.random())
        wide = 0.035 + 0.075 * q.random() ** 2.2
        size = np.array([wide * q.uniform(1, 1.5), wide * q.uniform(0.45, 0.7), wide])
        t = q.uniform(0, math.tau)
        spin = np.array([[math.cos(t), 0, math.sin(t)], [0, 1, 0], [-math.sin(t), 0, math.cos(t)]])
        n = (unit / size) @ spin.T
        corners.append((unit * size) @ spin.T + [math.cos(a) * r, size[1] * 0.35, math.sin(a) * r])
        normals.append(n / np.linalg.norm(n, axis=1, keepdims=True))
        tone = linear(q.choice([0x6E6A68, 0x57545A, 0x8A8580, 0x48464C, 0x7B6A5E, 0xA9A59C])) * q.uniform(0.8, 1.2)
        colours.append(np.array([tone] * len(unit)))
    return frozen(corners, normals, colours)


def branch(q, start, way, length, thick, thin, bend, rings, sides=7):
    """A bare limb: rings of corners along a bent line, thinner and thinner, broken off at both ends."""
    way = np.array(way, float) / np.linalg.norm(way)
    across = np.cross(way, [0, 1, 0]) if abs(way[1]) < 0.9 else np.array([1.0, 0, 0])
    across /= np.linalg.norm(across)
    up = np.cross(across, way)
    phase = q.uniform(0, 6)
    circle, line = [], []
    for i in range(rings + 1):
        t = i / rings
        at = np.array(start) + way * length * t + (across * math.sin(t * 3.4 + phase) + up * 0.35 * math.sin(t * 2.6 + phase)) * bend
        if i == 0:
            first = at - np.array(start)
        line.append(at - first)
        r = (thick + (thin - thick) * t) * (0.55 if i in (0, rings) else q.uniform(0.78, 1.2))
        circle.append([(at - first + (across * math.cos(k / sides * math.tau) + up * math.sin(k / sides * math.tau)) * r, across * math.cos(k / sides * math.tau) + up * math.sin(k / sides * math.tau)) for k in range(sides)])
    corners, normals, colours = [], [], []
    grain = [q.uniform(0.5, 1.2) for _ in range(sides)]
    for i in range(rings):
        for k in range(sides):
            m = (k + 1) % sides
            a, b, c, d = circle[i][k], circle[i][m], circle[i + 1][m], circle[i + 1][k]
            for tri in ((a, b, c), (a, c, d)):
                p = np.array([v[0] for v in tri])
                n = np.array([v[1] for v in tri])
                if np.cross(p[1] - p[0], p[2] - p[0]) @ n[0] < 0:
                    p, n = p[::-1], n[::-1]
                corners.append(p)
                normals.append(n)
                colours.append(np.array([linear(0x93897A) * grain[k]] * 3))
    for ring, sign in ((circle[0], -1), (circle[-1], 1)):
        for k in range(1, sides - 1):
            p = np.array([ring[0][0], ring[k][0], ring[k + 1][0]])
            if np.cross(p[1] - p[0], p[2] - p[0]) @ way * sign < 0:
                p = p[::-1]
            corners.append(p)
            normals.append(np.array([way * sign] * 3))
            colours.append(np.array([linear(0x7D7060)] * 3))
    return corners, normals, colours, line


def driftwood(seed):
    """A trunk the sea has peeled and bleached, with the stumps of its branches."""
    q = random.Random(seed)
    trunk = branch(q, (-1.4, 0.1, 0), (1, 0.02, 0), 2.8, 0.13, 0.05, 0.2, 11, 8)
    parts = [trunk]
    # Each stump starts in the middle of the trunk, wherever it has bent to.
    for ring, way, length, thick in [(6, (0.7, 0.42, 0.75), 0.7, 0.05), (3, (0.5, 0.5, -0.8), 0.4, 0.055), (8, (0.9, 0.2, -0.6), 0.55, 0.035), (9, (0.8, 0.5, 0.3), 0.3, 0.026)]:
        parts.append(branch(q, trunk[3][ring], way, length, thick, thick * 0.35, 0.05, 4, 6))
    return frozen(*(sum((p[i] for p in parts), []) for i in range(3)))
