#!/usr/bin/env python3
"""Writes public/demos/demo_game_garden_door.tsuji, "The Garden Door": a key, a locked door, and every rule on a wire.

Nothing is called by its name. Trigger Zones say where the player is, a Counter is the pocket, the Story hears them
through its "in" sockets and opens the door through its one "out".
"""
import json
import math
import pathlib

nodes, wires = [], []


def V(x, y, z):
    return {"x": x, "y": y, "z": z}


def add(id_, type_, x, y, **params):
    nodes.append({"id": id_, "type": type_, "params": {"name": id_, **params}, "position": {"x": x, "y": y}})


def wire(source, target):
    (a, sa), (b, sb) = source.split(".", 1), target.split(".", 1)
    wires.append({"id": f"{source}->{target}", "fromNode": a, "fromSocket": sa, "toNode": b, "toSocket": sb})


def frame(id_, title, x, y, width, height):
    nodes.append({"id": id_, "type": "utility/frame", "params": {"title": title, "width": width, "height": height}, "position": {"x": x, "y": y}})


def merge(id_, x, y, parts, **params):
    add(id_, "structure/merge", x, y, **params)
    for i, part in enumerate(parts):
        wire(f"{part}.geometry", f"{id_}.in{i}")


def block(id_, x, y, at, size, colour, type_="object/box", **params):
    add(id_, type_, x, y, location=V(*at), scale=V(*size), pivot=V(0, 0, 0), color=colour, roughness=0.9, metalness=0, **params)


WALL, CAP, WOOD, GOLD, GRASS = 0xB8A48E, 0x8E6F5B, 0x7A4326, 0xF2B632, 0x6F8F4E
R = -1500

# Walls: the front one has a gap for the door.
walls = []
for i, (at, size) in enumerate([((-4.95, 1.3, 0), (8.1, 2.6, 0.4)), ((4.95, 1.3, 0), (8.1, 2.6, 0.4)), ((0, 2.5, 0), (1.8, 0.4, 0.4)), ((-8.8, 1.3, -5), (0.4, 2.6, 10)), ((8.8, 1.3, -5), (0.4, 2.6, 10)), ((0, 1.3, -10), (18, 2.6, 0.4))]):
    block(f"wall{i + 1}", R, i * 200, at, size, WALL)
    walls.append(f"wall{i + 1}")
for i, x in enumerate([-1.05, 1.05]):
    block(f"post{i + 1}", R + 260, i * 200, (x, 1.45, 0), (0.42, 2.9, 0.62), CAP)
    walls.append(f"post{i + 1}")
block("stump", R + 260, 400, (5, 0.35, 5), (0.9, 0.7, 0.9), 0x6B4A33, "object/cylinder")
walls.append("stump")
trees = [(-5.5, -6.5, 1.25), (5.6, -7, 1.05), (-10.5, 5, 1.3), (11, 3, 1.1)]
for i, (x, z, s) in enumerate(trees):
    block(f"trunk{i + 1}", R + 520, i * 200, (x, 0.6 * s, z), (0.34 * s, 1.2 * s, 0.34 * s), 0x5B3D2B, "object/cylinder")
    walls.append(f"trunk{i + 1}")
    block(f"crown{i + 1}", R + 520, 800 + i * 160, (x, 2.5 * s, z), (2.3 * s, 3.2 * s, 2.3 * s), 0x3F6B4F if i % 2 else 0x4F7A4A, "object/cone")
merge("solids", R + 780, 0, walls)
block("ground", R + 260, 700, (0, -0.05, -1), (60, 0.1, 60), GRASS, "object/cylinder")
block("path", R + 260, 900, (0, 0.005, 3), (1.7, 0.02, 17), 0xC9B48D)
block("pond", R + 260, 1100, (2.9, 0.01, -5.2), (3.6, 0.04, 3.6), 0x4FA3B8, "object/cylinder")

# The key: three shapes in a Merge that turns, and is there for as long as the pocket is empty.
gold = dict(emissive=GOLD, emissiveIntensity=0.5)
add("ring", "object/disc", -420, 0, radius=0.17, innerRadius=0.09, depth=0.07, location=V(0, 0.24, 0), rotation=V(0, 0, 0), color=GOLD, roughness=0.35, metalness=0.2, **gold)
block("shaft", -420, 200, (0, -0.06, 0), (0.06, 0.36, 0.06), GOLD, **gold)
block("teeth", -420, 400, (0.08, -0.18, 0), (0.14, 0.09, 0.06), GOLD, **gold)
add("spin", "math/expression", -160, 300, formula="(0, 1.4t, 0)")
merge("key", 80, 0, ["ring", "shaft", "teeth"], location=V(5, 1.15, 5), scale=V(1.3, 1.3, 1.3))
wire("spin.vector", "key.rotation")
add("at_key", "logic/trigger-zone", 320, 0, shape="sphere", radius=1.5)
wire("key.matrix", "at_key.zone")
wire("player.position", "at_key.target")
add("pocket", "logic/counter", 320, 300, start=0, step=1, limits="stop", min=0, max=1)
wire("at_key.enter", "pocket.add")
add("pocket_empty", "logic/compare", -160, 0, op="less", b=1)
wire("pocket.value", "pocket_empty.a")
wire("pocket_empty.out", "key.visible")

# The door: in its zone and E pressed is a knock. What a knock does is for the story to say.
add("at_door", "logic/trigger-zone", -420, 720, shape="box", location=V(0, 1, 0.9), size=V(2.6, 2.4, 2.6))
wire("player.position", "at_door.target")
add("key_e", "io/keyboard", -420, 1000, key="e")
add("knock", "logic/boolean", -160, 860, op="and")
wire("at_door.inside", "knock.a")
wire("key_e.pressed", "knock.b")
add("still_shut", "logic/compare", -160, 1060, op="less", b=0.05)
wire("story.out:open", "still_shut.a")
add("show_e", "logic/boolean", 80, 1000, op="and")
wire("at_door.inside", "show_e.a")
wire("still_shut.out", "show_e.b")
add("letter_e", "object/text", 320, 1000, text="E", fontSize=44, depth=0.04, faceCamera=True, location=V(0, 3.35, 0.3), color=0xFFF3D6, emissive=0xFFE0A0, emissiveIntensity=0.8)
wire("show_e.out", "letter_e.visible")

add("in_garden", "logic/trigger-zone", 320, 1360, shape="box", location=V(0, 1, -5), size=V(16, 3, 8))
wire("player.position", "in_garden.target")

add("story", "game/story", 640, 320, titleScreen=False, save=False, script="""\
in has_key
in at_door
in knock
in in_garden
out open 0

place stump 5 5
place door 0 0

== hello
when start
wait 0.8
title The Garden Door | Arrows or ZQSD to walk, Shift to run, E to act
wait 4
objective Open the garden door @door

== arrives
when at_door & !has_key
think A door. It must open somehow.

== locked [repeat]
when knock & !has_key
sound wrong 1 0.6
think Locked. There was something shiny on that stump.
objective Find the key @stump

== takes_key
when has_key
sound chime 1 0.8
toast The key | It is warm from the sun.
objective Open the garden door @door

== opens
when knock & has_key
sound stone 0.6 0.7
tween open 1 1.8
wait 1
sound warm 1 0.7

== inside
when in_garden
objective
title Someone lit the lamps | They were waiting for you.
""")
for source, socket in [("pocket.value", "has_key"), ("at_door.inside", "at_door"), ("knock.out", "knock"), ("in_garden.inside", "in_garden")]:
    wire(source, f"story.in:{socket}")

# One "out", two things done with it: the door turns, the lamps come up.
add("angle", "math/expression", 1000, 320, formula=f"(0, {math.radians(105):.3f}x, 0)")
wire("story.out:open", "angle.x")
block("door", 1260, 320, (-0.35, 1.15, 0), (1.7, 2.3, 0.14), WOOD)
# Hung on its left edge: a scale grows from the pivot too, hence the location.
nodes[-1]["params"]["pivot"] = V(-0.5, 0, 0)
wire("angle.vector", "door.rotation")
add("brightness", "math/expression", 1000, 620, formula="1 + 34x")
wire("story.out:open", "brightness.x")
add("glow", "math/expression", 1000, 900, formula="0.3 + 4x")
wire("story.out:open", "glow.x")
add("lamp_glass", "material/standard", 1260, 1240, color=0xFFD58A, emissive=0xFFB347, roughness=0.4, metalness=0)
wire("glow.value", "lamp_glass.emissiveIntensity")
for i, (x, z) in enumerate([(-3.2, -4.2), (3.4, -8.2)]):
    block(f"lamp_post{i + 1}", 1260, 620 + i * 300, (x, 0.9, z), (0.1, 1.8, 0.1), 0x2E2A28, "object/cylinder")
    block(f"lamp{i + 1}", 1500, 620 + i * 300, (x, 1.95, z), (0.42, 0.42, 0.42), 0xFFD58A, "object/sphere")
    wire("lamp_glass.material", f"lamp{i + 1}.material")
    add(f"light{i + 1}", "light/point", 1740, 620 + i * 300, location=V(x, 2.1, z), color=0xFFB866, distance=16, decay=1.6, castShadow=0)
    wire("brightness.value", f"light{i + 1}.intensity")

# The player is a group: the nodes the palette's Player is made of, and an Empty for where it starts.
add("start", "object/empty", 0, 0, location=V(0, 0, 9), rotation=V(0, 0, 0))
inside = json.loads((pathlib.Path(__file__).parent.parent / "src/shared/graph/playerGroup.json").read_text())
for n in inside["nodes"]:
    n["id"] = f"player_{n['id']}"
for c in inside["connections"]:
    c.update(fromNode=f"player_{c['fromNode']}", toNode=f"player_{c['toNode']}")
    c["id"] = f"{c['fromNode']}.{c['fromSocket']}->{c['toNode']}.{c['toSocket']}"
add("player", "structure/group", 0, 0)
nodes[-1]["subgraph"] = {**inside, "keyframes": {}, "markers": [], "exposedParams": []}
wire("start.matrix", "player.start")
# Simon: a Tripo model with Mixamo bones, one metre tall as it comes. Any rigged model wired here walks the same way.
add("simon", "object/gltf", 0, 0, filePath="demos/simon.glb", scale=V(1.74, 1.74, 1.74))
wire("simon.geometry", "player.character")
wire("story.locked", "player.held")
wire("player.position", "story.player")
merge("bump", 1980, 700, ["door", "solids"])
wire("bump.geometry", "player.solids")

add("sky", "game/sky", 2300, 0, hour=18.7, clouds=0.35, bloom=0.3, vignette=0.25, grain=0)
add("fill", "light/directional", 2300, 1000, location=V(3, 6, 14), color=0xFFD9B0, intensity=1.1, castShadow=0)
add("output", "render", 2300, 700, timelineEnabled=False, fps=60, msaa=4)

# Laid out by columns: what feeds the story on its left, what it moves on its right, the scenery below.
HEIGHTS = {"ring": 380, "key": 320, "letter_e": 320, "solids": 520, "bump": 300, "at_key": 160, "at_door": 160, "in_garden": 160, "player": 260, "story": 260,
           "key_e": 80, "knock": 80, "show_e": 80, "still_shut": 80, "pocket_empty": 80, "pocket": 120, "output": 120}


def lay(id_, title, x, y, columns):
    """A frame around columns of nodes, as tall as the tallest of them. Returns where the next frame may start."""
    bottom, by_id = y, {n["id"]: n for n in nodes}
    for i, column in enumerate(columns):
        top = y + 80
        for name in column:
            by_id[name]["position"] = {"x": x + 40 + i * 380, "y": top}
            top += HEIGHTS.get(name, 280) + 70
        bottom = max(bottom, top)
    frame(id_, title, x, y, 40 + len(columns) * 380, bottom - y)
    return bottom + 80


below = lay("f_key", "The key: enter its zone, it goes in the pocket", 0, 0, [["ring", "shaft", "teeth"], ["pocket_empty", "spin"], ["key"], ["at_key", "pocket"]])
below = lay("f_door", "The door: in its zone, and E pressed", 0, below, [["at_door", "key_e"], ["knock", "still_shut"], ["show_e", "in_garden"], ["letter_e"]])
lay("f_story", "The story: four things in, one out", 1660, 0, [["story"]])
right = lay("f_open", "One output of the story: the door turns, the lamps light up", 2180, 0, [["angle", "brightness", "glow"], ["door", "lamp_glass"], ["lamp_post1", "lamp_post2", "lamp1", "lamp2"], ["light1", "light2"]])
lay("f_player", "Who plays, and in what light", 3840, 0, [["start", "simon", "bump"], ["player", "output"], ["sky", "fill"]])
lay("f_walls", "The garden and its walls", 0, max(below, right), [["wall1", "wall2", "wall3", "wall4"], ["wall5", "wall6", "post1", "post2"], ["trunk1", "trunk2", "trunk3", "trunk4"], ["crown1", "crown2", "crown3", "crown4"], ["stump", "ground", "path", "pond"], ["solids"]])

root = pathlib.Path(__file__).parent.parent
graph = {"nodes": nodes, "connections": wires, "keyframes": {}, "markers": [], "exposedParams": []}
empty = {"nodes": [], "connections": [], "keyframes": {}, "markers": [], "exposedParams": []}
like = json.loads((root / "public/demos/demo_game_timelines.tsuji").read_text())
project = {**{k: v for k, v in like.items() if k != "canvases"}, "canvases": [graph] + [empty] * (len(like["canvases"]) - 1), "activeCanvas": 0}
out = root / "public/demos/demo_game_garden_door.tsuji"
out.write_text(json.dumps(project, ensure_ascii=False, indent=1) + "\n")
print(f"{out.name}: {len(nodes)} nodes, {len(wires)} wires")
