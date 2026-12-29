#!/usr/bin/env python3
"""Writes public/demos/demo_game_night_gallery.tsuji, "The Night Gallery": an exhibition whose works only live while
they are looked at, seen through one's own eyes.

One group, Looked At, says it for all six: a cone in front of the camera, an Integrate that is the work's own clock.
Every work is a formula of that clock. Looked at for long enough, the six of them open the last room.
"""
import copy
import math

from game_lib import Sheet, V

g = Sheet()
OAK, BRASS, BLACK, CARD = 0xB98A5E, 0xC9A252, 0x17171A, 0xF3EFE6
# name, words, what it is made of, place of its middle, which way it faces (degrees), colour of its lamp
WORKS = [
    ("sea", "Sea, Never Twice", "0.1 sin(2.6x + 1.4t) + 0.07 cos(4.1y - 1.9t + x)", (-6.55, 1.95, 7.6), 90, 0xFFF1DC),
    ("sunflower", "Sunflower, Counting", "0.088 √n, every 137.5°", (6.55, 1.95, 7.6), -90, 0xFFEACB),
    ("pendulums", "Fifteen Pendulums", "cos((1.6 + 0.06n) t)", (-5.2, 1.75, -2), 90, 0xFFE6D2),
    ("city", "A City Thinking", "sin(0.9i + 1.3t) cos(0.7j - t)", (5.2, 1.0, -2), -90, 0xF2F2FF),
    ("knot", "The Same Line", "sin 3s, sin 4s, cos 5s", (-5.2, 1.85, -11.6), 90, 0xFFE8F0),
    ("rain", "Rain, Slowly", "y = 1.2 - mod(1.7n + 0.8t, 2.7)", (5.2, 1.95, -11.6), -90, 0xEAF6FF),
]
NEEDED = 3

H = 4.6
# From, to (z), and the colour of the paint: a room each.
ROOMS = [(13, 2.6, 0x7F9184), (2.6, -6.6, 0xA9705A), (-6.6, -17, 0x4F6482), (-17, -27, 0x5A5058)]

g.section("Photographed matter: plaster, parquet, oak, leather")
for name in ("plaster", "plaster_relief", "parquet", "parquet_relief", "parquet_rough", "oak", "oak_relief", "leather", "leather_relief"):
    g.picture(name, name)

solid = []


def dress(id_, matter, repeat):
    """Lays a photographed matter on a shape, repeated so many times along its sides."""
    g.nodes[[n["id"] for n in g.nodes].index(id_)]["params"].update(uvScaleX=round(repeat[0], 3), uvScaleY=round(repeat[1], 3))
    g.wire(f"{matter}.texture", f"{id_}.texture")
    g.wire(f"{matter}_relief.texture", f"{id_}.normal")


def wall(id_, at, size, colour):
    """Painted plaster, its grain at the same scale everywhere."""
    g.block(id_, at, size, colour)
    dress(id_, "plaster", (max(size[0], size[2]) / 2.4, size[1] / 2.4))
    solid.append(id_)


def oak(id_, at, size, repeat=(1, 1), **more):
    g.block(id_, at, size, OAK, roughness=0.55, **more)
    dress(id_, "oak", repeat)
    return id_


g.section("Walls: painted plaster, a colour to each room")
for i, (z0, z1, paint) in enumerate(ROOMS):
    for side in (-1, 1):
        wall(f"wall{i + 1}{'l' if side < 0 else 'r'}", (side * 7, H / 2, (z0 + z1) / 2), (0.3, H, z0 - z1), paint)
wall("wall_front", (0, H / 2, 13.1), (14, H, 0.3), ROOMS[0][2])
wall("wall_back", (0, H / 2, -27.1), (14, H, 0.3), ROOMS[3][2])
# Between two rooms: a wall on each side, one over the opening; each face in the colour of its own room.
OPENINGS = [(2.6, 1.7, 3.3), (-6.6, 1.7, 3.3), (-17, 1.3, 3.2)]
for i, (z, half, top) in enumerate(OPENINGS):
    for face, room in ((0.09, i), (-0.09, i + 1)):
        paint, tag = ROOMS[room][2], f"{i + 1}{'a' if face > 0 else 'b'}"
        for side in (-1, 1):
            wall(f"jamb{tag}{'l' if side < 0 else 'r'}", (side * (half + (6.9 - half) / 2), H / 2, z + face), (6.9 - half, H, 0.18), paint)
        wall(f"over{tag}", (0, (H + top) / 2, z + face), (half * 2, H - top, 0.18), paint)

g.section("Oak round the openings, brass over them")
for i, (z, half, top) in enumerate(OPENINGS):
    for side in (-1, 1):
        solid.append(oak(f"post{i + 1}{'l' if side < 0 else 'r'}", (side * (half + 0.02), top / 2, z), (0.14, top, 0.52), (0.5, 2)))
        for face in (-1, 1):
            oak(f"casing{i + 1}{'l' if side < 0 else 'r'}{'a' if face > 0 else 'b'}", (side * (half + 0.12), top / 2 + 0.05, z + face * 0.21), (0.2, top + 0.1, 0.07), (0.3, 2))
    oak(f"lintel{i + 1}", (0, top - 0.02, z), (half * 2, 0.14, 0.52), (3, 0.4))
    for face in (-1, 1):
        oak(f"head{i + 1}{'a' if face > 0 else 'b'}", (0, top + 0.13, z + face * 0.22), (half * 2 + 0.66, 0.24, 0.1), (3, 0.4))
        oak(f"cap{i + 1}{'a' if face > 0 else 'b'}", (0, top + 0.27, z + face * 0.23), (half * 2 + 0.8, 0.05, 0.16), (3, 0.2))

g.section("Mouldings: skirting, chair rail, picture rail, cornice")
MOULDINGS = [("skirting", 0.1, 0.2, 0.05, "box"), ("skirting_top", 0.215, 0.045, 0.045, "cylinder"), ("chair", 0.96, 0.05, 0.05, "box"), ("chair_top", 1.0, 0.055, 0.055, "cylinder"), ("picture", 3.62, 0.05, 0.05, "cylinder"), ("cornice1", H - 0.09, 0.18, 0.1, "box"), ("cornice2", H - 0.2, 0.12, 0.12, "cylinder"), ("cornice3", H - 0.29, 0.05, 0.05, "cylinder")]
for name, y, tall, deep, shape in MOULDINGS:
    parts = []
    for i, (z0, z1, _) in enumerate(ROOMS):
        a, b = z0 - (0.18 if i else 0.05), z1 + (0.18 if i < 3 else 0.05)
        for side in (-1, 1):
            id_ = f"{name}{i + 1}{'l' if side < 0 else 'r'}"
            turned = dict(rotation=V(math.pi / 2, 0, 0)) if shape == "cylinder" else {}
            size = (tall, a - b, tall) if shape == "cylinder" else (deep, tall, a - b)
            parts.append(g.block(id_, (side * (6.85 - deep / 2 * (shape == "box")), y, (a + b) / 2), size, 0xE9E4DA, f"object/{shape}", roughness=0.6, **turned))
    for j, z in enumerate((12.95, -26.95)):
        turned = dict(rotation=V(0, 0, math.pi / 2)) if shape == "cylinder" else {}
        size = (tall, 13.7, tall) if shape == "cylinder" else (13.7, tall, deep)
        parts.append(g.block(f"{name}_end{j + 1}", (0, y, z - math.copysign(deep / 2 * (shape == "box"), z)), size, 0xE9E4DA, f"object/{shape}", roughness=0.6, **turned))
    # The walls between the rooms have theirs too, up to the oak; the cornice goes over the opening.
    for i, (z, half, top) in enumerate(OPENINGS):
        if name == "picture":
            continue
        for face in (-1, 1):
            at = z + face * (0.18 + deep / 2 * (shape == "box"))
            spans = [(0, 13.7)] if y > top else [(side * (half + 0.23 + (6.87 - half - 0.23) / 2), 6.87 - half - 0.23) for side in (-1, 1)]
            for k, (x, long) in enumerate(spans):
                turned = dict(rotation=V(0, 0, math.pi / 2)) if shape == "cylinder" else {}
                size = (tall, long, tall) if shape == "cylinder" else (long, tall, deep)
                parts.append(g.block(f"{name}_mid{i + 1}{'a' if face > 0 else 'b'}{k + 1}", (x, y, at), size, 0xE9E4DA, f"object/{shape}", roughness=0.6, **turned))
    g.merge(name, parts)

g.section("Panels under the chair rail: one, repeated by a list")
for i, (w, h, x, y) in enumerate([(1.02, 0.03, 0, 0.27), (1.02, 0.03, 0, -0.27), (0.03, 0.57, 0.51, 0), (0.03, 0.57, -0.51, 0)]):
    g.block(f"bead{i + 1}", (x, y, 0), (w, h, 0.035), 0xE9E4DA, roughness=0.6)
g.merge("panel", [f"bead{i + 1}" for i in range(4)])
g.add("panels_n", "list/generate", count=58, start=0, step=1)
g.formula("panels_at", "(x < 29 ? -6.845 : 6.845, 0.58, 12.1 - 1.36 mod(x, 29))", x="panels_n.list")
g.formula("panels_turn", "x < 29 ? 90 : -90", x="panels_n.list")
g.add("panels", "structure/instance-on-points", axis="Y")
for a, b in [("panel.geometry", "geometry"), ("panels_at.list", "points"), ("panels_turn.list", "rotations")]:
    g.wire(a, f"panels.{b}")

g.section("Floor and ceiling: herringbone below, beams and a glass roof above")
g.add("floor", "object/plane", location=V(0, 0, -7), rotation=V(-math.pi / 2, 0, 0), scale=V(14, 40.4, 1), color=0xF2E6D6, roughness=1, metalness=0, uvScaleX=14 / 2.1, uvScaleY=40.4 / 2.1)
for a, b in (("parquet", "texture"), ("parquet_relief", "normal"), ("parquet_rough", "roughnessMap")):
    g.wire(f"{a}.texture", f"floor.{b}")
for side in (-1, 1):
    g.block(f"ceiling{'l' if side < 0 else 'r'}", (side * 4.6, H + 0.06, -7), (4.9, 0.12, 40.4), 0xDAD5CC)
    oak(f"beam{'l' if side < 0 else 'r'}", (side * 2.15, H - 0.02, -7), (0.18, 0.3, 40.4), (0.3, 12))
g.block("glass", (0, H + 0.3, -7), (4.3, 0.04, 40.4), 0x8FA4C8, emissive=0x5B78B0, emissiveIntensity=0.55, roughness=0.3)
g.add("bars_n", "list/generate", count=27, start=0, step=1)
g.formula("bars_at", f"(0, {H + 0.2}, 12.6 - 1.5x)", x="bars_n.list")
g.block("bar", (0, 0, 0), (4.3, 0.12, 0.06), BLACK, roughness=0.5, metalness=0.5)
g.add("bars", "structure/instance-on-points")
g.wire("bar.geometry", "bars.geometry")
g.wire("bars_at.list", "bars.points")
g.block("bar_long", (0, H + 0.2, -7), (0.06, 0.12, 40.4), BLACK, roughness=0.5, metalness=0.5)

g.section("Benches: leather cushions with soft edges, on oak")
g.block("cushion_block", (0, 0.46, 0), (0.62, 0.16, 1.9), 0xD8B79A, roughness=0.5, triplanar=1, uvScaleX=1.4, uvScaleY=1.4)
g.wire("leather.texture", "cushion_block.texture")
g.add("cushion", "modeling/bevel", width=0.055, segments=4)
g.wire("cushion_block.geometry", "cushion.geometry")
seat = ["cushion", oak("seat_frame", (0, 0.35, 0), (0.56, 0.07, 1.84), (0.3, 1.5))]
for i, (x, z) in enumerate([(-0.22, -0.8), (0.22, -0.8), (-0.22, 0.8), (0.22, 0.8)]):
    seat.append(oak(f"leg{i + 1}", (x, 0.16, z), (0.06, 0.32, 0.06), (0.2, 0.5)))
g.merge("bench", seat)
for i, z in enumerate((7.6, -2, -11.6)):
    solid.append(g.merge(f"bench{i + 1}", ["bench"], location=V(0, 0, z)))

g.section("Brass posts and ropes before what must not be touched")
g.block("stand_foot", (0, 0.02, 0), (0.3, 0.04, 0.3), BRASS, "object/cylinder", roughness=0.25, metalness=0.9)
g.block("stand_rod", (0, 0.45, 0), (0.045, 0.86, 0.045), BRASS, "object/cylinder", roughness=0.25, metalness=0.9)
g.block("stand_head", (0, 0.91, 0), (0.1, 0.1, 0.1), BRASS, "object/sphere", roughness=0.2, metalness=0.9)
g.merge("stand", ["stand_foot", "stand_rod", "stand_head"])
STANDS = [(side * 3.35, z + dz) for z in (-2, -11.6) for side in (-1, 1) for dz in (-1.5, 0, 1.5)]
for i, (x, z) in enumerate(STANDS):
    solid.append(g.merge(f"stand{i + 1}", ["stand"], location=V(x, 0, z)))
    if i % 3 < 2:
        x2, z2 = STANDS[i + 1]
        g.add(f"rope{i + 1}_line", "curve/from_points", pointsList=[V(x, 0.84, z), V(x, 0.68, z + (z2 - z) * 0.25), V(x, 0.61, (z + z2) / 2), V(x, 0.68, z + (z2 - z) * 0.75), V(x2, 0.84, z2)])
        g.add(f"rope{i + 1}", "curve/to_mesh", thickness=0.02, tubularSegments=24, radialSegments=8, color=0x7A1F2B, roughness=0.95, metalness=0)
        g.wire(f"rope{i + 1}_line.curve", f"rope{i + 1}.curve")

g.section("Two trees in pots")
g.add("ficus", "object/tree", species="cherry", seed=21, sizeScale=0.36, levels=3, childCount=5, trunkHeight=2.6, trunkRadius=0.11, leafLevels=2, foliageMode="clumps", clumpsPerBranch=2, clumpRadius=2.2, leavesPerBranch=8, leafSize=0.42, leafColorA=0x3C6230, leafColorB=0x7FA04A, ambient=0.62, canopyShade=0.5)
g.block("pot_body", (0, 0.24, 0), (0.52, 0.48, 0.52), 0xD9D2C4, "object/cylinder", roughness=0.35)
g.block("pot_rim", (0, 0.47, 0), (0.58, 0.05, 0.58), 0xD9D2C4, "object/cylinder", roughness=0.35)
g.block("pot_soil", (0, 0.485, 0), (0.48, 0.03, 0.48), 0x2E221A, "object/cylinder")
g.merge("ficus_up", ["ficus"], location=V(0, 0.46, 0))
g.merge("plant", ["ficus_up", "pot_body", "pot_rim", "pot_soil"])
g.block("pot_stop", (0, 0.3, 0), (0.55, 0.6, 0.55), 0xD9D2C4, "object/cylinder")
for i, (x, z) in enumerate([(-5.7, 4.3), (5.7, -15.2), (5.7, 11.7)]):
    g.merge(f"plant{i + 1}", ["plant"], location=V(x, 0, z), rotation=V(0, i * 2.1, 0))

g.section("One group for the six works: is it looked at, for how long, how bright")
looks = Sheet()
looks.add("in", "structure/group-input", ports=[{"id": "work", "label": "Work (Position)", "type": "any"}, {"id": "view", "label": "Whose Eyes (Camera Matrix)", "type": "matrix"}, {"id": "visitor", "label": "Visitor (Position)", "type": "vector"}])
looks.add("in_view", "logic/trigger-zone", shape="cone", radius=13, angle=50)
looks.wire("in.view", "in_view.zone")
looks.wire("in.work", "in_view.target")
looks.add("close", "logic/trigger-zone", shape="sphere", radius=6.4)
looks.wire("in.work", "close.zone")
looks.wire("in.visitor", "close.target")
looks.formula("looked", "a b", a="in_view.inside", b="close.inside")
looks.add("its_clock", "math/integrate")
looks.wire("looked.value", "its_clock.rate")
looks.formula("seen", f"x > {NEEDED} ? 1 : 0", x="its_clock.value")
looks.add("glow", "math/spring", smoothing=0.5, bounciness=0)
looks.wire("looked.value", "glow.target")
looks.add("out", "structure/group-output", ports=[{"id": "clock", "label": "Its Own Time (s)", "type": "value"}, {"id": "looked", "label": "Looked At", "type": "value"}, {"id": "seen", "label": "Seen", "type": "value"}, {"id": "glow", "label": "Glow (0-1)", "type": "value"}])
for a, b in [("its_clock.value", "clock"), ("looked.value", "looked"), ("seen.value", "seen"), ("glow.value", "glow")]:
    looks.wire(a, f"out.{b}")
for name, _, _, at, _, _ in WORKS:
    g.add(f"{name}_at", "object/empty", location=V(*at))
for name, *_ in WORKS:
    g.group(f"look_{name}", copy.deepcopy(looks))
    g.wire(f"{name}_at.location", f"look_{name}.work")
    g.wire("view.matrix", f"look_{name}.view")
    g.wire("body.position", f"look_{name}.visitor")

g.section("Six works: each a formula of its own time")
# The sea: a relief in a frame.
g.add("sea_water", "math/function-surface", formula="0.1 sin(2.6x + 1.4t) + 0.07 cos(4.1y - 1.9t + x) + 0.03 sin(7x + 3y + 2.6t)", uMin=-1.6, uMax=1.6, vMin=-1.0, vMax=1.0, resolution=56, zMin=-1, zMax=1, colorLow=0x0F3560, colorHigh=0x6FA9B8, gridLines=0)
g.wire("look_sea.clock", "sea_water.t")
g.add("seeds", "list/generate", count=220, start=0, step=1)
g.formula("sunflower_points", "(0.088 sqrt(x) cos(x (2.39996 + 0.0012 sin(0.5a))), 0.088 sqrt(x) sin(x (2.39996 + 0.0012 sin(0.5a))), 0.1 cos(0.22 sqrt(x) 4 - 2a))", x="seeds.list", a="look_sunflower.clock")
g.formula("sunflower_size", "0.05 + 0.0032 sqrt(x) + 0.02 sin(0.9 sqrt(x) - 2a)", x="seeds.list", a="look_sunflower.clock")
g.block("seed", (0, 0, 0), (1, 1, 1), 0xF2A73B, "object/sphere", segments=8)
g.add("sunflower_heads", "structure/instance-on-points")
for a, b in [("seed.geometry", "geometry"), ("sunflower_points.list", "points"), ("sunflower_size.list", "scales")]:
    g.wire(a, f"sunflower_heads.{b}")
g.add("fifteen", "list/generate", count=15, start=0, step=1)
g.formula("pendulums_points", "(-1.5 + 0.215x, 1.4 - 1.9 cos(0.55 cos((1.6 + 0.06x) a)), 1.9 sin(0.55 cos((1.6 + 0.06x) a)))", x="fifteen.list", a="look_pendulums.clock")
g.block("bob", (0, 0, 0), (0.2, 0.2, 0.2), 0xE06A4E, "object/sphere", roughness=0.25)
g.add("pendulums_bobs", "structure/instance-on-points")
g.wire("bob.geometry", "pendulums_bobs.geometry")
g.wire("pendulums_points.list", "pendulums_bobs.points")
g.block("pendulums_bar", (0, 1.4, 0), (3.42, 0.05, 0.05), BLACK, roughness=0.35, metalness=0.7)
g.add("blocks", "list/generate", count=196, start=0, step=1)
TOWER = "(0.12 + 0.55 (1 + sin(0.9 mod(x, 14) + 1.3a) cos(0.7 floor(x / 14) - a)))"
g.formula("city_points", f"(-1.3 + 0.2 mod(x, 14), {TOWER} / 2, -1.3 + 0.2 floor(x / 14))", x="blocks.list", a="look_city.clock")
g.formula("city_size", f"(0.15, {TOWER}, 0.15)", x="blocks.list", a="look_city.clock")
g.block("tower", (0, 0, 0), (1, 1, 1), 0x5670AC, roughness=0.45)
g.add("city_towers", "structure/instance-on-points")
for a, b in [("tower.geometry", "geometry"), ("city_points.list", "points"), ("city_size.list", "scales")]:
    g.wire(a, f"city_towers.{b}")
g.add("beads", "list/generate", count=260, start=0, step=1)
g.formula("knot_points", "(1.15 sin(3x tau / 260 + 0.6a), 1.15 sin(4x tau / 260), 0.55 cos(5x tau / 260 + 0.9a))", x="beads.list", a="look_knot.clock")
g.block("bead", (0, 0, 0), (0.09, 0.09, 0.09), 0xD66BA8, "object/sphere", segments=8, roughness=0.3)
g.add("knot_beads", "structure/instance-on-points")
g.wire("bead.geometry", "knot_beads.geometry")
g.wire("knot_points.list", "knot_beads.points")
g.add("drops", "list/generate", count=140, start=0, step=1)
g.formula("rain_points", "(1.5 sin(12.9x), 1.2 - mod(1.7x + 0.8a (0.7 + 0.3 sin(5x)), 2.7), 0.6 sin(78.2x))", x="drops.list", a="look_rain.clock")
g.block("drop", (0, 0, 0), (0.035, 0.16, 0.035), 0x9FD8F2, "object/sphere", segments=6, roughness=0.1)
g.add("rain_drops", "structure/instance-on-points")
g.wire("drop.geometry", "rain_drops.geometry")
g.wire("rain_points.list", "rain_drops.points")
clouds = [g.block(f"cloud{i + 1}", at, size, 0xAEB6C4, "object/sphere", segments=48) for i, (at, size) in enumerate([((-0.7, 1.35, 0), (1.5, 0.7, 1)), ((0.5, 1.45, 0), (1.9, 0.95, 1.2)), ((1.2, 1.3, 0.1), (1, 0.55, 0.8))])]

g.section("Frames, bases, and the wires the pendulums hang from")


def frame_of(id_, w, h, colour, metal, deep=0.0):
    """A moulded frame: a wide flat, a half-round outside, a fine bead inside, a block at each corner."""
    parts = []
    for k, (x, y, length, upright) in enumerate([(0, h / 2, w, 0), (0, -h / 2, w, 0), (w / 2, 0, h, 1), (-w / 2, 0, h, 1)]):
        flat = (0.13, length + 0.13, 0.06) if upright else (length + 0.13, 0.13, 0.06)
        parts.append(g.block(f"{id_}_flat{k + 1}", (x, y, deep), flat, colour, roughness=0.38, metalness=metal))
        for tag, off, thick in (("out", 0.075, 0.075), ("in", -0.06, 0.035)):
            sx, sy = (math.copysign(off, x) if upright else 0), (0 if upright else math.copysign(off, y))
            parts.append(g.block(f"{id_}_{tag}{k + 1}", (x + sx, y + sy, deep + 0.035), (thick, length + 2 * off, thick), colour, "object/cylinder", roughness=0.32, metalness=metal, rotation=V(0, 0, 0 if upright else math.pi / 2)))
    for k, (x, y) in enumerate([(w / 2, h / 2), (w / 2, -h / 2), (-w / 2, h / 2), (-w / 2, -h / 2)]):
        parts.append(g.block(f"{id_}_corner{k + 1}", (x, y, deep + 0.02), (0.19, 0.19, 0.1), colour, roughness=0.32, metalness=metal))
    return g.merge(f"{id_}_frame", parts)


frame_of("sea", 3.2, 2.0, 0x6E4A2E, 0.0, 0.17)
g.block("sea_back", (0, 0, -0.24), (3.2, 2.0, 0.06), 0x14100D)
frame_of("sunflower", 3.0, 3.0, 0xB48A3C, 0.55, 0.0)
g.block("sunflower_back", (0, 0, -0.2), (3.0, 3.0, 0.08), 0x1B1D24)
g.formula("threads_from", "(-1.5 + 0.215x, 1.4, 0)", x="fifteen.list")
g.formula("threads_middle", "((-1.5 + 0.215x), 1.4 - 0.95 cos(0.55 cos((1.6 + 0.06x) a)), 0.95 sin(0.55 cos((1.6 + 0.06x) a)))", x="fifteen.list", a="look_pendulums.clock")
g.formula("threads_lean", "((-180 / pi) 0.55 cos((1.6 + 0.06x) a), 0, 0)", x="fifteen.list", a="look_pendulums.clock")
g.block("thread", (0, 0, 0), (0.009, 1.9, 0.009), 0x8C8C92, "object/cylinder", roughness=0.4, metalness=0.6)
g.add("threads", "structure/instance-on-points")
for a, b in [("thread.geometry", "geometry"), ("threads_middle.list", "points"), ("threads_lean.list", "rotations")]:
    g.wire(a, f"threads.{b}")
for i, x in enumerate((-1.68, 1.68)):
    g.block(f"pendulums_leg{i + 1}", (x, -0.15, 0), (0.05, 3.1, 0.05), BLACK, "object/cylinder", roughness=0.35, metalness=0.7)
    g.block(f"pendulums_foot{i + 1}", (x, -1.72, 0), (0.34, 0.05, 0.6), BLACK, roughness=0.35, metalness=0.7)
g.block("city_plinth_block", (5.2, 0.42, -2), (2.7, 0.84, 2.7), 0xB9B2A6, roughness=0.7)
g.add("city_plinth", "modeling/bevel", width=0.03, segments=2)
g.wire("city_plinth_block.geometry", "city_plinth.geometry")
g.block("city_foot", (5.2, 0.04, -2), (2.5, 0.08, 2.5), BLACK)
solid.append("city_plinth")
g.block("knot_rod", (0, -1.42, 0), (0.03, 0.9, 0.03), BRASS, "object/cylinder", roughness=0.25, metalness=0.9)
g.block("knot_foot", (0, -1.82, 0), (0.8, 0.07, 0.8), BLACK, "object/cylinder", roughness=0.4, metalness=0.4)
g.block("rain_basin", (0, -1.88, 0), (3.4, 0.14, 1.7), 0x3A3F45, "object/cylinder", roughness=0.3, metalness=0.3)
g.block("rain_water", (0, -1.805, 0), (3.2, 0.02, 1.55), 0x35566B, "object/cylinder", roughness=0.05, metalness=0.2)
parts = {"sea": ["sea_water", "sea_frame", "sea_back"], "sunflower": ["sunflower_heads", "sunflower_frame", "sunflower_back"], "pendulums": ["pendulums_bobs", "pendulums_bar", "threads", "pendulums_leg1", "pendulums_leg2", "pendulums_foot1", "pendulums_foot2"],
         "city": ["city_towers"], "knot": ["knot_beads", "knot_rod", "knot_foot"], "rain": ["rain_drops", *clouds, "rain_basin", "rain_water"]}

g.section("Lamps on a rail that know what is looked at, and a card beside each work")
for side in (-1, 1):
    g.block(f"rail{'l' if side < 0 else 'r'}", (side * 3.1, H - 0.05, -2), (0.05, 0.04, 29), BLACK, roughness=0.4, metalness=0.6)
for name, title, matter, at, turn, light in WORKS:
    side = 1 if at[0] < 0 else -1
    g.merge(f"{name}_work", parts[name], rotation=V(0, math.radians(turn), 0), scale=V(*[0.82 if name == "city" else 1] * 3))
    g.wire(f"{name}_at.location", f"{name}_work.location")
    g.formula(f"{name}_light", "30 + 95x", x=f"look_{name}.glow")
    lamp = (-side * 3.1, H - 0.25, at[2])
    g.add(f"{name}_lamp", "light/spot", location=V(*lamp), target=V(at[0], at[1] - 0.1, at[2]), color=light, angle=58, penumbra=0.75, castShadow=1 if name in ("pendulums", "knot") else 0)
    g.wire(f"{name}_light.value", f"{name}_lamp.intensity")
    aim = math.atan2(at[1] - lamp[1], abs(at[0] - lamp[0]))
    g.block(f"{name}_can", lamp, (0.13, 0.24, 0.13), BLACK, "object/cylinder", roughness=0.4, metalness=0.5, rotation=V(0, 0, side * (aim + math.pi / 2)))
    # The card: on the wall to the right of a picture, on a stand before a sculpture.
    hung = abs(at[0]) > 6
    x, y, z = (at[0] - side * 0.27, 1.45, at[2] - side * 2.25) if hung else (side * -3.35, 1.11, at[2] - side * 1.5)
    x = -side * 6.83 if hung else -side * 3.35
    g.block(f"{name}_card", (0, 0, 0), (0.66, 0.26, 0.012), CARD, roughness=0.8)
    g.words(f"{name}_title", title, (0, 0.04, 0.012), 0.047, 0x1C1A18)
    g.words(f"{name}_matter", matter, (0, -0.055, 0.012), 0.019 if len(matter) > 34 else 0.025, 0x5A544C)
    g.merge(f"{name}_label", [f"{name}_card", f"{name}_title", f"{name}_matter"], location=V(x, y, z), rotation=V(0, math.radians(turn), 0))

g.section("Six seen: the last door opens")
g.gather("all_seen", [f"look_{name}.seen" for name, *_ in WORKS])
g.add("how_many", "list/statistics")
g.wire("all_seen.list", "how_many.list")
g.formula("open", "x > 5.5 ? 1 : 0", x="how_many.sum")
for i, (name, *_) in enumerate(WORKS):
    g.add(f"ding_{name}", "sound/effect", kind="chime", volume=0.5, pitch=round(0.8 + i * 0.09, 2))
    g.wire(f"look_{name}.seen", f"ding_{name}.trigger")
g.add("swings", "math/spring", smoothing=1.6, bounciness=0)
g.wire("open.value", "swings.target")
# Two leaves on their hinges, each with its panels and its handle.
for side, name in ((-1, "left"), (1, "right")):
    leaf = [oak(f"{name}_board", (-side * 0.64, 1.6, 0), (1.27, 3.18, 0.07), (0.8, 2))]
    for k, (y, tall) in enumerate([(0.72, 0.95), (2.15, 1.5)]):
        for face in (-1, 1):
            leaf.append(oak(f"{name}_panel{k + 1}{'a' if face > 0 else 'b'}", (-side * 0.64, y, face * 0.045), (0.86, tall, 0.04), (0.6, 1)))
    leaf.append(g.block(f"{name}_knob", (-side * 1.17, 1.08, 0.1), (0.075, 0.075, 0.075), BRASS, "object/sphere", roughness=0.2, metalness=0.9))
    g.merge(f"door_{name}", leaf, location=V(side * 1.28, 0, -17))
    g.formula(f"{name}_swing", f"(0, {-side * 1.75} x, 0)", x="swings.value")
    g.wire(f"{name}_swing.vector", f"door_{name}.rotation")
g.add("door_sound", "sound/effect", kind="stone", volume=0.6)
g.wire("open.value", "door_sound.trigger")
solid += ["door_left", "door_right"]
g.add("six", "list/generate", count=6, start=0, step=1)
g.formula("marks_at", "(-0.9 + 0.36x, 3.66, -16.72)", x="six.list")
g.formula("marks_size", "0.05 + 0.05x", x="all_seen.list")
g.block("mark", (0, 0, 0), (1, 1, 1), 0xFFD27A, "object/sphere", emissive=0xFFB84A, emissiveIntensity=2)
g.add("marks", "structure/instance-on-points")
for a, b in [("mark.geometry", "geometry"), ("marks_at.list", "points"), ("marks_size.list", "scales")]:
    g.wire(a, f"marks.{b}")

g.section("The last room: the seventh work looks back")
g.add("mirror", "texture/camera", location=V(0, 1.75, -26.3), useTarget=True, fov=40, resolutionPreset="512 × 512", updateEvery=2)
g.wire("body.position", "mirror.target")
g.add("portrait", "object/plane", location=V(0, 2, -26.8), rotation=V(0, 0, 0), scale=V(2.3, 2.3, 1), shadeless=1, color=0xFFFFFF)
g.wire("mirror.texture", "portrait.texture")
frame_of("portrait", 2.35, 2.35, 0xB48A3C, 0.55, 0.0)
g.merge("portrait_hung", ["portrait_frame"], location=V(0, 2, -26.8))
g.block("portrait_card", (1.75, 1.45, -26.93), (0.62, 0.3, 0.012), CARD, roughness=0.8)
g.words("portrait_title", "The Visitor", (1.75, 1.5, -26.915), 0.07, 0x1C1A18)
g.words("portrait_matter", "you, looking", (1.75, 1.4, -26.915), 0.036, 0x5A544C)
g.add("last_lamp", "light/spot", location=V(0, 4.3, -22.6), target=V(0, 1.9, -26.9), color=0xFFEAD0, intensity=70, angle=60, penumbra=0.8, castShadow=0)
g.add("last_glow", "light/point", location=V(0, 3.6, -21.5), color=0xFFE2C0, intensity=9, distance=12, decay=1.6, castShadow=0)
# Nobody sees their own body, which walks just behind their eyes: the seventh work does.
g.formula("behind", "(x + 0.42 sin(a), y - 0.875, z + 0.42 cos(a))", x="feet.x", y="feet.y", z="feet.z", a="look.yaw")
g.formula("facing", "(0, a + pi, 0)", a="look.yaw")
g.add("stands", "transform")
g.wire("behind.vector", "stands.location")
g.wire("facing.vector", "stands.rotation")
g.add("simon", "object/gltf", filePath="demos/simon.glb", scale=V(1.74, 1.74, 1.74))
g.add("human", "rig/human", autoFit=True, showControls=False)
g.add("walk", "rig/biped-motion", clock="scene", showGuides=False, preset="custom", stride=0.9, bob=1.9)
g.add("skin", "rig/skin", weightsFrom="file", showRig=False, bindTo="rest")
for a, b in [("simon.geometry", "human.fitTo"), ("simon.geometry", "skin.geometry"), ("human.geometry", "walk.skeleton"), ("stands.matrix", "walk.matrix"), ("body.velocity", "walk.velocity"), ("body.grounded", "walk.grounded"), ("walk.geometry", "skin.rig")]:
    g.wire(a, b)

g.section("The visitor: two eyes, and a step that sways them a little")
g.add("start", "object/empty", location=V(0, 0, 11.4), rotation=V(0, 0, 0))
g.add("keys", "io/move-input", layout="zqsd+wasd+arrows", smoothing=0.1)
g.add("look", "game/player-look", startPitch=0, minPitch=-70, maxPitch=70)
g.formula("pace", "1.9 + 1.5x", x="keys.sprint")
g.add("body", "physics/capsule-controller", height=1.75, radius=0.3, acceleration=9, friction=9, jumpSpeed=0, gravity=16, flatFloor=True, turnSpeed=360)
g.merge("solids", solid + ["pot_stops"])
g.add("pots_at", "list/group")
for i in range(3):
    g.add(f"pot_at{i + 1}", "object/empty", location=V(*[(-5.7, 0, 4.3), (5.7, 0, -15.2), (5.7, 0, 11.7)][i]))
    g.wire(f"pot_at{i + 1}.location", f"pots_at.in{i}")
g.add("pot_stops", "structure/instance-on-points")
g.wire("pot_stop.geometry", "pot_stops.geometry")
g.wire("pots_at.list", "pot_stops.points")
for a, b in [("start.matrix", "look.start"), ("keys.move", "look.move"), ("look.move", "body.move"), ("start.matrix", "body.start"), ("pace.value", "body.walkSpeed"), ("solids.geometry", "body.collider")]:
    g.wire(a, b)
g.add("feet", "vector/decompose")
g.wire("body.position", "feet.vector")
g.add("walked", "math/integrate")
g.wire("body.speed", "walked.rate")
g.formula("eyes_at", "(x, y + 0.022 min(1, b) sin(8.4a), z)", x="feet.x", y="feet.y", z="feet.z", a="walked.value", b="body.speed")
g.add("eyes", "game/follow-camera", firstPerson=True, shoulder=0, height=0.74, fov=62, lag=0.02)
for a, b in [("eyes_at.vector", "target"), ("look.yaw", "yaw"), ("look.pitch", "pitch")]:
    g.wire(a, f"eyes.{b}")
g.add("view", "calibration/camera", location=V(0, 0, 0), near=0.04, far=200)
g.wire("eyes.matrix", "view.matrix")
g.wire("eyes.fov", "view.fov")
g.formula("foot_down", "max(0, -sin(8.4a)) min(1, b)", a="walked.value", b="body.speed")
g.add("footstep", "sound/effect", kind="step", volume=0.35)
g.wire("foot_down.value", "footstep.trigger")
g.words("welcome", "The Night Gallery", (0, 3.98, 2.8), 0.3, 0xF6EBD2)
g.words("welcome_how", "Take your time: they live while you look", (0, 3.73, 2.8), 0.095, 0xF6EBD2)

g.section("Night outside, warm inside")
g.add("around", "lighting/environment", filePath="hdri/studio.hdr", intensity=0.42, background=0, color=0x05070C, ambientIntensity=0, sunIntensity=0)
g.add("soft", "light/ambient", color=0xFFEBD8, intensity=0.7)
for i, (z0, z1, _) in enumerate(ROOMS[:3]):
    g.add(f"room_light{i + 1}", "light/point", location=V(0, 4.1, (z0 + z1) / 2), color=0xD6E0FF, intensity=17, distance=14, decay=1.5, castShadow=0)
g.add("night_air", "sound/ambience", kind="wind", level=0.05)
g.add("output", "render", timelineEnabled=False, fps=60, msaa=4)
g.wire("around.environment", "output.environment")
g.save("demo_game_night_gallery.tsuji")
