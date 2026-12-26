#!/usr/bin/env python3
"""Writes public/demos/demo_game_timelines.tsuji, « Le moulin »: three objects, each with a timeline of its own.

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
add("pays", "game/landscape", 0, 0, size=240, features="\n".join([
    "base 0", "biome grass #4b5a2c #6b6f38 1 0.1 0", "paint grass 0 0 200 1",
    "mountain -70 -80 45 18 0.5 shape=3", "mountain 60 -95 50 24 0.6 shape=8", "mountain 95 10 34 10 0.5 shape=5",
    "bowl 4.6 -4 2.7 1.1",
]))
add("ciel", "game/sky", 0, 260, hour=17, clouds=0.5, shadowRange=26)
add("bief", "game/water", 0, 520, level=-0.18, center=V(4.6, 0, -4), extent=7, waves=0.35, shallow=0x3F8C8C, deep=0x1C4B55)
add("joueur", "game/player", 0, 780, name="joueur", location=V(0, 0, 9))
add("histoire", "game/story", 0, 1040, script="""\
link roue.clipSpeed tourne over 3
var tourne 0
var en_route 0

== debut
when start
wait 1
title Le moulin | Trois objets, trois timelines.
wait 3
objective Parler au meunier

== marche
when tourne == 1
objective
think La roue tourne. Le meunier a tenu parole.
""", titleScreen=False, save=False, language="fr")

walls = [
    f"box -1.8 1.5 -1.5  2.4 3 0.25  {STONE}", f"box 1.8 1.5 -1.5  2.4 3 0.25  {STONE}", f"box 0 2.57 -1.5  1.2 0.86 0.25  {STONE}",
    f"box -2.88 1.5 -4  0.25 3 5  {STONE}", f"box 2.88 1.5 -4  0.25 3 5  {STONE}", f"box 0 1.5 -6.5  6 3 0.25  {STONE}",
    f"box 0 2.17 -1.4  1.5 0.12 0.2  {DARK}", f"box -0.67 1.07 -1.4  0.12 2.14 0.2  {DARK}", f"box 0.67 1.07 -1.4  0.12 2.14 0.2  {DARK}",
    f"roof 0 3.85 -4  5.9 1.7 6.8  0 90 0  {ROOF}",
    f"box -1.6 0.75 -5.6  1.6 0.1 0.8  {WOOD}", f"box -2.2 0.36 -5.6  0.1 0.72 0.6  {WOOD}", f"box -1 0.36 -5.6  0.1 0.72 0.6  {WOOD}",
    "box -1.6 0.84 -5.6  0.34 0.08 0.46  #e9dfc4", "sphere 0 2.3 -4  0.22 0.22 0.22  #ffc56a glow=4",
    f"box 3.5 1.5 -4  1.6 0.16 0.16  {DARK}",
]
add("murs", "modeling/kitbash", 320, 0, name="murs", shapes="\n".join(walls), solid=True)

# ------------------------------------------------------------------------------------------------ the door
panel = [f"box {0.12 + i * 0.232:.3f} 1.05 0  0.225 2.08 0.07  {PLANK if i % 2 else WOOD}" for i in range(5)]
panel += [f"box 0.58 0.5 0.05  1.1 0.14 0.04  {DARK}", f"box 0.58 1.6 0.05  1.1 0.14 0.04  {DARK}", "sphere 1.05 1.05 0.08  0.09 0.09 0.09  #c9a14a"]
timeline("porte", 700, 0, [
    # Its origin is on the hinge: turning it is opening it.
    node("battant", "modeling/kitbash", 0, 0, name="battant", shapes="\n".join(panel), location=V(-0.58, 0, -1.5), solid=True),
], [
    (0, "fermee", "stop"), (2, "", "sound open 1 0.6"), (50, "ouverte", "stop"), (62, "", "sound open 0.8 0.5"), (114, "", "sound land 1 0.5"),
], clipLength=120)
key("battant", "rotation.y", (0, 0), (50, 1.75), (60, 1.75), (114, 0), ease="smooth")
add("poignee", "game/thing", 700, 320, name="poignee", location=V(0, 0, -1.5), when="use", prompt="Ouvrir ou fermer la porte", radius=2.2, then="play porte", solid=False)
add("registre", "game/thing", 700, 640, name="registre", location=V(-1.6, 0, -5.6), when="use", prompt="Lire le registre", radius=1.6, solid=False,
    then="letter Registre du moulin | Chaque chose ici a son temps à elle. / La porte attend qu'on la pousse. La roue tourne en rond. Le meunier va et revient.")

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
timeline("roue", 1080, 0, [
    node("aubes", "modeling/kitbash", 0, 0, name="aubes", shapes="\n".join(wheel), location=V(4.4, 1.5, -4), solid=True),
], [(f, "", "sound splash 0.8 0.12") for f in (60, 180, 300)], clipLength=360, clipSpeed=0)
# The last key is one frame past the end: the first of the next turn.
key("aubes", "rotation.x", (0, 0), (360, -2 * math.pi))

# ------------------------------------------------------------------------------------------------ the miller
HOME, SLUICE = (-3, 3), (4.4, -0.5)
timeline("meunier", 1460, 0, [
    node("homme", "game/avatar", 0, 0, name="homme", figure="human", location=V(HOME[0], 0, HOME[1]), backpack=False,
         coat=0xD8D2C4, hat=0xE9E2D2, trousers=0x5A4A3A, trim=0x8A5A3A),
    # He is spoken to wherever he is: the same keys as him.
    node("parler", "game/thing", 0, 320, name="parler", location=V(HOME[0], 0, HOME[1]), when="use", prompt="Parler au meunier", radius=2.4, solid=False, onlyIf="en_route == 0",
         then="say Le meunier: Vous voulez la voir tourner, ou la voir dormir ? Bougez pas, j'y vais.\nset en_route 1\nplay meunier"),
], [
    (0, "chez_lui", "set en_route 0\nstop"), (390, "vanne", "sound stone 0.7 0.7\nset tourne 1 - tourne"),
], clipLength=820)
for who in ("homme", "parler"):
    for axis, i in (("x", 0), ("z", 1)):
        key(who, f"location.{axis}", (20, HOME[i]), (350, SLUICE[i]), (450, SLUICE[i]), (780, HOME[i]))
key("homme", "action", (0, "none"), (365, "reach"), (430, "none"), ease="hold")

add("rendu", "render", 1840, 0, timelineEnabled=False, fps=60)

graph = {"nodes": nodes, "connections": wires, "keyframes": keys, "markers": [], "exposedParams": []}
empty = {"nodes": [], "connections": [], "keyframes": {}, "markers": [], "exposedParams": []}
like = json.loads((pathlib.Path(__file__).parent.parent / "public/demos/demo_game_iceland.tsuji").read_text())
project = {**{k: v for k, v in like.items() if k != "canvases"}, "canvases": [graph] + [empty] * (len(like["canvases"]) - 1), "activeCanvas": 0}
out = pathlib.Path(__file__).parent.parent / "public/demos/demo_game_timelines.tsuji"
out.write_text(json.dumps(project, ensure_ascii=False, indent=1) + "\n")
print(f"{out.name}: {len(nodes)} nodes")
