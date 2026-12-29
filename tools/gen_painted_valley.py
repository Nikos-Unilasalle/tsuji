#!/usr/bin/env python3
"""Writes public/demos/demo_game_painted_valley.tsuji, "The Painted Valley": one Terrain, two curves, six layers, and what
grows by their masks.

Rock and snow lay themselves by slope and height; the wood is painted; a path and a stream each follow a curve, which
shapes the ground and lays its own layer. Paint, sculpt or move a point of a curve: everything follows. Then walk it.
"""
import base64
import math
import pathlib
import sys
import zlib

from game_lib import BIRCH, BUSH, LIME, OAK, Sheet, V

sys.path.insert(0, str(pathlib.Path(__file__).parent / "island"))
import shapes

SIZE, CELLS, RES, LAYERS = 120.0, 128, 256, 6


def smooth(a, b, x):
    t = min(1, max(0, (x - a) / (b - a)))
    return t * t * (3 - 2 * t)


def path_x(z):
    """Where the path runs, from one end of the valley to the other."""
    return 9 * math.sin(z * 0.055) + 3 * math.sin(z * 0.13 + 1)


def stream_x(z):
    """The stream goes from one side of the path to the other, and is forded twice."""
    return path_x(z) + 13 * math.cos(z * 0.052 + 0.35)


def rolling(x, z):
    return (math.sin(x * 0.09 + 1.3) * math.cos(z * 0.07) * 0.5 + math.sin(x * 0.21 + z * 0.16) * 0.25 + math.sin(x * 0.4 - z * 0.33 + 2) * 0.12
            + math.sin(x * 0.75 + z * 0.62) * 0.06)


def height(x, z):
    away = abs(x - path_x(z))
    side = smooth(13, 46, away)
    ridge = 25 * side ** 1.4 * (0.8 + 0.35 * math.sin(z * 0.06 + (1 if x > 0 else 3)))
    # High enough for the bed of the stream: the Player group stops where the ground is under the sea.
    return 3 + ridge + rolling(x, z) * (0.45 + 6.5 * side) + 0.25 * smooth(1, 6, away) - z * 0.012


def wood(x, z):
    """Groves on the lower slopes."""
    away = abs(x - path_x(z))
    grove = math.sin(x * 0.11 + 2) * math.sin(z * 0.09 + 0.6) + 0.35 * math.sin(x * 0.3 + z * 0.2)
    return smooth(0.05, 0.4, grove) * smooth(5, 8, away) * (1 - smooth(24, 31, away)) * smooth(4.5, 6.5, abs(x - stream_x(z)))


offsets = {}
for j in range(CELLS + 1):
    for i in range(CELLS + 1):
        offsets[str(j * (CELLS + 1) + i)] = round(height(-SIZE / 2 + i * SIZE / CELLS, -SIZE / 2 + j * SIZE / CELLS), 2)

# The painting, in the node's own format (terrainLayers.ts, encodePaint): rows from -Z, each byte the step from the last.
painted = bytearray()
for layer in range(LAYERS):
    before = 0
    for j in range(RES):
        z = -SIZE / 2 + (j + 0.5) * SIZE / RES
        for i in range(RES):
            value = round(255 * wood(-SIZE / 2 + (i + 0.5) * SIZE / RES, z)) if layer == 4 else 0
            painted.append((value - before) & 255)
            before = value
paint = f"layers1:{RES}:{LAYERS}:{base64.b64encode(zlib.compress(bytes(painted), 6)).decode()}"

g = Sheet()
g.section("Two curves: drag their points, the ground follows")
g.add("path_line", "curve/from_points", pointsList=[V(round(path_x(z), 2), 4.5, z) for z in range(60, -61, -12)])
g.add("stream_line", "curve/from_points", pointsList=[V(round(stream_x(z), 2), 4.5, z) for z in range(-60, 61, 10)])

g.section("One Terrain: six layers, their matter photographed")
for name in ("meadow", "cliff", "plaster"):
    g.picture(name, name)
g.add("valley", "object/terrain", width=SIZE, depth=SIZE, resolution=f"{CELLS}x{CELLS}", heightScale=26, sculptOffsets=offsets, layerCount=LAYERS, layerPaint=paint, paintResolution=str(RES),
      brushOn="4", brushSize=3, layerRule1="steep", layerFrom1=31, layerBlend1=12, layerFrom3=22, layerBlend3=5, layerName2="Path", layerName4="Wood", layerRule4="hand", layerName5="Stream Bed",
      layerColor0=0xD6DDBF, layerTiling0=7, layerColor1=0xD8D2CC, layerTiling1=11, layerColor2=0xC4A47C, layerTiling2=5, layerColor3=0xF7FAFF, layerTiling3=9, layerColor4=0xA9A67C, layerTiling4=5, layerColor5=0xA79A88, layerTiling5=4,
      curveWork0="river", curveWidth0=5.5, curveDepth0=1.1, curveBanks0=4.5, curveEven0=16, curveLayer0="5", curveSpill0=0.6,
      curveWork1="path", curveWidth1=2.2, curveWorn1=0.08, curveBanks1=2.5, curveEven1=9, curveLayer1="2", roughness=0.95, metalness=0)
g.wire("stream_line.curve", "valley.curve0")
g.wire("path_line.curve", "valley.curve1")
for source, i in [("meadow", 0), ("cliff", 1), ("plaster", 2), ("plaster", 3), ("meadow", 4), ("cliff", 5)]:
    g.wire(f"{source}.texture", f"valley.layer{i}")

g.section("The stream: the curve, given back on the ground")
g.add("water", "game/flow", width=5.6, offset=0.62, speed=0.8, color=0x4A7F82)
g.wire("valley.laid0", "water.curve")
g.wire("sky.atmosphere", "water.atmosphere")

g.section("The wood, sown where its layer is")
g.add("sow_trees", "physics/sample", count=84, seed=4, spacing=4.6, maxSlope=36)
g.wire("valley.geometry", "sow_trees.geometry")
g.wire("valley.mask4", "sow_trees.mask")
trees = g.forest("sow_trees.points", [("oak", 28, 0.6, 1.1, OAK), ("lime", 28, 0.6, 1.1, LIME), ("birch", 28, 0.6, 1.1, BIRCH)])
g.add("sow_bushes", "physics/sample", count=36, seed=12, spacing=3.4, maxSlope=34)
g.wire("valley.geometry", "sow_bushes.geometry")
g.wire("valley.mask4", "sow_bushes.mask")
g.forest("sow_bushes.points", [("bush", 36, 0.5, 1.2, BUSH)], ("twig", "twig_relief"))

g.section("Stones on the rock, a meadow on the grass")
g.add("boulder", "object/frozen", uvs=[], color=0xC9C2BA, roughness=1, metalness=0, **shapes.stones(3, [((1.15, 1.05, 0.95), (0, 0.08, 0), 10), ((0.6, 0.56, 0.7), (0.7, -0.02, 0.3), 50), ((0.42, 0.44, 0.4), (-0.5, -0.03, 0.52), -20)]))
g.merge("rock", ["boulder"], roughness=1, metalness=0, color=0xD8D2CC, triplanar=1)
g.picture("rock_look", "cliff", 0.5)
g.wire("rock_look.texture", "rock.texture")
g.add("sow_stones", "physics/sample", count=120, seed=9, spacing=1.8)
g.wire("valley.geometry", "sow_stones.geometry")
g.wire("valley.mask1", "sow_stones.mask")
g.add("stones", "structure/instance-on-points", scaleMin=0.3, scaleMax=1.4, rotationJitter=180, axis="Y", seed=6)
for a, b in [("rock.geometry", "geometry"), ("sow_stones.points", "points"), ("sow_stones.normals", "ups")]:
    g.wire(a, f"stones.{b}")
g.add("lawn", "game/ground-cover", perSide=400, area=52, height=0.34, width=0.042, flowers=0, seed=1, baseColor=0x4A6026, tipColor=0x9CB24A, dryColor=0xC9BC74)
for a, b in [("valley.geometry", "landscape"), ("sky.atmosphere", "atmosphere"), ("player.position", "center"), ("valley.mask0", "grassMap")]:
    g.wire(a, f"lawn.{b}")

g.section("Somebody to walk it. What was sown is in the way: of Simon, and of the camera behind him")
START = 46
g.add("start", "object/empty", location=V(round(path_x(START), 2), 0, START), rotation=V(0, 0.25, 0))
g.add("simon", "object/gltf", filePath="demos/simon.glb", scale=V(1.74, 1.74, 1.74))
g.merge("solid", [*trees, "stones"])
g.player()
for a, b in [("start.matrix", "start"), ("simon.geometry", "character"), ("valley.geometry", "ground"), ("solid.geometry", "solids")]:
    g.wire(a, f"player.{b}")

g.section("Light and air")
g.add("sky", "game/sky", hour=14.2, noonElevation=50, clouds=0.4, bloom=0, vignette=0.2, grain=0)
# The sun only draws shadows around one place: it follows the player.
g.wire("player.position", "sky.focus")
g.add("birdsong", "sound/ambience", kind="river", level=0.18)
g.add("output", "render", timelineEnabled=False, fps=60, msaa=2)
g.save("demo_game_painted_valley.tsuji")
