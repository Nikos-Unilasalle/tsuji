#!/usr/bin/env python3
"""Writes public/demos/demo_game_gone_fishing.tsuji, "Gone Fishing": what a Tile Board can do besides walls and crates.

A key and a gate (a variable), ice that slides, two holes that lead to one another. Everything that stands on the board
is made of Kitbash nodes inside a Timeline of its own: the board plays the markers it knows (idle, walk, slide, push…).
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
body = [
    f"sphere 0 0.36 0  0.5 0.66 0.46  {INK} tone=0", f"sphere 0 0.33 0.06  0.41 0.55 0.39  {SNOW} tone=0",
    f"sphere 0 0.73 0  0.38 0.35 0.36  {INK} tone=0", f"sphere 0 0.71 0.055  0.3 0.25 0.29  {SNOW} tone=0",
    f"cone 0 0.69 0.24  0.1 0.16 0.08  90 0 0  {ORANGE} tone=0",
    f"sphere -0.075 0.755 0.18  0.045 0.055 0.04  {INK} tone=0", f"sphere 0.075 0.755 0.18  0.045 0.055 0.04  {INK} tone=0",
    f"sphere -0.12 0.03 0.1  0.16 0.06 0.24  {ORANGE} tone=0", f"sphere 0.12 0.03 0.1  0.16 0.06 0.24  {ORANGE} tone=0",
    "torus 0 0.57 0  0.36 0.36 0.5  90 0 0  #e2445c tone=0", "box 0.11 0.47 0.2  0.09 0.2 0.04  -14 0 10  #e2445c tone=0 round=0.02",
]
wing = f"sphere 0 -0.15 0  0.08 0.36 0.2  {INK} tone=0"
timeline("penguin", 0, 340, [(0, "idle", True), (120, "walk", False), (144, "slide", True), (164, "arrive", False), (196, "push", False), (220, "refused", False), (248, "blocked", False), (270, "won", True)], [
    node("p_left", "modeling/kitbash", -300, 0, name="left wing", shapes=wing, location=V(-0.24, 0.52, 0)),
    node("p_right", "modeling/kitbash", -300, 300, name="right wing", shapes=wing, location=V(0.24, 0.52, 0)),
    node("p_body", "modeling/kitbash", 100, 0, name="body", shapes="\n".join(body)),
], [wire("p_left", "geometry", "p_body", "object0"), wire("p_right", "geometry", "p_body", "object1")], clipFade=0.1)
# From side to side as it walks, flat on its belly as it slides, round and round out of a hole, up in the air at the end.
key("p_body", "rotation.z", (0, 0), (120, 0), (126, 0.2), (138, -0.2), (143, 0), (339, 0))
key("p_body", "rotation.x", (0, 0), (143, 0), (144, 1.4), (163, 1.4), (164, 0), (196, 0), (204, 0.3), (219, 0), (248, 0), (254, 0.22), (269, 0))
key("p_body", "rotation.y", (0, 0), (30, 0.35), (70, -0.35), (110, 0), (163, 0), (164, 0), (195, 2 * math.pi), (196, 0), (220, 0), (226, 0.5), (234, -0.5), (247, 0), (269, 0), (270, 0), (339, 2 * math.pi))
key("p_body", "location.y", (0, 0), (143, 0), (144, 0.21), (163, 0.21), (164, 0), (178, 0.3), (195, 0), (269, 0), (270, 0), (287, 0.4), (304, 0), (322, 0.4), (339, 0))
key("p_body", "location.z", (0, 0), (143, 0), (144, -0.36), (163, -0.36), (164, 0), (339, 0))
key("p_body", "scale.y", (0, 1), (60, 1.035), (119, 1), (339, 1))
for who, side in (("p_left", -1), ("p_right", 1)):
    key(who, "rotation.z", *[(f, side * v) for f, v in [(0, 0.22), (60, 0.32), (119, 0.22), (120, 0.3), (132, 0.7), (143, 0.3), (144, 1.1), (154, 1.3), (163, 1.1), (164, 1.5), (195, 0.22), (220, 0.22), (234, 1), (247, 0.22), (270, 0.4), (279, 2.3), (287, 0.6), (296, 2.3), (304, 0.4), (313, 2.3), (322, 0.6), (331, 2.3), (339, 0.4)]])
    key(who, "rotation.x", (0, 0), (195, 0), (196, -1.1), (212, -1.1), (219, 0), (339, 0))

# ------------------------------------------------------------------------------------------------ what it meets
timeline("key", 320, 160, [(0, "idle", True), (120, "gone", False)], [node("k_key", "modeling/kitbash", 0, 0, name="gold", shapes="\n".join([
    f"torus 0 0.62 0  0.32 0.32 0.5  {GOLD} tone=0 glow=0.35", f"box 0 0.33 0  0.075 0.38 0.075  {GOLD} tone=0 glow=0.35 round=0.02",
    f"box 0.09 0.19 0  0.16 0.07 0.07  {GOLD} tone=0 glow=0.35 round=0.02", f"box 0.075 0.31 0  0.12 0.06 0.07  {GOLD} tone=0 glow=0.35 round=0.02"]))])
key("k_key", "rotation.y", (0, 0), (120, 2 * math.pi), (159, 7 * math.pi), ease="linear")
key("k_key", "location.y", (0, 0), (60, 0.12), (119, 0), (120, 0), (159, 1.1))
for axis in "xyz":
    key("k_key", f"scale.{axis}", (0, 1), (130, 1), (159, 0.01))

spikes = []
for i in range(9):
    x, z = (i % 3 - 1) * 0.28, (i // 3 - 1) * 0.28
    h = 0.62 if i == 4 else 0.4 if i % 2 else 0.48
    spikes += [f"cone {x:g} {h / 2:g} {z:g}  0.22 {h:g} 0.22  {'#ffe08a' if i == 4 else '#c8ecff'} tone=0.3 glow={0.5 if i == 4 else 0.1}"]
# The two poses of a gate: which one shows is a line of What Happens.
timeline("gate", 640, 61, [(0, "shut", False), (30, "open", False)], [node("g_spikes", "modeling/kitbash", 0, 0, name="spikes", shapes="\n".join(spikes)),
    node("g_plate", "modeling/kitbash", 0, 300, name="plate", shadows=False, shapes=f"box 0 0.012 0  0.92 0.024 0.92  {GOLD} tone=0 round=0.01\nbox 0 0.016 0  0.8 0.026 0.8  {SNOW} tone=0 round=0.01")])
key("g_spikes", "scale.y", (0, 1), (30, 1), (38, 1.15), (60, 0.02))

swirl = [f"cylinder 0 0.012 0  0.84 0.024 0.84  {VIOLET} tone=0 glow=0.5", "cylinder 0 0.018 0  0.62 0.026 0.62  #1d1440 tone=0"]
for i in range(9):
    a, r = i * 0.7, 0.06 + i * 0.026
    swirl.append(f"sphere {r * math.cos(a):.3f} 0.035 {r * math.sin(a):.3f}  {0.035 + i * 0.008:.3f} 0.02 {0.035 + i * 0.008:.3f}  #c9b6ff tone=0 glow=1.2")
timeline("hole", 960, 150, [(0, "idle", True), (120, "enter", False)], [node("h_swirl", "modeling/kitbash", 0, 0, name="swirl", shadows=False, shapes="\n".join(swirl))])
key("h_swirl", "rotation.y", (0, 0), (120, 2 * math.pi), (149, 5 * math.pi), ease="linear")
key("h_swirl", "glow", (0, 1), (119, 1), (120, 3.5), (149, 1))

timeline("cube", 1280, 60, [(0, "idle", True), (30, "push", False)], [node("c_cube", "modeling/kitbash", 0, 0, name="cube", shapes="\n".join([
    "box 0 0.28 0  0.78 0.56 0.78  #4fb3e8 round=0.08 tone=0", f"box 0 0.57 0  0.7 0.1 0.7  {SNOW} round=0.05 tone=0", "box 0 0.3 0  0.8 0.09 0.8  #a6e2ff round=0.04 tone=0"]))])
key("c_cube", "scale.y", (0, 1), (30, 1), (36, 0.84), (46, 1.08), (59, 1))
for axis in "xz":
    key("c_cube", f"scale.{axis}", (0, 1), (30, 1), (36, 1.09), (46, 0.96), (59, 1))

FISH = "#ff6f61"
timeline("fish", 1600, 150, [(0, "idle", True), (100, "gone", False)], [node("f_fish", "modeling/kitbash", 0, 0, name="fish", shapes="\n".join([
    f"sphere 0 0.3 0  0.46 0.24 0.13  {FISH} tone=0 glow=0.25", f"cone -0.27 0.3 0  0.24 0.18 0.06  0 0 -90  {FISH} tone=0 glow=0.25", f"cone 0.02 0.43 0  0.16 0.12 0.04  {ORANGE} tone=0 glow=0.25",
    f"sphere 0.13 0.33 0.05  0.045 0.045 0.04  {INK} tone=0", f"sphere 0.13 0.33 -0.05  0.045 0.045 0.04  {INK} tone=0"])),
    node("f_plate", "modeling/kitbash", 0, 300, name="ring", shadows=False, shapes=f"torus 0 0.02 0  0.72 0.72 0.3  90 0 0  {FISH} tone=0 glow=0.4")])
key("f_fish", "location.y", (0, 0), (25, 0.16), (50, 0), (75, 0.16), (99, 0), (100, 0), (125, 0.9), (149, 0.55))
key("f_fish", "rotation.y", (0, -0.5), (50, 0.5), (99, -0.5), (149, 9))
key("f_fish", "rotation.z", (0, 0.2), (25, -0.2), (50, 0.2), (75, -0.2), (99, 0.2), (149, 1.4))
for axis in "xyz":
    key("f_fish", f"scale.{axis}", (0, 1), (125, 1), (149, 0.01))
key("f_plate", "scale.x", (0, 1), (110, 1), (149, 0.01))
key("f_plate", "scale.z", (0, 1), (110, 1), (149, 0.01))

add("rock", "modeling/kitbash", 0, 1920, name="rock", shapes="\n".join([
    "hex 0 0.3 0  0.62 0.6 0.62  0 12 0  #6b7fa8", "hex -0.24 0.18 0.2  0.42 0.36 0.42  0 40 0  #5c6f98", "hex 0.25 0.22 0.16  0.4 0.44 0.4  0 5 0  #7488b0", "hex 0.1 0.15 -0.28  0.4 0.3 0.4  0 25 0  #5c6f98"]), snow=0.95)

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
bergs = []
for x, z, size, turn in [(-13, -15, 1.5, 20), (11, -20, 2.1, 65), (-30, -38, 3.6, 40), (27, -44, 3.2, 10), (2, -62, 5, 80), (19, -5, 1, 35), (-18, 6, 1.2, 50), (12, 17, 1.3, 15), (-9, 21, 1.6, 70), (-52, -70, 6, 25), (55, -84, 6.5, 45)]:
    a = math.radians(turn)
    for dx, dz, w, h in [(0, 0, 1.5, 1.5), (0.9, 0.35, 1.1, 0.85), (-0.8, 0.5, 1.2, 0.6), (0.1, -0.85, 1.2, 1.05)]:
        px, pz = x + size * (dx * math.cos(a) - dz * math.sin(a)), z + size * (dx * math.sin(a) + dz * math.cos(a))
        bergs.append(f"hex {px:.2f} {size * h / 2 - 0.5:.2f} {pz:.2f}  {size * w:.2f} {size * h + 0.6:.2f} {size * w:.2f}  0 {turn + dx * 40:.0f} {dz * 7:.0f}  {'#b9dcf2' if dx else '#d3ebfa'}")
add("icebergs", "modeling/kitbash", 460, 1620, name="icebergs", shapes="\n".join(bergs), snow=0.8, shadows=False)
add("sun", "light/directional", 880, 0, name="sun", location=V(-6, 9, 5), color=0xFFE9CF, intensity=2.3, shadowSoftness=1.5)
add("cool", "light/ambient", 880, 760, name="cool", color=0xA9C8FF, intensity=0.8)
add("sky", "game/sky", 880, 380, name="sky", hour=9, tint=0x9AD4F5, tintAmount=0.3, grain=0, sunStrength=0, shadows=False, clouds=0.35, skyStrength=0.8, bloom=0.12, vignette=0.2, clearDensity=0.002)
# Low enough to see the sea go on to the sky. The mouse does the rest, and the board is told which way one looks.
add("view", "camera/orbit", 0, 2500, name="view", target=V(0, 0, 0), distance=10.5, yaw=8, pitch=35, lift=11, fov=53, minPitch=12, maxPitch=80, closest=0.6, farthest=1.6)
add("camera", "calibration/camera", 1300, 0, name="camera", location=V(0, 0, 0))
wires += [wire("view", "matrix", "camera", "matrix"), wire("view", "fov", "camera", "fov"), wire("view", "yaw", "board", "view")]
add("story", "game/story", 1300, 380, titleScreen=False, save=False, language="en", script="""\
== arrives [repeat] [side]
when event board_start
title {board_title} | {board_hint}

== helps
when event board_start
wait 6
think Arrows to walk, Backspace for a step back, R to start again. Drag to look around.

== steps [repeat] [side]
when event board_step
sound snowstep 1 0.7

== slides [repeat] [side]
when event board_slide
sound ice 1.3 0.4

== goes [repeat] [side]
when event board_send
sound whoosh 1.3 0.5

== pushes [repeat] [side]
when event board_push
sound stone 0.9 0.35

== unlocks [repeat] [side]
when event board_enter_key
sound chime 1.2 0.7
wait 0.3
sound ice 0.7 0.6

== refuses [repeat] [side]
when event board_refused
sound wrong 1 0.4

== eats [repeat] [side]
when event board_won
sound warm 1 0.8
wait 1
title Dinner | {board_steps} steps
""")
add("output", "render", 1720, 0, timelineEnabled=False, fps=60, msaa=4)

root = pathlib.Path(__file__).parent.parent
graph = {"nodes": nodes, "connections": wires, "keyframes": keys, "markers": [], "exposedParams": []}
empty = {"nodes": [], "connections": [], "keyframes": {}, "markers": [], "exposedParams": []}
like = json.loads((root / "public/demos/demo_game_timelines.tsuji").read_text())
project = {**{k: v for k, v in like.items() if k != "canvases"}, "canvases": [graph] + [empty] * (len(like["canvases"]) - 1), "activeCanvas": 0}
out = root / "public/demos/demo_game_gone_fishing.tsuji"
out.write_text(json.dumps(project, ensure_ascii=False, indent=1) + "\n")
print(f"{out.name}: {len(nodes)} nodes")
