#!/usr/bin/env python3
"""Writes public/demos/demo_game_island.tsuji, "The Island": the remake of What the Stones Keep, wired.

One Terrain, six layers, and what grows by their masks; a sea that reads the relief; the whale of the first island, now
Frozen Geometry (island/whale.json), laid on the beach by a Place on Ground. The Story hears the graph through "in" and
answers through "out". The turf house, the wreck and the lighthouse stand in their
places, with nobody in them yet.

x goes east, z south; the sea is at 0. Whoever plays arrives on the south beach.
"""
import base64
import json
import math
import pathlib
import zlib

import numpy as np

ROOT = pathlib.Path(__file__).parent.parent
SIZE, CELLS, RES = 320.0, 256, 512
SEA_FLOOR = -9.0
START, WHALE = (6, 112), (-24, 118)
HOUSE, WRECK, LIGHTHOUSE = (-34, 29), (80, 72), (-90, -62)
# The house looks down the track, at whoever comes up from the beach; its door is this far in front.
HOUSE_TURN, DOOR = -107, (-35.1, 32.6)
# x, z, height: the track is walked, so it is never steep.
TRACK = [(6, 108, 2.2), (0, 84, 3.6), (-18, 62, 5.2), (-32, 46, 6.8), (-50, 26, 8.6), (-66, 6, 11.2), (-80, -16, 16.6), (-90, -38, 22), (-90, -57, 25)]
TO_WRECK = [(0, 84, 3.6), (22, 84, 3.4), (46, 78, 3), (66, 75, 2.8)]
nodes, wires = [], []


def V(x, y, z):
    return {"x": x, "y": y, "z": z}


def add(id_, type_, x, y, **params):
    nodes.append({"id": id_, "type": type_, "params": {"name": id_, **params}, "position": {"x": x, "y": y}})


def wire(source, target):
    (a, sa), (b, sb) = source.split(".", 1), target.split(".", 1)
    wires.append({"id": f"{source}->{target}", "fromNode": a, "fromSocket": sa, "toNode": b, "toSocket": sb})


# ------------------------------------------------------------------------------------------------------- the relief
def smooth(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def noise(x, z, seed):
    """Value noise, -1 to 1, one bump per unit."""
    def corner(i, j):
        v = np.sin(i * 127.1 + j * 311.7 + seed * 74.7) * 43758.5453
        return (v - np.floor(v)) * 2 - 1
    i, j = np.floor(x), np.floor(z)
    u, v = x - i, z - j
    u, v = u * u * u * (u * (u * 6 - 15) + 10), v * v * v * (v * (v * 6 - 15) + 10)
    return (corner(i, j) * (1 - u) + corner(i + 1, j) * u) * (1 - v) + (corner(i, j + 1) * (1 - u) + corner(i + 1, j + 1) * u) * v


def fbm(x, z, seed, octaves=4):
    return sum(noise(x * 2 ** o, z * 2 ** o, seed + o) * 0.5 ** (o + 1) for o in range(octaves))


def ridged(x, z, seed, octaves=4):
    """Crests. Each octave is turned, or they would all line up with the grid of the noise."""
    total = 0
    for o in range(octaves):
        c, s = math.cos(0.6 + o * 1.1), math.sin(0.6 + o * 1.1)
        total = total + (1 - np.abs(noise((x * c - z * s) * 2 ** o, (x * s + z * c) * 2 ** o, seed + o))) ** 2 * 0.5 ** (o + 1)
    return total


def along(x, z, line):
    """How far each place is from a line, and the height the line has there."""
    best, level = np.full(x.shape, 1e9), np.zeros(x.shape)
    for (ax, az, ah), (bx, bz, bh) in zip(line, line[1:]):
        t = np.clip(((x - ax) * (bx - ax) + (z - az) * (bz - az)) / ((bx - ax) ** 2 + (bz - az) ** 2), 0, 1)
        d = np.hypot(x - ax - t * (bx - ax), z - az - t * (bz - az))
        level = np.where(d < best, ah + t * (bh - ah), level)
        best = np.minimum(best, d)
    return best, level


def inland(x, z):
    """Metres from the shore: more than 0 on land."""
    a = np.arctan2(z, x)
    r = np.hypot(x, z)
    coast = 124 + 7 * np.sin(a * 3 + 0.6) + 5 * np.sin(a * 5 + 2) + 9 * fbm(x / 26, z / 26, 3)
    # The headland of the lighthouse goes out to sea, and so does the beach of the whale.
    return coast + 16 * np.exp(-((a + 2.54) / 0.24) ** 2) + 11 * np.exp(-((a - 1.65) / 0.45) ** 2) - r


def height(x, z):
    d = inland(x, z)
    south = np.abs(np.arctan2(x, z))
    # Cliffs come further round on the west side, where the beach ends against them.
    cliff = smooth(1.35, 1.95, south + np.where(x < 0, 0.38, 0))
    beach = 0.13 * d - 0.0018 * np.clip(d, 0, 30) ** 2
    shelf = np.where(d > 0, np.minimum(beach, 2.3 + 0.045 * d), np.maximum(0.16 * d, SEA_FLOOR))
    wall = np.where(d > 0, (19 + 9 * fbm(x / 30, z / 30, 9)) * smooth(0, 7, d + 2.4 * fbm(x / 7, z / 7, 12)) + 0.05 * d, np.maximum(0.5 * d, SEA_FLOOR))
    h = shelf * (1 - cliff) + wall * cliff
    land = smooth(14, 44, d)
    h = h + land * (3.2 * fbm(x / 34, z / 34, 20) + 0.7 * fbm(x / 7, z / 7, 31))
    # The great wall: a plateau in two steps, cut by buttresses, that stands behind the meadows.
    for mx, mz, a, b, rise, seed in [(34, -48, 88, 66, 24, 70), (38, -56, 66, 47, 15, 75)]:
        q = np.hypot((x - mx) / a, (z - mz) / b)
        rim = (1 - q) * 60 + 13 * fbm(x / 27, z / 27, seed) + 4.5 * ridged(x / 9, z / 9, seed + 2, 2)
        h = h + rise * smooth(0, 6.5, rim) * smooth(8, 26, d)
    # The peaks on top of it.
    for mx, mz, top, wide, seed in [(24, -58, 62, 56, 40), (66, -40, 38, 40, 50)]:
        away = np.hypot(x - mx, (z - mz) * 1.12) + 13 * fbm(x / 30, z / 30, seed)
        cone = np.clip(1 - away / wide, 0, 1)
        h = h + top * cone ** 1.35 * (0.35 + 1.05 * ridged(x / 38, z / 38, seed + 5, 3)) * smooth(4, 26, d)
    # Dunes on the beach, small enough to walk over.
    h = h + (1 - cliff) * smooth(3, 10, d) * (1 - smooth(26, 40, d)) * 0.35 * fbm(x / 9, z / 9, 60)
    for (fx, fz), level, flat, fade in [(HOUSE, 6.8, 11, 16), (WRECK, 2.8, 17, 18), (LIGHTHOUSE, 25, 9, 30), (START, 1.9, 7, 14), (WHALE, 1.35, 5, 15)]:
        k = 1 - smooth(flat, flat + fade, np.hypot(x - fx, z - fz))
        h = h * (1 - k) + level * k
    for line in (TRACK, TO_WRECK):
        away, level = along(x, z, line)
        k = 1 - smooth(1.6, 15, away)
        h = h * (1 - k) + level * k
    # Stacks in the surf, west of the whale.
    for sx, sz, tall, wide in [(-116, 101, 27, 6.5), (-131, 88, 19, 5), (-103, 113, 12, 3.6)]:
        away = np.hypot(x - sx, z - sz) + 1.8 * fbm(x / 5, z / 5, 90)
        h = np.maximum(h, SEA_FLOOR + (tall - SEA_FLOOR + 2 * fbm(x / 3.5, z / 3.5, 95)) * (1 - smooth(wide * 0.62, wide * 1.35, away)))
    # Down to the sea floor before the terrain ends.
    edge = np.maximum(np.abs(x), np.abs(z))
    k = smooth(SIZE / 2 - 16, SIZE / 2 - 2, edge)
    return np.maximum(h * (1 - k) + SEA_FLOOR * k, SEA_FLOOR)


grid = np.linspace(-SIZE / 2, SIZE / 2, CELLS + 1)
relief = height(*np.meshgrid(grid, grid))
offsets = {str(i): round(float(h), 1 if h < -2 else 2) for i, h in enumerate(relief.ravel())}

# ----------------------------------------------------------------------------------------------------- the painting
texel = (np.arange(RES) + 0.5) / RES * SIZE - SIZE / 2
px, pz = np.meshgrid(texel, texel)
track = np.minimum(along(px, pz, TRACK)[0], along(px, pz, TO_WRECK)[0]) + 0.5 * fbm(px / 3, pz / 3, 80)
# A way from the track to the door, and the earth trodden around the walls.
yard = np.minimum(along(px, pz, [(DOOR[0], DOOR[1], 0), (-37.6, 39.8, 0)])[0], np.hypot(px - HOUSE[0], pz - HOUSE[1]) - 4.2) + 0.5 * fbm(px / 3, pz / 3, 80)
on_track = (1 - smooth(0.8, 1.9, np.minimum(track, yard))) * 0.92
black_plain = 1 - smooth(15, 25, np.hypot(px - WRECK[0], pz - WRECK[1]) + 7 * fbm(px / 12, pz / 12, 81))
# Meadows: around the house, and in drifts along the way.
meadow = np.maximum(1 - smooth(20, 32, np.hypot(px - HOUSE[0], pz - HOUSE[1]) + 12 * fbm(px / 14, pz / 14, 82)), smooth(0.1, 0.3, fbm(px / 26, pz / 26, 85)) * smooth(30, 42, inland(px, pz)))
meadow = meadow * smooth(7, 9, np.hypot(px - HOUSE[0], pz - HOUSE[1]))
hand = {2: on_track, 4: black_plain * (1 - on_track), 5: 0.5 * meadow * (1 - on_track)}
LAYERS = 6
painted = bytearray()
for layer in range(LAYERS):
    # The node's own format (terrainLayers.ts, encodePaint): rows from -Z, each byte the step from the last.
    row = np.round(255 * hand.get(layer, np.zeros((RES, RES)))).astype(int).ravel()
    painted += (np.diff(row, prepend=0) & 255).astype(np.uint8).tobytes()
paint = f"layers1:{RES}:{LAYERS}:{base64.b64encode(zlib.compress(bytes(painted), 9)).decode()}"

add("moss_look", "texture/procedural", 0, 0, type="turbulence", scale=6, octaves=4, seed=3, colorA=0xFFFFFF, colorB=0xA3A67E)
add("rock_look", "texture/procedural", 0, 340, type="turbulence", scale=9, octaves=6, seed=8, colorA=0xFFFFFF, colorB=0x827C78)
add("sand_look", "texture/procedural", 0, 680, type="perlin", scale=18, octaves=4, seed=5, colorA=0xFFFFFF, colorB=0xA9A6A8)
add("land", "object/terrain", 420, 0, width=SIZE, depth=SIZE, resolution=f"{CELLS}x{CELLS}", heightScale=10, sculptOffsets=offsets, layerCount=LAYERS, layerPaint=paint, paintResolution=str(RES),
    brushOn="2", brushSize=3, edgeBreak=0.5, roughness=0.95, metalness=0,
    layerName0="Moss", layerColor0=0x66783A, layerTiling0=5,
    layerColor1=0x5A5552, layerFrom1=34, layerBlend1=10, layerTiling1=19,
    layerName2="Track", layerColor2=0x776654,
    layerFrom3=62, layerBlend3=9,
    layerName4="Black Sand", layerColor4=0x4A4A50, layerFrom4=2.5, layerBlend4=0.8, layerTiling4=4,
    layerName5="Meadow", layerRule5="hand", layerColor5=0x7E8F3E)
for source, i in [("moss_look", 0), ("rock_look", 1), ("sand_look", 2), ("sand_look", 4), ("moss_look", 5)]:
    wire(f"{source}.texture", f"land.layer{i}")

# --------------------------------------------------------------------------------------------------------- the sea
add("sea", "game/water", 1160, 0, level=0, extent=1500, waves=1, clarity=0.4, foamWidth=1.3, shallow=0x3F8C8C, deep=0x0C2B49)
wire("land.geometry", "sea.landscape")
wire("sky.atmosphere", "sea.atmosphere")
wire("player.position", "sea.viewer")

# ------------------------------------------------------------------------------------------------- what grows on it
# Two covers: the short grass with its drifts of lupins, and tall dry tufts in the meadows. They part where one walks.
for id_, y, grown, look in [("grass", 700, "land.mask0", dict(perSide=370, area=56, height=0.38, width=0.055, flowers=1.6, seed=1)),
                            ("tall_grass", 900, "land.mask5", dict(perSide=130, area=66, height=0.85, width=0.06, flowers=0, seed=7, baseColor=0x46522A, tipColor=0x9A9150, dryColor=0xC2A867))]:
    add(id_, "game/ground-cover", 1160, y, **look)
    wire("land.geometry", f"{id_}.landscape")
    wire("sky.atmosphere", f"{id_}.atmosphere")
    wire("player.position", f"{id_}.center")
    wire(grown, f"{id_}.grassMap")
wire("land.mask5", "grass.flowerMap")
add("stone", "object/sphere", 760, 1300, segments=5, location=V(0, 0.12, 0), scale=V(1.2, 0.8, 0.95), pivot=V(0, 0, 0), color=0x4F4A48, roughness=1, metalness=0)
add("sow_stones", "physics/sample", 1160, 1100, count=420, seed=27, spacing=2.2, minHeight=1, maxSlope=44)
add("sow_boulders", "physics/sample", 1160, 1400, count=70, seed=37, spacing=5, minHeight=0.3)
add("stones", "structure/instance-on-points", 1500, 1100, scaleMin=0.4, scaleMax=2.4, rotationJitter=180, axis="Y", seed=6)
add("boulders", "structure/instance-on-points", 1500, 1400, scaleMin=0.25, scaleMax=1.2, rotationJitter=180, axis="Y", seed=8)
for sown, points, mask in [("stones", "sow_stones", 1), ("boulders", "sow_boulders", 4)]:
    wire("land.geometry", f"{points}.geometry")
    wire(f"land.mask{mask}", f"{points}.mask")
    wire("stone.geometry", f"{sown}.geometry")
    wire(f"{points}.points", f"{sown}.points")
add("solid", "structure/merge", 1840, 1250)
wire("stones.geometry", "solid.in0")
wire("boulders.geometry", "solid.in1")
# Angelica, taller than the grass, in the meadows: three stems and their umbels.
parts = []
for i, (x, z, tall, wide) in enumerate([(0, 0, 0.98, 0.2), (0.13, 0.06, 0.84, 0.15), (-0.1, 0.1, 0.72, 0.13)]):
    add(f"stem{i + 1}", "object/cylinder", 420, 1500 + i * 300, segments=5, location=V(x, tall / 2, z), scale=V(0.022, tall, 0.022), pivot=V(0, 0, 0), color=0x6F7F45, roughness=1, metalness=0)
    add(f"umbel{i + 1}", "object/sphere", 420, 2400 + i * 300, segments=8, location=V(x, tall, z), scale=V(wide, wide * 0.5, wide), pivot=V(0, 0, 0), color=0xC9CFA0, roughness=1, metalness=0)
    parts += [f"stem{i + 1}", f"umbel{i + 1}"]
add("angelica", "structure/merge", 760, 1700)
for i, part in enumerate(parts):
    wire(f"{part}.geometry", f"angelica.in{i}")
add("sow_angelica", "physics/sample", 1160, 1700, count=650, seed=21, spacing=1.1, maxSlope=28)
add("angelicas", "structure/instance-on-points", 1500, 1700, scaleMin=0.55, scaleMax=1.2, rotationJitter=180, axis="Y", seed=3)
wire("land.geometry", "sow_angelica.geometry")
wire("land.mask5", "sow_angelica.mask")
wire("angelica.geometry", "angelicas.geometry")
wire("sow_angelica.points", "angelicas.points")

# ------------------------------------------------------------------------------------------------------- the whale
bones = json.loads((ROOT / "tools/island/whale.json").read_text())
add("whale_place", "game/ground-point", 2300, 1100, position=V(WHALE[0], 0, WHALE[1]), rotation=70)
wire("land.geometry", "whale_place.landscape")
add("whale", "object/frozen", 2640, 1100, uvs=[], color=0xFFFFFF, roughness=1, metalness=0, **bones)
wire("whale_place.matrix", "whale.matrix")
add("at_whale", "logic/trigger-zone", 2640, 1450, shape="box", size=V(10, 5, 17))
wire("whale_place.matrix", "at_whale.zone")
wire("player.position", "at_whale.target")
add("key_e", "io/keyboard", 2640, 1700, key="e")
add("touch", "logic/boolean", 2980, 1500, op="and")
wire("at_whale.inside", "touch.a")
wire("key_e.pressed", "touch.b")
add("not_yet", "logic/compare", 2980, 1700, op="less", b=0.5)
wire("story.out:touched", "not_yet.a")
add("show_prompt", "logic/boolean", 3320, 1600, op="and")
wire("at_whale.inside", "show_prompt.a")
wire("not_yet.out", "show_prompt.b")
add("prompt", "object/text", 3660, 1500, text="E   Touch the bones", fontSize=15, depth=0.02, faceCamera=True, location=V(WHALE[0], 1.35 + 3.2, WHALE[1]), color=0x16242B, roughness=1, metalness=0)
wire("show_prompt.out", "prompt.visible")

# --------------------------------------------------------------------------------------------------- the turf house
# A model made with Tripo (prompt in island/README.md), made ready by island/prep_model.py. It has a door at each end.
add("house_place", "game/ground-point", 2300, 2100, position=V(HOUSE[0], -0.12, HOUSE[1]), rotation=HOUSE_TURN)
wire("land.geometry", "house_place.landscape")
add("house", "object/gltf", 2640, 2100, filePath="demos/turf_house.glb")
wire("house_place.matrix", "house.matrix")
wire("house.geometry", "solid.in2")
add("smoke", "game/plume", 2640, 2500, preset="smoke", location=V(-33.52, 6.6, 27.44), onGround=True, size=0.12, power=0.5, colorA=0xB9BAB8, colorB=0xD6D8D8, wind=V(1.2, 0, -0.5), seed=5)
wire("land.geometry", "smoke.landscape")
wire("sky.atmosphere", "smoke.atmosphere")

# -------------------------------------------------------------------------------------- the wreck and the lighthouse
# Tripo models too. The plane shows its door and its broken side to whoever comes along the track.
for i, (id_, at, up, turn, file) in enumerate([("wreck", WRECK, 0, -78, "plane_wreck"), ("lighthouse", LIGHTHOUSE, -0.15, -84, "lighthouse")]):
    add(f"{id_}_place", "game/ground-point", 2300, 2900 + i * 400, position=V(at[0], up, at[1]), rotation=turn)
    wire("land.geometry", f"{id_}_place.landscape")
    add(id_, "object/gltf", 2640, 2900 + i * 400, filePath=f"demos/{file}.glb")
    wire(f"{id_}_place.matrix", f"{id_}.matrix")
    wire(f"{id_}.geometry", f"solid.in{3 + i}")

# ------------------------------------------------------------------------------------------------------- the story
add("story", "game/story", 3320, 700, titleScreen=False, save=False, script="""\
in at_whale
in touch
out touched 0

== arrival
when start
fade out 0
fade in 3
title The Island | Arrows or ZQSD to walk, Shift to run, E to act
wait 5
think Black sand. No boat, no one. Something pale further along the beach.

== whale
when touch
set touched 1
think Whale ribs. Taller than me. The sand gives them back, one storm in ten.
""")
wire("at_whale.inside", "story.in:at_whale")
wire("touch.out", "story.in:touch")

# ------------------------------------------------------------------------------------------------ who walks, and when
add("start", "object/empty", 2300, 0, location=V(START[0], 0, START[1]), rotation=V(0, 1.25, 0))
add("simon", "object/gltf", 2300, 260, filePath="demos/simon.glb", scale=V(1.74, 1.74, 1.74))
inside = json.loads((ROOT / "src/shared/graph/playerGroup.json").read_text())
for n in inside["nodes"]:
    n["id"] = f"player_{n['id']}"
for c in inside["connections"]:
    c.update(fromNode=f"player_{c['fromNode']}", toNode=f"player_{c['toNode']}")
    c["id"] = f"{c['fromNode']}.{c['fromSocket']}->{c['toNode']}.{c['toSocket']}"
add("player", "structure/group", 2640, 0)
nodes[-1]["subgraph"] = {**inside, "keyframes": {}, "markers": [], "exposedParams": []}
wire("start.matrix", "player.start")
wire("simon.geometry", "player.character")
wire("land.geometry", "player.ground")
wire("solid.geometry", "player.solids")
wire("story.locked", "player.held")
wire("player.position", "story.player")

add("sky", "game/sky", 3660, 0, hour=17.2, clouds=0.55, overcast=0.25, mist=0.4, azimuth=-12, bloom=0.25, vignette=0.28, grain=0.01, shadowRange=36)
wire("player.position", "sky.focus")
add("sea_sound", "sound/ambience", 3660, 700, kind="sea", level=0.55, spatial=True, position=V(0, 1, 134), innerRadius=30, outerRadius=130)
add("wind_sound", "sound/ambience", 3660, 1000, kind="wind", level=0.18)
add("output", "render", 4000, 0, timelineEnabled=False, fps=60, msaa=4)

graph = {"nodes": nodes, "connections": wires, "keyframes": {}, "markers": [], "exposedParams": []}
empty = {"nodes": [], "connections": [], "keyframes": {}, "markers": [], "exposedParams": []}
like = json.loads((ROOT / "public/demos/demo_game_timelines.tsuji").read_text())
project = {**{k: v for k, v in like.items() if k != "canvases"}, "canvases": [graph] + [empty] * (len(like["canvases"]) - 1), "activeCanvas": 0}
out = ROOT / "public/demos/demo_game_island.tsuji"
out.write_text(json.dumps(project, ensure_ascii=False, separators=(",", ":")) + "\n")
print(f"{out.name}: {len(nodes)} nodes, {len(wires)} wires, paint {len(paint) // 1024} KB, file {out.stat().st_size // 1024} KB, top {relief.max():.0f} m")

if __name__ == "__main__" and "--map" in __import__("sys").argv:
    from PIL import Image
    gx, gz = np.gradient(relief, SIZE / CELLS)
    shade = np.clip(0.55 + 0.4 * (gx + gz) / np.sqrt(1 + gx ** 2 + gz ** 2), 0, 1)
    slope = np.degrees(np.arctan(np.hypot(gx, gz)))
    rgb = np.where((relief < 0)[..., None], [40, 90, 120], np.where((slope > 40)[..., None], [110, 100, 100], np.where((relief < 2.5)[..., None], [80, 80, 84], np.where((relief > 62)[..., None], [240, 245, 250], [110, 130, 60]))))
    Image.fromarray((rgb * shade[..., None] * 1.4).clip(0, 255).astype(np.uint8)).resize((900, 900)).save("/tmp/island_map.png")
