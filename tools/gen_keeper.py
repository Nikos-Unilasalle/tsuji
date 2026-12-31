#!/usr/bin/env python3
"""Writes demo_game_keepers_memory.tsuji, "The Keeper's Memory", told and played.

An old lighthouse keeper no longer knows why the lamp matters. Each board is a room as he remembers it, and is won when
things stand where they used to:
- the kitchen: a table and two chairs;
- the bedroom: boards that creak, which nobody may step on; a rolled-up rug pushed over them hushes them for good;
- the boat: the wet deck carries off whoever comes onto it, and what they push;
- the lantern: three mirrors to take round the lamp.

The board tells the Story what has come home ("var:chairs_home"), what creaks, what is undone; the Story answers with the
room to play, the colour that comes back, the hour, the lamp. Bedroom or boat is the player's question to ask, and the
end is not the same.
"""
import sys

from game_lib import ROOT, Sheet, V

sys.path.insert(0, str(ROOT / "tools/keeper"))
from tune import BAR, parts  # noqa: E402

g = Sheet()

LEVELS = """\
== The Kitchen
hint There were two chairs.
DOcC.V
..t.C.
.@cT..
......
...A..

== The Bedroom
hint Some boards creak. The rug hushes them.
b.@!..
.B.!K.
...!..
..R!.k
.A.!D.

== The Boat
hint The deck is wet, and nothing stays where it is put.
~,www,~
U,wwwXU
xPwwwSs
,,www,,
~,www,~

== The Lantern
hint Three mirrors, so that it is seen from everywhere.
~:Mm::~
::M::M:
::GLG::
m:::::m
~Q::::~
"""
# Every other plank square is of the second kind, so that no two alike lie side by side.
LEVELS = "\n".join(line if line[:2] in ("==", "hi") else "".join({".": ".;", ",": ",_"}[c][(x + y) % 2] if c in ".," else c for x, c in enumerate(line)) for y, line in enumerate(LEVELS.split("\n")))

g.section("What stands in the rooms. Models: see keeper/README.md")
# In the order of the board's objects. Each is a square of the board: a floor, a mark, or a thing in its middle.
OBJECTS = ["keeper", "chair", "table", "bed", "cradle", "roll", "nets", "sail", "mirror", "stove", "dresser", "chest", "barrel", "drum", "lens",
           "floor", "creak", "rug", "deck", "wet", "grid", "floor_b", "deck_b", *[f"mark_{m}" for m in ("table", "chair", "bed", "cradle", "nets", "sail", "mirror")]]
N = {name: i + 1 for i, name in enumerate(OBJECTS)}


def alive(id_, length, markers, moves):
    """A model in a Timeline of its own: the board plays the markers it knows. `moves`: param, then frame and value."""
    file = "keeper" if id_ == "keeper" else f"keeper_{id_}"
    g.add(id_, "structure/group", timeline=True, clipLength=length, clipAutoplay=False, clipFade=0.1)
    g.nodes[-1]["subgraph"] = {
        "nodes": [{"id": f"{id_}_model", "type": "object/gltf", "params": {"name": id_, "filePath": f"demos/{file}.glb", "location": V(0, 0, 0), "rotation": V(0, 0, 0), "scale": V(1, 1, 1)}, "position": {"x": 0, "y": 0}}],
        "connections": [], "exposedParams": [],
        "keyframes": {f"{id_}_model": {param: [{"frame": f, "value": v, "easeIn": "smooth"} for f, v in points] for param, points in moves.items()}},
        "markers": [{"frame": f, "label": label, **({"loop": True} if loop else {"ownEnd": True})} for f, label, loop in markers],
    }


# He breathes and looks about; he rolls from one foot to the other, leans on what he pushes, shakes his head.
alive("keeper", 260, [(0, "idle", True), (120, "walk", False), (144, "push", False), (168, "refused", False), (200, "blocked", False), (224, "slide", True)], {
    "scale.y": [(0, 1), (60, 1.018), (119, 1), (259, 1)],
    "rotation.y": [(0, 0), (30, 0.22), (75, -0.22), (119, 0), (168, 0), (176, 0.4), (188, -0.4), (199, 0), (259, 0)],
    "rotation.z": [(0, 0), (120, 0), (126, 0.11), (138, -0.11), (143, 0), (224, 0.09), (241, -0.09), (259, 0.09)],
    "rotation.x": [(0, 0), (143, 0), (144, 0), (152, 0.24), (167, 0), (200, 0), (206, 0.14), (223, 0), (224, -0.1), (259, -0.1)],
})
# It rocks a little for ever, and more once it has been touched.
alive("cradle", 210, [(0, "idle", True), (120, "push", False)], {"rotation.z": [(0, -0.025), (60, 0.025), (119, -0.025), (120, 0), (132, 0.13), (150, -0.1), (170, 0.07), (190, -0.04), (209, 0)]})
for name in OBJECTS:
    if name not in ("keeper", "cradle"):
        g.add(name, "object/gltf", filePath=f"demos/keeper_{name}.glb")

TILES = f"""\
. | floor | floor | 0 | #d8c8a8 | {N['floor']}
, | deck | floor | 0 | #d0a878 | {N['deck']}
: | grid | floor | 0 | #56645f | {N['grid']}
! | creak | floor | 0 | #a8643f | {N['creak']}
r | rug | floor | 0 | #86b08c | {N['rug']}
w | wet | floor | 0 | #8fc3d6 | {N['wet']} | | slide
; | floor | floor | 0 | #d8c8a8 | {N['floor_b']}
_ | deck | floor | 0 | #d0a878 | {N['deck_b']}
~ | gap | gap
O | stove | wall | 1 | #3a3a40 | {N['stove']}
D | dresser | wall | 1 | #7e9a80 | {N['dresser']}
A | chest | wall | 0.6 | #7e9a80 | {N['chest']}
V | barrel | wall | 0.8 | #8e6a48 | {N['barrel']}
U | barrel | wall | 0.8 | #8e6a48 | {N['barrel']} | ,
G | drum | wall | 1 | #3b4a46 | {N['drum']} | :
L | lamp | wall | 1.9 | #ffe9a0 | {N['lens']} | :
@ | keeper | player | 1.1 | #24324f | {N['keeper']}
P | keeper | player | 1.1 | #24324f | {N['keeper']} | ,
Q | keeper | player | 1.1 | #24324f | {N['keeper']} | :
T | table | block | 0.6 | #8a5a34 | {N['table']}
t | table_place | mark | 0 | #8a5a34 | {N['mark_table']}
C | chair | block | 0.9 | #c8553d | {N['chair']}
c | chair_place | mark | 0 | #c8553d | {N['mark_chair']}
B | bed | block | 0.8 | #3f7fbf | {N['bed']}
b | bed_place | mark | 0 | #3f7fbf | {N['mark_bed']}
K | cradle | block | 0.7 | #e0a92e | {N['cradle']}
k | cradle_place | mark | 0 | #e0a92e | {N['mark_cradle']}
R | roll | block | 0.35 | #4f8f5b | {N['roll']}
X | crate | block | 0.8 | #8a5a34 | {N['nets']} | ,
x | crate_place | mark | 0 | #8a5a34 | {N['mark_nets']} | ,
S | sail | block | 0.9 | #8a6bbf | {N['sail']} | ,
s | sail_place | mark | 0 | #8a6bbf | {N['mark_sail']} | ,
M | mirror | block | 1.1 | #b8c4cc | {N['mirror']} | :
m | mirror_place | mark | 0 | #b8c4cc | {N['mark_mirror']} | :"""
THINGS = ["table", "chair", "bed", "cradle", "crate", "sail", "mirror"]
# One variable per thing: how many are home. Something else going over a chair's place is not a chair come home.
HAPPENS = "\n".join(
    [f"var {t}s_home 0" for t in THINGS]
    + [line for t in THINGS for line in (
        f"when covered {t}_place if {t}_on_{t}_place > {t}s_home set {t}s_home = {t}_on_{t}_place",
        f"when uncovered {t}_place set {t}s_home = {t}_on_{t}_place")]
    + ["when covered creak if roll_on_creak > 0 becomes rug"])

g.section("The board: four rooms, and which one is played is the Story's to say")
g.add("board", "game/tile-board", levels=LEVELS, tiles=TILES, happens=HAPPENS, stepIf="!on_creak", wonIf=" & ".join(f"{t}_on_{t}_place == {t}" for t in THINGS), showNext=False, pace=0.34, hop=0.05, afterWin="stay")
for i, name in enumerate(OBJECTS):
    g.wire(f"{name}.geometry", f"board.object{i}")

g.section("What is told. The level is read from the board: the Story asks for a room, the board is in it a moment later")
g.add("story", "game/story", titleScreen=False, save=False, language="en", script="""\
in level
in step
in push
in creak
in undo
in won
in hushed
in tables
in chairs
in beds
in cradles
in crates
in sails
in mirrors
out room 1
out memory 0
out hour 16.6
out lamp 0
out look 0
out answer 0
out harp 0
out celesta 0
out melodica 0
out strings 0
out found 0
var path 0
var undos 0

== opening
when start
lock on
fade out 0
wait 0.6
fade in 3
wait 2
say Keeper: The lamp. It is nearly evening, and nobody has lit the lamp.
say Keeper: I know how. I have done it ten thousand times. What I have lost is why.
say You: Then let us begin somewhere you know well. The kitchen.
title The Kitchen | As it used to be
lock off
wait 5
think Arrows to walk, and to push. Backspace takes a step back, R begins the room again.

== first_chair
when level == 1 & chairs >= 1
add memory 0.25
think My chair. With the warmth of the stove on my back.

== the_table
when level == 1 & tables >= 1
add memory 0.25
think The table, yes. It has a burn on it, in the shape of a ship.

== second_chair
when level == 1 & chairs >= 2
add memory 0.25
think Another chair. What would I want with another chair?

== in_place [repeat] [side]
when won
lock on
set memory 1
sound chime 1 0.8
wait 5
emit remembered

== kitchen_done
when event remembered & level == 1
set found 1
tween harp 1 6
say Keeper: Two chairs. Hers had its back to the window. She said the sea had looked at her enough.
say Keeper: I did not live here alone.
goto asks

== asks
choice What do you ask him? | Tell me about her -> her | Tell me about the sea -> sea

== her
set path 1
fade out 0.7
wait 0.8
set room 2
set memory 0
tween hour 17.4 4
wait 0.4
run forgets
fade in 1
title The Bedroom | On tiptoe
say Keeper: Quietly, now. The boards in the middle creak, and she has only just gone to sleep.
lock off
think A rug, unrolled over a board, hushes it for good.

== the_rug
when level == 2 & hushed
add memory 0.25
think There. We did that every winter.

== the_bed
when level == 2 & beds >= 1
add memory 0.25
think The bed, under the slope of the roof. You could hear the rain think.

== the_cradle
when level == 2 & cradles >= 1
add memory 0.25
think That is not a chair. That is... oh.

== creaks [repeat] [side]
when creak
sound wrong 0.6 0.35

== not_that_one
when creak & level == 2
think Shh. Not that one.

== bedroom_done
when event remembered & level == 2
set celesta 1
say Keeper: A cradle. Ida. That is who was sleeping.
say Keeper: She went to sea the year she turned eighteen. Leave the lamp on, she said, and I will know which way home is.
goto lantern

== sea
set path 2
fade out 0.7
wait 0.8
set room 3
set memory 0
tween hour 17.4 4
wait 0.4
run forgets
fade in 1
title The Boat | A wet deck
say Keeper: Nothing stays where you put it, out there. Nor do you.
lock off
think On wet planks one slides until something is in the way.

== the_crate
when level == 3 & crates >= 1
add memory 0.35
think Her nets. She mended them faster than I could tear them.

== the_sail
when level == 3 & sails >= 1
add memory 0.35
think The sail. She sewed it herself, every stitch of it.

== boat_done
when event remembered & level == 3
set melodica 1
say Keeper: We had one boat. That day, only she went out in it.
say Keeper: The storm had put out the lamp. I was asleep.
goto lantern

== lantern
fade out 0.7
wait 0.8
set room 4
set memory 0
tween hour 18.1 4
wait 0.4
fade in 1
title The Lantern | Three mirrors
lock off

== first_mirror
when level == 4 & mirrors >= 1
add memory 0.25
think This one is for the rocks.

== second_mirror
when level == 4 & mirrors >= 2
add memory 0.25
think This one is for the harbour.

== third_mirror
when level == 4 & mirrors >= 3
think And this one for the open sea.

== lights_it
when event remembered & level == 4
set strings 1
say Keeper: Now. Now I know why.
tween hour 21.2 5
wait 2
sound warm 0.8 0.8
tween lamp 1 3
wait 3.5
tween look 1 5
wait 6
emit lit

== ending_her
when event lit & path == 1
tween answer 1 12
wait 2.5
sound chime 1.4 0.5
say Keeper: There. Low on the water. Do you see it?
say Keeper: Ida. She never did need me to remember. Only to leave it on.
title The Keeper's Memory | She knew which way home was
wait 7
goto after

== ending_sea
when event lit & path == 2
wait 5
say Keeper: Nobody answers. Nobody has, for thirty years.
say Keeper: It is not lit to be answered.
title The Keeper's Memory | He lights it all the same
wait 7
goto after

== after
choice The lamp burns. Will you sit with him a while longer? | Ask him something else -> again | Let him keep his watch -> good_night

== again
fade out 1.5
wait 1.6
set lamp 0
set look 0
set answer 0
tween strings 0 2
set hour 16.6
set undos 0
fade in 1.5
goto asks

== good_night
fade out 4
wait 4
title Good night

== hesitates [repeat] [side]
when undo
add undos 1

== was_it_there
when undos >= 4
think No... wait. That is not where it was.

== in_the_dark
when undos >= 12
think I could have crossed this house in the dark, once.

// What happened in the rooms after the kitchen can happen again, once the board has left them.
== forgets [side]
forget the_rug
forget the_bed
forget the_cradle
forget bedroom_done
forget the_crate
forget the_sail
forget boat_done
forget first_mirror
forget second_mirror
forget third_mirror
forget lights_it
forget ending_her
forget ending_sea

== steps [repeat] [side]
when step
sound step 1 0.5

== pushes [repeat] [side]
when push
sound stone 0.9 0.3
""")
for source, into in [("level", "level"), ("stepped", "step"), ("pushed", "push"), ("refused", "creak"), ("undone", "undo"), ("won", "won"), ("on:covered_creak", "hushed")] + [(f"var:{t}s_home", f"{t}s") for t in THINGS]:
    g.wire(f"board.{source}", f"story.in:{into}")
g.wire("story.out:room", "board.level")
g.wire("story.locked", "board.held")

g.section("The colour comes back with what he remembers")
g.add("remembering", "math/spring", smoothing=0.9, bounciness=0)
g.wire("story.out:memory", "remembering.target")
g.formula("colour", "0.16 + 0.94 min(1, x)", x="remembering.value")
g.add("bloom", "postprocess/bloom", strength=0.3, radius=0.6, threshold=0.9)
g.add("picture", "postprocess/film-grade", contrast=1.04, exposure=1.12, vignette=0.3, grain=0.015)
g.wire("bloom.effect", "picture.effect")
g.wire("colour.value", "picture.saturation")

g.section("Nothing round the rooms but the dark. The light goes down with the hour; a studio shines in what is polished")
g.add("dark", "lighting/environment", color=0x000000, background=0, hdriPreset="studio", filePath="hdri/studio.hdr", intensity=0.35, ambientIntensity=0, sunIntensity=0, sceneReflections="off")
g.formula("daylight", "max(0.25, 2.5 - 0.5 (x - 16.6))", x="story.out:hour")
g.add("sun", "light/directional", location=V(-4.5, 8.5, 5), color=0xFFD9A8, shadowSoftness=1.4)
g.wire("daylight.value", "sun.intensity")
g.formula("dusk", "max(0.4, 1.35 - 0.2 (x - 16.6))", x="story.out:hour")
g.add("fill", "light/ambient", color=0xC8CEF2)
g.wire("dusk.value", "fill.intensity")

g.section("A lullaby on a music box: an instrument more with each memory. What the room gives back, its instrument sings")
g.add("tempo", "music/clock", bpm=82)
TUNE = parts()
# Loud when the Story says so for good, or as much as is remembered while one is in its room.
LEVELS_OF = {
    "found": (0.95, "max(y, min(1, x))", dict(x="story.out:memory", y="story.out:found")),
    "harp": (0.5, "y", dict(y="story.out:harp")),
    "celesta": (0.8, "max(y, z min(1, x))", dict(x="story.out:memory", y="story.out:celesta", z="in_bedroom.value")),
    "melodica": (0.23, "max(y, z min(1, x))", dict(x="story.out:memory", y="story.out:melodica", z="in_boat.value")),
    "strings": (0.36, "max(y, z min(1, x))", dict(x="story.out:memory", y="story.out:strings", z="in_lantern.value")),
    "bass": (0.34, "y", dict(y="story.out:lamp")),
    "glint": (0.55, "y", dict(y="story.out:lamp")),
}
VOICES = {
    "known": dict(preset="SLOOP · MUSIC BOX", level=1, pan=-0.06, reverbSend=0.3, delaySend=0.06),
    "found": dict(preset="SLOOP · MUSIC BOX", pan=0.06, reverbSend=0.3, delaySend=0.06),
    "harp": dict(preset="SLOOP · HARP", pan=-0.35, reverbSend=0.25),
    "celesta": dict(preset="SLOOP · CELESTA", transpose=0, pan=0.4, reverbSend=0.4, delaySend=0.12),
    "melodica": dict(preset="Melodica", voices=2, pan=-0.25, reverbSend=0.3),
    "strings": dict(preset="Pad", voices=8, pan=0.1, reverbSend=0.5),
    "bass": dict(preset="Bass", voices=1, pan=0, reverbSend=0.05),
    "glint": dict(preset="SLOOP · GLOCKEN", transpose=0, pan=0.25, reverbSend=0.55, delaySend=0.2),
}
g.add("music", "music/out", master=1.2, delayBeats="1", delayFeedback=0.3, delayLevel=0.4, reverbSize=0.75, reverbLevel=0.5)

g.section("Each room goes round its own board, and is seen while that board is played")
for i, name in enumerate(("kitchen", "bedroom", "boat", "lantern")):
    g.formula(f"in_{name}", f"max(0, 1 - abs(x - {i + 1}))", x="board.level")
    g.add(name, "object/gltf", filePath=f"demos/keeper_{name}.glb")
    g.wire(f"in_{name}.value", f"{name}.visible")
g.formula("hearth", "3 max(0, 1 - abs(x - 1))", x="board.level")
g.add("stove_light", "light/point", location=V(-1.5, 0.45, -1.35), color=0xFF9A4A, distance=5, castShadow=0)
g.wire("hearth.value", "stove_light.intensity")

g.section("The parts of the lullaby")
for i, (name, look) in enumerate(VOICES.items()):
    g.add(f"{name}_notes", "music/pattern", steps=TUNE[name], length=str(40 * BAR))
    g.wire("tempo.clock", f"{name}_notes.clock")
    g.add(f"{name}_voice", "music/fm-voice", **look)
    g.wire(f"{name}_notes.sequence", f"{name}_voice.sequence")
    if name in LEVELS_OF:
        top, formula, letters = LEVELS_OF[name]
        g.formula(f"{name}_wanted", f"{top} {formula}", **letters)
        # Each comes and goes slowly, and by itself: what fades from one room must not sound in the next.
        g.add(f"{name}_level", "math/spring", smoothing=1.2, bounciness=0)
        g.wire(f"{name}_wanted.value", f"{name}_level.target")
        g.wire(f"{name}_level.value", f"{name}_voice.level")
    g.wire(f"{name}_voice.track", f"music.track{i}")

g.section("The lamp, over its square in the last room; and what answers it, far out")
g.formula("flame", "(0.001 + 0.6 x, 0.001 + 0.68 x, 0.001 + 0.6 x)", x="story.out:lamp")
g.add("bulb", "object/sphere", location=V(0, 1.27, 0), color=0xFFE2A0, emissive=0xFFC860, emissiveIntensity=4)
g.wire("flame.vector", "bulb.scale")
g.formula("glow", "60 x", x="story.out:lamp")
g.add("lamplight", "light/point", location=V(0, 2.3, 0), color=0xFFC878, distance=26, castShadow=0)
g.wire("glow.value", "lamplight.intensity")
g.formula("her_way", "(24 - 9 x, -10, -110 + 46 x)", x="story.out:answer")
g.formula("her_size", "(0.001 + 1.1 min(1, 12 x), 0.001 + 1.1 min(1, 12 x), 0.001 + 1.1 min(1, 12 x))", x="story.out:answer")
g.add("her_light", "object/sphere", color=0xFFF0C8, emissive=0xFFD890, emissiveIntensity=6)
g.wire("her_way.vector", "her_light.location")
g.wire("her_size.vector", "her_light.scale")

g.section("Over the room; then, when the lamp is lit, out to the sea")
g.formula("eye", "(0, 9.5 - 5.3 x, 6.2 + 3.2 x)", x="story.out:look")
g.formula("gaze", "(0, 0.8 x, 0.2 - 12 x)", x="story.out:look")
g.add("camera", "calibration/camera", useTarget=True, fov=36)
g.wire("eye.vector", "camera.location")
g.wire("gaze.vector", "camera.target")
g.add("output", "render", timelineEnabled=False, fps=60, msaa=4)
g.wire("picture.effect", "output.postprocess")
g.wire("dark.environment", "output.environment")
g.save("demo_game_keepers_memory.tsuji")
