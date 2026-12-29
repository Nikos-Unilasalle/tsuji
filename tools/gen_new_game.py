#!/usr/bin/env python3
"""Writes src/shared/graph/newGame.json, what New Game starts from: a small island that already plays.

A Terrain with a path, a sea, a few trees, the Player group, somebody to talk to, something to light, and a Story that
hears the graph through "in" and answers through "out". Everything on a wire, everything there to be changed.
"""
import json
import math

from game_lib import LIME, OAK, ROOT, Sheet, V

SIZE, CELLS = 110.0, 64
CAMP, SUMMIT = (7.5, 12), (23, -24)


def smooth(a, b, x):
    t = min(1, max(0, (x - a) / (b - a)))
    return t * t * (3 - 2 * t)


def height(x, z):
    shore = math.hypot(x, z) + 4 * math.sin(math.atan2(z, x) * 3 + 1) + 2 * math.sin(math.atan2(z, x) * 7)
    land = 1 - smooth(30, 48, shore)
    hill = 9 * math.exp(-((x - SUMMIT[0]) ** 2 + (z - SUMMIT[1]) ** 2) / 190)
    return -3 + 5.2 * land + (hill + 0.7 * math.sin(x * 0.17 + 1) * math.cos(z * 0.14)) * land


g = Sheet()
g.section("The ground: sculpt it, paint it, drag the points of the path")
for name in ("meadow", "cliff", "plaster"):
    g.picture(name, name)
g.add("path_line", "curve/from_points", pointsList=[V(0, 3, 32), V(1.5, 3, 22), V(4, 3, 12), V(4, 3, 2), V(12, 3, -8), V(14, 5, -18), V(SUMMIT[0] - 2.5, 9, SUMMIT[1] + 2)])
offsets = {str(j * (CELLS + 1) + i): round(height(-SIZE / 2 + i * SIZE / CELLS, -SIZE / 2 + j * SIZE / CELLS), 1) for j in range(CELLS + 1) for i in range(CELLS + 1)}
g.add("island", "object/terrain", width=SIZE, depth=SIZE, resolution=f"{CELLS}x{CELLS}", heightScale=12, sculptOffsets=offsets, layerCount=5, layerRule1="steep", layerFrom1=36, layerFrom3=60, layerRule4="low", layerFrom4=1.1, layerBlend4=0.7,
      layerColor0=0xD6DDBF, layerTiling0=7, layerColor1=0xD8D2CC, layerTiling1=10, layerColor2=0xC4A47C, layerTiling2=5, layerColor4=0xE6D2A6, layerTiling4=5, curveWidth0=2, curveBanks0=2.5, curveLayer0="2", roughness=0.95, metalness=0)
g.wire("path_line.curve", "island.curve0")
for source, i in [("meadow", 0), ("cliff", 1), ("plaster", 2), ("plaster", 4)]:
    g.wire(f"{source}.texture", f"island.layer{i}")

g.section("What grows on the grass")
g.add("sow_trees", "physics/sample", count=26, seed=37, spacing=6, maxSlope=26, maxHeight=6.5)  # none by the stranger, none at the summit
g.wire("island.geometry", "sow_trees.geometry")
g.wire("island.mask0", "sow_trees.mask")
trees = g.forest("sow_trees.points", [("oak", 13, 0.55, 0.95, OAK), ("lime", 13, 0.55, 0.95, LIME)])
g.add("grass", "game/ground-cover", perSide=320, area=46, height=0.32, width=0.042, flowers=0, baseColor=0x4A6026, tipColor=0x9CB24A, dryColor=0xC9BC74)
for a, b in [("island.geometry", "landscape"), ("sky.atmosphere", "atmosphere"), ("player.position", "center"), ("island.mask0", "grassMap")]:
    g.wire(a, f"grass.{b}")

g.section("Who plays: open the group to see how it walks")
g.add("start", "object/empty", location=V(0.8, 0, 27), rotation=V(0, 0, 0))
g.add("simon", "object/gltf", filePath="demos/simon.glb", scale=V(1.74, 1.74, 1.74))
g.merge("solid_things", trees)
g.player()
for a, b in [("start.matrix", "start"), ("simon.geometry", "character"), ("island.geometry", "ground"), ("solid_things.geometry", "solids"), ("story.locked", "held")]:
    g.wire(a, f"player.{b}")
g.add("key_e", "io/keyboard", key="e")

g.section("Somebody to talk to: near her, and E pressed")
g.add("sigrun_model", "object/gltf", filePath="demos/sigrun.glb", scale=V(1.62, 1.62, 1.62))
g.add("sigrun_bones", "rig/human", autoFit=True, showControls=False)
g.add("sigrun_body", "rig/skin", weightsFrom="file", showRig=False, bindTo="rest")
g.add("sigrun", "game/avatar", figure="human", location=V(CAMP[0], 0, CAMP[1]), turn=-60, looksAtPlayer=True, backpack=False)
for a, b in [("sigrun_model.geometry", "sigrun_bones.fitTo"), ("sigrun_model.geometry", "sigrun_body.geometry"), ("sigrun_bones.geometry", "sigrun_body.rig"), ("sigrun_body.geometry", "sigrun.character"), ("island.geometry", "sigrun.landscape"), ("player.position", "sigrun.player")]:
    g.wire(a, b)
g.add("near_sigrun", "logic/trigger-zone", shape="sphere", radius=3)
g.add("camp", "transform/snap-to-surface", at=V(CAMP[0], 0, CAMP[1]), lift=1, lean=0)
g.wire("island.geometry", "camp.surface")
g.wire("camp.position", "near_sigrun.zone")
g.wire("player.position", "near_sigrun.target")
g.add("talk", "logic/boolean", op="and")
g.wire("near_sigrun.inside", "talk.a")
g.wire("key_e.pressed", "talk.b")

g.section("Something to light: one output of the story does it")
IRON = dict(roughness=0.55, metalness=0.5)
lamp = [g.block("lamp_post", (0, 1.05, 0), (0.09, 2.1, 0.09), 0x2C2B2D, "object/cylinder", **IRON), g.block("lamp_foot", (0, 0.05, 0), (0.42, 0.1, 0.42), 0x8E8B86, "object/cylinder"),
        g.block("lamp_tray", (0, 2.12, 0), (0.3, 0.05, 0.3), 0x2C2B2D, "object/cylinder", **IRON), g.block("lamp_cap", (0, 2.58, 0), (0.38, 0.18, 0.38), 0x2C2B2D, "object/cone", **IRON), g.block("lamp_knob", (0, 2.69, 0), (0.06, 0.06, 0.06), 0x2C2B2D, "object/sphere", **IRON)]
for k in range(6):
    lamp.append(g.block(f"lamp_bar{k + 1}", (0.13 * math.cos(k * math.pi / 3), 2.31, 0.13 * math.sin(k * math.pi / 3)), (0.018, 0.36, 0.018), 0x2C2B2D, "object/cylinder", **IRON))
g.formula("flame", "0.1 + 5x (1 + 0.12 sin(11t) sin(7.3t))", x="story.out:lit")
g.add("flame_look", "material/standard", color=0xFFD9A0, emissive=0xFFA74A, roughness=0.3, metalness=0)
g.wire("flame.value", "flame_look.emissiveIntensity")
lamp.append(g.block("lamp_flame", (0, 2.3, 0), (0.17, 0.3, 0.17), 0xFFD9A0, "object/cylinder"))
g.wire("flame_look.material", "lamp_flame.material")
g.add("summit", "transform/snap-to-surface", at=V(SUMMIT[0], 0, SUMMIT[1]), lean=0)
g.wire("island.geometry", "summit.surface")
g.merge("lantern", lamp)
g.wire("summit.matrix", "lantern.matrix")
g.formula("lantern_level", "60x", x="story.out:lit")
g.formula("above", "(x, y + 2.3, z)")
g.add("summit_at", "vector/decompose")
g.wire("summit.position", "summit_at.vector")
for axis in "xyz":
    g.wire(f"summit_at.{axis}", f"above.{axis}")
g.add("lantern_light", "light/point", color=0xFFB066, distance=45, decay=1.4, castShadow=0)
g.wire("above.vector", "lantern_light.location")
g.wire("lantern_level.value", "lantern_light.intensity")
g.add("near_lantern", "logic/trigger-zone", shape="sphere", radius=3)
g.wire("summit.position", "near_lantern.zone")
g.wire("player.position", "near_lantern.target")
g.add("light_it", "logic/boolean", op="and")
g.wire("near_lantern.inside", "light_it.a")
g.wire("key_e.pressed", "light_it.b")

g.section("The words over them")
for name, near, text, place in (("say_talk", "near_sigrun", "E  Talk", (CAMP[0], 4.4, CAMP[1])), ("say_light", "near_lantern", "E  Light it", (SUMMIT[0], 14.4, SUMMIT[1]))):
    g.formula(f"{name}_now", "a (1 - b) (1 - c)", a=f"{near}.inside", b="story.locked", c="story.out:lit" if name == "say_light" else 0)
    g.words(name, text, place, 0.26, 0xFFF3D6, faceCamera=True)
    g.wire(f"{name}_now.value", f"{name}.visible")

g.section("The story: two things in, one out")
g.add("story", "game/story", titleScreen=False, save=False, script=f"""\\
in talk
in light_it
out lit 0
var met 0

place camp {CAMP[0]} {CAMP[1]}
place summit {SUMMIT[0]} {SUMMIT[1]}

== hello
when start
wait 1
think What a place to wake up in.
objective Talk to the stranger @camp

== met_her
when talk
set met 1
say Sigrún: You are new here. Follow the path up: there is a lantern at the top.
objective Light the lantern @summit

== too_soon
when light_it & met == 0
think Somebody must know what this is for.

== arrived
when light_it & met == 1
sound warm
tween lit 1 2
wait 2
objective
title Your first game | Now make it yours.
""")
for a, b in [("talk.out", "in:talk"), ("light_it.out", "in:light_it"), ("player.position", "player")]:
    g.wire(a, f"story.{b}")

g.section("Sea, sky and light: the evening comes with the lantern")
g.add("sea", "game/water", level=0, extent=700, swash=0.2)
for a, b in [("island.geometry", "landscape"), ("sky.atmosphere", "atmosphere"), ("player.position", "viewer")]:
    g.wire(a, f"sea.{b}")
g.formula("hour", "16.2 + 4x", x="story.out:lit")
g.add("sky", "game/sky", clouds=0.4, bloom=0.2, vignette=0.2, grain=0)
g.wire("hour.value", "sky.hour")
g.wire("player.position", "sky.focus")
g.add("render", "render", timelineEnabled=False, fps=60, msaa=2)

# Kept by the app itself, not among the demos.
out = ROOT / "src/shared/graph/newGame.json"
graph = g.graph()
out.write_text(json.dumps(graph, ensure_ascii=False, separators=(",", ":")) + "\n")
print(f"{out.name}: {len(graph['nodes'])} nodes, {len(graph['connections'])} wires, {out.stat().st_size // 1024} KB")
