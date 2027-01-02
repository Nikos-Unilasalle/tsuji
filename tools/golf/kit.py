"""A small workshop: shapes with their pictures laid along them, and the .glb they are saved in. y is up, as in Tsuji."""
import io
import json
import math
import pathlib
import struct

import numpy as np
import shapely
from PIL import Image

OUT = pathlib.Path(__file__).parents[2] / "public/demos"
MATTER = None


def turn(angle, axis="y"):
    c, s = math.cos(angle), math.sin(angle)
    return np.array({"x": [[1, 0, 0], [0, c, -s], [0, s, c]], "y": [[c, 0, s], [0, 1, 0], [-s, 0, c]], "z": [[c, -s, 0], [s, c, 0], [0, 0, 1]]}[axis])


class Thing:
    """Parts by material: each a list of corners, where the picture falls on them, and triangles."""

    def __init__(self):
        self.parts = []

    def add(self, matter, points, uv, faces, smooth=40, at=(0, 0, 0), spin=None):
        points = np.asarray(points, float)
        if spin is not None:
            points = points @ np.asarray(spin).T
        self.parts.append((matter, points + np.asarray(at, float), np.asarray(uv, float), np.asarray(faces, int).reshape(-1, 3), smooth))
        return self

    def put(self, other, at=(0, 0, 0), spin=None, scale=1.0):
        for matter, p, uv, f, s in other.parts:
            p = p * scale
            self.parts.append((matter, (p if spin is None else p @ np.asarray(spin).T) + np.asarray(at, float), uv, f, s))
        return self

    # ------------------------------------------------------------------------------------------------- shapes
    def block(self, matter, size, at=(0, 0, 0), spin=None, edge=0.02, scale=0.5, grain=0, shift=None, smooth=30):
        """A box with its edges taken off; the grain of the picture runs along axis `grain`."""
        size = np.asarray(size, float)
        e = min(edge, size.min() * 0.45)
        points, uv, faces = [], [], []
        shift = np.asarray(shift if shift is not None else np.random.default_rng(int(abs(hash((tuple(np.round(size, 3)), tuple(np.round(at, 3))))) % 2 ** 32)).random(2))

        def face(corners, normal):
            corners = np.asarray(corners)
            if np.dot(np.cross(corners[1] - corners[0], corners[2] - corners[0]), normal) < 0:
                corners = corners[::-1]
            out = int(np.argmax(np.abs(normal)))
            rest = [i for i in range(3) if i != out]
            along = grain if grain in rest else rest[1]
            across = next(i for i in rest if i != along)
            k = len(points)
            points.extend(corners)
            uv.extend(np.stack([corners[:, along], corners[:, across]], 1) * scale + shift)
            faces.extend([(k, k + i, k + i + 1) for i in range(1, len(corners) - 1)])

        h, q = size / 2, size / 2 - e
        for a in range(3):
            b, c = (a + 1) % 3, (a + 2) % 3
            for s in (-1, 1):
                n = np.zeros(3)
                n[a] = s
                ring = []
                for sb, sc in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
                    p = np.zeros(3)
                    p[a], p[b], p[c] = s * h[a], sb * q[b], sc * q[c]
                    ring.append(p)
                face(ring, n)
            for sb in (-1, 1):
                for sc in (-1, 1):
                    ring = []
                    for end, which in ((-1, 0), (1, 0), (1, 1), (-1, 1)):
                        p = np.zeros(3)
                        p[a] = end * q[a]
                        p[b], p[c] = (sb * h[b], sc * q[c]) if which == 0 else (sb * q[b], sc * h[c])
                        ring.append(p)
                    n = np.zeros(3)
                    n[b], n[c] = sb, sc * 0.999
                    face(ring, n)
        for sx in (-1, 1):
            for sy in (-1, 1):
                for sz in (-1, 1):
                    s = np.array([sx, sy, sz])
                    face([s * [h[0], q[1], q[2]], s * [q[0], h[1], q[2]], s * [q[0], q[1], h[2]]], s * [1, 0.999, 0.998])
        return self.add(matter, points, uv, faces, smooth, at, spin)

    def lathe(self, matter, profile, sides=24, at=(0, 0, 0), spin=None, scale=0.5, smooth=40, around=None):
        """A profile (radius, height), from the bottom up, turned about the vertical."""
        profile = np.asarray(profile, float)
        run = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(profile, axis=0).T))])
        a = np.linspace(0, math.tau, sides + 1)
        wide = around if around else max(1, round(math.tau * profile[:, 0].max() * scale))
        points = np.stack([np.outer(profile[:, 0], np.cos(a)), np.repeat(profile[:, 1:], sides + 1, 1), np.outer(profile[:, 0], np.sin(a))], -1).reshape(-1, 3)
        uv = np.stack([np.tile(a / math.tau * wide, len(profile)), np.repeat(run * scale, sides + 1)], 1)
        return self.add(matter, points, uv, grid(len(profile), sides + 1), smooth, at, spin)

    def sweep(self, matter, path, side, up, profile, scale=0.5, closed=False, caps=True, smooth=40, shift=0.0):
        """A profile of (sideways, up) carried along a path. Seen from ahead it is drawn clockwise when `side` points right."""
        path, side, up, profile = (np.asarray(v, float) for v in (path, side, up, profile))
        if closed:
            path, side, up = (np.vstack([v, v[:1]]) for v in (path, side, up))
        run = np.concatenate([[0], np.cumsum(np.linalg.norm(np.diff(path, axis=0), axis=1))]) * scale + shift
        if closed:
            run *= max(1, round(run[-1])) / run[-1]
        over = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(profile, axis=0).T))]) * scale
        points = (path[:, None] + side[:, None] * profile[None, :, :1] + up[:, None] * profile[None, :, 1:]).reshape(-1, 3)
        uv = np.stack([np.repeat(run, len(profile)), np.tile(over, len(path))], 1)
        faces = grid(len(path), len(profile))
        if np.allclose(profile[0], profile[-1]):
            # A tube looks outwards whichever way its profile was drawn: what it holds is counted, and must be more than nothing.
            middle = points - np.repeat(path, len(profile), 0)
            a, b, d = (points[faces[:, i]] for i in range(3))
            n = np.cross(b - a, d - a)
            if np.einsum("ij,ij->", n, (middle - middle.reshape(len(path), -1, 3).mean(1).repeat(len(profile), 0))[faces[:, 0]]) < 0:
                faces = faces[:, ::-1]
        self.add(matter, points, uv, faces, smooth)
        if caps and not closed:
            m = len(profile)
            flat = shapely.Polygon(profile)
            if flat.is_valid and flat.area > 1e-6:
                tri = triangles(flat)
                for end, flip in ((0, False), (len(path) - 1, True)):
                    p = tri.reshape(-1, 2)
                    w = path[end] + np.outer(p[:, 0], side[end]) + np.outer(p[:, 1], up[end])
                    f = np.arange(len(p)).reshape(-1, 3)
                    ahead = np.cross(up[end], side[end])
                    got = np.cross(w[1] - w[0], w[2] - w[0])
                    away = -(path[1] - path[0]) if end == 0 else path[-1] - path[-2]
                    self.add(matter, w, p * scale, f if np.dot(got, away) > 0 else f[:, ::-1], 20)
        return self

    def plate(self, matter, polygon, height, scale=0.5, down=False, smooth=40):
        """A flat shape in x and z, laid at a height or over a height function."""
        tri = triangles(polygon)
        p = np.round(tri.reshape(-1, 2), 5)
        y = height(p[:, 0], p[:, 1]) if callable(height) else np.full(len(p), float(height))
        points = np.stack([p[:, 0], y, p[:, 1]], 1)
        f = np.arange(len(p)).reshape(-1, 3)
        up = np.cross(points[f[:, 1]] - points[f[:, 0]], points[f[:, 2]] - points[f[:, 0]])[:, 1] > 0
        f[up == down] = f[up == down][:, ::-1]
        return self.add(matter, points, p * scale, f, smooth)

    def slab(self, matter, polygon, deep, at=(0, 0, 0), spin=None, scale=0.5, smooth=30):
        """A shape in x and y, given a thickness along z."""
        tri = triangles(polygon)
        p = tri.reshape(-1, 2)
        f = np.arange(len(p)).reshape(-1, 3)
        up = np.cross(p[f[:, 1]] - p[f[:, 0]], p[f[:, 2]] - p[f[:, 0]]) > 0
        f[~up] = f[~up][:, ::-1]
        for z, g in ((deep / 2, f), (-deep / 2, f[:, ::-1])):
            self.add(matter, np.column_stack([p, np.full(len(p), z)]), p * scale, g, smooth, at, spin)
        for hole, ring in [(False, polygon.exterior), *((True, h) for h in polygon.interiors)]:
            q = np.asarray(shapely.geometry.polygon.orient(shapely.Polygon(ring)).exterior.coords)
            if hole:
                q = q[::-1]
            run = np.concatenate([[0], np.cumsum(np.hypot(*np.diff(q, axis=0).T))]) * scale
            points = np.concatenate([np.column_stack([q, np.full(len(q), deep / 2)]), np.column_stack([q, np.full(len(q), -deep / 2)])])
            uv = np.concatenate([np.column_stack([run, np.zeros(len(q))]), np.column_stack([run, np.full(len(q), deep * scale)])])
            n = len(q)
            self.add(matter, points, uv, [t for i in range(n - 1) for t in ((i, n + i, n + i + 1), (i, n + i + 1, i + 1))], smooth, at, spin)
        return self

    def rod(self, matter, a, b, radius, sides=10, scale=0.8):
        a, b = np.asarray(a, float), np.asarray(b, float)
        d = b - a
        long = np.linalg.norm(d)
        y = d / long
        x = np.cross(y, [0, 0, 1] if abs(y[2]) < 0.9 else [1, 0, 0])
        x /= np.linalg.norm(x)
        spin = np.stack([x, y, np.cross(x, y)], 1)
        return self.lathe(matter, [(0, 0), (radius, 0), (radius, long), (0, long)], sides, a, spin, scale)

    # ------------------------------------------------------------------------------------------------- the file
    def save(self, name, quality=88):
        by = {}
        for matter, p, uv, f, smooth in self.parts:
            by.setdefault(matter, []).append(shade(p, uv, f, smooth))
        chunks, views, accessors, images, textures, materials, primitives = bytearray(), [], [], [], [], [], []
        low, high = np.full(3, 1e9), np.full(3, -1e9)

        def store(raw, **accessor):
            views.append({"buffer": 0, "byteOffset": len(chunks), "byteLength": len(raw)})
            chunks.extend(raw + b"\0" * (-len(raw) % 4))
            if accessor:
                accessors.append({"bufferView": len(views) - 1, **accessor})
                return len(accessors) - 1
            return len(views) - 1

        seen = {}

        def picture(file, size):
            if (file, size) not in seen:
                im = Image.open(MATTER / f"{file}.jpg").convert("RGB")
                if max(im.size) > size:
                    im = im.resize((round(im.width * size / max(im.size)), round(im.height * size / max(im.size))), Image.LANCZOS)
                raw = io.BytesIO()
                im.save(raw, "JPEG", quality=quality)
                images.append({"mimeType": "image/jpeg", "bufferView": store(raw.getvalue())})
                textures.append({"source": len(images) - 1, "sampler": 0})
                seen[file, size] = len(textures) - 1
            return seen[file, size]

        for matter, parts in by.items():
            look = LOOK[matter]
            at, whole = 0, [[], [], [], []]
            for p, n, uv, f in parts:
                for store_, v in zip(whole, (p, n, uv, f + at)):
                    store_.append(v)
                at += len(p)
            p, n, uv, f = (np.concatenate(v) for v in whole)
            low, high = np.minimum(low, p.min(0)), np.maximum(high, p.max(0))
            size = look.get("size", 1024)
            m = {"name": matter, "pbrMetallicRoughness": {"baseColorTexture": {"index": picture(look["picture"], size)}, "baseColorFactor": [*linear(look.get("tint", 0xFFFFFF)), 1], "roughnessFactor": look.get("rough", 0.85), "metallicFactor": look.get("metal", 0)}}
            if look.get("relief"):
                m["normalTexture"] = {"index": picture(look["relief"], size), "scale": look.get("deep", 1)}
            if look.get("glow"):
                m["emissiveTexture"] = m["pbrMetallicRoughness"]["baseColorTexture"]
                m["emissiveFactor"] = [float(c) for c in look["glow"]]
            if look.get("both"):
                m["doubleSided"] = True
            materials.append(m)
            primitives.append({"attributes": {
                "POSITION": store(p.astype("<f4").tobytes(), componentType=5126, count=len(p), type="VEC3", min=[float(v) for v in p.min(0)], max=[float(v) for v in p.max(0)]),
                "NORMAL": store(n.astype("<f4").tobytes(), componentType=5126, count=len(n), type="VEC3"),
                "TEXCOORD_0": store(uv.astype("<f4").tobytes(), componentType=5126, count=len(uv), type="VEC2"),
            }, "indices": store(f.astype("<u4").tobytes(), componentType=5125, count=f.size, type="SCALAR"), "material": len(materials) - 1})
        gltf = {"asset": {"version": "2.0", "generator": "tools/golf"}, "scene": 0, "scenes": [{"nodes": [0]}], "nodes": [{"mesh": 0, "name": name}], "meshes": [{"primitives": primitives}],
                "materials": materials, "textures": textures, "images": images, "samplers": [{"wrapS": 10497, "wrapT": 10497, "magFilter": 9729, "minFilter": 9987}], "accessors": accessors, "bufferViews": views, "buffers": [{"byteLength": len(chunks)}]}
        text = json.dumps(gltf, separators=(",", ":")).encode()
        text += b" " * (-len(text) % 4)
        (OUT / f"{name}.glb").write_bytes(struct.pack("<III", 0x46546C67, 2, 28 + len(text) + len(chunks)) + struct.pack("<II", len(text), 0x4E4F534A) + text + struct.pack("<II", len(chunks), 0x004E4942) + bytes(chunks))
        print(f"{name}: {sum(len(f) for *_, f in sum(by.values(), []))} triangles, {len(chunks) // 1024} KB, {np.round(low, 2)} to {np.round(high, 2)}")


def linear(h):
    return [((c / 255) / 12.92 if c / 255 <= 0.04045 else ((c / 255 + 0.055) / 1.055) ** 2.4) for c in (h >> 16, h >> 8 & 255, h & 255)]


def grid(rows, columns):
    i = np.arange(rows - 1)[:, None] * columns + np.arange(columns - 1)
    return np.stack([np.stack([i, i + columns, i + columns + 1], -1), np.stack([i, i + columns + 1, i + 1], -1)], 2).reshape(-1, 3)


def triangles(polygon):
    """Every corner of the shape is a corner of a triangle, and no other is made."""
    shapes = polygon.geoms if hasattr(polygon, "geoms") else [polygon]
    out = []
    for s in shapes:
        if s.area > 1e-9:
            out += [np.asarray(t.exterior.coords)[:3] for t in shapely.constrained_delaunay_triangles(s).geoms]
    return np.asarray(out)


def shade(points, uv, faces, smooth):
    """Normals: shared by the faces that meet at less than `smooth` degrees."""
    a, b, c = (points[faces[:, i]] for i in range(3))
    n = np.cross(b - a, c - a)
    area = np.linalg.norm(n, axis=1)
    keep = area > 1e-12
    faces, n, area = faces[keep], n[keep], area[keep]
    flat = n / area[:, None]
    _, same = np.unique(np.round(points, 4), axis=0, return_inverse=True)
    corner = same.ravel()[faces].ravel()
    owner = np.repeat(np.arange(len(faces)), 3)
    order = np.argsort(corner, kind="stable")
    edges = np.flatnonzero(np.diff(corner[order])) + 1
    normal = np.zeros((len(corner), 3))
    limit = math.cos(math.radians(smooth))
    for group in np.split(order, edges):
        f = owner[group]
        near = flat[f] @ flat[f].T > limit
        normal[group] = (near[:, :, None] * n[f][None]).sum(1)
    normal /= np.maximum(np.linalg.norm(normal, axis=1, keepdims=True), 1e-12)
    flat_index = faces.ravel()
    key = np.round(np.column_stack([points[flat_index], uv[flat_index], normal]), 4)
    _, first, index = np.unique(key, axis=0, return_index=True, return_inverse=True)
    return points[flat_index][first], normal[first], uv[flat_index][first], index.reshape(-1, 3)


LOOK = {
    "green": dict(picture="felt_green", relief="felt_n", rough=0.95, deep=0.35), "rose": dict(picture="felt_rose", relief="felt_n", rough=0.95, deep=0.35), "blue": dict(picture="felt_blue", relief="felt_n", rough=0.95, deep=0.35),
    "rail": dict(picture="rail", relief="rail_n", tint=0xFFF4E4, rough=0.45), "beam": dict(picture="beam", relief="beam_n", rough=0.8), "plank": dict(picture="plank", relief="plank_n", rough=0.85),
    "masonry": dict(picture="masonry", relief="masonry_n", rough=0.95, deep=1.3), "pale": dict(picture="masonry", relief="cliff_n", tint=0xFFF2DC, rough=0.9), "flags": dict(picture="flags", relief="flags_n", rough=0.95),
    "cliff": dict(picture="cliff", relief="cliff_n", rough=1, deep=1.4), "slate": dict(picture="slate", relief="slate_n", rough=0.8),
    "cloth": dict(picture="sailcloth", rough=0.9, both=True), "iron": dict(picture="iron", relief="iron_n", rough=0.5, metal=0.35, size=256), "brass": dict(picture="brass", relief="iron_n", rough=0.3, metal=0.55, size=256),
    "rock": dict(picture="cliff", relief="cliff_n", tint=0xE6DCD0, rough=1, deep=1.6, size=512), "sandrope": dict(picture="sand", relief="iron_n", tint=0xE8CE9C, rough=1, size=128), "pole": dict(picture="chalky", rough=0.5, size=128),
    "gold": dict(picture="chalky", tint=0xFFC23A, rough=0.6, glow=(0.9, 0.55, 0.1), size=64),
    "flag1": dict(picture="flag1", rough=0.9, both=True, size=512), "flag2": dict(picture="flag2", rough=0.9, both=True, size=512), "flag3": dict(picture="flag3", rough=0.9, both=True, size=512),
    "lamp": dict(picture="chalky", tint=0xFFE2A0, rough=0.4, glow=(1, 0.72, 0.34), size=128), "chalk": dict(picture="chalky", rough=1, size=256), "mat": dict(picture="iron", relief="felt_n", tint=0x9AA8A0, rough=1, size=512),
}
