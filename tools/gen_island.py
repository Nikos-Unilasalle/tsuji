#!/usr/bin/env python3
"""Writes public/demos/demo_game_island.tsuji, "The Island": the remake of What the Stones Keep, wired.

One Terrain, six layers, and what grows by their masks; a sea that reads the relief; the whale of the first island, now
Frozen Geometry (island/whale.json), laid on the beach by a Snap to Surface. The Story hears the graph through "in" and
answers through "out". Sigrún lives in the turf house, the lens of the lighthouse waits in the wreck, and a
troll follows whoever does not look at it.

x goes east, z south; the sea is at 0. Whoever plays arrives on the south beach.
"""
import base64
import json
import math
import pathlib
import zlib

import numpy as np

from island import shapes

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
add("sea", "game/water", 1160, 0, level=0, extent=1500, waves=1, clarity=0.4, foamWidth=1.3, swash=0.42, shallow=0x3F8C8C, deep=0x0C2B49)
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
# Basalt, split and not rolled (island/shapes.py): a heap on the slopes, a single block on the beach.
FROZEN = dict(uvs=[], color=0xFFFFFF, roughness=1, metalness=0)
add("heap", "object/frozen", 760, 1000, **FROZEN, **shapes.stones(3, [((1.15, 1.05, 0.95), (0, 0.08, 0), 10), ((0.6, 0.56, 0.7), (0.7, -0.02, 0.3), 50), ((0.42, 0.44, 0.4), (-0.5, -0.03, 0.52), -20), ((0.26, 0.3, 0.3), (0.45, -0.04, -0.52), 70)]))
add("block", "object/frozen", 760, 1300, **FROZEN, **shapes.stones(12, [((1.25, 1.1, 0.85), (0, 0.06, 0), 25), ((0.34, 0.3, 0.4), (0.62, -0.03, 0.4), -35)]))
add("sow_stones", "physics/sample", 1160, 1100, count=420, seed=27, spacing=2.2, minHeight=1, maxSlope=44)
add("sow_boulders", "physics/sample", 1160, 1400, count=70, seed=37, spacing=5, minHeight=0.3)
add("stones", "structure/instance-on-points", 1500, 1100, scaleMin=0.4, scaleMax=2.2, rotationJitter=180, axis="Y", seed=6)
add("boulders", "structure/instance-on-points", 1500, 1400, scaleMin=0.3, scaleMax=1.3, rotationJitter=180, axis="Y", seed=8)
for sown, points, mask, shape in [("stones", "sow_stones", 1, "heap"), ("boulders", "sow_boulders", 4, "block")]:
    wire("land.geometry", f"{points}.geometry")
    wire(f"land.mask{mask}", f"{points}.mask")
    wire(f"{shape}.geometry", f"{sown}.geometry")
    wire(f"{points}.points", f"{sown}.points")
add("solid", "structure/merge", 1840, 1250)
wire("stones.geometry", "solid.in0")
wire("boulders.geometry", "solid.in1")
# What the sea leaves: pebbles in patches where the waves stop, driftwood along the line of the last storm. They lie
# along the sand, and stop nobody.
add("pebbles", "object/frozen", 760, 3600, **FROZEN, **shapes.pebbles(5, 30, 0.85))
add("driftwood", "object/frozen", 760, 3900, **FROZEN, **shapes.driftwood(4))
for i, (id_, shape, sow, grow) in enumerate([("shingle", "pebbles", dict(count=700, seed=4, spacing=0.9, minHeight=0.12, maxHeight=1.05), dict(scaleMin=0.7, scaleMax=1.35, seed=5)),
                                             ("wrack", "driftwood", dict(count=42, seed=8, spacing=5, minHeight=0.9, maxHeight=1.75), dict(scaleMin=0.4, scaleMax=1.35, seed=9))]):
    add(f"sow_{id_}", "physics/sample", 1160, 3600 + i * 300, maxSlope=20, **sow)
    add(id_, "structure/instance-on-points", 1500, 3600 + i * 300, rotationJitter=180, axis="Y", **grow)
    wire("land.geometry", f"sow_{id_}.geometry")
    wire("land.mask4", f"sow_{id_}.mask")
    wire(f"{shape}.geometry", f"{id_}.geometry")
    wire(f"sow_{id_}.points", f"{id_}.points")
    wire(f"sow_{id_}.normals", f"{id_}.ups")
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
add("whale_place", "transform/snap-to-surface", 2300, 1100, at=V(WHALE[0], 0, WHALE[1]), lift=0, turn=70, lean=0)
wire("land.geometry", "whale_place.surface")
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
add("house_place", "transform/snap-to-surface", 2300, 2100, at=V(HOUSE[0], 0, HOUSE[1]), lift=-0.12, turn=HOUSE_TURN, lean=0)
wire("land.geometry", "house_place.surface")
add("house", "object/gltf", 2640, 2100, filePath="demos/turf_house.glb")
wire("house_place.matrix", "house.matrix")
wire("house.geometry", "solid.in2")
add("smoke", "game/plume", 2640, 2500, preset="smoke", location=V(-33.52, 6.6, 27.44), onGround=True, size=0.12, power=0.5, colorA=0xB9BAB8, colorB=0xD6D8D8, wind=V(1.2, 0, -0.5), seed=5)
wire("land.geometry", "smoke.landscape")
wire("sky.atmosphere", "smoke.atmosphere")

# -------------------------------------------------------------------------------------- the wreck and the lighthouse
# Tripo models too. The plane shows its door and its broken side to whoever comes along the track.
for i, (id_, at, up, turn, file) in enumerate([("wreck", WRECK, 0, -78, "plane_wreck"), ("lighthouse", LIGHTHOUSE, -0.15, -84, "lighthouse")]):
    add(f"{id_}_place", "transform/snap-to-surface", 2300, 2900 + i * 400, at=V(at[0], 0, at[1]), lift=up, turn=turn, lean=0)
    wire("land.geometry", f"{id_}_place.surface")
    add(id_, "object/gltf", 2640, 2900 + i * 400, filePath=f"demos/{file}.glb")
    wire(f"{id_}_place.matrix", f"{id_}.matrix")
    wire(f"{id_}.geometry", f"solid.in{3 + i}")

# ------------------------------------------------------------------------------------------------- the lens, and the light
# The rules are on the wires: a zone and E take the lens, a Counter is the pocket, a zone and E fit it. The story hears
# of it, and answers with three numbers: "touched", "lit" and "evening".
BRASS = dict(color=0xB98A3C, roughness=0.35, metalness=0.3, emissive=0x6B4A14, emissiveIntensity=0.5)


def prompt(id_, x, y, text, at, shown):
    add(id_, "object/text", x, y, text=f"E   {text}", fontSize=15, depth=0.02, faceCamera=True, location=V(*at), color=0xFFF3D6, emissive=0xFFE0A0, emissiveIntensity=0.9)
    wire(shown, f"{id_}.visible")


LENS = (76.6, 69.6)
add("lens_place", "transform/snap-to-surface", 4400, 0, at=V(LENS[0], 0, LENS[1]), lift=0.3, turn=30, lean=0)
wire("land.geometry", "lens_place.surface")
add("lens_glass", "object/sphere", 4400, 300, segments=20, location=V(0, 0, 0), scale=V(0.46, 0.46, 0.2), pivot=V(0, 0, 0), color=0xDDF3EE, roughness=0.05, metalness=0)
for i, (r, z) in enumerate([(0.29, 0), (0.2, 0.09), (0.2, -0.09)]):
    add(f"lens_ring{i + 1}", "object/disc", 4400, 600 + i * 300, radius=r, innerRadius=r - 0.045, depth=0.05, location=V(0, 0, z), rotation=V(0, 0, 0), **BRASS)
# It catches the light now and then: that is how one finds it.
add("glint", "math/expression", 4060, 300, formula="0.05 + 1.2 max(0, sin(1.7t))^12")
add("lens_look", "material/standard", 4060, 600, color=0x8FC4BC, emissive=0x9FF0DD, roughness=0.05, metalness=0)
wire("glint.value", "lens_look.emissiveIntensity")
wire("lens_look.material", "lens_glass.material")
add("lens", "structure/merge", 4740, 300, rotation=V(-0.5, 0, 0))
for i, part in enumerate(["lens_glass", "lens_ring1", "lens_ring2", "lens_ring3"]):
    wire(f"{part}.geometry", f"lens.in{i}")
wire("lens_place.matrix", "lens.matrix")
add("at_lens", "logic/trigger-zone", 4740, 0, shape="sphere", radius=3.9)
wire("lens_place.position", "at_lens.zone")
wire("player.position", "at_lens.target")
add("take", "logic/boolean", 5080, 0, op="and")
wire("at_lens.inside", "take.a")
wire("key_e.pressed", "take.b")
add("pocket", "logic/counter", 5420, 0, start=0, step=1, limits="stop", min=0, max=1)
wire("take.out", "pocket.add")
add("not_taken", "logic/compare", 5420, 300, op="less", b=0.5)
wire("pocket.value", "not_taken.a")
wire("not_taken.out", "lens.visible")
add("show_take", "logic/boolean", 5760, 300, op="and")
wire("at_lens.inside", "show_take.a")
wire("not_taken.out", "show_take.b")
prompt("take_prompt", 6100, 300, "Take the lens", (LENS[0], 2.8 + 1.5, LENS[1]), "show_take.out")

LAMP = (LIGHTHOUSE[0] - 0.06, 25 - 0.15 + 12.9, LIGHTHOUSE[1] - 0.54)
add("at_light", "logic/trigger-zone", 4740, 1500, shape="sphere", radius=4.4, location=V(LIGHTHOUSE[0] + 0.4, 25.9, LIGHTHOUSE[1] + 6))
wire("player.position", "at_light.target")
add("press_light", "logic/boolean", 5080, 1500, op="and")
wire("at_light.inside", "press_light.a")
wire("key_e.pressed", "press_light.b")
add("can_fit", "math/expression", 5420, 1500, formula="a b (1 - min(1, 20c))")
wire("at_light.inside", "can_fit.a")
wire("pocket.value", "can_fit.b")
wire("story.out:lit", "can_fit.c")
prompt("fit_prompt", 5760, 1500, "Fit the lens", (LIGHTHOUSE[0] + 0.4, 28.6, LIGHTHOUSE[1] + 4.3), "can_fit.value")

# "lit", from 0 to 1, does it all: the lamp, its light on the cape, and two beams that turn.
add("lamp_level", "math/expression", 5420, 2000, formula="9x")
add("glow_level", "math/expression", 5420, 2300, formula="240x")
add("beam_level", "math/expression", 5420, 2600, formula="0.16x")
add("beam_on", "logic/compare", 5420, 2900, op="greater", b=0.01)
for target in ["lamp_level.x", "glow_level.x", "beam_level.x", "beam_on.a"]:
    wire("story.out:lit", target)
add("lamp_look", "material/standard", 5760, 2000, color=0xFFF0C8, emissive=0xFFD27A, roughness=0.4, metalness=0)
wire("lamp_level.value", "lamp_look.emissiveIntensity")
add("lamp", "object/sphere", 6100, 2000, location=V(*LAMP), scale=V(0.8, 1, 0.8), pivot=V(0, 0, 0))
wire("lamp_look.material", "lamp.material")
wire("beam_on.out", "lamp.visible")
add("lamp_light", "light/point", 6100, 2300, location=V(*LAMP), color=0xFFCB80, distance=70, decay=1.6, castShadow=0)
wire("glow_level.value", "lamp_light.intensity")
add("beam_look", "material/standard", 5760, 2600, color=0xFFE6B0, emissive=0xFFE0A0, emissiveIntensity=1, shadeless=1, roughness=1, metalness=0)
wire("beam_level.value", "beam_look.opacity")
LENGTH = 260  # far enough for the haze to swallow the end of it
for i, side in enumerate([1, -1]):
    add(f"beam{i + 1}", "object/cone", 6100, 2600 + i * 300, location=V(side * (LENGTH / 2 + 0.4), 0, 0), rotation=V(0, 0, side * math.pi / 2), scale=V(20, LENGTH, 20), pivot=V(0, 0, 0))
    wire("beam_look.material", f"beam{i + 1}.material")
add("turning", "math/expression", 6100, 3200, formula="(0, 0.55t, 0)")
add("beams", "structure/merge", 6440, 2700, location=V(*LAMP))
wire("beam1.geometry", "beams.in0")
wire("beam2.geometry", "beams.in1")
wire("turning.vector", "beams.rotation")
wire("beam_on.out", "beams.visible")
# "evening" brings the dusk down over the way back.
add("hour", "math/expression", 3320, 0, formula="17.2 + 2.9x")
wire("story.out:evening", "hour.x")

# ----------------------------------------------------------------------------------------- who lives in the turf house
# Sigrún comes out when somebody knocks ("sigrun"), and gives her lantern ("lantern"). Attach puts it in the hand of
# whoever plays; it lights itself as the evening comes.
def before_house(ahead, aside):
    """A place in front of the house: so far from its middle, so far to the right of its door as one leaves it."""
    a = math.radians(HOUSE_TURN)
    return HOUSE[0] + ahead * math.cos(a) + aside * math.sin(a), HOUSE[1] - ahead * math.sin(a) + aside * math.cos(a)


SIGRUN, DOORSTEP = before_house(4.9, -1.15), before_house(6.4, 0.2)
add("sigrun_model", "object/gltf", 6660, 0, filePath="demos/sigrun.glb", scale=V(1.62, 1.62, 1.62))
add("sigrun", "game/avatar", 7000, 0, figure="human", location=V(SIGRUN[0], 0, SIGRUN[1]), turn=HOUSE_TURN + 90, looksAtPlayer=True, backpack=False)
# As in the Player: a skeleton that takes the proportions of the model, and the model bound to it by its own weights.
add("sigrun_bones", "rig/human", 6660, 260, autoFit=True, showControls=False)
add("sigrun_body", "rig/skin", 6660, 520, weightsFrom="file", showRig=False, bindTo="rest")
wire("sigrun_model.geometry", "sigrun_bones.fitTo")
wire("sigrun_model.geometry", "sigrun_body.geometry")
wire("sigrun_bones.geometry", "sigrun_body.rig")
wire("sigrun_body.geometry", "sigrun.character")
wire("land.geometry", "sigrun.landscape")
wire("player.position", "sigrun.player")
wire("story.out:sigrun", "sigrun.visible")
add("at_house", "logic/trigger-zone", 7000, 500, shape="sphere", radius=3.6, location=V(before_house(5.6, 0)[0], 7.7, before_house(5.6, 0)[1]))
wire("player.position", "at_house.target")
add("press_house", "logic/boolean", 7340, 500, op="and")
wire("at_house.inside", "press_house.a")
wire("key_e.pressed", "press_house.b")
for i, (id_, formula, text, at) in enumerate([("knock", "a (1 - b) (1 - c)", "Knock", (*before_house(4.6, 0), 9.4)), ("talk", "a b (1 - c)", "Talk", (*SIGRUN, 9.0))]):
    add(f"can_{id_}", "math/expression", 7340, 800 + i * 300, formula=formula)
    wire("at_house.inside", f"can_{id_}.a")
    wire("story.out:sigrun", f"can_{id_}.b")
    wire("story.locked", f"can_{id_}.c")
    prompt(f"{id_}_prompt", 7680, 800 + i * 300, text, (at[0], at[2], at[1]), f"can_{id_}.value")
IRON = dict(color=0x2C2B2D, roughness=0.6, metalness=0.4)
add("lantern_glow", "math/expression", 7340, 1500, formula="a min(1, 3b)")
wire("story.out:lantern", "lantern_glow.a")
wire("story.out:evening", "lantern_glow.b")
add("flame_level", "math/expression", 7680, 1500, formula="0.15 + 4x (1 + 0.12 sin(11t) sin(7.3t))")
wire("lantern_glow.value", "flame_level.x")
add("flame_look", "material/standard", 8020, 1500, color=0xFFD9A0, emissive=0xFFA74A, roughness=0.3, metalness=0)
wire("flame_level.value", "flame_look.emissiveIntensity")
for i, (id_, kind, at, size, look) in enumerate([
        ("lantern_foot", "object/cylinder", (0, -0.335, 0), (0.15, 0.05, 0.15), IRON), ("lantern_flame", "object/cylinder", (0, -0.235, 0), (0.105, 0.16, 0.105), {}),
        ("lantern_cap", "object/cone", (0, -0.115, 0), (0.17, 0.085, 0.17), IRON), ("lantern_ring", "object/disc", (0, -0.035, 0), (1, 1, 1), IRON),
        *[(f"lantern_bar{k + 1}", "object/cylinder", (0.062 * math.cos(k * math.pi / 2), -0.235, 0.062 * math.sin(k * math.pi / 2)), (0.012, 0.17, 0.012), IRON) for k in range(4)]]):
    more = dict(radius=0.045, innerRadius=0.034, depth=0.01, rotation=V(0, 0, 0)) if kind == "object/disc" else {}
    add(id_, kind, 8360, i * 300, location=V(*at), scale=V(*size), pivot=V(0, 0, 0), **more, **look)
wire("flame_look.material", "lantern_flame.material")
add("lantern", "structure/merge", 8700, 600)
for i, part in enumerate(["lantern_foot", "lantern_flame", "lantern_cap", "lantern_ring", "lantern_bar1", "lantern_bar2", "lantern_bar3", "lantern_bar4"]):
    wire(f"{part}.geometry", f"lantern.in{i}")
wire("story.out:lantern", "lantern.visible")
add("in_hand", "transform/attach", 9040, 600, turns="upright", offset=V(0, -0.08, 0))
wire("lantern.geometry", "in_hand.object")
wire("player.hand", "in_hand.holder")
wire("story.out:lantern", "in_hand.hold")
add("lantern_level", "math/expression", 9040, 1000, formula="7x (1 + 0.12 sin(11t) sin(7.3t))")
wire("lantern_glow.value", "lantern_level.x")
add("lantern_light", "light/point", 9380, 800, location=V(0, -0.2, 0), color=0xFFB066, distance=13, decay=1.4, castShadow=0)
wire("in_hand.matrix", "lantern_light.matrix")
wire("lantern_level.value", "lantern_light.intensity")

# ------------------------------------------------------------------------------------------------------------ the troll
# It moves when nobody looks, and no node knows that rule: a Trigger Zone shaped like the view of the player says
# whether it is seen, and two Integrates hold its place and its turn, which only change while it is not. It follows
# once the story says so ("troll"), never closer than the camera, and further off when the lantern is lit.
TROLL, TROLL_TURN = (75, 58.5), 150
add("troll_place", "transform/snap-to-surface", 10200, 0, at=V(TROLL[0], 0, TROLL[1]), lift=-0.06, turn=TROLL_TURN, lean=0.35)
wire("land.geometry", "troll_place.surface")
wire("troll_at.value", "troll_place.place")
wire("troll_facing.value", "troll_place.turn")
add("troll", "object/gltf", 10540, 0, filePath="demos/troll.glb")
wire("troll_place.matrix", "troll.matrix")
wire("troll.geometry", "solid.in5")
# Wider than the picture: nothing of it shows at the edge of a wide screen while it walks.
add("troll_seen", "logic/trigger-zone", 9040, 1500, shape="cone", radius=500, angle=135)
wire("player.view", "troll_seen.zone")
wire("troll_place.position", "troll_seen.target")
add("troll_free", "math/expression", 9380, 1500, formula="a (1 - b) (1 - c)")
wire("story.out:troll", "troll_free.a")
wire("troll_seen.inside", "troll_free.b")
wire("story.locked", "troll_free.c")
add("to_player", "vector/math", 9040, 1900, op="subtract")
wire("player.position", "to_player.a")
wire("troll_place.position", "to_player.b")
add("gap", "vector/decompose", 9040, 2200)
wire("to_player.out", "gap.vector")
add("troll_pace", "math/expression", 9380, 1900, formula="a max(0, min(6, hypot(x, z) - 8 - 4b))")
add("troll_step", "math/expression", 9720, 1900, formula="(a x / max(1, hypot(x, z)), 0, a z / max(1, hypot(x, z)))")
add("troll_turning", "math/expression", 9720, 2300, formula="230 a sin(atan2(-z, x) - b pi / 180)")
for axis in "xz":
    for target in ["troll_pace", "troll_step", "troll_turning"]:
        wire(f"gap.{axis}", f"{target}.{axis}")
wire("troll_free.value", "troll_pace.a")
wire("lantern_glow.value", "troll_pace.b")
wire("troll_pace.value", "troll_step.a")
wire("troll_free.value", "troll_turning.a")
wire("troll_facing.value", "troll_turning.b")
add("troll_at", "vector/integrate", 10060, 1900, initial=V(TROLL[0], -0.06, TROLL[1]))
wire("troll_step.vector", "troll_at.rate")
add("troll_facing", "math/integrate", 10060, 2300, initial=TROLL_TURN)
wire("troll_turning.value", "troll_facing.rate")
# How far it has come, for the story, and for a heavy step every metre and a half, heard behind one's back.
add("troll_came", "math/integrate", 9720, 1500)
wire("troll_pace.value", "troll_came.rate")
add("troll_foot", "math/expression", 10060, 1500, formula="min(1, 4a) max(0, sin(4.2x))")
wire("troll_pace.value", "troll_foot.a")
wire("troll_came.value", "troll_foot.x")
add("troll_sound", "sound/effect", 10400, 1500, kind="land", pitch=0.55, volume=0.5, spatial=True, innerRadius=8, outerRadius=45)
wire("troll_foot.value", "troll_sound.trigger")
wire("troll_place.position", "troll_sound.position")
add("near_rock", "logic/trigger-zone", 10540, 500, shape="sphere", radius=13)
wire("troll_place.position", "near_rock.zone")
wire("player.position", "near_rock.target")
add("rock_behind", "math/expression", 10540, 900, formula="a max(0, sign(32 - hypot(x, z)))")
wire("troll_seen.inside", "rock_behind.a")
for axis in "xz":
    wire(f"gap.{axis}", f"rock_behind.{axis}")

# ------------------------------------------------------------------------------------------------------- the story
# On the doorstep, seen from the side, one step back in the time it takes to say hello.
EYE, EYE2, LOOK = before_house(8.5, -3.5), before_house(8.0, -3.1), before_house(5.6, -0.5)
SHOT = f"{EYE[0]:.2f} {EYE[1]:.2f} 1.7 -> {LOOK[0]:.2f} {LOOK[1]:.2f} 1.3 ; {EYE2[0]:.2f} {EYE2[1]:.2f} 1.6 -> {LOOK[0]:.2f} {LOOK[1]:.2f} 1.35 in 14 fov 40"
add("story", "game/story", 3320, 700, titleScreen=False, save=False, script=f"""\
in at_whale
in touch
in at_light
in press_light
in lens
in press_house
in near_rock
in rock_behind
in rock_came
out touched 0
out troll 0
var told 0
out sigrun 0
out lantern 0
var met 0
out evening 0
out lit 0

place beach 6 112
place wreck 77 70
place lighthouse -90 -57
place doorstep {DOORSTEP[0]:.2f} {DOORSTEP[1]:.2f}

== arrival
when start
fade out 0
fade in 3
title The Island | Arrows or ZQSD to walk, Shift to run, E to act
wait 5
think Black sand. No boat, no one. Something pale further along the beach.
objective Follow the track to the lighthouse @lighthouse

== whale
when touch
set touched 1
think Whale ribs. Taller than me. The sand gives them back, one storm in ten.

== dark_lamp
when at_light & !lens
think The lamp is clean, the wick is new. Only the lens is gone.
think There is a receipt pinned to the door. "Lens, for repair. By air."
objective Find the lens in the wreck, on the east beach @wreck

== finds_lens
when lens
sound chime 1 0.8
toast The lens | Wrapped in a sailor's jumper. Not a scratch.
tween evening 0.7 50
think It had one flight to make. I can walk the rest of it.
objective Take the lens to the lighthouse @lighthouse
set troll 1

== a_rock
when near_rock & !lens
think That rock has a nose. Look long enough at any rock here, and it has a nose.

== not_there_before
when lens & rock_behind & rock_came > 6 & lit == 0
sound rumble 0.7 0.5
think That rock was not there.
think It does not move. It does not move while I look at it.

== closer
when lens & rock_behind & rock_came > 60 & lit == 0
think Still behind me. I have heard it walk. I have never seen it walk.

== knocks
when press_house & met == 0
set met 1
lock on
sound stone 0.9 0.6
wait 0.35
sound stone 1 0.6
wait 0.8
think Smoke. So, somebody.
fade out 0.5
wait 0.6
teleport @doorstep yaw {HOUSE_TURN + 90}
set sigrun 1
shot {SHOT}
sound open 0.8 0.6
fade in 0.7
say Sigrún: Wipe your feet. No, leave it. The sand always wins.
say Sigrún: Nobody comes up that track any more. Not since the light went out.
choice What do you say? | What happened to the light? -> asks_light | You live here alone? -> asks_alone

== asks_alone
say Sigrún: With the wind, the sheep and the radio. Two of them listen.
goto asks_light

== asks_light
say Sigrún: The lens cracked. They sent it out to be mended, by air, and it was on its way home.
say Sigrún: So was the plane. It is on the east beach. Everyone walked away from it. Nobody walked back.
goto gives_lantern

== gives_lantern
say Sigrún: Here. Evening comes the way everything comes here: without asking.
sound chime 0.9 0.7
set lantern 1
toast The lantern | It lights itself when the evening comes.
wait 1
camera player 1.6
lock off
set met 2

== then_the_wreck
when met == 2 & !lens
objective Find the lens in the wreck, on the east beach @wreck

== then_the_light
when met == 2 & lens & lit == 0
objective Take the lens to the lighthouse @lighthouse

== asked_again [repeat]
when press_house & met == 2 & !lens
say Sigrún: Back to the beach, then left, and keep the sea on your right. You cannot miss it. It could not miss us.

== tells_of_trolls
when press_house & met == 2 & lens & lit == 0 & rock_came > 6 & told == 0
set told 1
say Sigrún: And you brought company. No, do not turn round, it is shy.
say Sigrún: The dark woke it, the day the light went out. Keep the lantern lit, and it will keep its distance.

== shows_lens [repeat]
when press_house & met == 2 & lens & lit == 0 & (told == 1 | rock_came <= 6)
say Sigrún: Is that it? Then do not stand there showing it to me. Up you go.

== afterwards [repeat]
when press_house & met == 2 & lit == 1
say Sigrún: Every six seconds, on the wall above my bed. I shall not sleep at all.
say Sigrún: Thank you.

== lights
when press_light & lens
objective
lock on
sound stone 0.7 0.7
fade out 0.8
wait 0.9
set evening 1
shot -66 -34 5 -> -90 -62 11 ; -72 -30 9 -> -90 -62 12 in 11 fov 52
fade in 1
wait 1.2
sound open 0.8 0.7
set troll 0
tween lit 1 3
wait 3
sound warm 1 0.8
title The light is back | Somebody out there is counting the seconds between two turns.
wait 6
camera player 2.5
lock off
wait 2
think Nobody asked me to. That must be why it feels like this.

== stone_again
when lit == 1 & rock_came > 20
wait 9
think The rock has followed me all the way up. It is looking at the light.
think I turn my back, to be sure. Nothing. It is a rock again. It can sleep now.
""")
for source, socket in [("at_whale.inside", "at_whale"), ("touch.out", "touch"), ("at_light.inside", "at_light"), ("press_light.out", "press_light"), ("pocket.value", "lens"), ("press_house.out", "press_house"), ("near_rock.inside", "near_rock"), ("rock_behind.value", "rock_behind"), ("troll_came.value", "rock_came")]:
    wire(source, f"story.in:{socket}")
wire("land.geometry", "story.landscape")

# ------------------------------------------------------------------------------------------------ who walks, and when
add("start", "object/empty", 2300, 0, location=V(START[0], 0, START[1]), rotation=V(0, 1.25, 0))
add("simon", "object/gltf", 2300, 260, filePath="demos/simon.glb", scale=V(1.74, 1.74, 1.74))
inside = json.loads((ROOT / "src/shared/graph/playerGroup.json").read_text())
for n in inside["nodes"]:
    n["id"] = f"player_{n['id']}"
for c in inside["connections"]:
    c.update(fromNode=f"player_{c['fromNode']}", toNode=f"player_{c['toNode']}")
    c["id"] = f"{c['fromNode']}.{c['fromSocket']}->{c['toNode']}.{c['toSocket']}"
# Biped Motion's own presets, each value as the preset writes it: Bouncy to walk, Natural to run. Bouncy also asks for
# "walk only"; the gait stays automatic here, or there would be no run.
walk = next(n["params"] for n in inside["nodes"] if n["id"] == "player_walk")
for key in [k for k in walk if k not in ("name", "clock", "showGuides")]:
    del walk[key]
walk.update(preset="bouncy", gait="auto", bob=2.4, stride=0.86, clearance=1.5, heelLift=1.4, heelTime=1.5, contact=-0.08, armSwing=1.5, armBend=0.2, headStabilize=0.1)
walk.update(runStyle="natural", runArmSwing=1, runHeelStrike=1)
add("player", "structure/group", 2640, 0)
nodes[-1]["subgraph"] = {**inside, "keyframes": {}, "markers": [], "exposedParams": []}
wire("start.matrix", "player.start")
wire("simon.geometry", "player.character")
wire("land.geometry", "player.ground")
wire("solid.geometry", "player.solids")
wire("story.locked", "player.held")
for port in ["shot", "shotFov", "shotWeight", "teleport", "teleported"]:
    wire(f"story.{port}", f"player.{port}")
wire("player.position", "story.player")

add("sky", "game/sky", 3660, 0, hour=17.2, clouds=0.55, overcast=0.25, mist=0.4, azimuth=-12, bloom=0.25, vignette=0.28, grain=0.01, shadowRange=36)
wire("player.position", "sky.focus")
wire("hour.value", "sky.hour")
add("sea_sound", "sound/ambience", 3660, 700, kind="sea", level=0.55, spatial=True, position=V(0, 1, 134), innerRadius=30, outerRadius=130)
add("wind_sound", "sound/ambience", 3660, 1000, kind="wind", level=0.18)
add("output", "render", 4000, 0, timelineEnabled=False, fps=60, msaa=4)

graph = {"nodes": nodes, "connections": wires, "keyframes": {}, "markers": [], "exposedParams": []}
empty = {"nodes": [], "connections": [], "keyframes": {}, "markers": [], "exposedParams": []}
like = json.loads((ROOT / "public/demos/demo_game_garden_door.tsuji").read_text())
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
