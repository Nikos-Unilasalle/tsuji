#!/usr/bin/env python3
"""Writes public/demos/demo_game_snow_at_noon.tsuji, "Snow at Noon": a puzzle made with a Tile Board.

The board knows nothing of snow or of sun. Its rules are two conditions ("shade", "on_well") and a light that turns a
quarter at each step; the figures are models (tools/models), the sun is a Directional Light the board moves, what the board says goes to the Story by wires, and one number
comes back from it: how far the night has fallen. Everything that changes then is a formula of that number.
"""
import json
import pathlib

nodes, wires = [], []


def V(x, y, z):
    return {"x": x, "y": y, "z": z}


def add(id_, type_, x, y, **params):
    nodes.append({"id": id_, "type": type_, "params": params, "position": {"x": x, "y": y}})


def wire(a, sa, b, sb):
    wires.append({"id": f"{a}.{sa}->{b}.{sb}", "fromNode": a, "fromSocket": sa, "toNode": b, "toSocket": sb})


SAND, STONE, TEAL, BRASS, SNOW, INK = "#e3c795", "#c58f66", "#1f7a80", "#e8b04a", "#f4f9ff", "#1b2030"


# A model (tools/models): it looks along +z, as whoever walks on a board does.
add("snowman", "object/gltf", 0, 0, name="snowman", filePath="demos/snowman.glb", scale=V(0.88, 0.88, 0.88))
add("stone3", "object/gltf", 0, 260, name="tall stone", filePath="demos/stone3.glb", scale=V(1, 1, 1))
add("block2", "object/gltf", 0, 520, name="block", filePath="demos/block2.glb", scale=V(1, 1, 1))
add("block3", "object/gltf", 0, 780, name="block", filePath="demos/block3.glb", scale=V(1, 1, 1))
for i, (id_, name) in enumerate([("stone1", "low stone"), ("stone2", "stone"), ("block1", "low block")]):
    add(id_, "object/gltf", -300, 260 * i, name=name, filePath=f"demos/{id_}.glb", scale=V(1, 1, 1))
add("well", "object/gltf", 0, 1820, name="well", filePath="demos/well.glb", scale=V(1, 1, 1))

LEVELS = """\
== Snow at Noon
hint Snow only lives in the shade. Every step turns the sun.
~c.3.
..b@~
*.cb3
....~
.....
"""
TILES = f"""\
. | floor | floor | 0 | {SAND}
~ | gap | gap
@ | snowman | player | 0 | {SNOW} | 1
* | well | mark | 0 | #46c3ee | 5
1 | column | wall | 0.4 | {STONE} | 6
2 | column | wall | 0.8 | {STONE} | 7
3 | column | wall | 1.2 | {STONE} | 2
a | block | block | 0.4 | {TEAL} | 8
b | block | block | 0.8 | {TEAL} | 3
c | block | block | 1.2 | {TEAL} | 4"""
add("board", "game/tile-board", 420, 260, name="board", levels=LEVELS, tiles=TILES, stepIf="shade", wonIf="on_well", lightTurns=1, shadowLength=2.5, fit=5, nextAfter=7, pace=0.36, nextColor=0x4A3F9A)
for i, who in enumerate(["snowman", "stone3", "block2", "block3", "well", "stone1", "stone2", "block1"]):
    wire(who, "geometry", "board", f"object{i}")

add("sun", "light/directional", 840, 0, name="sun", location=V(0, 0, 0), color=0xFFE3B0, intensity=6, shadowSoftness=1.2)
wire("board", "light", "sun", "matrix")
add("sky", "game/sky", 840, 380, name="sky", hour=17.5, tint=0xC4553A, tintAmount=0.62, grain=0, sunStrength=0, shadows=False, clouds=0.2, skyStrength=0.9, bloom=0.25, vignette=0.35, clearDensity=0.0005)
add("cool", "light/ambient", 840, 1100, name="cool", color=0x5B55FF, intensity=0.9)
add("snowfall", "game/weather", 840, 760, name="snowfall", kind="snow", amount=0, wind=V(0.3, 0, 0.1), size=0.7, speed=0.6)
add("camera", "calibration/camera", 1260, 0, name="camera", location=V(1.9, 12.8, 5.4), useTarget=True, target=V(0.05, 0.1, 0.35), fov=29.5)

add("story", "game/story", 1260, 380, titleScreen=False, save=False, language="en", script="""\
in board_start
in board_step
in board_push
in board_refused
in board_undo
in board_won
in level ""
in hint ""
in steps
out night 0
var cooled 0

== arrives [repeat] [side]
when board_start & cooled == 0
title {level} | {hint}

== helps
when board_start
wait 6.5
think Arrows to walk. Backspace takes a step back, R starts again.

== steps [repeat] [side]
when board_step
sound snowstep 1 0.8

== pushes [repeat] [side]
when board_push
sound stone 0.6 0.35

== melts [repeat] [side]
when board_refused
sound splash 1.7 0.35

== cool [repeat] [side]
when board_won
set cooled 1
sound chime 1 0.8
tween night 1 4
wait 1.2
title Cool at last | {steps} steps

== again [repeat] [side]
when (board_start | board_undo) & cooled == 1
set cooled 0
tween night 0 1
""")
for out, into in [("started", "board_start"), ("stepped", "board_step"), ("pushed", "board_push"), ("refused", "board_refused"), ("undone", "board_undo"), ("won", "board_won"), ("title", "level"), ("hint", "hint"), ("steps", "steps")]:
    wire("board", out, "story", f"in:{into}")
wire("story", "locked", "board", "held")
# x is the night: 0 at noon, 1 once the snowman is in the shade of the well.
wire("story", "out:night", "board", "wash")
for i, (name, formula, to, socket) in enumerate([("hour", "17.5 + 5x", "sky", "hour"), ("sunset", "0.62 (1 - x)", "sky", "tintAmount"), ("sunlight", "6 - 5.1x", "sun", "intensity"), ("shade light", "0.9 - 0.45x", "cool", "intensity"), ("flakes", "0.5x", "snowfall", "amount")]):
    id_ = name.replace(" ", "_")
    add(id_, "math/expression", 420, 900 + i * 220, name=name, formula=formula)
    wire("story", "out:night", id_, "x")
    wire(id_, "value", to, socket)
add("output", "render", 1680, 0, timelineEnabled=False, fps=60, msaa=4)

root = pathlib.Path(__file__).parent.parent
graph = {"nodes": nodes, "connections": wires, "keyframes": {}, "markers": [], "exposedParams": []}
empty = {"nodes": [], "connections": [], "keyframes": {}, "markers": [], "exposedParams": []}
like = json.loads((root / "public/demos/demo_game_garden_door.tsuji").read_text())
project = {**{k: v for k, v in like.items() if k != "canvases"}, "canvases": [graph] + [empty] * (len(like["canvases"]) - 1), "activeCanvas": 0}
out = root / "public/demos/demo_game_snow_at_noon.tsuji"
out.write_text(json.dumps(project, ensure_ascii=False, indent=1) + "\n")
print(f"{out.name}: {len(nodes)} nodes")
