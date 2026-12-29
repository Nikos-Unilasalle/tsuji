#!/usr/bin/env python3
"""Writes public/demos/demo_game_hill_race.tsuji, "Hill Race": three laps against a red car.

A car is three Integrates: speed, heading, place. Snap to Surface lays it on the hills, whatever the slope. The track is
one formula, r(angle): it paints the terrain here, and places the gates, the posts and the rival in the graph.
"""
import base64
import math
import pathlib
import sys
import zlib

from game_lib import Sheet, V

SIZE, CELLS, RES, LAPS, GATES = 240.0, 128, 512, 3, 6
RADIUS = "(62 + 13 sin(2x + 0.6) + 7 sin(3x + 2))"


def radius(a):
    return 62 + 13 * math.sin(2 * a + 0.6) + 7 * math.sin(3 * a + 2)


def slope(a):
    return 26 * math.cos(2 * a + 0.6) + 21 * math.cos(3 * a + 2)


def smooth(a, b, x):
    t = min(1, max(0, (x - a) / (b - a)))
    return t * t * (3 - 2 * t)


def road_height(a):
    return 4 + 3.2 * math.sin(2 * a + 1) + 1.3 * math.sin(5 * a)


STEPS = 1440
ROAD = [(radius(i * math.tau / STEPS) * math.cos(i * math.tau / STEPS), radius(i * math.tau / STEPS) * math.sin(i * math.tau / STEPS)) for i in range(STEPS)]


def road_at(x, z):
    """How far the road is, and the angle of its nearest point."""
    near = round(math.atan2(z, x) / math.tau * STEPS)
    d, k = min((math.hypot(x - ROAD[(near + o) % STEPS][0], z - ROAD[(near + o) % STEPS][1]), near + o) for o in range(-120, 121, 4))
    d, k = min((math.hypot(x - ROAD[o % STEPS][0], z - ROAD[o % STEPS][1]), o) for o in range(k - 4, k + 5))
    return d, k / STEPS * math.tau


def hills(x, z):
    away = math.hypot(x, z)
    return 5 + 4 * math.sin(x * 0.05 + 1) * math.cos(z * 0.043) + 1.6 * math.sin(x * 0.11 - z * 0.09) + 22 * smooth(88, 122, away) + 7 * (1 - smooth(8, 34, away))


offsets = {}
for j in range(CELLS + 1):
    for i in range(CELLS + 1):
        x, z = -SIZE / 2 + i * SIZE / CELLS, -SIZE / 2 + j * SIZE / CELLS
        d, a = road_at(x, z)
        t = smooth(6, 19, d)
        offsets[str(j * (CELLS + 1) + i)] = round(road_height(a) * (1 - t) + hills(x, z) * t, 2)

# The painting, in the node's own format (terrainLayers.ts, encodePaint): rows from -Z, each byte the step from the last.
LAYERS = 5
sheets = [bytearray() for _ in range(LAYERS)]
for j in range(RES):
    before = [0] * LAYERS
    for i in range(RES):
        x, z = -SIZE / 2 + (i + 0.5) * SIZE / RES, -SIZE / 2 + (j + 0.5) * SIZE / RES
        off = abs(math.hypot(x, z) - 62)
        d, a = road_at(x, z) if off < 40 else (99, 0)
        grove = math.sin(x * 0.07 + 2) * math.sin(z * 0.06 + 0.6) + 0.35 * math.sin(x * 0.2 + z * 0.13)
        values = [0, 0, round(255 * (1 - smooth(4.4, 5.2, d))), 0, round(255 * smooth(0.05, 0.35, grove) * smooth(9, 13, d) * (1 - smooth(100, 108, math.hypot(x, z))))]
        for k in range(LAYERS):
            sheets[k].append((values[k] - before[k]) & 255)
            before[k] = values[k]
paint = f"layers1:{RES}:{LAYERS}:{base64.b64encode(zlib.compress(b''.join(bytes(s) for s in sheets), 6)).decode()}"

g = Sheet()
g.section("The land: one Terrain, its road painted, its matter photographed")
g.picture("meadow", "meadow")
g.picture("cliff", "cliff")
g.picture("asphalt", "asphalt")
g.add("land", "object/terrain", width=SIZE, depth=SIZE, resolution=f"{CELLS}x{CELLS}", heightScale=30, sculptOffsets=offsets, layerCount=LAYERS, layerPaint=paint, paintResolution=str(RES),
      brushOn="2", brushSize=8, layerRule1="steep", layerFrom1=27, layerBlend1=12, layerFrom3=90, layerBlend3=1, layerName2="Road", layerName4="Wood", layerRule4="hand",
      layerColor0=0xD9DFC4, layerTiling0=7, layerColor1=0xD8D2CC, layerTiling1=14, layerColor2=0xE2E2E6, layerTiling2=6, layerColor4=0xA3A078, layerTiling4=5, roughness=0.95, metalness=0)
for source, i in [("meadow", 0), ("cliff", 1), ("asphalt", 2), ("meadow", 4)]:
    g.wire(f"{source}.texture", f"land.layer{i}")

g.section("Three kinds of trees, by the mask of the Wood layer; the car knows where they stand")
g.picture("bark", "bark", (2, 5))
g.picture("bark_relief", "bark_relief", (2, 5))
KINDS = [
    ("oak", dict(species="cherry", seed=13, sizeScale=1.3, childCount=6, trunkHeight=3.4, trunkRadius=0.19, leavesPerBranch=7, leafSize=0.72, clumpRadius=1.9, leafColorA=0x3B6322, leafColorB=0x7A9A38)),
    ("lime", dict(species="cherry", seed=29, sizeScale=1.15, childCount=6, trunkHeight=3.8, trunkRadius=0.17, leavesPerBranch=7, leafSize=0.66, clumpRadius=2, leafColorA=0x527C2C, leafColorB=0x97AC45)),
    ("birch", dict(species="birch", seed=41, sizeScale=1.3, childCount=7, curvature=0.08, trunkHeight=4, trunkRadius=0.12, leavesPerBranch=8, leafSize=0.52, clumpRadius=2.1, leafColorA=0x5D8430, leafColorB=0xB1BE4C)),
]
g.add("sow_trees", "physics/sample", count=105, seed=4, spacing=6.5, maxSlope=34)
g.wire("land.geometry", "sow_trees.geometry")
g.wire("land.mask4", "sow_trees.mask")
for i, (name, look) in enumerate(KINDS):
    g.add(name, "object/tree", levels=3, trunkFlare=0.4, segments=3, radialSegments=5, leafLevels=2, foliageMode="clumps", clumpsPerBranch=3, canopyShade=0.5, lightDirection=V(0.5, 0.8, 0.4), **look)
    g.merge(f"{name}_trunk", [f"{name}.trunk"], roughness=1, metalness=0, color=0xE9E6E0 if name == "birch" else 0xB8A898)
    g.wire("bark.texture", f"{name}_trunk.texture")
    g.wire("bark_relief.texture", f"{name}_trunk.normal")
    g.merge(f"{name}_tree", [f"{name}_trunk", f"{name}.foliage"])
    # One tree in three is of this kind.
    g.add(f"{name}_places", "list/slice", start=i * 35, count=35)
    g.wire("sow_trees.points", f"{name}_places.list")
    g.add(f"{name}_xyz", "list/split-vectors")
    g.wire(f"{name}_places.list", f"{name}_xyz.vectorList")
    g.add(f"{name}s", "structure/spawn", count=35, seed=3 + i, placement="pivot", alignToNormal=0, scaleMin=0.7, scaleMax=1.35, rotYVar=180)
    g.wire(f"{name}_tree.geometry", f"{name}s.items")
    for axis in "xyz":
        g.wire(f"{name}_xyz.{axis}List", f"{name}s.{axis}Values")

g.section("Bushes, stones, and a meadow that follows the car")
g.add("bush", "object/tree", species="bush", seed=83, sizeScale=0.5, levels=3, childCount=5, leafLevels=2, foliageMode="clumps", clumpsPerBranch=2, clumpRadius=1.9, leavesPerBranch=4, leafSize=0.55, segments=3, radialSegments=4, leafColorA=0x456B2A, leafColorB=0x8DA645, canopyShade=0.5, lightDirection=V(0.5, 0.8, 0.4))
g.add("sow_bushes", "physics/sample", count=55, seed=11, spacing=4, maxSlope=30)
g.wire("land.geometry", "sow_bushes.geometry")
g.wire("land.mask4", "sow_bushes.mask")
g.add("bush_xyz", "list/split-vectors")
g.wire("sow_bushes.points", "bush_xyz.vectorList")
g.add("bushes", "structure/spawn", count=55, seed=5, placement="pivot", alignToNormal=0, scaleMin=0.6, scaleMax=1.5, rotYVar=180)
g.wire("bush.geometry", "bushes.items")
for axis in "xyz":
    g.wire(f"bush_xyz.{axis}List", f"bushes.{axis}Values")
sys.path.insert(0, str(pathlib.Path(__file__).parent / "island"))
import shapes
g.add("boulder", "object/frozen", uvs=[], color=0xC9C2BA, roughness=1, metalness=0, **shapes.stones(3, [((1.15, 1.05, 0.95), (0, 0.08, 0), 10), ((0.6, 0.56, 0.7), (0.7, -0.02, 0.3), 50), ((0.42, 0.44, 0.4), (-0.5, -0.03, 0.52), -20)]))
# Cut stone has no picture of its own: the cliff's is laid on it from three sides.
g.merge("rock", ["boulder"], roughness=1, metalness=0, color=0xD8D2CC, triplanar=1)
g.picture("rock_look", "cliff", 0.5)
g.wire("rock_look.texture", "rock.texture")
g.add("sow_boulders", "physics/sample", count=150, seed=9, spacing=2)
g.wire("land.geometry", "sow_boulders.geometry")
g.wire("land.mask1", "sow_boulders.mask")
g.add("boulders", "structure/instance-on-points", scaleMin=0.4, scaleMax=1.9, rotationJitter=180, axis="Y", seed=6)
for a, b in [("rock.geometry", "geometry"), ("sow_boulders.points", "points"), ("sow_boulders.normals", "ups")]:
    g.wire(a, f"boulders.{b}")
g.add("grass", "game/ground-cover", perSide=400, area=58, height=0.34, width=0.04, flowers=0, seed=1, baseColor=0x4A6026, tipColor=0x9CB24A, dryColor=0xC9BC74, flowerA=0xF6F2E4, flowerB=0xE9C53A)
g.wire("land.geometry", "grass.landscape")
g.wire("sky.atmosphere", "grass.atmosphere")
g.wire("on_the_road.position", "grass.center")
g.wire("land.mask0", "grass.grassMap")


g.section("Along the road: a dashed line and posts, laid by Snap to Surface")
g.add("dashes_n", "list/generate", count=72, start=0, step=1)
g.formula("dash_angle", "x tau / 72", x="dashes_n.list")
g.formula("dash_at", f"({RADIUS} cos(x), 0, {RADIUS} sin(x))", x="dash_angle.list")
# Which way the road goes there, in degrees about the vertical.
TURN = f"atan2(-((26 cos(2x + 0.6) + 21 cos(3x + 2)) cos(x) - {RADIUS} sin(x)), -((26 cos(2x + 0.6) + 21 cos(3x + 2)) sin(x) + {RADIUS} cos(x)))"
g.formula("dash_turn", f"(180 / pi) {TURN}", x="dash_angle.list")
g.add("dash_down", "transform/snap-to-surface", lift=0.015)
g.wire("dash_at.list", "dash_down.place")
g.wire("land.geometry", "dash_down.surface")
g.block("dash", (0, 0, 0), (0.14, 0.012, 2.6), 0xDAD8D0)
g.add("dashes", "structure/instance-on-points", axis="Y")
for a, b in [("dash.geometry", "geometry"), ("dash_down.points", "points"), ("dash_down.normals", "ups"), ("dash_turn.list", "rotations")]:
    g.wire(a, f"dashes.{b}")
g.add("posts_n", "list/generate", count=120, start=0, step=1)
g.formula("post_at", f"({RADIUS.replace('x', '(floor(x / 2) tau / 60)')} cos(floor(x / 2) tau / 60) + (mod(x, 2) < 1 ? 5.6 : -5.6) cos(floor(x / 2) tau / 60), 0, {RADIUS.replace('x', '(floor(x / 2) tau / 60)')} sin(floor(x / 2) tau / 60) + (mod(x, 2) < 1 ? 5.6 : -5.6) sin(floor(x / 2) tau / 60))", x="posts_n.list")
g.add("post_down", "transform/snap-to-surface")
g.wire("post_at.list", "post_down.place")
g.wire("land.geometry", "post_down.surface")
g.block("post_foot", (0, 0.42, 0), (0.11, 0.95, 0.05), 0xEDEBE4, roughness=0.6)
g.block("post_head", (0, 0.76, 0), (0.115, 0.13, 0.055), 0x1C1C1E, roughness=0.5)
g.block("post_light", (0, 0.76, 0), (0.05, 0.09, 0.062), 0xE4572E, emissive=0xE4572E, emissiveIntensity=0.35)
g.merge("post", ["post_foot", "post_head", "post_light"])
g.add("posts", "structure/instance-on-points")
g.wire("post.geometry", "posts.geometry")
g.wire("post_down.points", "posts.points")

g.section("Guard rails where the road turns hardest: one curve each, laid on the ground")
g.block("rail_post", (0, 0.3, 0), (0.09, 0.85, 0.12), 0x9EA3A6, roughness=0.5, metalness=0.6)
for i, (start, end) in enumerate([(3.55, 4.55), (5.35, 5.95), (1.35, 2.2)]):
    n = round((end - start) * 34)
    g.add(f"rail{i + 1}_n", "list/generate", count=n, start=0, step=1)
    a = f"({start} + x / 34)"
    g.formula(f"rail{i + 1}_at", f"(({RADIUS.replace('x', a)} + 6.3) cos({a}), 0, ({RADIUS.replace('x', a)} + 6.3) sin({a}))", x=f"rail{i + 1}_n.list")
    g.add(f"rail{i + 1}_down", "transform/snap-to-surface")
    g.wire(f"rail{i + 1}_at.list", f"rail{i + 1}_down.place")
    g.wire("land.geometry", f"rail{i + 1}_down.surface")
    g.add(f"rail{i + 1}_posts", "structure/instance-on-points")
    g.wire("rail_post.geometry", f"rail{i + 1}_posts.geometry")
    g.wire(f"rail{i + 1}_down.points", f"rail{i + 1}_posts.points")
    for k, up in enumerate((0.55, 0.68)):
        g.add(f"rail{i + 1}{k + 1}_line", "curve/from_points", location=V(0, up, 0))
        g.wire(f"rail{i + 1}_down.points", f"rail{i + 1}{k + 1}_line.points")
        g.add(f"rail{i + 1}{k + 1}", "curve/to_mesh", thickness=0.055, tubularSegments=n * 3, radialSegments=6, color=0xB4B9BC, roughness=0.42, metalness=0.7)
        g.wire(f"rail{i + 1}{k + 1}_line.curve", f"rail{i + 1}{k + 1}.curve")

g.section("The start: three, two, one")
g.formula("go", "t > 4 ? 1 : 0")
g.formula("counting", "t < 5 ? 1 : 0")
g.formula("three_two_one", "clamp(ceil(4 - t), 0, 3)")
g.add("tick", "sound/effect", kind="dial", volume=0.5)
g.formula("each_second", "t > 1 && t < 4 ? (frac(t) < 0.3 ? 1 : 0) : 0")
g.wire("each_second.value", "tick.trigger")
g.add("horn", "sound/effect", kind="buzz", volume=0.4)
g.wire("go.value", "horn.trigger")

g.section("The car is three Integrates: how fast, which way, where")
g.add("keys", "io/move-input", layout="zqsd+wasd+arrows", smoothing=0.09)
g.add("go_points", "list/generate", count=240, start=0, step=1)
g.formula("road_points", f"({RADIUS.replace('x', '(x tau / 240)')} cos(x tau / 240), 0, {RADIUS.replace('x', '(x tau / 240)')} sin(x tau / 240))", x="go_points.list")
g.add("off_road", "math/distances")
g.wire("road_points.list", "off_road.instances")
g.add("to_trees", "math/distances")
g.wire("sow_trees.points", "to_trees.instances")
g.wire("on_the_road.position", "to_trees.target")
# The road rolls, the grass brakes, a tree stops.
g.formula("grip", "a < 1.7 ? 8 : x < 5.4 ? 0.62 : 2.1", x="off_road.min", a="to_trees.min")
g.formula("push", "a (z < 0 ? -14 z : -7 z)", a="go.value", z="keys.z")
g.add("speed", "math/integrate")
g.wire("push.value", "speed.rate")
g.wire("grip.value", "speed.damping")
g.formula("steer", "-1.55 x clamp(a / 8, -1, 1)", x="keys.x", a="speed.value")
START = math.atan2(-slope(0), -radius(0))
g.add("heading", "math/integrate", initial=round(START, 4))
g.wire("steer.value", "heading.rate")
# The wheels follow the nose with a little delay: that is a drift.
g.add("slides", "math/spring", smoothing=0.22, bounciness=0)
g.wire("heading.value", "slides.target")
g.formula("moves", "(-a sin(b), 0, -a cos(b))", a="speed.value", b="slides.value")
g.add("place", "vector/integrate", initial=V(round(radius(0) + 1.8, 2), 0, 0))
g.wire("moves.vector", "place.rate")
g.wire("place.value", "off_road.target")
g.formula("degrees", "180 x / pi", x="heading.value")
g.add("on_the_road", "transform/snap-to-surface")
g.wire("place.value", "on_the_road.place")
g.wire("degrees.value", "on_the_road.turn")
g.wire("land.geometry", "on_the_road.surface")

g.section("The red car follows the formula of the road, all by itself")
g.formula("rival_pace", "a 17.5 (1 + 0.1 sin(0.7t)) / 408", a="go.value")
g.add("rival_laps", "math/integrate", useLimits=True, min=0, max=LAPS + 0.03)
g.wire("rival_pace.value", "rival_laps.rate")
g.formula("rival_angle", "x tau", x="rival_laps.value")
g.formula("rival_at", f"(({RADIUS} - 1.8) cos(x), 0, ({RADIUS} - 1.8) sin(x))", x="rival_angle.value")
g.formula("rival_turn", f"(180 / pi) {TURN}", x="rival_angle.value")
g.add("rival_on_road", "transform/snap-to-surface")
g.wire("rival_at.vector", "rival_on_road.place")
g.wire("rival_turn.value", "rival_on_road.turn")
g.wire("land.geometry", "rival_on_road.surface")
g.formula("rival_wheels", "408 x / 0.36", x="rival_laps.value")


def car(body):
    """One group, used twice: a pose, how far the wheels have rolled, how far they are turned."""
    c = Sheet()
    c.add("in", "structure/group-input", ports=[{"id": "matrix", "label": "Matrix", "type": "matrix"}, {"id": "rolled", "label": "Rolled (rad)", "type": "value"}, {"id": "turned", "label": "Wheels Turned (rad)", "type": "value"}])
    c.add("body", "object/gltf", filePath=f"demos/{body}.glb")
    c.add("wheel", "object/gltf", filePath="demos/rally_wheel.glb")
    # The same wheel on both sides: turned about, it has to roll the other way.
    for side, sign in (("left", "-"), ("right", "")):
        c.formula(f"{side}_spin", f"({sign}x, 0, 0)", x="in.rolled")
        c.merge(f"{side}_wheel", ["wheel"])
        c.wire(f"{side}_spin.vector", f"{side}_wheel.rotation")
    c.formula("left_turn", "(0, x, 0)", x="in.turned")
    c.formula("right_turn", "(0, pi + x, 0)", x="in.turned")
    wheels = []
    for i, (x, z) in enumerate([(-0.722, -1.298), (0.722, -1.298), (-0.786, 1.119), (0.786, 1.119)]):
        side = "left" if x < 0 else "right"
        wheels.append(c.merge(f"wheel{i + 1}", [f"{side}_wheel"], location=V(x, 0.356, z), rotation=V(0, 0 if x < 0 else math.pi, 0)))
        if i < 2:
            c.wire(f"{side}_turn.vector", f"wheel{i + 1}.rotation")
    c.merge("whole", ["body", *wheels])
    c.wire("in.matrix", "whole.matrix")
    c.add("out", "structure/group-output", ports=[{"id": "geometry", "label": "Geometry", "type": "geometry"}])
    c.wire("whole.geometry", "out.geometry")
    return c


g.section("Two cars out of one group")
g.group("my_car", car("rally_car"))
g.group("rival_car", car("rally_car_red"))
g.add("rolled", "math/integrate")
g.formula("wheel_rate", "x / 0.36", x="speed.value")
g.wire("wheel_rate.value", "rolled.rate")
g.formula("wheels_turned", "-0.4x", x="keys.x")
g.wire("on_the_road.matrix", "my_car.matrix")
g.wire("rolled.value", "my_car.rolled")
g.wire("wheels_turned.value", "my_car.turned")
g.wire("rival_on_road.matrix", "rival_car.matrix")
g.wire("rival_wheels.value", "rival_car.rolled")

g.section("Gates: only the next one is there. Through it, and the Counter shows the one after")
g.formula("next_angle", f"(x + 1) tau / {GATES}", x="gates.value")
g.formula("next_at", f"({RADIUS} cos(x), 0, {RADIUS} sin(x))", x="next_angle.value")
g.formula("next_turn", f"(180 / pi) {TURN}", x="next_angle.value")
g.add("gate_down", "transform/snap-to-surface", lean=0)
g.wire("next_at.vector", "gate_down.place")
g.wire("next_turn.value", "gate_down.turn")
g.wire("land.geometry", "gate_down.surface")
g.add("through", "logic/trigger-zone", shape="box", size=V(12, 12, 4))
g.wire("gate_down.matrix", "through.zone")
g.wire("on_the_road.position", "through.target")
g.add("gates", "logic/counter", start=0, step=1, limits="stop", min=0, max=LAPS * GATES)
g.wire("through.enter", "gates.add")
g.add("gate_sound", "sound/effect", kind="chime", volume=0.5)
g.wire("gates.changed", "gate_sound.trigger")
for side, x in (("left", -5.5), ("right", 5.5)):
    g.block(f"gate_{side}", (x, 2.4, 0), (0.16, 5.6, 0.16), 0xC9CDD0, "object/cylinder", roughness=0.35, metalness=0.7)
    g.block(f"gate_{side}_foot", (x, 0.12, 0), (0.7, 0.24, 0.7), 0x8E8B86, "object/cylinder")
g.block("gate_banner", (0, 4.7, 0), (10.9, 0.95, 0.05), 0xB3261E, roughness=0.8)
g.block("gate_hem1", (0, 5.2, 0), (11.1, 0.07, 0.07), 0xC9CDD0, "object/box", roughness=0.35, metalness=0.7)
g.block("gate_hem2", (0, 4.2, 0), (11.1, 0.07, 0.07), 0xC9CDD0, "object/box", roughness=0.35, metalness=0.7)
g.formula("gate_name", f"mod(x, {GATES}) + 1", x="gates.value")
g.add("gate_text", "converter/value-to-text", decimals=0, prefix="HILL RACE   ", suffix=f" / {GATES}")
g.wire("gate_name.value", "gate_text.value")
g.words("gate_words", "", (0, 4.7, 0.05), 0.75, 0xFFF6E6)
g.wire("gate_text.text", "gate_words.text")
g.merge("gate", ["gate_left", "gate_right", "gate_left_foot", "gate_right_foot", "gate_banner", "gate_hem1", "gate_hem2", "gate_words"])
g.wire("gate_down.matrix", "gate.matrix")
g.formula("racing", f"x < {LAPS * GATES} ? 1 : 0", x="gates.value")
g.wire("racing.value", "gate.visible")

g.section("Who is ahead, and who won")
g.formula("ahead", f"b > 0.5 ? (b < 1.5 ? 1 : 0) : (x / {GATES} + clamp(1 - a / 68, 0, 1) / {GATES} >= c ? 1 : 0)", x="gates.value", a="through.distance", b="result.value", c="rival_laps.value")
# 1: won, 2: lost. Once known it reads itself back, and stays.
g.formula("result", f"t < 0.1 ? 0 : x > 0.5 ? x : a >= {LAPS * GATES} ? 1 : b >= {LAPS} ? 2 : 0", a="gates.value", b="rival_laps.value")
g.wire("result.value", "result.x")
g.formula("clock_runs", "a b", a="go.value", b="racing.value")
g.add("seconds", "math/integrate")
g.wire("clock_runs.value", "seconds.rate")
g.formula("won", "abs(x - 1) < 0.5 ? 1 : 0", x="result.value")
g.formula("lost", "abs(x - 2) < 0.5 ? 1 : 0", x="result.value")
g.add("cheer", "sound/effect", kind="warm", volume=0.8)
g.wire("won.value", "cheer.trigger")
g.add("sigh", "sound/effect", kind="wrong", volume=0.5)
g.wire("lost.value", "sigh.trigger")

g.section("A camera behind")
g.add("eases", "math/spring", smoothing=0.45, bounciness=0)
g.wire("heading.value", "eases.target")
g.add("follow", "game/follow-camera", distance=6.2, height=1.25, shoulder=0, fov=58, lag=0.05)
for a, b in [("on_the_road.position", "target"), ("eases.value", "yaw"), ("land.geometry", "landscape"), ("speed.value", "speed")]:
    g.wire(a, f"follow.{b}")
g.formula("pitch", "0.17")
g.wire("pitch.value", "follow.pitch")
g.add("camera", "calibration/camera", location=V(0, 0, 0), near=0.1, far=1500)
g.wire("follow.matrix", "camera.matrix")
g.wire("follow.fov", "camera.fov")

g.section("Words in front of the camera: a Merge that takes its matrix")
g.formula("lap", f"min({LAPS}, floor(x / {GATES}) + 1)", x="gates.value")
g.add("lap_text", "converter/value-to-text", decimals=0, prefix="LAP ", suffix=f" / {LAPS}")
g.wire("lap.value", "lap_text.value")
g.add("time_text", "converter/value-to-text", decimals=1, suffix=" s")
g.wire("seconds.value", "time_text.value")
g.add("count_text", "converter/value-to-text", decimals=0)
g.wire("three_two_one.value", "count_text.value")
INK, SUN = 0xFFF0B8, 0xFFD65A
g.words("shows_lap", "", (-0.72, 0.44, -1), 0.055, INK)
g.words("shows_time", "", (0.74, 0.44, -1), 0.055, INK)
g.words("first", "1st", (-0.76, 0.35, -1), 0.075, SUN)
g.words("second", "2nd", (-0.76, 0.35, -1), 0.075, 0xE8E8F0)
g.words("shows_count", "", (0, 0.18, -1), 0.17, SUN)
g.words("says_won", "You won", (0, 0.2, -1), 0.13, SUN)
g.words("says_lost", "The red car won", (0, 0.2, -1), 0.1, INK)
g.words("how", "Arrows to drive, down to brake", (0, -0.4, -1), 0.045, INK)
g.formula("is_second", "1 - x", x="ahead.value")
for a, b in [("lap_text.text", "shows_lap.text"), ("time_text.text", "shows_time.text"), ("count_text.text", "shows_count.text"), ("counting.value", "shows_count.visible"), ("ahead.value", "first.visible"), ("is_second.value", "second.visible"), ("won.value", "says_won.visible"), ("lost.value", "says_lost.visible"), ("counting.value", "how.visible")]:
    g.wire(a, b)
# A dark glass behind them, or they are lost against the sky.
for name, x, y, w, h in (("left", -0.745, 0.405, 0.36, 0.2), ("right", 0.74, 0.44, 0.27, 0.11)):
    g.block(f"glass_{name}", (x, y, -1.004), (w, h, 0.001), 0x0C1218, shadeless=1, opacity=0.42)
g.merge("in_front", ["glass_left", "glass_right", "shows_lap", "shows_time", "first", "second", "shows_count", "says_won", "says_lost", "how"], castShadow=False)
g.wire("camera.matrix", "in_front.matrix")

g.section("Light and air")
g.add("sky", "game/sky", hour=13.6, noonElevation=54, clouds=0.4, bloom=0, vignette=0.22, grain=0)
# The sun only draws shadows around one place: it follows the car.
g.wire("on_the_road.position", "sky.focus")
g.formula("wind_level", "0.15 + 0.03 abs(x)", x="speed.value")
g.add("wind", "sound/ambience", kind="wind")
g.wire("wind_level.value", "wind.level")
g.add("output", "render", timelineEnabled=False, fps=60, msaa=2)
g.save("demo_game_hill_race.tsuji")
