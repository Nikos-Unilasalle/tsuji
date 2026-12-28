#!/usr/bin/env python3
"""Makes a rigged Tripo character ready: python3 tools/island/prep_character.py in.glb out.glb [--dim 0.9]

Its bones and weights stay as they are. It is turned to look along +z, as Simon does, and its picture brought to 1024 px.
"""
import io
import json
import struct
import sys

import numpy as np
from PIL import Image

source, target = sys.argv[1], sys.argv[2]
dim = float(sys.argv[sys.argv.index("--dim") + 1]) if "--dim" in sys.argv else 1
data = open(source, "rb").read()
size = struct.unpack("<I", data[12:16])[0]
gltf, blob = json.loads(data[20:20 + size]), data[28 + size:]
views = gltf["bufferViews"]
part = lambda i: blob[views[i].get("byteOffset", 0):][:views[i]["byteLength"]]

# Where the toes are from the ankles says which way it looks.
a = gltf["accessors"][gltf["meshes"][0]["primitives"][0]["attributes"]["POSITION"]]
points = np.frombuffer(part(a["bufferView"]), "<f4", a["count"] * 3, a.get("byteOffset", 0)).reshape(-1, 3)
feet = points[points[:, 1] < 0.03 * points[:, 1].max()]
shins = points[(points[:, 1] > 0.12 * points[:, 1].max()) & (points[:, 1] < 0.2 * points[:, 1].max())]
ahead = (feet.max(0) + feet.min(0)) / 2 - (shins.max(0) + shins.min(0)) / 2
turn = np.arctan2(-ahead[0], ahead[2]) if abs(ahead[0]) + abs(ahead[2]) > 1e-3 else 0
turn = round(turn / (np.pi / 2)) * np.pi / 2
# Turned for good, in the corners, the bones' own frames and the root bone: a node above them would be lost on the way.
spin = np.array([[np.cos(turn), 0, np.sin(turn)], [0, 1, 0], [-np.sin(turn), 0, np.cos(turn)]]).round(6)
whole = np.eye(4)
whole[:3, :3] = spin
half = np.array([0, np.sin(turn / 2), 0, np.cos(turn / 2)])
changed = {}


def rewrite(index, work):
    """An accessor of floats put through `work`, its place in the file kept."""
    a = gltf["accessors"][index]
    width = {"VEC3": 3, "MAT4": 16}[a["type"]]
    view = a["bufferView"]
    piece = bytearray(changed.get(view, part(view)))
    at = a.get("byteOffset", 0)
    values = work(np.frombuffer(bytes(piece), "<f4", a["count"] * width, at).reshape(-1, width)).astype("<f4")
    piece[at:at + values.nbytes] = values.tobytes()
    changed[view] = bytes(piece)
    if "min" in a:
        a["min"], a["max"] = values.min(0).tolist(), values.max(0).tolist()


shape = gltf["meshes"][0]["primitives"][0]["attributes"]
rewrite(shape["POSITION"], lambda v: v @ spin.T)
rewrite(shape["NORMAL"], lambda v: v @ spin.T)
rewrite(gltf["skins"][0]["inverseBindMatrices"], lambda m: (whole.reshape(4, 4) @ m.reshape(-1, 4, 4)).reshape(-1, 16))
for i in gltf["scenes"][0]["nodes"]:
    root = gltf["nodes"][i]
    if "mesh" in root:
        continue
    x, y, z, w = root.get("rotation", [0, 0, 0, 1])
    q = np.array([x, y, z, w])
    root["rotation"] = [float(v) for v in (*(half[3] * q[:3] + q[3] * half[:3] + np.cross(half[:3], q[:3])), half[3] * q[3] - half[:3] @ q[:3])]
    root["translation"] = [float(v) for v in spin @ root.get("translation", [0, 0, 0])]

picture = Image.open(io.BytesIO(part(gltf["images"][0]["bufferView"]))).convert("RGB").resize((1024, 1024), Image.LANCZOS).point(lambda v: v * dim)
out = io.BytesIO()
picture.save(out, "JPEG", quality=86, optimize=True)
raw = [out.getvalue() if i == gltf["images"][0]["bufferView"] else changed.get(i, part(i)) for i in range(len(views))]
chunk = b""
for view, piece in zip(views, raw):
    view.update(byteOffset=len(chunk), byteLength=len(piece))
    chunk += piece + b"\0" * (-len(piece) % 4)
gltf["images"][0]["mimeType"] = "image/jpeg"
gltf["buffers"] = [{"byteLength": len(chunk)}]
text = json.dumps(gltf, separators=(",", ":")).encode()
text += b" " * (-len(text) % 4)
with open(target, "wb") as f:
    f.write(struct.pack("<4sII", b"glTF", 2, 28 + len(text) + len(chunk)) + struct.pack("<I4s", len(text), b"JSON") + text + struct.pack("<I4s", len(chunk), b"BIN\0") + chunk)
print(target, len(data) // 1024, "->", (28 + len(text) + len(chunk)) // 1024, "KB, turned", round(np.degrees(turn)), "degrees, toes were toward", ahead.round(3))
