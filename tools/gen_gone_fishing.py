#!/usr/bin/env python3
"""Writes public/demos/demo_game_gone_fishing.tsuji, "Gone Fishing": what a Tile Board can do besides walls and crates.

A key and a gate (a variable), ice that slides, two holes that lead to one another. Everything that stands on the board
is a model (tools/models) inside a Timeline of its own: the board plays the markers it knows (idle, walk, slide, push…).
"""
import json
import math
import pathlib

nodes, wires, keys = [], [], {}


def V(x, y, z):
    return {"x": x, "y": y, "z": z}


def node(id_, type_, x, y, **params):
    return {"id": id_, "type": type_, "params": params, "position": {"x": x, "y": y}}


def add(*a, **k):
    nodes.append(node(*a, **k))


def wire(a, sa, b, sb):
    return {"id": f"{a}.{sa}->{b}.{sb}", "fromNode": a, "fromSocket": sa, "toNode": b, "toSocket": sb}


def key(node_id, param, *points, ease="smooth"):
    keys.setdefault(node_id, {})[param] = [{"frame": f, "value": v, "easeIn": ease} for f, v in points]


def timeline(id_, y, length, markers, inside, links=(), **params):
    """An object with a timeline of its own. `markers`: frame, name, and whether it goes round."""
    nodes.append({
        **node(id_, "structure/group", 0, y, name=id_, timeline=True, clipLength=length, clipAutoplay=False, **params),
        "subgraph": {
            "nodes": inside, "connections": list(links), "keyframes": {}, "exposedParams": [],
            "markers": [{"frame": f, "label": label, **({"loop": True} if loop else {"ownEnd": True})} for f, label, loop in markers],
        },
    })


SNOW, ICE, INK, ORANGE, GOLD, VIOLET = "#f2f8ff", "#86d3f2", "#24324f", "#ff9a3c", "#ffc93c", "#8d6bff"

# ------------------------------------------------------------------------------------------------ the penguin
timeline("penguin", 0, 340, [(0, "idle", True), (120, "walk", False), (144, "slide", True), (164, "arrive", False), (196, "push", False), (220, "refused", False), (248, "blocked", False), (270, "won", True)], [
    # A model (tools/models), all of a piece: it is the whole bird that moves.
    node("p_body", "object/gltf", 100, 0, name="body", filePath="demos/penguin.glb", location=V(0, 0, 0), rotation=V(0, 0, 0), scale=V(1, 1, 1)),
], clipFade=0.1)
# From side to side as it walks, flat on its belly as it slides, round and round out of a hole, up in the air at the end.
key("p_body", "rotation.z", (0, 0), (120, 0), (126, 0.2), (138, -0.2), (143, 0), (339, 0))
key("p_body", "rotation.x", (0, 0), (143, 0), (144, 1.4), (163, 1.4), (164, 0), (196, 0), (204, 0.3), (219, 0), (248, 0), (254, 0.22), (269, 0))
key("p_body", "rotation.y", (0, 0), (30, 0.35), (70, -0.35), (110, 0), (163, 0), (164, 0), (195, 2 * math.pi), (196, 0), (220, 0), (226, 0.5), (234, -0.5), (247, 0), (269, 0), (270, 0), (339, 2 * math.pi))
key("p_body", "location.y", (0, 0), (143, 0), (144, 0.3), (163, 0.3), (164, 0), (178, 0.3), (195, 0), (269, 0), (270, 0), (287, 0.4), (304, 0), (322, 0.4), (339, 0))
key("p_body", "location.z", (0, 0), (143, 0), (144, -0.36), (163, -0.36), (164, 0), (339, 0))
key("p_body", "scale.y", (0, 1), (60, 1.035), (119, 1), (339, 1))

# ------------------------------------------------------------------------------------------------ what it meets
timeline("key", 320, 160, [(0, "idle", True), (120, "gone", False)], [node("k_key", "object/gltf", 0, 0, name="gold", filePath="demos/ice_key.glb", location=V(0, 0, 0), rotation=V(0, 0, 0), scale=V(1, 1, 1))])
key("k_key", "rotation.y", (0, 0), (120, 2 * math.pi), (159, 7 * math.pi), ease="linear")
key("k_key", "location.y", (0, 0), (60, 0.12), (119, 0), (120, 0), (159, 1.1))
for axis in "xyz":
    key("k_key", f"scale.{axis}", (0, 1), (130, 1), (159, 0.01))

# The two poses of a gate: which one shows is a line of What Happens.
timeline("gate", 640, 61, [(0, "shut", False), (30, "open", False)], [node("g_spikes", "object/gltf", 0, 0, name="spikes", filePath="demos/ice_spikes.glb", location=V(0, 0, 0), rotation=V(0, 0, 0), scale=V(1, 1, 1)),
    node("g_plate", "object/gltf", 0, 300, name="plate", filePath="demos/ice_plate.glb", location=V(0, 0, 0), rotation=V(0, 0, 0), scale=V(1, 1, 1))])
key("g_spikes", "scale.y", (0, 1), (30, 1), (38, 1.15), (60, 0.02))

timeline("hole", 960, 150, [(0, "idle", True), (120, "enter", False)], [node("h_swirl", "object/gltf", 0, 0, name="swirl", filePath="demos/ice_hole.glb", location=V(0, 0, 0), rotation=V(0, 0, 0), scale=V(1, 1, 1))])
key("h_swirl", "rotation.y", (0, 0), (120, 2 * math.pi), (149, 5 * math.pi), ease="linear")
key("h_swirl", "scale.y", (0, 1), (119, 1), (128, 2.2), (149, 1))

timeline("cube", 1280, 60, [(0, "idle", True), (30, "push", False)], [node("c_cube", "object/gltf", 0, 0, name="cube", filePath="demos/ice_cube.glb", location=V(0, 0, 0), rotation=V(0, 0, 0), scale=V(1, 1, 1))])
key("c_cube", "scale.y", (0, 1), (30, 1), (36, 0.84), (46, 1.08), (59, 1))
for axis in "xz":
    key("c_cube", f"scale.{axis}", (0, 1), (30, 1), (36, 1.09), (46, 0.96), (59, 1))

FISH = "#ff6f61"
timeline("fish", 1600, 150, [(0, "idle", True), (100, "gone", False)], [node("f_fish", "object/gltf", 0, 0, name="fish", filePath="demos/fish.glb", location=V(0, 0, 0), rotation=V(0, 0, 0), scale=V(1, 1, 1)),
    node("f_plate", "object/gltf", 0, 300, name="ring", filePath="demos/buoy.glb", location=V(0, 0, 0), rotation=V(0, 0, 0), scale=V(1, 1, 1))])
key("f_fish", "location.y", (0, 0), (25, 0.16), (50, 0), (75, 0.16), (99, 0), (100, 0), (125, 0.9), (149, 0.55))
key("f_fish", "rotation.y", (0, -0.5), (50, 0.5), (99, -0.5), (149, 9))
key("f_fish", "rotation.z", (0, 0.2), (25, -0.2), (50, 0.2), (75, -0.2), (99, 0.2), (149, 1.4))
for axis in "xyz":
    key("f_fish", f"scale.{axis}", (0, 1), (125, 1), (149, 0.01))
key("f_plate", "scale.x", (0, 1), (110, 1), (149, 0.01))
key("f_plate", "scale.z", (0, 1), (110, 1), (149, 0.01))

add("rock", "object/gltf", 0, 1920, name="rock", filePath="demos/snow_rock.glb", scale=V(1, 1, 1))

# ------------------------------------------------------------------------------------------------ the board
LEVELS = """\
== Gone Fishing
hint The fish is right there. The way to it is not.
..i.i.i
.~x~.i#
ii.i0i#
i~GH#ii
~@0~k..
"""
TILES = f"""\
. | snow | floor | 0 | {SNOW}
i | ice | floor | 0 | {ICE} | | | slide
~ | sea | gap
# | rock | wall | 0.6 | #6b7fa8 | 7
x | cube | block | 0.6 | #4fb3e8 | 5
@ | penguin | player | 0 | {INK} | 1
k | key | mark | 0 | {GOLD} | 2
G | gate | mark | 0 | {GOLD} | 3
0 | hole | mark | 0 | {VIOLET} | 4 | | send
H | fish | mark | 0 | {FISH} | 6"""
HAPPENS = """\
var keys 0
when enter key set keys = keys + 1 becomes snow
show gate shut if keys == 0
show gate open if keys > 0
when enter fish becomes snow"""
add("board", "game/tile-board", 460, 320, name="board", levels=LEVELS, tiles=TILES, happens=HAPPENS, stepIf="(!on_gate | keys > 0) & cube_on_gate == 0", wonIf="fish == 0", showNext=False, fit=7, pace=0.34, hop=0.1)
for i, who in enumerate(["penguin", "key", "gate", "hole", "cube", "fish", "rock"]):
    wires.append(wire(who, "geometry", "board", f"object{i}"))

# ------------------------------------------------------------------------------------------------ the open sea
# Rising and falling under the ice: the same thing to the eye as ice that floats.
add("swell", "animation/oscillator", 0, 2240, name="swell", type="sine", frequency=0.16, amplitude=0.06, offset=-0.21)
add("sea", "game/water", 460, 1300, name="sea", extent=420, waves=0.8, shallow=0x3FA3C4, deep=0x14507C)
wires.append(wire("swell", "out", "sea", "level"))
# Two icebergs, each many times over: where, how big, turned how far.
bergs = [(-13, -15, 1.5, 20), (11, -20, 2.1, 65), (-30, -38, 3.6, 40), (27, -44, 3.2, 10), (2, -62, 5, 80), (19, -5, 1, 35), (-18, 6, 1.2, 50), (12, 17, 1.3, 15), (-9, 21, 1.6, 70), (-52, -70, 6, 25), (55, -84, 6.5, 45)]
for k in range(2):
    add(f"iceberg{k + 1}", "object/gltf", 460, 1620 + k * 320, name=f"iceberg {k + 1}", filePath=f"demos/iceberg{k + 1}.glb", scale=V(1, 1, 1))
    mine = bergs[k::2]
    parts = []
    for i, (x, z, size, turn) in enumerate(mine):
        add(f"berg{k}{i}", "object/empty", 840, 1620 + k * 900 + i * 150, name=f"iceberg place {k * len(mine) + i + 1}", location=V(x, -0.55 * size, z))
        parts.append(f"berg{k}{i}")
    add(f"bergs_at{k}", "list/group", 1180, 1620 + k * 900, name="places")
    wires += [wire(p, "location", f"bergs_at{k}", f"in{i}") for i, p in enumerate(parts)]
    for what, values in (("sizes", [b[2] for b in mine]), ("turns", [b[3] for b in mine])):
        steps = str(values[-1])
        for i in range(len(values) - 2, -1, -1):
            steps = f"x < {i + 0.5:g} ? {values[i]} : {steps}"
        add(f"{what}_n{k}", "list/generate", 840, 3500 + k * 400, name=f"{what} count", count=len(mine), start=0, step=1)
        add(f"{what}{k}", "math/expression", 1180, 3500 + k * 400, name=what, formula=steps)
        wires.append(wire(f"{what}_n{k}", "list", f"{what}{k}", "x"))
    add(f"bergs{k}", "structure/instance-on-points", 1520, 1620 + k * 900, name="icebergs", axis="Y")
    wires += [wire(f"iceberg{k + 1}", "geometry", f"bergs{k}", "geometry"), wire(f"bergs_at{k}", "list", f"bergs{k}", "points"), wire(f"sizes{k}", "list", f"bergs{k}", "scales"), wire(f"turns{k}", "list", f"bergs{k}", "rotations")]
add("sun", "light/directional", 880, 0, name="sun", location=V(-6, 9, 5), color=0xFFE9CF, intensity=2.3, shadowSoftness=1.5)
add("cool", "light/ambient", 880, 760, name="cool", color=0xA9C8FF, intensity=0.8)
add("sky", "game/sky", 880, 380, name="sky", hour=9, tint=0x9AD4F5, tintAmount=0.3, grain=0, sunStrength=0, shadows=False, clouds=0.35, skyStrength=0.8, bloom=0.12, vignette=0.2, clearDensity=0.002)
# Low enough to see the sea go on to the sky. The mouse does the rest, and the board is told which way one looks.
add("view", "camera/orbit", 0, 2500, name="view", target=V(0, 0, 0), distance=10.5, yaw=8, pitch=35, lift=11, fov=53, minPitch=12, maxPitch=80, closest=0.6, farthest=1.6)
add("camera", "calibration/camera", 1300, 0, name="camera", location=V(0, 0, 0))
wires += [wire("view", "matrix", "camera", "matrix"), wire("view", "fov", "camera", "fov"), wire("view", "yaw", "board", "view")]
add("story", "game/story", 1300, 380, titleScreen=False, save=False, language="en", script="""\
in board_start
in board_step
in board_slide
in board_send
in board_push
in board_refused
in takes_key
in board_won
in level ""
in hint ""
in steps

== arrives [repeat] [side]
when board_start
title {level} | {hint}

== helps
when board_start
wait 6
think Arrows to walk, Backspace for a step back, R to start again. Drag to look around.

== steps [repeat] [side]
when board_step
sound snowstep 1 0.7

== slides [repeat] [side]
when board_slide
sound ice 1.3 0.4

== goes [repeat] [side]
when board_send
sound whoosh 1.3 0.5

== pushes [repeat] [side]
when board_push
sound stone 0.9 0.35

== unlocks [repeat] [side]
when takes_key
sound chime 1.2 0.7
wait 0.3
sound ice 0.7 0.6

== refuses [repeat] [side]
when board_refused
sound wrong 1 0.4

== eats [repeat] [side]
when board_won
sound warm 1 0.8
wait 1
title Dinner | {steps} steps
""")
wires += [wire("board", out, "story", f"in:{into}") for out, into in [("started", "board_start"), ("stepped", "board_step"), ("slid", "board_slide"), ("sent", "board_send"), ("pushed", "board_push"), ("refused", "board_refused"), ("on:enter_key", "takes_key"), ("won", "board_won"), ("title", "level"), ("hint", "hint"), ("steps", "steps")]]
wires.append(wire("story", "locked", "board", "held"))
add("output", "render", 1720, 0, timelineEnabled=False, fps=60, msaa=4)

root = pathlib.Path(__file__).parent.parent
graph = {"nodes": nodes, "connections": wires, "keyframes": keys, "markers": [], "exposedParams": []}
empty = {"nodes": [], "connections": [], "keyframes": {}, "markers": [], "exposedParams": []}
like = json.loads((root / "public/demos/demo_game_garden_door.tsuji").read_text())
project = {**{k: v for k, v in like.items() if k != "canvases"}, "canvases": [graph] + [empty] * (len(like["canvases"]) - 1), "activeCanvas": 0}
out = root / "public/demos/demo_game_gone_fishing.tsuji"
out.write_text(json.dumps(project, ensure_ascii=False, indent=1) + "\n")
print(f"{out.name}: {len(nodes)} nodes")
