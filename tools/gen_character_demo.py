#!/usr/bin/env python3
"""Writes public/demos/demo_rig_character_timeline.tsuji: a character whose waiting, walking and waving are three
sequences of one Timeline, keyed on a Human Skeleton, with a fade from one to the next.

The keys are worked out here, in the skeleton's own space (metres, facing +Z), on its ten controls: pelvis, head, hands,
feet, elbow poles, knee poles; left (+X) before right.
"""
import json
import math
import pathlib

FPS = 60
REST = [(0, 1.003, 0), (0, 1.705, 0), (0.415, 0.934, 0.058), (-0.415, 0.934, 0.058), (0.162, 0.072, 0), (-0.162, 0.072, 0),
        (0.313, 1.187, -0.54), (-0.313, 1.187, -0.54), (0.162, 0.511, 0.586), (-0.162, 0.511, 0.586)]
# The skeleton's joints, in its own order: shoulders, elbows, hands and fingers.
JOINTS, ARM_JOINTS = 24, {6, 7, 8, 9, 10, 11, 18, 19}
PELVIS, HEAD, HANDS, FEET, ELBOWS, KNEES = 0, 1, (2, 3), (4, 5), (6, 7), (8, 9)

# Where each sequence starts, and where the clip ends.
WAIT, WALK, WAVE, END = 0, 150, 214, 340
SPEED = 1.25  # m/s: what the feet push back, and what the graph moves the body by
FADE = 0.3


def smooth(t):
    t = min(1, max(0, t))
    return t * t * (3 - 2 * t)


def pose():
    return [list(p) for p in REST]


def shift(p, i, x=0, y=0, z=0):
    p[i][0] += x
    p[i][1] += y
    p[i][2] += z


def waiting(t):
    """t from 0 to 1, round and round: two breaths, and the weight going from one leg to the other."""
    p = pose()
    breath, sway = math.sin(4 * math.pi * t), math.sin(2 * math.pi * t)
    shift(p, PELVIS, x=0.028 * sway, y=-0.012 - 0.004 * breath)
    shift(p, HEAD, x=0.018 * sway, y=-0.008 + 0.007 * breath, z=0.006 * breath)
    for s, h in enumerate(HANDS):
        side = 1 if s == 0 else -1
        # Hanging closer than the skeleton's own rest.
        shift(p, h, x=-0.085 * side + 0.02 * sway, y=-0.035 + 0.008 * breath, z=0.03 + 0.012 * math.sin(2 * math.pi * t + s))
    return p


def walking(t):
    """One full cycle, two steps. A foot on the ground goes straight back at the speed the body goes forward."""
    p = pose()
    cycle = (WAVE - WALK) / FPS
    stance = 0.6
    reach = SPEED * cycle * stance / 2
    for s, f in enumerate(FEET):
        side = 1 if s == 0 else -1
        u = (t + 0.5 * s) % 1
        if u < stance:
            z, y = reach * (1 - 2 * u / stance), 0
            # The heel comes up before the toes leave.
            y += 0.05 * smooth((u / stance - 0.75) / 0.25)
        else:
            w = (u - stance) / (1 - stance)
            z = reach * (2 * smooth(w) - 1)
            y = 0.05 * (1 - w) + 0.1 * math.sin(math.pi * w)
        shift(p, f, x=-0.075 * side, y=y, z=z)
        shift(p, KNEES[s], x=-0.06 * side)
        # Each arm goes with the other leg.
        swing = -math.cos(2 * math.pi * (u - 0.02))
        shift(p, HANDS[s], x=-0.09 * side, y=0.02 + 0.05 * max(0, swing), z=0.02 + 0.24 * swing)
        shift(p, ELBOWS[s], y=-0.05)
    # Lowest with both feet down, highest over the leg that carries.
    bob = -math.cos(4 * math.pi * (t - 0.05))
    carried = math.sin(2 * math.pi * (t + 0.0))
    shift(p, PELVIS, x=0.022 * carried, y=-0.035 + 0.018 * bob, z=0.01)
    shift(p, HEAD, x=0.012 * carried, y=-0.03 + 0.016 * bob, z=0.045)
    return p


def waving(t):
    """The right hand goes up, says hello three times, comes down. Starts and ends as waiting does."""
    p = waiting(0)
    up = smooth(t / 0.2) * (1 - smooth((t - 0.8) / 0.2))
    side = math.sin(2 * math.pi * 3 * (t - 0.2) / 0.6) if 0.2 < t < 0.8 else 0
    away = smooth((t - 0.2) / 0.05) * (1 - smooth((t - 0.75) / 0.05))
    hand, elbow = (-0.44, 1.76, 0.12), (-0.9, 1.05, -0.05)
    for i, goal in ((HANDS[1], hand), (ELBOWS[1], elbow)):
        p[i] = [a + (b - a) * up for a, b in zip(p[i], goal)]
    # By the front on its way, or the arm goes through the hip.
    shift(p, HANDS[1], x=0.13 * side * away - 0.12 * math.sin(math.pi * up), y=-0.02 * abs(side) * away, z=0.16 * math.sin(math.pi * up))
    shift(p, HEAD, x=-0.035 * up + 0.012 * side * away, y=-0.006 * up, z=0.01 * up)
    shift(p, PELVIS, x=0.03 * up)
    return p


def keyed(frame, p, ease="linear"):
    return {"frame": frame, "value": [{"x": round(x, 4), "y": round(y, 4), "z": round(z, 4)} for x, y, z in p], "easeIn": ease}


def sequence(start, stop, make, step, loops):
    """Keys every `step` frames. The last is the frame before the next sequence: there the next one's pose begins."""
    length = stop - start
    frames = [*range(0, length - 1, step), length - 1]
    # A loop's last frame is one short of its first; what is played once ends where it ends.
    return [keyed(start + f, make(f / length if loops else f / (length - 1))) for f in frames]


KEYS = sequence(WAIT, WALK, waiting, 6, True) + sequence(WALK, WAVE, walking, 2, True) + sequence(WAVE, END, waving, 3, False)

# ------------------------------------------------------------------------------------------------ the body
SHIRT, TROUSERS, SKIN, SHOES, HAIR = "#d9553f", "#33425c", "#e8b48e", "#2a2422", "#3b2a22"


def limb(a, b, width, color, over=0.03):
    """A cylinder from one joint to the next: a little longer, two meet inside the bend; shorter, it ends under the joint's ball."""
    d = [q - p for p, q in zip(a, b)]
    length = math.sqrt(sum(v * v for v in d))
    d = [v / length for v in d]
    lean, tilt = -math.asin(d[0]), math.atan2(d[2], d[1])
    middle = [(p + q) / 2 for p, q in zip(a, b)]
    return f"cylinder {' '.join(f'{v:.3f}' for v in middle)}  {width} {length + over:.3f} {width}  {math.degrees(tilt):.1f} 0 {math.degrees(lean):.1f}  {color}"


def ball(at, size, color):
    return f"sphere {' '.join(f'{v:.3f}' for v in at)}  {' '.join(str(v) for v in size)}  {color}"


# Two meshes: weighed as one, the sides of the chest would go up with the arm next to them. The arms are weighed one
# bone a vertex: a forearm raised turns on itself, and shared weights would wring it.
arms = []
trunk = [
    ball((0, 1.02, 0), (0.34, 0.24, 0.25), TROUSERS), ball((0, 1.16, 0), (0.31, 0.32, 0.235), SHIRT), "cylinder 0 1.23 0  0.3 0.3 0.215  " + SHIRT, ball((0, 1.36, 0), (0.41, 0.34, 0.25), SHIRT),
    limb((0, 1.47, 0), (0, 1.6, 0), 0.1, SKIN), ball((0, 1.74, 0.01), (0.2, 0.25, 0.22), SKIN), ball((0, 1.785, -0.018), (0.222, 0.2, 0.225), HAIR),
    ball((0.04, 1.745, 0.112), (0.022, 0.03, 0.015), "#201a1a"), ball((-0.04, 1.745, 0.112), (0.022, 0.03, 0.015), "#201a1a"), ball((0, 1.715, 0.122), (0.028, 0.035, 0.035), SKIN),
]
for s in (1, -1):
    shoulder, elbow, hand = (0.198 * s, 1.471, 0), (0.313 * s, 1.187, 0), (0.415 * s, 0.934, 0.058)
    hip, knee, foot = (0.162 * s, 0.949, 0), (0.162 * s, 0.511, 0.046), (0.162 * s, 0.072, 0)
    arms += [
        ball(shoulder, (0.13, 0.13, 0.13), SHIRT), limb(shoulder, elbow, 0.105, SHIRT, -0.06), ball(elbow, (0.108, 0.108, 0.108), SHIRT), limb(elbow, hand, 0.075, SKIN, -0.045), ball(hand, (0.082, 0.082, 0.082), SKIN),
        ball((0.447 * s, 0.855, 0.076), (0.075, 0.17, 0.095), SKIN),
    ]
    trunk += [
        ball((0.13 * s, 0.94, 0), (0.18, 0.2, 0.2), TROUSERS), limb(hip, knee, 0.155, TROUSERS), ball(knee, (0.14, 0.14, 0.14), TROUSERS), limb(knee, foot, 0.115, TROUSERS),
        ball((0.162 * s, 0.06, 0.055), (0.115, 0.115, 0.28), SHOES),
    ]


# ------------------------------------------------------------------------------------------------ the graph
def V(x, y, z):
    return {"x": x, "y": y, "z": z}


def node(id_, type_, x, y, **params):
    return {"id": id_, "type": type_, "params": params, "position": {"x": x, "y": y}}


def wire(a, b):
    (fn, fs), (tn, ts) = a.rsplit(".", 1), b.rsplit(".", 1)
    return {"id": f"{a}->{b}", "fromNode": fn, "fromSocket": fs, "toNode": tn, "toSocket": ts}


timeline = {
    **node("heros", "structure/group", 1500, 0, name="heros", timeline=True, clipLength=END, clipAutoplay=False, clipFade=FADE),
    "subgraph": {
        "nodes": [
            node("heros_in", "structure/group-input", -300, 0, ports=[]),
            node("squelette", "rig/human", 0, 0, name="squelette", bindArmAngle=22, pointsList=KEYS[0]["value"]),
            node("tronc", "modeling/kitbash", 0, 420, name="tronc", shapes="\n".join(trunk)),
            node("bras", "modeling/kitbash", 0, 720, name="bras", shapes="\n".join(arms)),
            node("peau_tronc", "rig/skin", 320, 200, name="peau_tronc", falloff=5, showRig=False, jointStrength=[0 if j in ARM_JOINTS else 1 for j in range(JOINTS)]),
            node("peau_bras", "rig/skin", 320, 620, name="peau_bras", influences=1, smooth=0, showRig=False, jointStrength=[1 if j in ARM_JOINTS else 0 for j in range(JOINTS)]),
            node("heros_out", "structure/group-output", 640, 0, ports=[]),
        ],
        "connections": [wire("tronc.geometry", "peau_tronc.geometry"), wire("squelette.geometry", "peau_tronc.rig"), wire("bras.geometry", "peau_bras.geometry"), wire("squelette.geometry", "peau_bras.rig")],
        "keyframes": {}, "exposedParams": [],
        "markers": [
            {"frame": WAIT, "id": "repos", "label": "repos", "loop": True},
            {"frame": WALK, "id": "marche", "label": "marche", "loop": True},
            {"frame": WAVE, "id": "salut", "label": "salut"},
            # The wave over, it goes back to waiting by itself.
            {"frame": END - 1, "then": "play heros repos in 0.4"},
        ],
    },
}

nodes = [
    # Forward walks, left and right turn: the body goes where it faces.
    node("touches", "io/move-input", 0, 0, name="touches", smoothing=0.12),
    node("avance", "math/expression", 280, 0, name="avance", formula="max(0, x)"),
    node("tourne", "math/expression", 280, 260, name="tourne", formula="-2.4 * x"),
    node("vers_cap", "vector/compose", 560, 260),
    node("cap", "vector/integrate", 780, 260, name="cap", initial=V(0, 0.5, 0)),
    node("cap_y", "vector/decompose", 1000, 260),
    node("vx", "math/expression", 560, 520, name="vx", formula=f"{SPEED} * x * sin(y)"),
    node("vz", "math/expression", 560, 780, name="vz", formula=f"{SPEED} * x * cos(y)"),
    node("vers_pas", "vector/compose", 780, 620),
    # No further than the edge of the floor.
    node("place", "vector/integrate", 1000, 620, name="place", initial=V(0, 0, 0), maxLength=2.6),
    node("pose_monde", "transform", 1240, 420, name="pose_monde"),
    # What it does: a sequence starts when its Play goes from off to on.
    node("marche_t_il", "logic/compare", 780, -240, name="marche_t_il", op="greater", b=0.15),
    node("immobile", "logic/compare", 1000, -240, name="immobile", op="less", b=0.5),
    node("touche_e", "io/keyboard", 780, -480, name="touche_e", key="e"),
    node("salue", "logic/boolean", 1240, -420, name="salue", op="and"),
    timeline,
    node("sol", "object/cylinder", 1500, 420, name="sol", location=V(0, -0.05, 0), scale=V(6.4, 0.1, 6.4), color=0xB9B2A3, roughness=0.95, metalness=0),
    node("soleil", "light/directional", 1500, 640, color=0xFFF0DA, intensity=2.6, location=V(4, 7, 5), castShadow=1),
    node("ciel", "light/ambient", 1500, 860, color=0xB9CBE4, intensity=1.1),
    node("aide", "utility/frame", 0, -520, title="Jouer : Z ou ↑ pour marcher, ← → pour tourner, E pour saluer", width=640, height=160),
    node("rendu", "render", 1860, 0, frameCount=600, fps=FPS),
]
wires = [
    wire("touches.forward", "avance.x"), wire("touches.x", "tourne.x"), wire("tourne.value", "vers_cap.y"), wire("vers_cap.out", "cap.rate"),
    wire("cap.value", "cap_y.vector"), wire("avance.value", "vx.x"), wire("cap_y.y", "vx.y"), wire("avance.value", "vz.x"), wire("cap_y.y", "vz.y"),
    wire("vx.value", "vers_pas.x"), wire("vz.value", "vers_pas.z"), wire("vers_pas.out", "place.rate"),
    wire("place.value", "pose_monde.location"), wire("cap.value", "pose_monde.rotation"), wire("pose_monde.matrix", "heros.matrix"),
    wire("avance.value", "marche_t_il.a"), wire("marche_t_il.out", "immobile.a"), wire("touche_e.pressed", "salue.a"), wire("immobile.out", "salue.b"),
    wire("marche_t_il.out", "heros.clipPlay:marche"), wire("immobile.out", "heros.clipPlay:repos"), wire("salue.out", "heros.clipPlay:salut"),
]

root = pathlib.Path(__file__).parent.parent / "public/demos"
like = json.loads((root / "demo_game_timelines.tsuji").read_text())
graph = {"nodes": nodes, "connections": wires, "keyframes": {"squelette": {"pointsList": KEYS}}, "markers": [], "exposedParams": []}
empty = {"nodes": [], "connections": [], "keyframes": {}, "markers": [], "exposedParams": []}
project = {**{k: v for k, v in like.items() if k != "canvases"}, "canvases": [graph] + [empty] * (len(like["canvases"]) - 1), "activeCanvas": 0}
out = root / "demo_rig_character_timeline.tsuji"
out.write_text(json.dumps(project, ensure_ascii=False, separators=(",", ":")) + "\n")
print(f"{out.name}: {len(nodes)} nodes, {len(KEYS)} poses, {out.stat().st_size // 1024} KB")
