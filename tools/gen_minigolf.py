#!/usr/bin/env python3
"""Writes public/demos/demo_game_minigolf.tsuji, "Three Holes Before Tea": a minigolf made of wires.

The ball is a Rigid Body; what it rolls on and bounces off are two models of their own (tools/golf). The sails of the mill
hang on a Constraint with a motor, and knock the ball about like anything else in that world. A putt is a Force, held for a
fifth of a second, that brings the ball to the speed asked. The Story keeps the score, lays the ball on each tee (it says
where, and restarts the physics), and places the cameras for the mill and the looping.
"""
import base64
import math
import pathlib
import sys
import zlib

import numpy as np
import shapely

ROOT = pathlib.Path(__file__).parent.parent
sys.path[:0] = [str(ROOT / "tools"), str(ROOT / "tools/golf")]
import course as c  # noqa: E402
from tune import BAR, BARS, ROUNDS, parts  # noqa: E402
from game_lib import Sheet, V  # noqa: E402

s = Sheet()
# ------------------------------------------------------------------------------------------------------------ the land
SIZE, CELLS, RES = 120.0, 256, 512
grid = np.linspace(-SIZE / 2, SIZE / 2, CELLS + 1)
relief = c.ground(*np.meshgrid(grid, grid))
texel = (np.arange(RES) + 0.5) / RES * SIZE - SIZE / 2
px, pz = np.meshgrid(texel, texel)
spots = shapely.points(px, pz)
lanes = shapely.union_all([c.LANE1, c.LANE2, c.LANE3A, c.LANE3B, shapely.box(-10.4, 9, -7.6, 11.9), shapely.box(5.7, -7.3, 10.5, -2.7)])
bare = 1 - c.smooth(0.15, 0.42, shapely.distance(lanes, spots) + 0.1 * c.fbm(px, pz, 70))
for line in c.PATH:
    bare = np.maximum(bare, 1 - c.smooth(0.5, 0.95, c.away(px, pz, line)[0] + 0.12 * c.fbm(px, pz, 71)))
THINGS = [("teapot", (4.5, 4.3), 1.0), ("mushrooms", (6.4, 11.2), 0.75), ("clock", (0.6, -18.6), 1.6), ("treehouse", (13.6, -15.8), 2.4)]
for _, (x, z), wide in THINGS:
    bare = np.maximum(bare, 1 - c.smooth(wide * 0.75, wide * 1.15, np.hypot(px - x, pz - z)))
bare = np.maximum(bare, 1 - c.smooth(0.5, 1.0, c.away(px, pz, c.CREEK)[0]))
far = np.hypot(px + 3, pz + 1)
woods = c.smooth(0.02, 0.16, c.fbm(px / 9, pz / 9, 77) + 0.1) * c.smooth(25, 30, far) * (1 - c.smooth(50, 57, far)) * (1 - bare)
woods = woods * c.smooth(7, 11, np.hypot(px - 20, pz + 4.5))
# Nothing between the first view and the garden.
woods = woods * (1 - c.smooth(9, 13, pz) * c.smooth(-12, -7, px) * (1 - c.smooth(31, 35, px)) * (1 - c.smooth(38, 42, pz)))
LAYERS = 5
painted = bytearray()
for layer in range(LAYERS):
    row = np.round(255 * {2: bare * 0.95, 3: woods}.get(layer, np.zeros((RES, RES)))).astype(int).ravel()
    painted += (np.diff(row, prepend=0) & 255).astype(np.uint8).tobytes()

s.section("Land")
s.picture("turf", "golf_turf")
s.picture("rock", "golf_cliff")
s.picture("sand", "golf_sand")
s.add("land", "object/terrain", width=SIZE, depth=SIZE, resolution=f"{CELLS}x{CELLS}", heightScale=10, sculptOffsets={str(i): round(float(h), 2) for i, h in enumerate(relief.ravel())},
      layerCount=LAYERS, layerPaint=f"layers1:{RES}:{LAYERS}:{base64.b64encode(zlib.compress(bytes(painted), 9)).decode()}", paintResolution=str(RES), edgeBreak=0.4, roughness=0.98, metalness=0,
      layerName0="Meadow", layerColor0=0xFFFFFF, layerTiling0=3.2, layerName1="Rock", layerColor1=0xFFFFFF, layerRule1="steep", layerFrom1=38, layerBlend1=12, layerTiling1=4,
      layerName2="Bare Earth", layerRule2="hand", layerColor2=0xC9AE86, layerTiling2=2, layerName3="Under the Trees", layerRule3="hand", layerColor3=0xA9C090, layerTiling3=3.2,
      layerName4="Bed of the Pond", layerRule4="low", layerColor4=0xD8C49A, layerFrom4=-0.18, layerBlend4=0.25, layerTiling4=2)
for source, i in (("turf", 0), ("rock", 1), ("sand", 2), ("turf", 3), ("sand", 4)):
    s.wire(f"{source}.texture", f"land.layer{i}")
# One light wind for the grass and the trees, and the blades of "Grass & Trees in the Wind".
s.add("breeze", "physics/wind-field", angle=1.885, strength=0.22, positionFrequency=0.5, timeFrequency=0.08, gustiness=0.6)
s.add("grass", "structure/grass-field", subdivisions=480, size=30, bladeWidth=0.095, bladeHeight=0.373, heightRandomness=0.275, windInfluence=0.725, densityThreshold=0.45, densitySize=SIZE, baseColor=0x5F7440, tipColor=0x9CA355, lightDirection=V(0.45, 1, 0.3), ambient=0.305, shadowColor=0x000000, shadowIntensity=0.663, seed=4)
s.wire("land.geometry", "grass.ground")
s.wire("land.mask0", "grass.densityMap")
s.wire("breeze.field", "grass.wind")
s.wire("eye.vector", "grass.center")
# Further off, a coarser sward of the same colours.
s.add("far_grass", "structure/grass-field", subdivisions=290, size=84, bladeWidth=0.19, bladeHeight=0.373, heightRandomness=0.275, windInfluence=0.725, center=V(-3, 0, -2), densityThreshold=0.45, densitySize=SIZE, baseColor=0x5F7440, tipColor=0x9CA355, lightDirection=V(0.45, 1, 0.3), ambient=0.305, shadowColor=0x000000, shadowIntensity=0.663, seed=9)
s.wire("land.geometry", "far_grass.ground")
s.wire("land.mask0", "far_grass.densityMap")
s.wire("breeze.field", "far_grass.wind")

s.section("Water")
s.add("pond", "game/water", level=-0.34, extent=34, center=V(c.POND[0], 0, c.POND[1]), waves=0.1, clarity=0.8, foamWidth=0.08, swash=0, shallow=0x4FB9C4, deep=0x0F5F7E)
s.wire("land.geometry", "pond.landscape")
s.wire("sky.atmosphere", "pond.atmosphere")
bed = lambda x, z: float(c.ground(x, z))
creek = c.curve(c.CREEK + [(-11.4, 0.2)], 0.45)
level, flow = 1e9, []
for x, z in creek:
    # Water does not run uphill.
    level = min(level, bed(x, z) + 0.2)
    flow.append(f"{x:.2f} {max(level, -0.33):.2f} {z:.2f} {1.0 if level > 1 else 1.3:g}")
s.add("creek", "game/flow", points=", ".join(flow), kind="water", width=1.1, offset=0.02, speed=1.1, color=0x6FC6CF, foam=0xF6FCFF)
s.wire("sky.atmosphere", "creek.atmosphere")
s.add("spray", "game/plume", preset="steam", location=V(-5.6, 0.4, -11.6), size=0.5, power=0.25, colorA=0xFFFFFF, colorB=0xE8F6FA, seed=3)
s.wire("sky.atmosphere", "spray.atmosphere")

s.section("Trees")
s.add("sow_trees", "physics/sample", count=60, seed=12, spacing=5.2, maxSlope=36)
s.wire("land.geometry", "sow_trees.geometry")
s.wire("land.mask3", "sow_trees.mask")
# The tree of that demo, grown in four colours of one family.
TREE = dict(species="birch", levels=3, childCount=5, branchStart=0.36, trunkHeight=3.3, trunkRadius=0.135, trunkFlare=0.187, taper=-7.975, lengthFalloff=0.745, radiusFalloff=0.745, branchAngle=1.2392, curvature=0.925, gnarl=0.255, droop=0.0873, phototropism=0.0698, segments=4, radialSegments=6,
            leavesPerBranch=11, leafLevels=3, leafShape="round", leafSize=0.33, leafAspect=1.37, leafTip=0.35, leafDroop=-0.712, foliageMode="clumps", clumpsPerBranch=3, clumpRadius=5, barkColor=0xD9D2C4, lightDirection=V(1.2, 1, 0.3), ambient=0.5, windInfluence=0.3)
start, trees = 0, []
for name, count, seed, a, b in (("blossom", 18, 9, 0xDE8C9C, 0xEFB9B4), ("olive", 17, 13, 0x97A055, 0xB9B66C), ("sage", 16, 29, 0x7F9C66, 0xA6B87F), ("straw", 9, 41, 0xC9AE62, 0xDCC88A)):
    s.add(name, "object/tree", seed=seed, leafColorA=a, leafColorB=b, **TREE)
    s.wire("breeze.field", f"{name}.wind")
    s.add(f"{name}_places", "list/slice", start=start, count=count)
    s.wire("sow_trees.points", f"{name}_places.list")
    s.add(f"{name}_xyz", "list/split-vectors")
    s.wire(f"{name}_places.list", f"{name}_xyz.vectorList")
    s.add(f"{name}_trees", "structure/spawn", count=count, seed=seed, placement="pivot", alignToNormal=0, scaleMin=0.75, scaleMax=1.1, rotYVar=180)
    s.wire(f"{name}.geometry", f"{name}_trees.items")
    for axis in "xyz":
        s.wire(f"{name}_xyz.{axis}List", f"{name}_trees.{axis}Values")
    start += count

# ------------------------------------------------------------------------------------------------------- what stands on it
s.section("Scenery")
models = [("walls", "golf_walls", (0, 0, 0), 0, 1), ("marks", "golf_marks", (0, 0, 0), 0, 1), ("walks", "golf_path", (0, 0, 0), 0, 1), ("rocks", "golf_rocks", (0, 0, 0), 0, 1), ("cliffs", "golf_cliffs", (0, 0, 0), 0, 1), ("furniture", "golf_scenery", (0, 0, 0), 0, 1),
          ("mill", "golf_mill", (c.MILL[0], c.TERRACE + 2.34, c.MILL[1]), 90, 1)]
turns = {"teapot": -82, "mushrooms": 40, "clock": -65, "treehouse": -80}
for name, (x, z), _ in THINGS:
    models.append((name, f"golf_{name}", (x, bed(x, z) - {"treehouse": 0.42, "clock": 0.12, "teapot": 0.03}.get(name, 0.06), z), turns[name], 1))
models += [("toadstools_1", "golf_mushrooms", (-1.9, bed(-1.9, 6.0) - 0.05, 6.0), 130, 0.62), ("toadstools_2", "golf_mushrooms", (14.1, bed(14.1, 6.0) - 0.06, 6.0), 220, 0.85), ("toadstools_3", "golf_mushrooms", (19.2, bed(19.2, -12.5) - 0.08, -12.5), 20, 1.25),
           ("dragon", "golf_dragon", (-13.3, -0.95, 5.7), -62, 1)]
for id_, file, at, yaw, size in models:
    s.add(id_, "object/gltf", filePath=f"demos/{file}.glb", location=V(*at), rotation=V(0, math.radians(yaw), 0), scale=V(size, size, size))
# The ship rides a little.
s.add("ship", "object/gltf", filePath="demos/golf_ship.glb", scale=V(1, 1, 1))
s.formula("ship_roll", "0.03 sin(0.9 t)")
s.formula("ship_rise", "0.04 sin(1.3 t) - 1.22")
s.add("ship_turn", "vector/compose", y=math.radians(38))
s.add("ship_at", "vector/compose", x=-17.4, z=0.6)
s.add("ship_pose", "transform", scale=V(1, 1, 1))
for a, b in (("ship_roll.value", "ship_turn.x"), ("ship_rise.value", "ship_at.y"), ("ship_turn.out", "ship_pose.rotation"), ("ship_at.out", "ship_pose.location"), ("ship_pose.matrix", "ship.matrix")):
    s.wire(a, b)
s.add("steam", "game/plume", preset="steam", size=0.16, power=0.4, colorA=0xFFFFFF, colorB=0xF2EFEA, seed=8, location=V(4.5 + 1.5 * math.sin(math.radians(-82)), bed(4.5, 4.3) + 2.4, 4.3 + 1.5 * math.cos(math.radians(-82))))
s.wire("sky.atmosphere", "steam.atmosphere")
for i, h in enumerate(c.HOLES):
    x, z = h["cup"]
    s.add(f"flag_{i + 1}", "object/gltf", filePath=f"demos/golf_flag{i + 1}.glb", location=V(x, float(c.lane2_height(x)) if i == 1 else c.FELT, z), rotation=V(0, math.radians((-35, 60, 50)[i]), 0), scale=V(1, 1, 1))

# ------------------------------------------------------------------------------------------------------------ physics
s.section("Physics")
s.add("world", "physics/world", gravity=V(0, -20, 0), timestep=1 / 240, maxSteps=16)
s.wire("story.out:restart", "world.reset")
for id_, file, look in (("felt", "golf_felt", dict(smoothEdges=True, friction=0.5, restitution=0.05)), ("rails", "golf_rails", dict(friction=0.05, restitution=0.75))):
    s.add(id_, "object/gltf", filePath=f"demos/{file}.glb")
    s.add(f"{id_}_body", "physics/rigid-body", bodyType="fixed", shape="trimesh", **look)
    s.wire("world.world", f"{id_}_body.world")
    s.wire(f"{id_}.geometry", f"{id_}_body.geometry")
# What the ball meets of the sails are four plain boards; what one sees follows them.
s.add("boards", "object/gltf", filePath="demos/golf_hull.glb", location=V(*c.BLADES), visible=0)
s.add("sails_body", "physics/rigid-body", bodyType="dynamic", shape="trimesh", split="whole", mass=60, gravityScale=0, friction=0.1, restitution=0.4)
s.add("axle", "physics/constraint", jointType="hinge", anchor=V(*c.BLADES), axis=V(1, 0, 0), motor="velocity", target=0.7, motorDamping=1e6)
s.add("sails", "object/gltf", filePath="demos/golf_blades.glb")
for a, b in (("world.world", "sails_body.world"), ("boards.geometry", "sails_body.geometry"), ("world.world", "axle.world"), ("sails_body.body", "axle.bodyA"), ("sails_body.matrix", "sails.matrix")):
    s.wire(a, b)

s.section("Ball")
s.picture("ball_look", "golf_ball")
s.picture("ball_relief", "golf_ball_relief")
s.add("tee", "vector/compose")
for k in "xyz":
    s.wire(f"story.out:t{k}", f"tee.{k}")
s.add("tee_pose", "transform", scale=V(0.2, 0.2, 0.2))
s.wire("tee.out", "tee_pose.location")
s.add("ball", "object/sphere", segments=48, roughness=0.25, metalness=0, color=0xFFFFFF)
s.wire("tee_pose.matrix", "ball.matrix")
s.wire("ball_look.texture", "ball.texture")
s.wire("ball_relief.texture", "ball.normal")
s.add("putt", "vector/compose")
s.add("ball_body", "physics/rigid-body", shape="sphere", friction=0.5, restitution=0.3, linearDamping=0.35, angularDamping=0.35, ccd=True, mass=0)
for a, b in (("world.world", "ball_body.world"), ("ball.geometry", "ball_body.geometry"), ("putt.out", "ball_body.force")):
    s.wire(a, b)
s.add("place", "vector/decompose")
s.wire("ball_body.position", "place.vector")
s.add("pace", "vector/decompose")
s.wire("ball_body.velocity", "pace.vector")
s.add("rest", "math/spring", smoothing=0.25, bounciness=0)
s.wire("ball_body.speed", "rest.target")
s.formula("still", "if(x < 0.07, if(y < 0.07, 1, 0), 0)", x="rest.value", y="ball_body.speed")
s.formula("lost", "if(y < -0.5, 1, 0)", y="place.y")

s.section("Putting")
s.add("space", "io/keyboard", key="space")
s.formula("heading", "a + b", a="story.out:base", b="view.yaw")
s.formula("ahead_x", "-sin(a)", a="heading.value")
s.formula("ahead_z", "-cos(a)", a="heading.value")
# As hard as it takes, at each moment, to bring the ball to the speed asked: the same putt on a fast and on a slow machine.
grip = 4 / 3 * math.pi * 0.001 * 30
for axis in "xz":
    s.formula(f"push_{axis}", f"{grip:.5f} a (x (0.35 + 13.45 b^1.35) - y)", a="story.out:push", b="story.out:strength", x=f"ahead_{axis}.value", y=f"pace.{axis}")
    s.wire(f"push_{axis}.value", f"putt.{axis}")
s.add("dart", "object/gltf", filePath="demos/golf_arrow.glb")
s.formula("dart_long", "0.55 + 2.2 x", x="story.out:power")
s.formula("dart_x", "x + 0.16 a", x="place.x", a="ahead_x.value")
s.formula("dart_y", "x - 0.088", x="place.y")
s.formula("dart_z", "x + 0.16 a", x="place.z", a="ahead_z.value")
s.add("dart_at", "vector/compose")
s.add("dart_turn", "vector/compose")
s.add("dart_size", "vector/compose", x=1, y=1)
s.add("dart_pose", "transform")
for k in "xyz":
    s.wire(f"dart_{k}.value", f"dart_at.{k}")
s.formula("ready", "1 - min(1, x)", x="story.out:busy")
for a, b in (("heading.value", "dart_turn.y"), ("dart_long.value", "dart_size.z"), ("dart_at.out", "dart_pose.location"), ("dart_turn.out", "dart_pose.rotation"), ("dart_size.out", "dart_pose.scale"), ("dart_pose.matrix", "dart.matrix"), ("ready.value", "dart.visible")):
    s.wire(a, b)
# The putter swings about the hands, back with the stroke that grows, and through the ball.
s.add("putter", "object/gltf", filePath="demos/golf_putter.glb")
s.add("putter_at", "vector/compose")
for k in "xyz":
    s.formula(f"club_{k}", "a x + (1 - a) y" + (" - 0.1" if k == "y" else ""), a="ready.value", x=f"place.{k}", y=f"story.out:p{k}")
    s.wire(f"club_{k}.value", f"putter_at.{k}")
s.add("putter_turn", "vector/compose")
s.formula("club_turn", "a x + (1 - a) y", a="ready.value", x="heading.value", y="story.out:pa")
s.wire("club_turn.value", "putter_turn.y")
s.add("putter_pose", "transform", scale=V(1, 1, 1))
# Back as far as one has strength; then through, but never further than the ball has gone: it would run into it.
s.formula("swing_angle", "-0.75 x + y min(0.42, 0.08 (0.35 + 13.45 b^1.35))", x="story.out:swing", y="story.out:follow", b="story.out:strength")
s.add("swing_turn", "vector/compose")
s.wire("swing_angle.value", "swing_turn.x")
s.add("swing_about", "transform/pivot", pivot=V(-0.34, 1.5, 0.3), location=V(0, 0, 0.15))
s.add("putter_place", "transform/parent")
for a, b in (("putter_at.out", "putter_pose.location"), ("putter_turn.out", "putter_pose.rotation"), ("swing_turn.out", "swing_about.rotation"), ("putter_pose.matrix", "putter_place.parent"), ("swing_about.matrix", "putter_place.child"), ("putter_place.matrix", "putter.matrix"), ("story.out:club", "putter.visible")):
    s.wire(a, b)

# --------------------------------------------------------------------------------------------------------- the camera
s.section("Camera")
s.add("eye", "vector/spring", smoothing=0.16, bounciness=0)
s.wire("ball_body.position", "eye.target")
s.add("view", "camera/orbit", target=V(0, 0.25, 0), distance=4.6, yaw=0, pitch=21, lift=9, fov=46, minPitch=7, maxPitch=75, closest=0.45, farthest=2.6, smoothing=0.1)
s.add("base_turn", "vector/compose")
s.wire("story.out:base", "base_turn.y")
s.add("eye_pose", "transform", scale=V(1, 1, 1))
s.wire("eye.vector", "eye_pose.location")
s.wire("base_turn.out", "eye_pose.rotation")
s.add("behind", "transform/parent")
s.wire("eye_pose.matrix", "behind.parent")
s.wire("view.matrix", "behind.child")
s.add("through", "matrix/math", op="mix")
s.wire("behind.matrix", "through.a")
s.wire("story.shot", "through.b")
s.wire("story.shotWeight", "through.factor")
s.formula("lens", "a + (b - a) x", a="view.fov", b="story.shotFov", x="story.shotWeight")
s.add("camera", "calibration/camera", location=V(0, 0, 0), useTarget=False)
s.wire("through.out", "camera.matrix")
s.wire("lens.value", "camera.fov")

# ----------------------------------------------------------------------------------------------------------- the game
s.section("Game")
s.add("cup_at", "vector/compose")
for k in "xyz":
    s.wire(f"story.out:c{k}", f"cup_at.{k}")
s.add("cup", "logic/trigger-zone", shape="sphere", radius=0.14)
s.wire("cup_at.out", "cup.zone")
s.add("at_mill", "logic/trigger-zone", shape="box", location=V(c.MILL[0], c.TERRACE + 0.5, c.MILL[1]), size=V(3.6, 1.6, 2))
s.add("at_loop", "logic/trigger-zone", shape="box", location=V(-6.6, 0.8, 11), size=V(3.4, 1.4, 1.4))
for zone in ("cup", "at_mill", "at_loop"):
    s.wire("ball_body.position", f"{zone}.target")
# A turn that no lane makes is a rail, or a sail.
s.formula("course_angle", "if(a > 0.5, atan2(x, -y), 0)", a="ball_body.speed", x="pace.x", y="pace.z")
s.add("course_before", "math/spring", smoothing=0.07, bounciness=0)
s.wire("course_angle.value", "course_before.target")
s.formula("knock", "if(abs(x - y) > 0.22, if(a > 0.6, 1, 0), 0)", x="course_angle.value", y="course_before.value", a="ball_body.speed")
s.add("tock", "sound/effect", kind="stone", pitch=2.1, volume=0.35)
s.wire("knock.value", "tock.trigger")

y1 = c.FELT + c.BALL + 0.002
tees = [(h["tee"][0], h["y"] + c.BALL + 0.002, h["tee"][1]) for h in c.HOLES]
cups = [(h["cup"][0], (float(c.lane2_height(h["cup"][0])) if i == 1 else c.FELT) - 0.2, h["cup"][1]) for i, h in enumerate(c.HOLES)]
words = ["Round the bend: let the rail do the work.", "Wait for the gap between two sails.", "All your strength, and straight."]


def tee(i):
    h = c.HOLES[i]
    return f"""
== tee_{i + 1} [repeat]
when go == {i + 1}
set go 0
set busy 2
fade out 0.5
wait 0.6
camera 0
set hole {i + 1}
set par {h["par"]}
set strokes 0
set tx {tees[i][0]:g}
set ty {tees[i][1]:g}
set tz {tees[i][2]:g}
set cx {cups[i][0]:g}
set cy {cups[i][1]:g}
set cz {cups[i][2]:g}
set base {math.radians(h["yaw"]):.4f} - yaw
set line "Hole {i + 1}   ·   {h["name"]}   ·   Par {h["par"]}"
set phase 0
set restart 1
wait 0.08
set restart 0
wait 0.5
letterbox off
set hud 1
set club 1
fade in 0.9
set busy 0
title {h["name"]} | {words[i]}
"""


s.add("story", "game/story", titleScreen=False, save=False, language="en", script=f"""\
in hold
in still
in holed
in lost
in bx
in by
in bz
in yaw
in heading
in mill
in loop
out power 0
out strength 0
out push 0
out swing 0
out follow 0
out club 0
out busy 3
out base 0
out restart 0
out hud 0
out line ""
out strokes 0
out tx {tees[0][0]:g}
out ty {tees[0][1]:g}
out tz {tees[0][2]:g}
out cx {cups[0][0]:g}
out cy {cups[0][1]:g}
out cz {cups[0][2]:g}
out px 0
out py 0
out pz 0
out pa 0
var go 0
var hole 0
var par 0
var phase 0
var score1 0
var score2 0
var score3 0
var total 0

== opens
when start
fade out 0
letterbox on
shot 27 17 11 -> 2 -5 1.5 ; 16 23 6.5 -> 0 0 4.2 in 11 fov 42
wait 0.3
fade in 1.6
wait 0.8
title Three Holes Before Tea | Press Space
wait 1.2
until hold
set go 1

== how [side]
when hole == 1 & busy == 0
wait 4.5
think Drag to look round and aim. Hold Space for strength, let go to putt.

== putts [repeat] [side]
when hold & still & busy == 0 & phase == 0
tween power 1 1.35
tween swing 1 1.35
until !hold
set strength power
title |
set px bx
set py by
set pz bz
set pa heading
set tx bx
set ty by + 0.004
set tz bz
set busy 1
set power 0
set follow 0
tween swing 0 0.09
wait 0.09
set push 1
tween follow 1 0.24
set strokes strokes + 1
sound clink 1.5 0.55
wait 0.2
set push 0
wait 0.22
set club 0
set follow 0
set phase 1

== rests [repeat] [side]
when phase == 1 & still & !holed & !lost
set phase 0
camera 0.9
wait 0.35
set club 1
set busy 0

== is_lost [repeat] [side]
when lost & phase < 2
set phase 2
set busy 1
set club 0
sound splash 1 0.7
toast Out of bounds | One more stroke, from where it was.
set strokes strokes + 1
fade out 0.35
wait 0.45
camera 0
set restart 1
wait 0.08
set restart 0
wait 0.3
set phase 0
set club 1
set busy 0
fade in 0.5

== in_the_cup [repeat] [side]
when holed & phase == 1
set phase 3
sound chime 1 0.9
set score1 score1 + strokes * (hole == 1)
set score2 score2 + strokes * (hole == 2)
set score3 score3 + strokes * (hole == 3)
set total score1 + score2 + score3
emit holed_it
wait 3.6
set go hole + 1

== ace [repeat] [side]
when event holed_it & strokes == 1
sound warm 1.2 0.7
title Hole in one! | The teapot rattles its lid.

== under [repeat] [side]
when event holed_it & strokes > 1 & strokes < par
title Under par | {{strokes}} strokes

== even [repeat] [side]
when event holed_it & strokes > 1 & strokes == par
title Par | {{strokes}} strokes

== over [repeat] [side]
when event holed_it & strokes > par
title In the cup | {{strokes}} strokes

== by_the_mill [repeat] [side]
when mill & busy == 1 & hole == 2
shot -1.4 -0.7 2.1 -> 6.5 -5 1.5 fov 44
until bx < 1.5 | busy != 1
camera 1.1

== by_the_loop [repeat] [side]
when loop & busy == 1 & hole == 3
shot -6.6 15.6 1.5 -> -9.3 10.4 1.0 fov 44
until bx < -11.5 | busy != 1
camera 1.1
{tee(0)}{tee(1)}{tee(2)}
== tea [repeat]
when go == 4
set go 0
set busy 2
set hud 0
fade out 0.7
wait 0.8
letterbox on
shot 2 9.5 2.2 -> 4.6 4.3 1.3 ; 8.3 8.4 1.9 -> 4.6 4.3 1.4 in 14 fov 38
fade in 1
wait 1
letter Three Holes Before Tea | The Teapot, par 2: {{score1}} / The Mill, par 3: {{score2}} / The Loop, par 3: {{score3}} / Altogether, for a par of 8: {{total}} / Tea is served.
set score1 0
set score2 0
set score3 0
set total 0
set go 1
""")
for source, into in (("space.isDown", "hold"), ("still.value", "still"), ("cup.inside", "holed"), ("lost.value", "lost"), ("place.x", "bx"), ("place.y", "by"), ("place.z", "bz"), ("view.yaw", "yaw"), ("heading.value", "heading"), ("at_mill.inside", "mill"), ("at_loop.inside", "loop")):
    s.wire(source, f"story.in:{into}")

s.section("On the screen")
LABEL = dict(fontFamily="serif", color=0xFFF6E2, useTextShadow=True, textShadowColor=0x1C2A12, textShadowBlur=10)
s.add("hud_line", "hub/text", text="", x=960, y=62, fontSize=30, useBackground=True, backgroundColor=0x24351F, **LABEL)
s.wire("story.out:line", "hud_line.text")
s.wire("story.out:hud", "hud_line.visible")
s.add("hud_strokes", "hub/text", text="0", x=1790, y=930, fontSize=120, **LABEL)
s.wire("story.out:strokes", "hud_strokes.text")
s.wire("story.out:hud", "hud_strokes.visible")
s.add("hud_word", "hub/text", text="strokes", x=1790, y=1010, fontSize=30, **LABEL)
s.wire("story.out:hud", "hud_word.visible")

s.section("Sounds")
for id_, kind, level, at, near, out in (("air", "wind", 0.1, None, 0, 0), ("fall_sound", "waterfall", 0.5, (-5.4, 1, -11.8), 2, 16), ("creek_sound", "river", 0.5, (-9.2, 0, -5), 2, 12)):
    s.add(id_, "sound/ambience", kind=kind, level=level, **(dict(spatial=True, position=V(*at), innerRadius=near, outerRadius=out) if at else {}))

s.section("Music")
s.add("tempo", "music/clock", bpm=100, swing=0.18)
s.add("music", "music/out", master=0.62, delayBeats="3/4", delayFeedback=0.25, delayLevel=0.3, reverbSize=0.6, reverbLevel=0.4)
for i, (name, steps) in enumerate(parts().items()):
    look = {
        "box": dict(preset="SLOOP · MUSIC BOX", level=0.85, pan=-0.05, reverbSend=0.25, delaySend=0.08), "flute": dict(preset="Melodica", voices=2, level=0.62, pan=-0.18, reverbSend=0.28),
        "harp": dict(preset="SLOOP · HARP", level=0.7, pan=0.28, reverbSend=0.2), "celesta": dict(preset="SLOOP · CELESTA", level=0.7, pan=0.38, reverbSend=0.35, delaySend=0.14),
        "bass": dict(preset="Bass", voices=1, level=0.7, pan=0, reverbSend=0.04), "strings": dict(preset="Pad", voices=8, level=0.42, pan=-0.1, reverbSend=0.4),
    }[name]
    s.add(f"{name}_notes", "music/pattern", steps=steps, length=str(ROUNDS * BARS * BAR))
    s.add(f"{name}_voice", "music/fm-voice", **look)
    s.wire("tempo.clock", f"{name}_notes.clock")
    s.wire(f"{name}_notes.sequence", f"{name}_voice.sequence")
    s.wire(f"{name}_voice.track", f"music.track{i}")

s.section("Light")
# The last hour of the day, the sun behind whoever plays. Turned so, a foot of the rainbow stands in the opening view,
# over the mill's rocks at hole 2 and behind the ship at hole 3.
s.add("sky", "game/sky", mood="golden", hour=18.4, azimuth=-120, clouds=0.5, rainbow=2.4, skyStrength=1.75, sunStrength=1.1, shadows=True, shadowRange=34, clearDensity=0.0016)
s.add("birds", "game/birds", position=V(-4, 15, -14), count=9, radius=18, height=4, speed=5, size=0.7)
s.wire("sky.atmosphere", "birds.atmosphere")
s.section("Picture")
s.add("render", "render", timelineEnabled=False, fps=60, msaa=0)
# With effects of its own, Render takes over the sky's: a little light bleeding, the grade, then the grain of a mosaic.
s.add("glow", "postprocess/bloom", strength=0.08, radius=0.6, threshold=0.92)
s.add("grade", "postprocess/film-grade", exposure=1, saturation=1, contrast=0.93, warmth=0.2, vignette=0.1, grain=0)
s.add("mosaic", "postprocess/pixelate", pixelSize=2)
s.wire("glow.effect", "grade.effect")
s.wire("grade.effect", "mosaic.effect")
s.wire("mosaic.effect", "render.postprocess")

if __name__ == "__main__":
    s.save("demo_game_minigolf.tsuji")
