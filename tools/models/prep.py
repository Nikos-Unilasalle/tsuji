#!/usr/bin/env python3
"""Makes the Tripo models of the small games ready: python3 tools/models/prep.py car|penguin|snowman ORIGINAL.glb

All stand on y = 0 at their true size. The car becomes a body and one wheel, in blue and in red; it looks along -z, as a
camera does. The penguin gets its plumage painted again, by where each point of the picture lies on the body. The two
figures look along +z, as the pieces of a Tile Board do.
"""
import io
import json
import pathlib
import struct
import sys

import numpy as np
from PIL import Image

OUT = pathlib.Path(__file__).parents[2] / "public/demos"
KIND = {5126: "<f4", 5125: "<u4", 5123: "<u2"}


def load(path):
    data = open(path, "rb").read()
    size = struct.unpack("<I", data[12:16])[0]
    gltf, blob = json.loads(data[20:20 + size]), data[28 + size:]

    def read(index):
        a = gltf["accessors"][index]
        view = gltf["bufferViews"][a["bufferView"]]
        width = {"SCALAR": 1, "VEC2": 2, "VEC3": 3}[a["type"]]
        return np.frombuffer(blob, KIND[a["componentType"]], a["count"] * width, view.get("byteOffset", 0) + a.get("byteOffset", 0)).reshape(-1, width)

    part = gltf["meshes"][0]["primitives"][0]
    position, normal, uv = (read(part["attributes"][k]).astype("f4") for k in ("POSITION", "NORMAL", "TEXCOORD_0"))
    view = gltf["bufferViews"][gltf["images"][0]["bufferView"]]
    image = Image.open(io.BytesIO(blob[view.get("byteOffset", 0):][:view["byteLength"]])).convert("RGB")
    return position, normal, uv, read(part["indices"]).ravel().astype(int), image


def save(name, position, normal, uv, index, image, roughness=0.8, metalness=0, quality=86, glow=0):
    """Only the corners in use are kept."""
    used, index = np.unique(index, return_inverse=True)
    position, normal, uv = position[used], normal[used], uv[used]
    picture = io.BytesIO()
    image.save(picture, "JPEG", quality=quality, optimize=True)
    chunks, views, accessors = b"", [], []

    def put(raw, **accessor):
        nonlocal chunks
        views.append({"buffer": 0, "byteOffset": len(chunks), "byteLength": len(raw)})
        chunks += raw + b"\0" * (-len(raw) % 4)
        if accessor:
            accessors.append({"bufferView": len(views) - 1, **accessor})

    put(position.astype("<f4").tobytes(), componentType=5126, count=len(position), type="VEC3", min=[float(x) for x in position.min(0)], max=[float(x) for x in position.max(0)])
    put(normal.astype("<f4").tobytes(), componentType=5126, count=len(normal), type="VEC3")
    put(uv.astype("<f4").tobytes(), componentType=5126, count=len(uv), type="VEC2")
    put(index.astype("<u2").tobytes(), componentType=5123, count=len(index), type="SCALAR")
    put(picture.getvalue())
    out = {
        "asset": {"version": "2.0", "generator": "Tripo, then tools/models/prep.py"}, "scene": 0, "scenes": [{"nodes": [0]}], "nodes": [{"mesh": 0}],
        "meshes": [{"primitives": [{"attributes": {"POSITION": 0, "NORMAL": 1, "TEXCOORD_0": 2}, "indices": 3, "material": 0}]}],
        "materials": [{"doubleSided": True, **({"emissiveTexture": {"index": 0}, "emissiveFactor": [glow * 0.9, glow * 0.96, glow]} if glow else {}), "pbrMetallicRoughness": {"baseColorTexture": {"index": 0}, "metallicFactor": metalness, "roughnessFactor": roughness}}],
        "textures": [{"source": 0}], "images": [{"mimeType": "image/jpeg", "bufferView": 4}],
        "buffers": [{"byteLength": len(chunks)}], "bufferViews": views, "accessors": accessors,
    }
    text = json.dumps(out, separators=(",", ":")).encode()
    text += b" " * (-len(text) % 4)
    with open(OUT / name, "wb") as f:
        f.write(struct.pack("<4sII", b"glTF", 2, 28 + len(text) + len(chunks)) + struct.pack("<I4s", len(text), b"JSON") + text + struct.pack("<I4s", len(chunks), b"BIN\0") + chunks)
    print(name, (28 + len(text) + len(chunks)) // 1024, "KB,", len(index) // 3, "triangles, box", (position.max(0) - position.min(0)).round(2), "from", position.min(0).round(2))


def pieces(position, index):
    """A name per triangle: those that touch have the same."""
    _, spot = np.unique(position.round(5), axis=0, return_inverse=True)
    spot = spot.ravel()[index].reshape(-1, 3)
    name = np.arange(spot.max() + 1)
    while True:
        least = name[spot].min(1)
        after = name.copy()
        for k in range(3):
            np.minimum.at(after, spot[:, k], least)
        if (after == name).all():
            return name[spot[:, 0]]
        name = after


def quarter(v, sign):
    """A quarter turn about y: what looked along +x looks along -z (1) or +z (-1)."""
    return np.stack([sign * v[:, 2], v[:, 1], -sign * v[:, 0]], -1)


def smooth(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def where(position, uv, index, size):
    """For each point of the picture, the point of the body it is painted on; and whether there is one."""
    at, there = np.zeros((size, size, 3), "f4"), np.zeros((size, size), bool)
    for tri in index.reshape(-1, 3):
        p = uv[tri] * size - 0.5
        lo, hi = np.floor(p.min(0) - 1).astype(int).clip(0, size - 1), np.ceil(p.max(0) + 1).astype(int).clip(0, size - 1)
        x, y = np.meshgrid(np.arange(lo[0], hi[0] + 1), np.arange(lo[1], hi[1] + 1))
        (x0, y0), (x1, y1), (x2, y2) = p
        d = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2)
        if abs(d) < 1e-9:
            continue
        a = ((y1 - y2) * (x - x2) + (x2 - x1) * (y - y2)) / d
        b = ((y2 - y0) * (x - x2) + (x0 - x2) * (y - y2)) / d
        # A little over the edge, for the filtering.
        m = 1.2 / max(np.ptp(p[:, 0]), np.ptp(p[:, 1]), 1)
        inside = (a > -m) & (b > -m) & (a + b < 1 + m)
        at[y[inside], x[inside]] = a[inside][:, None] * position[tri[0]] + b[inside][:, None] * position[tri[1]] + (1 - a - b)[inside][:, None] * position[tri[2]]
        there[y[inside], x[inside]] = True
    return at, there


def car(source):
    position, normal, uv, index, image = load(source)
    scale = 4.25 / np.ptp(position[:, 0])
    position = position * scale
    position -= [(position[:, 0].max() + position[:, 0].min()) / 2, position[:, 1].min(), (position[:, 2].max() + position[:, 2].min()) / 2]
    position, normal = quarter(position, 1), quarter(normal, 1)
    name = pieces(position, index)
    corners = index.reshape(-1, 3)
    kinds, count = np.unique(name, return_counts=True)
    body, wheels = np.ones(len(corners), bool), []
    for k in kinds[count > 200]:
        mine = name == k
        p = position[corners[mine]].reshape(-1, 3)
        # The body is the piece that is longer than a wheel is.
        if np.ptp(p[:, 2]) > 1.5 or p[:, 1].min() > 0.05:
            continue
        body &= ~mine
        wheels.append((mine, (p.max(0) + p.min(0)) / 2))
        print("wheel at", wheels[-1][1].round(3), "size", np.ptp(p, axis=0).round(3))
    assert len(wheels) == 4
    image = image.resize((1024, 1024), Image.LANCZOS)
    save("rally_car.glb", position, normal, uv, corners[body].ravel(), image, roughness=0.28, metalness=0.1)
    hsv = np.asarray(image.convert("HSV")).astype(float)
    blue = smooth(125, 140, hsv[..., 0]) * (1 - smooth(168, 180, hsv[..., 0])) * smooth(50, 100, hsv[..., 1])
    rgb = np.asarray(image).astype(float)
    # The same paint in red: its lights and shadows, another colour.
    light = rgb.max(-1, keepdims=True) / 255
    red = np.array([205, 30, 24]) * light ** 0.9 + 255 * np.clip(light - 0.93, 0, 1) * 2
    save("rally_car_red.glb", position, normal, uv, corners[body].ravel(), Image.fromarray((rgb * (1 - blue[..., None]) + red * blue[..., None]).clip(0, 255).astype("u1")), roughness=0.28, metalness=0.1)
    # The front left wheel for all four; its hub looks along -x.
    mine, centre = min(wheels, key=lambda w: w[1][0] * 10 + w[1][2])
    save("rally_wheel.glb", position - centre, normal, uv, corners[mine].ravel(), image.resize((512, 512), Image.LANCZOS), roughness=0.6)


def stand(position, tall):
    low, high = position.min(0), position.max(0)
    return (position - [0, low[1], 0]) * (tall / (high[1] - low[1]))


def penguin(source):
    position, normal, uv, index, image = load(source)
    # The masks below are for a body 0.3 tall around the origin.
    low, high = position.min(0), position.max(0)
    position = (position - (low + high) / 2) * (0.3 / (high[1] - low[1]))
    size = 1024
    image = image.resize((size, size), Image.LANCZOS)
    at, there = where(position, uv, index, size)
    ahead, up, aside = at[..., 0], at[..., 1], np.abs(at[..., 2])
    rgb = np.asarray(image).astype(float)
    hsv = np.asarray(image.convert("HSV")).astype(float)
    hue, strong, bright = hsv[..., 0] * 360 / 255, hsv[..., 1] / 255, hsv[..., 2] / 255
    grey = rgb.mean(-1, keepdims=True) / 255
    # Scarf, beak, feet and cheeks are right as they are.
    warm = ((hue < 34) | (hue > 340)) & (strong > 0.42) | (up > 0.045) & (ahead > 0.092) | (up > 0.045) & (up < 0.085) & (strong > 0.2) & ((hue < 34) | (hue > 330))
    navy = np.array([30, 40, 66]) * (0.75 + 0.5 * grey) + 14
    cream = np.array([250, 246, 238]) * (0.72 + 0.28 * np.clip(grey * 1.25, 0, 1))
    head = up > 0.045
    face = smooth(0.5, 0.72, bright) * np.where((hue > 190) & (hue < 290) & (strong > 0.35), 0, 1) * smooth(-0.01, 0.03, ahead) * (1 - smooth(0.12, 0.126, up))
    eye = (up > 0.078) & (up < 0.112) & (aside > 0.012) & (aside < 0.052) & (bright < 0.45) & (ahead > 0.05)
    # On the body: the back is dark, the belly white, the flippers dark all round.
    flipper = smooth(0.093, 0.099, aside) * (up < 0.05)
    # The edge of the back wavers a little, as feathers do.
    edge = 0.0025 * np.sin(up * 120 + aside * 60) + 0.0012 * np.sin(up * 900)
    belly = smooth(-0.035, -0.012, ahead + edge) * (1 - flipper)
    light = np.where(head, face, belly)[..., None]
    painted = navy * (1 - light) + cream * light
    keep = (warm | eye)[..., None]
    rgb = np.where(keep | ~there[..., None], rgb, painted)
    # Paint runs over the edge of each patch, or its seams would show from afar, where the picture is read small.
    for _ in range(24):
        near = [(np.roll(there, step, axis), np.roll(rgb, step, axis)) for axis in (0, 1) for step in (1, -1)]
        for has, colour in near:
            new = has & ~there
            rgb[new] = colour[new]
            there = there | new
    save("penguin.glb", quarter(stand(position, 0.86), -1), quarter(normal, -1), uv, index, Image.fromarray(rgb.clip(0, 255).astype("u1")), roughness=0.7)


def snowman(source):
    # It lives in the shade: snow gives back a little of the sky's light, or nobody would see it there.
    position, normal, uv, index, image = load(source)
    save("snowman.glb", quarter(stand(position, 1.02), -1), quarter(normal, -1), uv, index, image.resize((1024, 1024), Image.LANCZOS), roughness=0.85, glow=0.3)


if __name__ == "__main__":
    {"car": car, "penguin": penguin, "snowman": snowman}[sys.argv[1]](sys.argv[2])
