#!/usr/bin/env python3
"""Writes public/demos/demo_game_timelines.tsuji, "The Mill": three objects, each with a timeline of its own.

The door waits at a marker, opens to the next, waits again; one key does both. The wheel loops, as fast as the story
lets it. The miller walks to the sluice and back, and a marker on his way is what starts the wheel.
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


def key(node_id, param, *points, ease="linear"):
    keys.setdefault(node_id, {})[param] = [{"frame": f, "value": v, "easeIn": ease} for f, v in points]


def timeline(id_, x, y, inside, markers, **params):
    """A group with its own timeline. `markers`: frame, name, what happens there."""
    nodes.append({
        **node(id_, "structure/group", x, y, name=id_, timeline=True, **params),
        "subgraph": {
            "nodes": [node(f"{id_}_in", "structure/group-input", -300, 0, ports=[]), *inside, node(f"{id_}_out", "structure/group-output", 600, 0, ports=[])],
            "connections": [], "keyframes": {}, "exposedParams": [],
            "markers": [{"frame": f, **({"label": label} if label else {}), **({"then": then} if then else {})} for f, label, then in markers],
        },
    })


STONE, WOOD, DARK, ROOF, PLANK = "#a89f8c", "#7a5537", "#4b3626", "#6b4a3a", "#8f6a45"

# ------------------------------------------------------------------------------------------------ the place
add("land", "game/landscape", 0, 0, size=240, features="\n".join([
    "base 0", "biome grass #4b5a2c #6b6f38 1 0.1 0", "paint grass 0 0 200 1",
    "mountain -70 -80 45 18 0.5 shape=3", "mountain 60 -95 50 24 0.6 shape=8", "mountain 95 10 34 10 0.5 shape=5",
    "bowl 4.6 -4 2.7 1.1",
]))
add("sky", "game/sky", 0, 260, hour=17, clouds=0.5, shadowRange=26)
add("millrace", "game/water", 0, 520, level=-0.18, center=V(4.6, 0, -4), extent=7, waves=0.35, shallow=0x3F8C8C, deep=0x1C4B55)
add("player", "game/player", 0, 780, name="player", location=V(0, 0, 9))
add("story", "game/story", 0, 1040, script="""\
link wheel.clipSpeed turning over 3
var turning 0
var on_his_way 0

== opening
when start
wait 1
title The Mill | Three objects, three timelines.
wait 3
objective Talk to the miller

== running
when turning == 1
objective
think The wheel is turning. The miller kept his word.
""", titleScreen=False, save=False, language="en")

walls = [
    f"box -1.8 1.5 -1.5  2.4 3 0.25  {STONE}", f"box 1.8 1.5 -1.5  2.4 3 0.25  {STONE}", f"box 0 2.57 -1.5  1.2 0.86 0.25  {STONE}",
    f"box -2.88 1.5 -4  0.25 3 5  {STONE}", f"box 2.88 1.5 -4  0.25 3 5  {STONE}", f"box 0 1.5 -6.5  6 3 0.25  {STONE}",
    f"box 0 2.17 -1.4  1.5 0.12 0.2  {DARK}", f"box -0.67 1.07 -1.4  0.12 2.14 0.2  {DARK}", f"box 0.67 1.07 -1.4  0.12 2.14 0.2  {DARK}",
    f"roof 0 3.85 -4  5.9 1.7 6.8  0 90 0  {ROOF}",
    f"box -1.6 0.75 -5.6  1.6 0.1 0.8  {WOOD}", f"box -2.2 0.36 -5.6  0.1 0.72 0.6  {WOOD}", f"box -1 0.36 -5.6  0.1 0.72 0.6  {WOOD}",
    "box -1.6 0.84 -5.6  0.34 0.08 0.46  #e9dfc4", "sphere 0 2.3 -4  0.22 0.22 0.22  #ffc56a glow=4",
    f"box 3.5 1.5 -4  1.6 0.16 0.16  {DARK}",
]
add("walls", "modeling/kitbash", 320, 0, name="walls", shapes="\n".join(walls), solid=True)

# ------------------------------------------------------------------------------------------------ the door
panel = [f"box {0.12 + i * 0.232:.3f} 1.05 0  0.225 2.08 0.07  {PLANK if i % 2 else WOOD}" for i in range(5)]
panel += [f"box 0.58 0.5 0.05  1.1 0.14 0.04  {DARK}", f"box 0.58 1.6 0.05  1.1 0.14 0.04  {DARK}", "sphere 1.05 1.05 0.08  0.09 0.09 0.09  #c9a14a"]
timeline("door", 700, 0, [
    # Its origin is on the hinge: turning it is opening it.
    node("panel", "modeling/kitbash", 0, 0, name="panel", shapes="\n".join(panel), location=V(-0.58, 0, -1.5), solid=True),
], [
    (0, "shut", "stop"), (2, "", "sound open 1 0.6"), (50, "open", "stop"), (62, "", "sound open 0.8 0.5"), (114, "", "sound land 1 0.5"),
], clipLength=120)
key("panel", "rotation.y", (0, 0), (50, 1.75), (60, 1.75), (114, 0), ease="smooth")
add("handle", "game/thing", 700, 320, name="handle", location=V(0, 0, -1.5), when="use", prompt="Open or shut the door", radius=2.2, then="play door", solid=False)
add("ledger", "game/thing", 700, 640, name="ledger", location=V(-1.6, 0, -5.6), when="use", prompt="Read the ledger", radius=1.6, solid=False,
    then="letter The mill's ledger | Everything here keeps its own time. / The door waits to be pushed. The wheel goes round. The miller goes out and comes back.")

# ------------------------------------------------------------------------------------------------ the wheel
R = 1.55
wheel = [f"cylinder 0 0 0  0.4 0.9 0.4  0 0 90  {DARK}"]
for k in range(12):
    a = 2 * math.pi * k / 12
    y, z, turn = math.cos(a), math.sin(a), math.degrees(a)
    wheel += [f"box {side} {R * y:.3f} {R * z:.3f}  0.1 0.16 0.86  {turn:g} 0 0  {WOOD}" for side in (-0.36, 0.36)]
    wheel.append(f"box 0 {(R + 0.1) * y:.3f} {(R + 0.1) * z:.3f}  0.66 0.5 0.06  {turn:g} 0 0  {PLANK}")
    if k < 6:
        wheel += [f"box {side} 0 0  0.08 {2 * R:.2f} 0.1  {turn:g} 0 0  {DARK}" for side in (-0.36, 0.36)]
timeline("wheel", 1080, 0, [
    node("paddles", "modeling/kitbash", 0, 0, name="paddles", shapes="\n".join(wheel), location=V(4.4, 1.5, -4), solid=True),
], [(f, "", "sound splash 0.8 0.12") for f in (60, 180, 300)], clipLength=360, clipSpeed=0)
# The last key is one frame past the end: the first of the next turn.
key("paddles", "rotation.x", (0, 0), (360, -2 * math.pi))

# ------------------------------------------------------------------------------------------------ the miller
HOME, SLUICE = (-3, 3), (4.4, -0.5)
timeline("miller", 1460, 0, [
    node("man", "game/avatar", 0, 0, name="man", figure="human", location=V(HOME[0], 0, HOME[1]), backpack=False,
         coat=0xD8D2C4, hat=0xE9E2D2, trousers=0x5A4A3A, trim=0x8A5A3A),
    # He is spoken to wherever he is: the same keys as him.
    node("talk", "game/thing", 0, 320, name="talk", location=V(HOME[0], 0, HOME[1]), when="use", prompt="Talk to the miller", radius=2.4, solid=False, onlyIf="on_his_way == 0",
         then="say The miller: Want to see her turn, or see her sleep? Stay put, I'm off.\nset on_his_way 1\nplay miller"),
], [
    (0, "home", "set on_his_way 0\nstop"), (390, "sluice", "sound stone 0.7 0.7\nset turning 1 - turning"),
], clipLength=820)
for who in ("man", "talk"):
    for axis, i in (("x", 0), ("z", 1)):
        key(who, f"location.{axis}", (20, HOME[i]), (350, SLUICE[i]), (450, SLUICE[i]), (780, HOME[i]))
key("man", "action", (0, "none"), (365, "reach"), (430, "none"), ease="hold")

add("output", "render", 1840, 0, timelineEnabled=False, fps=60)

graph = {"nodes": nodes, "connections": wires, "keyframes": keys, "markers": [], "exposedParams": []}
empty = {"nodes": [], "connections": [], "keyframes": {}, "markers": [], "exposedParams": []}
like = json.loads((pathlib.Path(__file__).parent.parent / "public/demos/demo_game_iceland.tsuji").read_text())
project = {**{k: v for k, v in like.items() if k != "canvases"}, "canvases": [graph] + [empty] * (len(like["canvases"]) - 1), "activeCanvas": 0}
out = pathlib.Path(__file__).parent.parent / "public/demos/demo_game_timelines.tsuji"
out.write_text(json.dumps(project, ensure_ascii=False, indent=1) + "\n")
print(f"{out.name}: {len(nodes)} nodes")
