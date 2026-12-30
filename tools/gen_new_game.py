#!/usr/bin/env python3
"""Writes src/shared/graph/newGame.json, what New Game starts from: a small Pacific island that already plays.

White sand around a lagoon, coconut palms, a bungalow on stilts and a jetty that goes out into the water, the Player
group, somebody to talk to, something to light, and a Story that hears the graph through "in" and answers through "out".
Everything on a wire, everything there to be changed. The models: tools/pacific/README.md.

x goes east, z south; the sea is at 0. Whoever plays arrives on the beach, facing the lagoon.
"""
import json
import math

from game_lib import ROOT, Sheet, V

SIZE, CELLS = 130.0, 128
DECK = 0.85  # how high one walks on the jetty
START, BEACH = (-1.5, 15.5), (3.4, 8.2)
JETTY, SEGMENT = (4.6, -21), 2.36  # from z to z, at x = 0
HOUSE = (-5.15, -11.5)
END = (0, -20.4)


def smooth(a, b, x):
    t = min(1, max(0, (x - a) / (b - a)))
    return t * t * (3 - 2 * t)


def inland(x, z):
    """Metres from the shore: more than 0 on land. A round island, and the lagoon that bites into its north side."""
    a = math.atan2(z - 18, x)
    coast = 35 + 2.2 * math.sin(a * 3 + 1) + 1.1 * math.sin(a * 7) - math.hypot(x, z - 18)
    b = math.atan2(z + 14, x)
    bay = (math.hypot(x / 1.3, z + 14) - 16.5) * 1.1 + 0.7 * math.sin(b * 5 + 1)
    # Out at sea both say how far: together, or a bar of sand would close the lagoon.
    return -math.hypot(coast, bay) if max(coast, bay) < 0 else min(coast, bay)


def height(x, z):
    d = inland(x, z)
    if d > 0:
        h = 1.05 * (1 - math.exp(-0.17 * d)) + 0.028 * d
        h += smooth(6, 16, d) * (3.6 * math.exp(-((x - 12) ** 2 + (z - 34) ** 2) / 130) + 0.22 * math.sin(x * 0.33 + 1) * math.cos(z * 0.29))
    else:
        # Up to the chest as far as the reef, then the ocean: whoever falls off the jetty walks back.
        h = -1.15 * (1 - math.exp(0.12 * d)) - 6 * smooth(40, 58, math.hypot(x, z - 14))
    # The sand comes up to just under the first plank.
    k = 1 - smooth(1.6, 5, math.hypot(x, (z - JETTY[0] - 0.6) * 0.8))
    return h * (1 - k) + (DECK - 0.06) * k


g = Sheet()
g.section("The ground: sculpt it, paint it, drag the points of the path")
for name in ("meadow", "cliff", "plaster"):
    g.picture(name, name)
g.add("path_line", "curve/from_points", pointsList=[V(0, 2, 6), V(-1, 2, 15), V(1, 2, 22), V(8, 3, 28), V(12, 5, 33)])
relief = {str(j * (CELLS + 1) + i): height(-SIZE / 2 + i * SIZE / CELLS, -SIZE / 2 + j * SIZE / CELLS) for j in range(CELLS + 1) for i in range(CELLS + 1)}
offsets = {i: round(h, 2 if h > -1.3 else 1) for i, h in relief.items()}
g.add("island", "object/terrain", width=SIZE, depth=SIZE, resolution=f"{CELLS}x{CELLS}", heightScale=12, sculptOffsets=offsets, layerCount=5, layerRule1="steep", layerFrom1=40, layerFrom3=60, layerRule4="low", layerFrom4=1.45, layerBlend4=0.35,
      layerName4="White Sand", layerColor0=0xC9D69A, layerTiling0=7, layerColor1=0xD8D2CC, layerTiling1=10, layerColor2=0xF3E7CC, layerTiling2=5, layerColor4=0xFFF6E2, layerTiling4=5, curveWidth0=2.4, curveBanks0=2.5, curveLayer0="2", roughness=0.95, metalness=0)
g.wire("path_line.curve", "island.curve0")
for source, i in [("meadow", 0), ("cliff", 1), ("plaster", 2), ("plaster", 4)]:
    g.wire(f"{source}.texture", f"island.layer{i}")

g.section("Coconut palms: a line of them to drag along the beach, the others where the grass is")
g.add("palm", "object/gltf", filePath="demos/coco_palm.glb")
g.add("palm_line", "curve/from_points", pointsList=[V(-27, 2, -5), V(-21, 2, 3), V(-12, 2, 10), V(-6.5, 2, 13)])
g.add("palm_line_2", "curve/from_points", pointsList=[V(7.5, 2, 12), V(14, 2, 8.5), V(22, 2, 2), V(27, 2, -6)])
for i, line in enumerate(("palm_line", "palm_line_2")):
    g.add(f"{line}_points", "curve/to_points", maxPoints=6)
    g.wire(f"{line}.curve", f"{line}_points.curve")
    g.add(f"{line}_ground", "transform/snap-to-surface", lean=0)
    g.wire("island.geometry", f"{line}_ground.surface")
    g.wire(f"{line}_points.points", f"{line}_ground.place")
g.add("sow_palms", "physics/sample", count=30, seed=43, spacing=5, maxSlope=26, minHeight=1.3)
g.wire("island.geometry", "sow_palms.geometry")
g.wire("island.mask0", "sow_palms.mask")
palms = []
for i, points in enumerate(("palm_line_ground", "palm_line_2_ground", "sow_palms")):
    g.add(f"palms{i + 1}", "structure/instance-on-points", scaleMin=0.75, scaleMax=1.12, rotationJitter=180, axis="Y", seed=i + 4)
    g.wire("palm.geometry", f"palms{i + 1}.geometry")
    g.wire(f"{points}.points", f"palms{i + 1}.points")
    palms.append(f"palms{i + 1}")
g.add("grass", "game/ground-cover", perSide=400, area=46, height=0.26, width=0.026, flowers=0, baseColor=0x35501C, tipColor=0x6F8F35, dryColor=0xA59C5E)
for a, b in [("island.geometry", "landscape"), ("sky.atmosphere", "atmosphere"), ("player.position", "center"), ("island.mask0", "grassMap")]:
    g.wire(a, f"grass.{b}")

g.section("The bungalow and its jetty: longer if its line is")
g.add("bungalow", "object/gltf", filePath="demos/bungalow.glb", location=V(HOUSE[0], DECK - 0.02, HOUSE[1]))
g.add("plank", "object/gltf", filePath="demos/jetty.glb")
pieces = round((JETTY[0] - JETTY[1]) / SEGMENT)
g.add("jetty_line", "curve/from_points", type="linear", pointsList=[V(0, DECK, JETTY[0] - SEGMENT / 2), V(0, DECK, JETTY[0] - SEGMENT * (pieces - 0.5))])
g.add("jetty_points", "curve/to_points", maxPoints=pieces)
g.wire("jetty_line.curve", "jetty_points.curve")
g.add("jetty", "structure/instance-on-points")
g.wire("plank.geometry", "jetty.geometry")
g.wire("jetty_points.points", "jetty.points")

g.section("Who plays: open the group to see how it walks")
g.add("start", "object/empty", location=V(START[0], 0, START[1]), rotation=V(0, 0, 0))
g.add("daniel", "object/gltf", filePath="demos/holidaymaker.glb")
g.merge("solid_things", [*palms, "bungalow", "jetty"])
g.player()
inside = {n["id"]: n["params"] for n in g.nodes[-1]["subgraph"]["nodes"]}
inside["player_body"]["minGround"] = -1.25  # the whole lagoon can be waded, the ocean cannot
inside["player_walk"].update(armSpread=22, armSwing=0.85, runArmSpread=34, runArmSwing=0.7, runForearmOut=35)  # a broad body: the arms stay clear of it
for a, b in [("start.matrix", "start"), ("daniel.geometry", "character"), ("island.geometry", "ground"), ("solid_things.geometry", "solids"), ("story.locked", "held")]:
    g.wire(a, f"player.{b}")
g.add("key_e", "io/keyboard", key="e")

g.section("Somebody to talk to: near it, and E pressed. It cannot help dancing to the beat of the music")
g.formula("rock", "(0, 0, 0.11 sin(pi b))", b="music.beat")
g.formula("hop", "(0, 0.05 abs(sin(pi b)), 0)", b="music.beat")
g.add("dance", "transform")
g.wire("rock.vector", "dance.rotation")
g.wire("hop.vector", "dance.location")
g.add("penguin_model", "object/gltf", filePath="demos/penguin.glb")
g.wire("dance.matrix", "penguin_model.matrix")
g.merge("penguin_body", ["penguin_model"])
g.add("penguin", "game/avatar", location=V(BEACH[0], 0, BEACH[1]), turn=-35, looksAtPlayer=True, backpack=False, size=1.25)
for a, b in [("penguin_body.geometry", "penguin.character"), ("island.geometry", "penguin.landscape"), ("player.position", "penguin.player")]:
    g.wire(a, b)
g.add("near_penguin", "logic/trigger-zone", shape="sphere", radius=3)
g.add("beach", "transform/snap-to-surface", at=V(BEACH[0], 0, BEACH[1]), lift=1, lean=0)
g.wire("island.geometry", "beach.surface")
g.wire("beach.position", "near_penguin.zone")
g.wire("player.position", "near_penguin.target")
g.add("talk", "logic/boolean", op="and")
g.wire("near_penguin.inside", "talk.a")
g.wire("key_e.pressed", "talk.b")

g.section("Something to light: one output of the story does it")
IRON = dict(roughness=0.55, metalness=0.5)
lamp = [g.block("lamp_post", (0, 1.05, 0), (0.09, 2.1, 0.09), 0x2C2B2D, "object/cylinder", **IRON), g.block("lamp_foot", (0, 0.05, 0), (0.42, 0.1, 0.42), 0x8E8B86, "object/cylinder"),
        g.block("lamp_tray", (0, 2.12, 0), (0.3, 0.05, 0.3), 0x2C2B2D, "object/cylinder", **IRON), g.block("lamp_cap", (0, 2.58, 0), (0.38, 0.18, 0.38), 0x2C2B2D, "object/cone", **IRON), g.block("lamp_knob", (0, 2.69, 0), (0.06, 0.06, 0.06), 0x2C2B2D, "object/sphere", **IRON)]
for k in range(6):
    lamp.append(g.block(f"lamp_bar{k + 1}", (0.13 * math.cos(k * math.pi / 3), 2.31, 0.13 * math.sin(k * math.pi / 3)), (0.018, 0.36, 0.018), 0x2C2B2D, "object/cylinder", **IRON))
g.formula("flame", "0.1 + 2.5x (1 + 0.12 sin(11t) sin(7.3t))", x="story.out:lit")
g.add("flame_look", "material/standard", color=0xFFD9A0, emissive=0xFFA74A, roughness=0.3, metalness=0)
g.wire("flame.value", "flame_look.emissiveIntensity")
lamp.append(g.block("lamp_flame", (0, 2.3, 0), (0.17, 0.3, 0.17), 0xFFD9A0, "object/cylinder"))
g.wire("flame_look.material", "lamp_flame.material")
g.add("jetty_end", "transform/snap-to-surface", at=V(END[0], 0, END[1]), lean=0)
g.wire("jetty.geometry", "jetty_end.surface")
g.merge("lantern", lamp)
g.wire("jetty_end.matrix", "lantern.matrix")
g.formula("lantern_level", "35x", x="story.out:lit")
g.formula("above", "(x, y + 2.3, z)")
g.add("lamp_at", "vector/decompose")
g.wire("jetty_end.position", "lamp_at.vector")
for axis in "xyz":
    g.wire(f"lamp_at.{axis}", f"above.{axis}")
g.add("lantern_light", "light/point", color=0xFFB066, distance=45, decay=1.4, castShadow=0)
g.wire("above.vector", "lantern_light.location")
g.wire("lantern_level.value", "lantern_light.intensity")
g.add("near_lantern", "logic/trigger-zone", shape="sphere", radius=3)
g.wire("jetty_end.position", "near_lantern.zone")
g.wire("player.position", "near_lantern.target")
g.add("light_it", "logic/boolean", op="and")
g.wire("near_lantern.inside", "light_it.a")
g.wire("key_e.pressed", "light_it.b")

g.section("The words over them")
for name, near, text, place in (("say_talk", "near_penguin", "E  Talk", (BEACH[0], 2.6, BEACH[1])), ("say_light", "near_lantern", "E  Light it", (END[0], 4, END[1]))):
    g.formula(f"{name}_now", "a (1 - b) (1 - c)", a=f"{near}.inside", b="story.locked", c="story.out:lit" if name == "say_light" else 0)
    g.words(name, text, place, 0.26, 0xFFF3D6, faceCamera=True)
    g.wire(f"{name}_now.value", f"{name}.visible")
g.merge("words", ["say_talk", "say_light"], castShadow=False)

g.section("The story: two things in, one out")
g.add("story", "game/story", titleScreen=False, save=False, script=f"""\\
in talk
in light_it
out lit 0
var met 0

place beach {BEACH[0]} {BEACH[1]} 1.4
place jetty_end {END[0]} {END[1]} 4.2

== hello
when start
wait 1
think I only closed my eyes for five minutes. And who is playing that music?
objective Talk to the penguin @beach

== met
when talk
set met 1
say Penguin: You are very red. Is that how your people say hello?
say Daniel: It is how we say holiday. Are you not a little far from home?
say Penguin: I came on an ice cube. It was bigger when I left.
say Penguin: Light the lantern at the end of the jetty, will you? It brings the evening, and the evening is cool.
objective Light the lantern @jetty_end

== too_soon
when light_it & met == 0
think Somebody must know what this is for.

== arrived
when light_it & met == 1
sound warm
tween lit 1 5
wait 5
objective
title Your first game | Now make it yours.
""")
for a, b in [("talk.out", "in:talk"), ("light_it.out", "in:light_it"), ("player.position", "player")]:
    g.wire(a, f"story.{b}")

g.section("Sea, sky and light: the evening comes with the lantern")
g.add("sea", "game/water", level=0, extent=900, swash=0.16, waves=0.35, clarity=0.3, foamWidth=0.6, shallow=0x17BDB8, deep=0x04497F)
for a, b in [("island.geometry", "landscape"), ("sky.atmosphere", "atmosphere"), ("player.position", "viewer")]:
    g.wire(a, f"sea.{b}")
g.formula("hour", "10.5 + 8.3x", x="story.out:lit")
g.add("sky", "game/sky", clouds=0.35, bloom=0.06, vignette=0.18, grain=0, noonElevation=62, azimuth=70, clearDensity=0.0007, saturation=1.14)
g.wire("hour.value", "sky.hour")
g.wire("player.position", "sky.focus")
g.add("surf", "sound/ambience", kind="sea", level=0.35)

g.section("A tune of the islands: sixty-four bars in eight parts, each instrument a pattern and a voice")
BAR = 16


def line(bars):
    """Bars of 16 steps, each written "step:note step:note ...", as the text of a Pattern."""
    steps = []
    for bar in bars:
        cells = ["."] * BAR
        for word in bar.split():
            at, note = word.split(":", 1)
            cells[int(at)] = note
        steps += cells
    return " ".join(steps)


def third_below(bar):
    """The same line a third lower in C major, softer: who sings along."""
    scale = "C D E F G A B".split()
    out = []
    for word in bar.split():
        at, note = word.split(":", 1)
        i = scale.index(note[0]) - 2
        loud, tail = note.split("@")[1].split("~")
        out.append(f"{at}:{scale[i % 7]}{int(note[1]) + (i < 0) * -1}@{float(loud) * 0.75:.2f}~{tail.split('!')[0]}")
    return " ".join(out)


g.add("tempo", "music/clock", bpm=96, swing=0.12)
UKE = {"C": "G4+C4+E4+C5", "F": "A4+C4+F4+C5", "G": "G4+D4+F4+B4", "Am": "A4+C4+E4+A5", "Em": "G4+B3+E4+B4", "Dm": "A4+D4+F4+D5"}
ROOTS = {"C": ("C2", "G2", "E2"), "F": ("F2", "C2", "A2"), "G": ("G2", "D2", "B2"), "Am": ("A1", "E2", "C2"), "Em": ("E2", "B1", "G2"), "Dm": ("D2", "A1", "F2")}
VERSE, SLIDING, BRIDGE, RETURN, SOLO, LAST = ("C C F C G G C G", "F F C C G G C C", "Am Em F C Am Em F G", "C Am F G Em Am F G", "C C F C G F C G", "F G Em Am F G C C")
# The song: how each part of it is strummed, walked and beaten.
FORM = [("C F C G", "picked", "none", "shaker"), (VERSE, "island", "round", "light"), (VERSE, "island", "round", "full"), (SLIDING, "off", "round", "light"),
        (BRIDGE, "picked", "long", "shaker"), (RETURN, "island", "walk", "full"), (SOLO, "off", "walk", "full"), (LAST, "island", "round", "full"), ("C F G C", "off", "long", "break")]


def strum(chord, way):
    if way == "picked":
        a, b, c, d = (UKE[chord].split("+")[i] for i in (1, 2, 0, 3))
        return f"0:{a}@0.6~4 2:{c}@0.4~3 4:{b}@0.5~3 6:{d}@0.45~3 8:{a}@0.5~3 10:{c}@0.4~3 12:{b}@0.5~3 14:{d}@0.4~2"
    hits = {"island": ((0, 0.75, 2), (4, 0.6, 2), (6, 0.4, 1), (10, 0.45, 1), (12, 0.65, 2), (14, 0.4, 1)), "off": ((2, 0.65, 1), (6, 0.7, 1), (10, 0.65, 1), (14, 0.7, 1), (15, 0.3, 1))}[way]
    return " ".join(f"{at}:{UKE[chord]}@{loud}~{long}" for at, loud, long in hits)


def walk(chord, way, following):
    root, fifth, third = ROOTS[chord]
    return {"none": "", "long": f"0:{root}@0.85~10 12:{fifth}@0.6~3", "round": f"0:{root}@0.9~4 6:{fifth}@0.7~3 10:{third}@0.6~1 12:{fifth}@0.8~3",
            "walk": f"0:{root}@0.9~3 4:{third}@0.7~3 8:{fifth}@0.8~3 11:{third}@0.5~1 12:{root}@0.7~2 14:{ROOTS[following][1]}@0.6~2"}[way]


SHAKER = " ".join(f"{at}:hat@{loud}" for at, loud in zip(range(16), (0.34, 0.1, 0.2, 0.1) * 4))
BONGOS = {
    "light": ("0:tomhigh@0.45 6:tomlow@0.45 10:tomhigh@0.25 12:tomlow@0.45", "0:tomhigh@0.45 3:tomhigh@0.25 6:tomlow@0.45 12:tomlow@0.45 14:tomhigh@0.3"),
    "full": ("0:tomhigh@0.5 3:tomhigh@0.3 6:tomlow@0.5 8:tomhigh@0.45 10:tomhigh@0.25 12:tomlow@0.5 14:tomlow@0.35", "0:tomhigh@0.5 2:tomhigh@0.25 3:tomhigh@0.35 6:tomlow@0.5 9:tomhigh@0.3 10:tomhigh@0.4 12:tomlow@0.5 15:tomhigh@0.3!CHN60"),
    "break": ("0:tomlow@0.55 3:tomhigh@0.45 6:tomhigh@0.5 8:tomlow@0.5 11:tomhigh@0.45 12:tomhigh@0.35 14:tomlow@0.5", "0:tomhigh@0.5 2:tomhigh@0.35 4:tomlow@0.55 7:tomhigh@0.45 8:tomhigh@0.4 10:tomlow@0.5 13:tomhigh@0.45 14:tomhigh@0.35"),
}
FILL = "0:tomhigh@0.5 3:tomhigh@0.3 6:tomlow@0.5 8:tomhigh@0.45 10:tomhigh@0.4 11:tomhigh@0.35 12:tomlow@0.5 13:tomhigh@0.35 14:tomlow@0.5 15:tomlow@0.4"
ukulele, bass, shaker, bongos = [], [], [], []
for chords, strummed, walked, beaten in FORM:
    chords = chords.split()
    for i, chord in enumerate(chords):
        ukulele.append(strum(chord, strummed))
        bass.append(walk(chord, walked, chords[(i + 1) % len(chords)]))
        shaker.append(SHAKER)
        bongos.append("" if beaten == "shaker" else FILL if i == len(chords) - 1 else BONGOS[beaten][i % 2])

HOOK = [
    "0:E5@0.8~2 3:G5@0.7~2 6:E5@0.75~2 8:C5@0.7~2 10:D5@0.7~2 12:E5@0.8~4", "2:G5@0.7~2 4:A5@0.75~2 6:G5@0.8~4 11:E5@0.6~2 14:G5@0.6~2",
    "0:A5@0.85~2 3:C6@0.75~2 6:A5@0.75~2 8:F5@0.7~2 10:G5@0.7~2 12:A5@0.8~4", "0:G5@0.7~2!RTG4 2:G5@0.6~2!RTG4 4:G5@0.5~3!RTG4 10:E5@0.65~2 12:D5@0.65~2 14:E5@0.7~2",
    "0:F5@0.8~2 3:D5@0.7~2 6:B4@0.7~2 8:D5@0.7~2 10:F5@0.75~2 12:A5@0.8~4", "0:G5@0.8~2 3:F5@0.7~2 6:D5@0.75~4 12:B4@0.65~2 14:D5@0.65~2",
    "0:C5@0.8~2 3:E5@0.7~2 6:G5@0.75~2 8:C6@0.85~6", "4:B5@0.65~2 6:A5@0.65~2 8:G5@0.65~2!RTG4 10:G5@0.55~2!RTG4 12:G5@0.45~3!RTG4",
]
AGAIN = [
    "0:E5@0.8~2 2:F5@0.6~1 3:G5@0.75~2 6:E5@0.75~2 8:C5@0.7~2 10:E5@0.7~2 12:G5@0.8~4", "0:C6@0.8~2 3:A5@0.7~2 6:G5@0.8~4 11:A5@0.6~2 14:B5@0.65~2",
    "0:C6@0.85~2 3:A5@0.75~2 6:F5@0.75~2 8:A5@0.7~2 10:C6@0.75~2 12:D6@0.8~4", "0:C6@0.75~2 2:G5@0.6~2 4:E5@0.65~4 10:G5@0.65~2 12:E5@0.65~2 14:C5@0.6~2",
    "0:D5@0.75~2 3:F5@0.7~2 6:A5@0.75~2 8:G5@0.7~2 10:F5@0.7~2 12:D5@0.75~4", "2:B4@0.65~2 4:D5@0.7~2 6:G5@0.8~4 11:F5@0.65~2 14:D5@0.6~2",
    "0:E5@0.8~2 3:C5@0.7~2 6:E5@0.75~2 8:G5@0.75~2 10:A5@0.7~2 12:G5@0.8~4", "0:C6@0.8~4 6:B5@0.65~2 8:A5@0.65~2 10:G5@0.65~2 12:F5@0.65~2 14:D5@0.65~2",
]
ANSWERS = ["", "8:C5@0.5~2 10:F5@0.55~2 12:A5@0.6~3", "", "4:E5@0.5~2 6:G5@0.55~2 8:C6@0.6~2 11:G5@0.5~2 14:E5@0.5~2", "", "8:G5@0.5~2 10:B5@0.55~2 12:D6@0.6~3", "", "4:G4@0.55~2 6:A4@0.6~2 8:B4@0.65~2 10:D5@0.7~2 12:F5@0.75~2 14:D5@0.7~2"]
BACK = [
    "2:E5@0.7~2 4:G5@0.75~2 6:C6@0.85~4 12:B5@0.7~2 14:G5@0.65~2", "0:A5@0.85~4 6:E5@0.65~2 8:C5@0.65~2 10:E5@0.7~2 12:A5@0.8~4",
    "2:A5@0.7~2 4:G5@0.7~2 6:F5@0.8~4 11:C5@0.6~2 14:F5@0.65~2", "0:G5@0.8~2 3:D5@0.65~2 6:B4@0.7~2 8:D5@0.65~2 10:G5@0.7~2 12:B5@0.8~4",
    "2:B5@0.7~2 4:G5@0.7~2 6:E5@0.8~4 12:G5@0.65~2 14:B5@0.7~2", "0:C6@0.85~4 6:A5@0.7~2 8:E5@0.65~2 10:A5@0.7~2 12:C6@0.8~4",
    "0:A5@0.75~2 2:C6@0.75~2 4:A5@0.7~2 6:F5@0.75~2 8:A5@0.7~2 10:G5@0.7~2 12:F5@0.75~4", "0:D5@0.7~2 2:F5@0.7~2 4:G5@0.75~2 6:B5@0.85~2!RTG4 8:B5@0.7~2!RTG4 10:B5@0.55~2!RTG4 14:G5@0.6~2",
]
ALONE = [
    "0:C5@0.7~2 2:E5@0.7~1 3:G5@0.75~2 5:A5@0.7~1 6:G5@0.75~2 8:E5@0.65~2 10:G5@0.7~1 11:A5@0.7~1 12:C6@0.85~4", "0:D6@0.85~2 2:C6@0.75~1 3:A5@0.7~2 5:G5@0.65~1 6:E5@0.75~4 10:D5@0.6~1 11:E5@0.65~1 12:G5@0.75~4",
    "0:A5@0.75~1 1:C6@0.8~2 3:A5@0.7~1 4:F5@0.7~2 6:A5@0.7~2 8:C6@0.8~1 9:D6@0.8~2 11:C6@0.7~1 12:A5@0.75~4", "0:G5@0.8~2 3:E5@0.65~1 4:G5@0.7~2 6:E5@0.7~2 8:D5@0.65~1 9:E5@0.65~1 10:D5@0.6~2 12:C5@0.75~4",
    "0:B4@0.65~2 2:D5@0.7~1 3:F5@0.7~2 5:G5@0.7~1 6:B5@0.8~2 8:A5@0.7~1 9:G5@0.7~2 11:F5@0.65~1 12:D5@0.75~4", "0:C5@0.7~2 2:F5@0.7~1 3:A5@0.75~2 5:C6@0.75~1 6:A5@0.8~4 10:F5@0.65~2 12:G5@0.65~2 14:A5@0.7~2",
    "0:C6@0.8~2!RTG4 2:C6@0.65~2!RTG4 4:G5@0.7~2 6:E5@0.7~2 8:G5@0.65~2 10:E5@0.65~2 12:C5@0.75~4", "0:D5@0.65~2 2:E5@0.65~2 4:F5@0.7~2 6:G5@0.7~2 8:A5@0.75~2 10:B5@0.75~2 12:D6@0.85~3",
]
GOODBYE = ["", "12:G5@0.6~2 14:B5@0.6~2", "", "10:E5@0.55~2 12:A5@0.6~2 14:C6@0.6~2", "", "8:D5@0.6~2 10:G5@0.65~2 12:B5@0.7~3", "0:C6@0.8~2!RTG4 2:C6@0.65~2!RTG4 4:C6@0.5~3!RTG4 10:G5@0.6~2 12:E5@0.6~2", "0:C5@0.75~6"]
REST = [""] * 8
pan = ["", "", "", "8:G4@0.5~2 10:B4@0.55~2 12:D5@0.6~2 14:F5@0.65~2"] + HOOK + AGAIN + ANSWERS + REST + BACK + ALONE + GOODBYE + [""] * 4
SLIDE_TUNE = ["0:A4@0.6~8 8:C5@0.65~8!GLD8", "0:A4@0.6~12!GLD8", "0:G4@0.6~8 8:E5@0.65~8!GLD8", "0:C5@0.6~12!GLD8", "0:B4@0.6~8 8:D5@0.65~8!GLD8", "0:F5@0.65~12!GLD6", "0:E5@0.6~8!GLD6 8:G5@0.65~8!GLD8", "0:C5@0.55~8!GLD8"]
SLIDE_HIGH = ["0:A4@0.6~8 8:C5@0.65~8!GLD8", "0:B4@0.6~8!GLD5 8:D5@0.65~8!GLD8", "0:E5@0.65~12!GLD6", "0:C5@0.6~8!GLD8 8:E5@0.65~8!GLD8", "0:F5@0.65~8!GLD6 8:A5@0.7~8!GLD8", "0:G5@0.65~8!GLD6 8:F5@0.6~8!GLD6", "0:E5@0.6~16!GLD6", ""]
slide = [""] * 4 + REST + REST + SLIDE_TUNE + REST + REST + REST + SLIDE_HIGH + [""] * 4
DREAM = [
    "0:A4@0.6~3 3:C5@0.6~3 6:E5@0.7~2 8:D5@0.6~3 11:C5@0.55~3 14:A4@0.55~2", "0:B4@0.6~3 3:E5@0.65~3 6:G5@0.7~2 8:E5@0.6~4 12:B4@0.55~4",
    "0:A4@0.6~3 3:C5@0.6~3 6:F5@0.7~2 8:E5@0.6~3 11:C5@0.55~3 14:A4@0.55~2", "0:G4@0.6~3 3:C5@0.6~3 6:E5@0.7~4 10:D5@0.6~2 12:C5@0.6~4",
    "0:A4@0.6~3 3:C5@0.65~3 6:E5@0.7~2 8:A5@0.75~3 11:G5@0.65~3 14:E5@0.6~2", "0:G5@0.7~4 4:E5@0.6~2 6:B4@0.6~4 10:D5@0.6~2 12:E5@0.65~4",
    "0:F5@0.7~3 3:E5@0.6~3 6:C5@0.6~2 8:A4@0.6~3 11:C5@0.6~3 14:F5@0.65~2", "0:G5@0.75~4 4:D5@0.6~2 6:B4@0.6~2 8:D5@0.65~2 10:G5@0.7~2 12:B5@0.75~4",
]
RIPPLE = ["2:G4@0.45~2 5:C5@0.45~2 8:E5@0.5~2 11:C5@0.4~2 14:G4@0.4~2", "2:A4@0.45~2 5:C5@0.45~2 8:F5@0.5~2 11:C5@0.4~2 14:A4@0.4~2", "2:G4@0.45~2 5:C5@0.45~2 8:E5@0.5~2 11:G5@0.45~2 14:E5@0.4~2", "2:G4@0.45~2 5:B4@0.45~2 8:D5@0.5~2"]
marimba = RIPPLE + REST + [third_below(b) for b in AGAIN] + REST + DREAM + [third_below(b) if i % 2 else "" for i, b in enumerate(BACK)] + REST + REST + RIPPLE[:2] + [RIPPLE[3], "0:C5@0.6~2 3:E5@0.6~2 6:G5@0.65~2 8:C6@0.7~6"]
assert {len(part) for part in (ukulele, bass, shaker, bongos, pan, slide, marimba)} == {64}, [len(part) for part in (ukulele, bass, shaker, bongos, pan, slide, marimba)]
# Far bells of eleven bars, on notes that go with every chord: they never fall twice on the same place of the song.
bells = ["", "3:G5@0.5~4!CHN70 9:C6@0.4~4", "", "", "6:E6@0.4~4!CHN60 13:D6@0.35~3", "", "11:G5@0.45~4", "", "", "4:A5@0.4~4!CHN60 7:C6@0.45~4", ""]


def op(n, ratio, level, attack, decay, sustain, release, velocity=0.6):
    return {f"op{n}_{k}": v for k, v in dict(ratio=ratio, level=level, attack=attack, decay=decay, sustain=sustain, release=release, velocitySens=velocity, detune=0).items()}


# A steel pan is a few sines, the octave nearly as loud as the note; a slide guitar one soft string that never stops.
STEEL_PAN = dict(preset="Bell", algorithm="8", feedback=0, **op(1, 1, 1, 0.002, 0.9, 0, 0.4), **op(2, 2, 0.6, 0.002, 0.45, 0, 0.3), **op(3, 3, 0.18, 0.001, 0.16, 0, 0.1), **op(4, 4.02, 0.16, 0.001, 0.09, 0, 0.08))
SLIDE = dict(preset="Pad", algorithm="5", feedback=0.05, **op(1, 1, 0.6, 0.05, 2.5, 0.55, 0.5), **op(2, 1, 0.12, 0.02, 0.9, 0.2, 0.4), **op(3, 2, 0.12, 0.06, 2, 0.3, 0.4), **op(4, 1, 0.08, 0.02, 0.8, 0.1, 0.3))
MARIMBA = dict(preset="Pluck", algorithm="8", feedback=0, **op(1, 1, 0.9, 0.002, 0.5, 0, 0.25), **op(2, 4, 0.22, 0.001, 0.09, 0, 0.08), **op(3, 2, 0.08, 0.001, 0.2, 0, 0.1), **op(4, 9.2, 0.06, 0.001, 0.03, 0, 0.03))
g.formula("until_dusk", "1 - x", x="story.out:lit")
PARTS = [
    ("pan", pan, "music/fm-voice", dict(**STEEL_PAN, voices=6, level=1.4, pan=0.15, reverbSend=0.3, delaySend=0.14)),
    ("ukulele", ukulele, "music/fm-voice", dict(preset="Pluck", voices=12, level=0.21, pan=-0.3, reverbSend=0.15)),
    ("slide_guitar", slide, "music/fm-voice", dict(**SLIDE, voices=1, level=0.6, pan=-0.1, reverbSend=0.45, delaySend=0.2)),
    ("marimba", marimba, "music/fm-voice", dict(**MARIMBA, voices=6, level=1.1, pan=-0.2, reverbSend=0.25)),
    ("bells", bells, "music/fm-voice", dict(preset="Bell", voices=4, level=0.4, pan=0.5, reverbSend=0.6, delaySend=0.4)),
    ("bass", bass, "music/fm-voice", dict(preset="Bass", voices=1, level=0.38, pan=0)),
    ("shaker", shaker[:1], "music/drum-kit", dict(level=1.4, pan=0.4, tune=5, decay=0.5)),
    ("bongos", bongos, "music/drum-kit", dict(level=0.4, pan=-0.35, tune=13, decay=0.55, reverbSend=0.15)),
]
for name, bars, voice, look in PARTS:
    g.add(f"{name}_notes", "music/pattern", steps=line(bars), length=str(len(bars) * BAR))
    g.wire("tempo.clock", f"{name}_notes.clock")
    g.add(name, voice, **look)
    g.wire(f"{name}_notes.sequence", f"{name}.sequence")
# The drums leave with the sun.
for name, level in (("shaker", 1.4), ("bongos", 0.4)):
    g.formula(f"{name}_level", f"{level} a", a="until_dusk.value")
    g.wire(f"{name}_level.value", f"{name}.level")
g.add("music", "music/out", master=0.75, delayBeats="0.75", delayFeedback=0.35, delayLevel=0.5, reverbSize=0.65, reverbLevel=0.4)
for i, (name, *_) in enumerate(PARTS):
    g.wire(f"{name}.track", f"music.track{i}")

g.add("render", "render", timelineEnabled=False, fps=60, msaa=2)

# Kept by the app itself, not among the demos.
out = ROOT / "src/shared/graph/newGame.json"
graph = g.graph()
out.write_text(json.dumps(graph, ensure_ascii=False, separators=(",", ":")) + "\n")
print(f"{out.name}: {len(graph['nodes'])} nodes, {len(graph['connections'])} wires, {out.stat().st_size // 1024} KB")
