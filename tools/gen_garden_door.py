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


WALL, CAP, WOOD, GOLD, GRASS = 0xE8C9A6, 0xC79A72, 0xB87A4E, 0xF2B632, 0xD2DBB8
R = -1500


pictures = []


def picture(name, across=1.0, up=1.0):
    """A photographed matter (tools/models), repeated so many times. One node for each number of times: objects that
    share a picture share its repeats too."""
    id_ = name if across == up == 1 else f"{name}_{across:.1f}x{up:.1f}".replace(".", "-")
    if id_ not in pictures:
        add(id_, "texture/image", 0, 0, filePath=f"demos/textures/{name}.jpg", uvScaleX=round(across, 2), uvScaleY=round(up, 2))
        pictures.append(id_)
    return id_


def dress(id_, matter, across, up, relief=True):
    wire(f"{picture(matter, across, up)}.texture", f"{id_}.texture")
    if relief:
        wire(f"{picture(matter + '_relief', across, up)}.texture", f"{id_}.normal")


for name in ("plaster", "meadow", "bark", "bark_relief"):
    picture(name)

# Walls: the front one has a gap for the door.
walls = []
for i, (at, size) in enumerate([((-4.95, 1.3, 0), (8.1, 2.6, 0.4)), ((4.95, 1.3, 0), (8.1, 2.6, 0.4)), ((0, 2.5, 0), (1.8, 0.4, 0.4)), ((-8.8, 1.3, -5), (0.4, 2.6, 10)), ((8.8, 1.3, -5), (0.4, 2.6, 10)), ((0, 1.3, -10), (18, 2.6, 0.4))]):
    block(f"wall{i + 1}", R, i * 200, at, size, WALL)
    dress(f"wall{i + 1}", "plaster", max(size[0], size[2]) / 2.2, size[1] / 2.2)
    walls.append(f"wall{i + 1}")
for i, x in enumerate([-1.05, 1.05]):
    block(f"post{i + 1}", R + 260, i * 200, (x, 1.45, 0), (0.42, 2.9, 0.62), CAP)
    dress(f"post{i + 1}", "oak", 0.4, 1.6)
    walls.append(f"post{i + 1}")
# Tiles along the top of the walls, rounded: a wall is not a box.
copings = []
for i, (x, z, long, turned) in enumerate([(-4.95, 0, 8.3, 1), (4.95, 0, 8.3, 1), (-8.8, -5, 10.4, 0), (8.8, -5, 10.4, 0), (0, -10, 18, 1)]):
    block(f"coping{i + 1}", R, 1300 + i * 200, (x, 2.62, z), (0.56, long, 0.3), 0xB06A48, "object/cylinder", rotation=V(0, 0, math.pi / 2) if turned else V(math.pi / 2, 0, 0))
    dress(f"coping{i + 1}", "plaster", 1, long / 1.4)
    copings.append(f"coping{i + 1}")
merge("copings", R + 780, 1500, copings)
block("stump", R + 260, 400, (5, 0.35, 5), (0.9, 0.7, 0.9), 0xC9B8A6, "object/cylinder")
dress("stump", "bark", 2, 0.6)
walls.append("stump")
# Trees out of the Tree node; the trunk alone is in the way.
trees = [(-5.5, -6.5, 0.62), (5.6, -7, 0.52), (-10.5, 5, 0.8), (11, 3, 0.7)]
OAK = dict(species="cherry", sizeScale=1, levels=3, childCount=6, trunkHeight=3.4, trunkRadius=0.19, trunkFlare=0.4, segments=4, radialSegments=6, leafLevels=2, foliageMode="clumps", clumpsPerBranch=3, clumpRadius=1.9, leavesPerBranch=9, leafSize=0.6,
           leafColorA=0x3B6322, leafColorB=0x86A03C, canopyShade=0.5, lightDirection=V(-0.5, 0.6, 0.6))
for i, (x, z, size) in enumerate(trees):
    add(f"tree{i + 1}", "object/tree", R + 520, i * 300, seed=13 + i * 8, **OAK)
    merge(f"trunk{i + 1}", R + 520, 1300 + i * 200, [], roughness=1, metalness=0, color=0xB8A898)
    wire(f"tree{i + 1}.trunk", f"trunk{i + 1}.in0")
    wire("bark.texture", f"trunk{i + 1}.texture")
    wire("bark_relief.texture", f"trunk{i + 1}.normal")
    merge(f"crown{i + 1}", R + 520, 2200 + i * 200, [f"trunk{i + 1}"], location=V(x, 0, z), scale=V(size * 1.5, size * 1.5, size * 1.5))
    wire(f"tree{i + 1}.foliage", f"crown{i + 1}.in1")
    walls.append(f"crown{i + 1}")
merge("solids", R + 780, 0, walls)
# A flat Terrain, for its layers: the path is a curve, and the grass stops at its edge.
add("path_line", "curve/from_points", R + 260, 700, pointsList=[V(0.15, 0, 22), V(-0.2, 0, 12), V(0, 0, 5), V(0, 0, -1), V(-0.6, 0, -5.4)])
add("ground", "object/terrain", R + 260, 900, width=60, depth=60, resolution="64x64", layerCount=3, layerRule1="hand", layerRule2="hand", layerColor0=0xD2DBB8, layerTiling0=6, layerColor2=0xC9A883, layerTiling2=4, grain=0.1,
    curveWidth0=1.9, curveBanks0=1, curveLayer0="2", roughness=0.95, metalness=0)
wire("path_line.curve", "ground.curve0")
wire("meadow.texture", "ground.layer0")
wire("plaster.texture", "ground.layer2")



block("pond", R + 260, 1100, (2.9, 0.01, -5.2), (3.6, 0.04, 3.6), 0x2F6F80, "object/cylinder")
nodes[-1]["params"].update(roughness=0.06, metalness=0.1)
block("kerb", R + 260, 1300, (2.9, 0.03, -5.2), (4.1, 0.1, 4.1), 0xCFC2B2, "object/cylinder")
dress("kerb", "cliff", 5, 0.4, False)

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
dress("door", "oak", 2.4, 1.2)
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

add("lawn", "game/ground-cover", 2300, 1300, perSide=300, area=40, height=0.24, width=0.035, flowers=0, seed=1, baseColor=0x4A6026, tipColor=0x9CB24A, dryColor=0xC9BC74)
wire("ground.geometry", "lawn.landscape")
wire("ground.mask0", "lawn.grassMap")
wire("sky.atmosphere", "lawn.atmosphere")
wire("player.position", "lawn.center")
add("sky", "game/sky", 2300, 0, hour=17.6, clouds=0.35, bloom=0.3, vignette=0.25, grain=0)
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
lay("f_player", "Who plays, and in what light", 3840, 0, [["start", "simon", "bump"], ["player", "output"], ["sky", "fill", "lawn"]])
lay("f_walls", "The garden and its walls", 0, max(below, right), [*[pictures[i:i + 6] for i in range(0, len(pictures), 6)], ["wall1", "wall2", "wall3", "wall4"], ["wall5", "wall6", "post1", "post2"], ["coping1", "coping2", "coping3", "coping4", "coping5"], ["tree1", "tree2", "tree3", "tree4"], ["trunk1", "trunk2", "trunk3", "trunk4"], ["crown1", "crown2", "crown3", "crown4"], ["stump", "path_line", "ground", "pond", "kerb"], ["solids", "copings"]])

root = pathlib.Path(__file__).parent.parent
graph = {"nodes": nodes, "connections": wires, "keyframes": {}, "markers": [], "exposedParams": []}
empty = {"nodes": [], "connections": [], "keyframes": {}, "markers": [], "exposedParams": []}
like = json.loads((root / "public/demos/demo_game_garden_door.tsuji").read_text())
project = {**{k: v for k, v in like.items() if k != "canvases"}, "canvases": [graph] + [empty] * (len(like["canvases"]) - 1), "activeCanvas": 0}
out = root / "public/demos/demo_game_garden_door.tsuji"
out.write_text(json.dumps(project, ensure_ascii=False, indent=1) + "\n")
print(f"{out.name}: {len(nodes)} nodes, {len(wires)} wires")
