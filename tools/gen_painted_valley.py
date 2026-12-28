#!/usr/bin/env python3
"""Writes public/demos/demo_game_painted_valley.tsuji, "The Painted Valley": one Terrain, five layers, and what grows by
their masks.

Rock and snow lay themselves by slope and height; the path and the wood are painted. The Path is walked, the Grass mask
grows the Grass Field, the Wood mask sows the trees, the Rock mask the stones. Paint one of them and all of it follows. Trees and stones go to the Player as Solid Things.
"""
import base64
import json
import math
import pathlib
import zlib

ROOT = pathlib.Path(__file__).parent.parent
SIZE, CELLS, RES = 120.0, 128, 256
nodes, wires = [], []


def V(x, y, z):
    return {"x": x, "y": y, "z": z}


def add(id_, type_, x, y, **params):
    nodes.append({"id": id_, "type": type_, "params": {"name": id_, **params}, "position": {"x": x, "y": y}})


def wire(source, target):
    (a, sa), (b, sb) = source.split(".", 1), target.split(".", 1)
    wires.append({"id": f"{source}->{target}", "fromNode": a, "fromSocket": sa, "toNode": b, "toSocket": sb})


def smooth(a, b, x):
    t = min(1, max(0, (x - a) / (b - a)))
    return t * t * (3 - 2 * t)


def path_x(z):
    """Where the path runs, from one end of the valley to the other."""
    return 9 * math.sin(z * 0.055) + 3 * math.sin(z * 0.13 + 1)


def rolling(x, z):
    return (math.sin(x * 0.09 + 1.3) * math.cos(z * 0.07) * 0.5 + math.sin(x * 0.21 + z * 0.16) * 0.25 + math.sin(x * 0.4 - z * 0.33 + 2) * 0.12
            + math.sin(x * 0.75 + z * 0.62) * 0.06)


def height(x, z):
    away = abs(x - path_x(z))
    side = smooth(9, 44, away)
    ridge = 25 * side ** 1.4 * (0.8 + 0.35 * math.sin(z * 0.06 + (1 if x > 0 else 3)))
    return ridge + rolling(x, z) * (0.35 + 6.5 * side) + 0.25 * smooth(1, 6, away)


def wood(x, z):
    """Groves on the lower slopes."""
    away = abs(x - path_x(z))
    grove = math.sin(x * 0.11 + 2) * math.sin(z * 0.09 + 0.6) + 0.35 * math.sin(x * 0.3 + z * 0.2)
    return smooth(0.15, 0.45, grove) * smooth(6, 9, away) * (1 - smooth(21, 27, away))


offsets = {}
for j in range(CELLS + 1):
    for i in range(CELLS + 1):
        h = height(-SIZE / 2 + i * SIZE / CELLS, -SIZE / 2 + j * SIZE / CELLS)
        offsets[str(j * (CELLS + 1) + i)] = round(h, 2)

# The painting, in the node's own format (terrainLayers.ts, encodePaint): rows from -Z, each byte the step from the last.
LAYERS = 5
painted = bytearray()
for layer in range(LAYERS):
    before = 0
    for j in range(RES):
        z = -SIZE / 2 + (j + 0.5) * SIZE / RES
        for i in range(RES):
            x = -SIZE / 2 + (i + 0.5) * SIZE / RES
            on_path = 1 - smooth(0.9, 2.0 + 0.35 * math.sin(z * 0.9), abs(x - path_x(z)))
            value = round(255 * (on_path if layer == 2 else (1 - on_path) * wood(x, z) if layer == 4 else 0))
            painted.append((value - before) & 255)
            before = value
paint = f"layers1:{RES}:{LAYERS}:{base64.b64encode(zlib.compress(bytes(painted), 6)).decode()}"

add("grass_look", "texture/procedural", 0, 0, type="turbulence", scale=6, octaves=4, seed=3, colorA=0xFFFFFF, colorB=0xAEB79A)
add("rock_look", "texture/procedural", 0, 340, type="turbulence", scale=5, octaves=5, seed=8, colorA=0xFFFFFF, colorB=0x7E7A78)
add("path_look", "texture/procedural", 0, 680, type="perlin", scale=14, octaves=4, seed=5, colorA=0xFFFFFF, colorB=0xB9A58C)
add("valley", "object/terrain", 420, 0, width=SIZE, depth=SIZE, resolution=f"{CELLS}x{CELLS}", heightScale=26, sculptOffsets=offsets, layerCount=LAYERS, layerPaint=paint, paintResolution=str(RES),
    brushOn="2", brushSize=3, layerRule1="steep", layerFrom1=33, layerBlend1=10, layerFrom3=21, layerBlend3=4,
    layerName4="Wood", layerRule4="hand", layerColor4=0x4C6636, layerColor0=0x6B9142, roughness=0.95, metalness=0)
for source, i in [("grass_look", 0), ("rock_look", 1), ("path_look", 2)]:
    wire(f"{source}.texture", f"valley.layer{i}")

# What grows: each by the mask of its layer.
add("trunk", "object/cylinder", 420, 900, location=V(0, 0.6, 0), scale=V(0.3, 1.2, 0.3), pivot=V(0, 0, 0), color=0x5B3D2B, roughness=1, metalness=0)
add("skirt", "object/cone", 420, 1200, location=V(0, 2.1, 0), scale=V(2.3, 2.4, 2.3), pivot=V(0, 0, 0), color=0x3E6A3F, roughness=1, metalness=0)
add("top", "object/cone", 420, 1500, location=V(0, 3.5, 0), scale=V(1.6, 2.2, 1.6), pivot=V(0, 0, 0), color=0x4B7A48, roughness=1, metalness=0)
add("tree", "structure/merge", 760, 1100)
for i, part in enumerate(["trunk", "skirt", "top"]):
    wire(f"{part}.geometry", f"tree.in{i}")
add("sow_trees", "physics/sample", 1100, 700, count=260, seed=4, spacing=2.6, maxSlope=34)
add("trees", "structure/instance-on-points", 1460, 800, scaleMin=0.75, scaleMax=1.5, rotationJitter=180, axis="Y", seed=2)
add("stone", "object/sphere", 760, 1500, segments=5, location=V(0, 0.15, 0), scale=V(1.1, 0.8, 0.9), pivot=V(0, 0, 0), color=0x8A847E, roughness=1, metalness=0)
add("sow_stones", "physics/sample", 1100, 1300, count=140, seed=9, spacing=1.6)
add("stones", "structure/instance-on-points", 1460, 1400, scaleMin=0.3, scaleMax=1.5, rotationJitter=180, axis="Y", seed=6)
wire("valley.geometry", "sow_trees.geometry")
wire("valley.mask4", "sow_trees.mask")
wire("valley.geometry", "sow_stones.geometry")
wire("valley.mask1", "sow_stones.mask")
wire("tree.geometry", "trees.geometry")
wire("sow_trees.points", "trees.points")
wire("stone.geometry", "stones.geometry")
wire("sow_stones.points", "stones.points")
# What was sown is also in the way: of Simon, and of the camera behind him.
add("solid", "structure/merge", 1460, 1900)
wire("trees.geometry", "solid.in0")
wire("stones.geometry", "solid.in1")
add("lawn", "structure/grass-field", 1100, 0, subdivisions=300, size=44, bladeHeight=0.34, bladeWidth=0.05, densityThreshold=0.55, groundResolution=256, windInfluence=0.7, baseColor=0x4C6C30, tipColor=0x9DB558)
wire("valley.mask0", "lawn.densityMap")
wire("valley.geometry", "lawn.ground")

# Somebody to walk it.
start_z = 46
add("start", "object/empty", 1460, 0, location=V(path_x(start_z), 0, start_z), rotation=V(0, 0.25, 0))
add("simon", "object/gltf", 1460, 260, filePath="demos/simon.glb", scale=V(1.74, 1.74, 1.74))
inside = json.loads((ROOT / "src/shared/graph/playerGroup.json").read_text())
for n in inside["nodes"]:
    n["id"] = f"player_{n['id']}"
for c in inside["connections"]:
    c.update(fromNode=f"player_{c['fromNode']}", toNode=f"player_{c['toNode']}")
    c["id"] = f"{c['fromNode']}.{c['fromSocket']}->{c['toNode']}.{c['toSocket']}"
add("player", "structure/group", 1820, 0)
nodes[-1]["subgraph"] = {**inside, "keyframes": {}, "markers": [], "exposedParams": []}
wire("start.matrix", "player.start")
wire("simon.geometry", "player.character")
wire("valley.geometry", "player.ground")
wire("solid.geometry", "player.solids")
# The lawn goes with whoever walks: blades only where they are seen.
wire("player.position", "lawn.center")

add("sky", "game/sky", 2200, 0, hour=16.8, clouds=0.35, bloom=0.2, vignette=0.2, grain=0)
add("output", "render", 2200, 700, timelineEnabled=False, fps=60, msaa=4)

graph = {"nodes": nodes, "connections": wires, "keyframes": {}, "markers": [], "exposedParams": []}
empty = {"nodes": [], "connections": [], "keyframes": {}, "markers": [], "exposedParams": []}
like = json.loads((ROOT / "public/demos/demo_game_timelines.tsuji").read_text())
project = {**{k: v for k, v in like.items() if k != "canvases"}, "canvases": [graph] + [empty] * (len(like["canvases"]) - 1), "activeCanvas": 0}
out = ROOT / "public/demos/demo_game_painted_valley.tsuji"
out.write_text(json.dumps(project, ensure_ascii=False, separators=(",", ":")) + "\n")
print(f"{out.name}: {len(nodes)} nodes, {len(wires)} wires, paint {len(paint) // 1024} KB, file {out.stat().st_size // 1024} KB")
