#!/usr/bin/env python3
"""Writes public/demos/demo_game_snow_at_noon.tsuji, "Snow at Noon": a puzzle made with a Tile Board.

The board knows nothing of snow or of sun. Its rules are two conditions ("shade", "on_well") and a light that turns a
quarter at each step; the figures are Kitbash nodes, the sun is a Directional Light the board moves, the Story does the rest.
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


def tall(height, colour, band=None, width=0.86):
    """As many slabs as its shadow is long, 0.4 thick each: low enough to see who stands behind."""
    out = []
    for i in range(height):
        out.append(f"box 0 {i * 0.4 + 0.2:g} 0  {width} 0.38 {width}  {colour} round=0.05 tone=0")
        if i:
            out.append(f"box 0 {i * 0.4:g} 0  {width - 0.1:g} 0.08 {width - 0.1:g}  {band or colour} tone=0")
    if band:
        out.append(f"box 0 {height * 0.4 - 0.02:g} 0  {width - 0.36:g} 0.06 {width - 0.36:g}  {band} round=0.02 tone=0")
    return "\n".join(out)


add("snowman", "modeling/kitbash", 0, 0, name="snowman", shadows=False, shapes="\n".join([
    f"sphere 0 0.24 0  0.54 0.5 0.54  {SNOW} tone=0 glow=0.12", f"sphere 0 0.58 0  0.38 0.37 0.38  {SNOW} tone=0 glow=0.12",
    f"sphere -0.075 0.63 0.165  0.05 0.06 0.04  {INK} tone=0", f"sphere 0.075 0.63 0.165  0.05 0.06 0.04  {INK} tone=0",
    "cone 0 0.565 0.26  0.075 0.2 0.075  90 0 0  #ff7a2f tone=0",
    f"sphere 0 0.33 0.25  0.045 0.045 0.03  {INK} tone=0", f"sphere 0 0.2 0.262  0.045 0.045 0.03  {INK} tone=0",
    "cylinder -0.3 0.38 0  0.03 0.26 0.03  0 0 55  #6b4630 tone=0", "cylinder 0.3 0.38 0  0.03 0.26 0.03  0 0 -55  #6b4630 tone=0",
    "torus 0 0.44 0  0.3 0.3 0.42  90 0 0  #e2445c tone=0", "box 0.09 0.36 0.17  0.08 0.18 0.04  12 0 8  #e2445c tone=0 round=0.02",
]))
add("stone3", "modeling/kitbash", 0, 260, name="columns", shapes=tall(3, STONE))
add("block2", "modeling/kitbash", 0, 520, name="blocks", shapes=tall(2, TEAL, BRASS))
add("block3", "modeling/kitbash", 0, 780, name="blocks", shapes=tall(3, TEAL, BRASS))
for i, (id_, name, shapes) in enumerate([("stone1", "columns", tall(1, STONE)), ("stone2", "columns", tall(2, STONE)), ("block1", "blocks", tall(1, TEAL, BRASS))]):
    # Not in the first level: for those to come.
    add(id_, "modeling/kitbash", -300, 260 * i, name=name, shapes=shapes)
add("well", "modeling/kitbash", 0, 1040, name="well", shadows=False, shapes="\n".join([
    "cylinder 0 0.012 0  0.8 0.024 0.8  #f3f8ff tone=0", "cylinder 0 0.016 0  0.62 0.026 0.62  #46c3ee tone=0 glow=0.7", "cylinder 0 0.02 0  0.3 0.026 0.3  #b6f0ff tone=0 glow=0.8",
]))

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

DAY = "tween cool.intensity 0.9 {t}\ntween sky.hour 17.5 {t}\ntween sky.tintAmount 0.62 {t}\ntween sun.intensity 6 {t}\ntween snowfall.amount 0 {t}\ntween board.wash 0 {t}\ntween columns.snow 0 {t}\ntween blocks.snow 0 {t}"
add("story", "game/story", 1260, 380, titleScreen=False, save=False, language="en", script=f"""\
var night 0

== arrives [repeat] [side]
when event board_start & night == 0
title {{board_title}} | {{board_hint}}

== helps
when event board_start
wait 6.5
think Arrows to walk. Backspace takes a step back, R starts again.

== steps [repeat] [side]
when event board_step
sound snowstep 1 0.8

== pushes [repeat] [side]
when event board_push
sound stone 0.6 0.35

== melts [repeat] [side]
when event board_refused
sound splash 1.7 0.35

== cool [repeat] [side]
when event board_won
set night 1
sound chime 1 0.8
tween sky.hour 22.5 4
tween sky.tintAmount 0 4
tween sun.intensity 0.9 4
tween cool.intensity 0.45 4
tween snowfall.amount 0.5 3
tween board.wash 1 3.5
tween columns.snow 1 5
tween blocks.snow 1 5
wait 1.2
title Cool at last | {{board_steps}} steps

== again [repeat] [side]
when (event board_start | event board_undo) & night == 1
set night 0
{DAY.format(t=1)}
""")
add("output", "render", 1680, 0, timelineEnabled=False, fps=60, msaa=4)

root = pathlib.Path(__file__).parent.parent
graph = {"nodes": nodes, "connections": wires, "keyframes": {}, "markers": [], "exposedParams": []}
empty = {"nodes": [], "connections": [], "keyframes": {}, "markers": [], "exposedParams": []}
like = json.loads((root / "public/demos/demo_game_timelines.tsuji").read_text())
project = {**{k: v for k, v in like.items() if k != "canvases"}, "canvases": [graph] + [empty] * (len(like["canvases"]) - 1), "activeCanvas": 0}
out = root / "public/demos/demo_game_snow_at_noon.tsuji"
out.write_text(json.dumps(project, ensure_ascii=False, indent=1) + "\n")
print(f"{out.name}: {len(nodes)} nodes")
