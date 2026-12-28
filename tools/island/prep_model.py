#!/usr/bin/env python3
"""Makes a Tripo model ready for the island: python3 tools/island/prep_model.py in.glb out.glb METRES [--crash] [--dim 0.7]

One mesh, standing on y = 0, METRES tall, with a picture of 1024 px whose bright greens are brought back to the moss of
the island. Tripo's scale and the unused precision go. --dim darkens the picture. --crash is for the plane, which came
in one piece: METRES is then its length, its wheels go, one wing is torn off and left beside it, its nose is in the sand.
"""
import io
import json
import struct
import sys

import numpy as np
from PIL import Image

source, target, tall = sys.argv[1], sys.argv[2], float(sys.argv[3])
crash = "--crash" in sys.argv
dim = float(sys.argv[sys.argv.index("--dim") + 1]) if "--dim" in sys.argv else 1
data = open(source, "rb").read()
size = struct.unpack("<I", data[12:16])[0]
gltf, blob = json.loads(data[20:20 + size]), data[28 + size:]
KIND = {5126: "<f4", 5125: "<u4", 5123: "<u2"}


def read(index):
    a = gltf["accessors"][index]
    view = gltf["bufferViews"][a["bufferView"]]
    width = {"SCALAR": 1, "VEC2": 2, "VEC3": 3}[a["type"]]
    at = view.get("byteOffset", 0) + a.get("byteOffset", 0)
    return np.frombuffer(blob, KIND[a["componentType"]], a["count"] * width, at).reshape(-1, width)


part = gltf["meshes"][0]["primitives"][0]
position, normal, uv = (read(part["attributes"][k]).astype("f4") for k in ("POSITION", "NORMAL", "TEXCOORD_0"))
index = read(part["indices"]).ravel()


def turned(points, axis, degrees):
    """Turned about x (0), y (1) or z (2), the way three.js does."""
    a = np.radians(degrees)
    j, k = (axis + 1) % 3, (axis + 2) % 3
    out = points.copy()
    out[:, j] = points[:, j] * np.cos(a) - points[:, k] * np.sin(a)
    out[:, k] = points[:, j] * np.sin(a) + points[:, k] * np.cos(a)
    return out


def pieces(points):
    """Which piece each triangle belongs to, three points to a triangle: those that touch are one."""
    _, spot = np.unique(points.round(4), axis=0, return_inverse=True)
    spot = spot.reshape(-1, 3)
    name = np.arange(spot.max() + 1)
    while True:
        least = name[spot].min(1)
        after = name.copy()
        for k in range(3):
            np.minimum.at(after, spot[:, k], least)
        if (after == name).all():
            return name[spot[:, 0]]
        name = after


if crash:
    # The nose looks to +x, the door to +z. Each triangle gets corners of its own: the tear runs between them.
    corners = index.reshape(-1, 3)
    middle = position[corners].mean(1)
    corners = corners[middle[:, 1] > -0.135]
    middle = position[corners].mean(1)
    torn = middle[:, 2] > 0.29 + 0.018 * np.sin(middle[:, 0] * 95) + 0.01 * np.sin(middle[:, 0] * 210)
    # Splinters the tear leaves in the air go.
    stays = np.ones(len(corners), bool)
    for side in (torn, ~torn):
        name = pieces(position[corners[side]].reshape(-1, 3))
        kinds, count = np.unique(name, return_counts=True)
        stays[side] = np.isin(name, kinds[count >= (200 if side is torn else 25)])
    corners, torn = corners[stays], torn[stays]
    position, normal, uv = position[corners].reshape(-1, 3), normal[corners].reshape(-1, 3), uv[corners].reshape(-1, 2)
    wing = np.repeat(torn, 3)
    index = np.arange(len(position))
    body = turned(turned(position, 2, -6), 0, 7)
    body[:, 1] += 0.062
    lying = position[wing] - position[wing].mean(0)
    lying = turned(turned(lying, 0, 12), 1, 38)
    body[wing] = lying + [0.1, 0.012, 0.47]
    was = normal.copy()
    normal = turned(turned(normal, 2, -6), 0, 7)
    normal[wing] = turned(turned(was[wing], 0, 12), 1, 38)
    # Corners that are the same again become one.
    whole, index = np.unique(np.c_[body, normal, uv].round(5), axis=0, return_inverse=True)
    index = index.ravel()
    position, normal, uv = (whole[:, a:b].astype("f4") for a, b in ((0, 3), (3, 6), (6, 8)))
    position = position * tall
else:
    low, high = position.min(0), position.max(0)
    position = (position - [(low[0] + high[0]) / 2, low[1], (low[2] + high[2]) / 2]) * (tall / (high[1] - low[1]))

view = gltf["bufferViews"][gltf["images"][0]["bufferView"]]
image = Image.open(io.BytesIO(blob[view.get("byteOffset", 0):][:view["byteLength"]])).convert("RGB").resize((1024, 1024), Image.LANCZOS)
hsv = np.asarray(image.convert("HSV")).astype(float)
h, s, v = hsv[..., 0] * 360 / 255, hsv[..., 1], hsv[..., 2]
green = np.clip((h - 55) / 12, 0, 1) * np.clip((165 - h) / 20, 0, 1) * np.clip((s - 60) / 60, 0, 1)
h, s, v = h - green * (h - 72) * 0.75, s * (1 - 0.3 * green), v * (1 - 0.34 * green) * dim
image = Image.fromarray(np.stack([h * 255 / 360, s, v], -1).clip(0, 255).astype("u1"), "HSV").convert("RGB")
picture = io.BytesIO()
image.save(picture, "JPEG", quality=84, optimize=True)

chunks, views, accessors = b"", [], []


def put(raw, **accessor):
    global chunks
    views.append({"buffer": 0, "byteOffset": len(chunks), "byteLength": len(raw)})
    chunks += raw + b"\0" * (-len(raw) % 4)
    if accessor:
        accessors.append({"bufferView": len(views) - 1, **accessor})


put(position.astype("<f4").tobytes(), componentType=5126, count=len(position), type="VEC3", min=[float(x) for x in position.min(0)], max=[float(x) for x in position.max(0)])
put(normal.astype("<f4").tobytes(), componentType=5126, count=len(normal), type="VEC3")
put(uv.astype("<f4").tobytes(), componentType=5126, count=len(uv), type="VEC2")
short = len(position) < 65536
put(index.astype("<u2" if short else "<u4").tobytes(), componentType=5123 if short else 5125, count=len(index), type="SCALAR")
put(picture.getvalue())
out = {
    "asset": {"version": "2.0", "generator": "Tripo, then tools/island/prep_model.py"}, "scene": 0, "scenes": [{"nodes": [0]}], "nodes": [{"mesh": 0}],
    "meshes": [{"primitives": [{"attributes": {"POSITION": 0, "NORMAL": 1, "TEXCOORD_0": 2}, "indices": 3, "material": 0}]}],
    "materials": [{"pbrMetallicRoughness": {"baseColorTexture": {"index": 0}, "metallicFactor": 0, "roughnessFactor": 0.95}, **({"doubleSided": True} if crash else {})}],
    "textures": [{"source": 0}], "images": [{"mimeType": "image/jpeg", "bufferView": 4}],
    "buffers": [{"byteLength": len(chunks)}], "bufferViews": views, "accessors": accessors,
}
text = json.dumps(out, separators=(",", ":")).encode()
text += b" " * (-len(text) % 4)
with open(target, "wb") as f:
    f.write(struct.pack("<4sII", b"glTF", 2, 28 + len(text) + len(chunks)) + struct.pack("<I4s", len(text), b"JSON") + text + struct.pack("<I4s", len(chunks), b"BIN\0") + chunks)

print(target, len(data) // 1024, "->", (28 + len(text) + len(chunks)) // 1024, "KB,", len(index) // 3, "triangles, box", (position.max(0) - position.min(0)).round(2))
