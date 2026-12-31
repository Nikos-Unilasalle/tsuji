"""The pieces of Snow at Noon and Gone Fishing, cut in Blender out of the photographed matter of the other games.

    Blender -b --factory-startup -P tools/models/pieces.py -- [name …]

Each is a square of a Tile Board: 1 m a side, standing on z = 0 here, on y = 0 once saved.
"""
import math
import pathlib
import random
import sys
import tempfile

import bmesh
import bpy
import numpy as np
from mathutils import Euler, Matrix, Vector, noise

ROOT = pathlib.Path(__file__).parents[2]
OUT, MATTER = ROOT / "public/demos", ROOT / "public/demos/textures"
only = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []


def linear(h):
    return [((c / 255) / 12.92 if c / 255 <= 0.04045 else ((c / 255 + 0.055) / 1.055) ** 2.4) for c in (h >> 16, h >> 8 & 255, h & 255)]


def matter(name, colour, picture=None, relief=None, rough=0.8, metal=0.0, glow=0.0, clear=1.0, size=256):
    """A material glTF can carry: a tint over a photograph."""
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    n, links = m.node_tree.nodes, m.node_tree.links
    b = n["Principled BSDF"]
    b.inputs["Roughness"].default_value, b.inputs["Metallic"].default_value = rough, metal
    rgb = [*linear(colour), 1]
    b.inputs["Base Color"].default_value = rgb

    def image(file, data):
        i = bpy.data.images.load(str(file))
        i.scale(size, size)
        # Packed anew, or the exporter would copy the file it came from, full size.
        i.pack()
        i.filepath_raw = ""
        i.colorspace_settings.name = "Non-Color" if data else "sRGB"
        t = n.new("ShaderNodeTexImage")
        t.image = i
        return t

    if picture:
        mix = n.new("ShaderNodeMix")
        mix.data_type, mix.blend_type = "RGBA", "MULTIPLY"
        mix.inputs["Factor"].default_value = 1
        links.new(image(MATTER / f"{picture}.jpg", False).outputs["Color"], mix.inputs["A"])
        mix.inputs["B"].default_value = rgb
        links.new(mix.outputs["Result"], b.inputs["Base Color"])
    if relief:
        bump = n.new("ShaderNodeNormalMap")
        links.new(image(MATTER / f"{relief}.jpg", True).outputs["Color"], bump.inputs["Color"])
        links.new(bump.outputs["Normal"], b.inputs["Normal"])
    if glow:
        b.inputs["Emission Color"].default_value = rgb
        b.inputs["Emission Strength"].default_value = glow
    if clear < 1:
        b.inputs["Alpha"].default_value = clear
        m.surface_render_method = "BLENDED"
    return m


def keep(bm, name, materials, smooth=35):
    me = bpy.data.meshes.new(name)
    bm.normal_update()
    bm.to_mesh(me)
    bm.free()
    for m in materials:
        me.materials.append(m)
    o = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(o)
    me.shade_smooth()
    me.set_sharp_from_angle(angle=math.radians(smooth))
    return o


def faces_uv(bm, scale=1.0, shift=(0, 0)):
    """Each face takes its picture straight on, from the side it looks to most."""
    layer = bm.loops.layers.uv.verify()
    for f in bm.faces:
        n = f.normal
        a = max(range(3), key=lambda i: abs(n[i]))
        for loop in f.loops:
            p = loop.vert.co
            loop[layer].uv = [(p.y, p.z), (p.x, p.z), (p.x, p.y)][a][0] * scale + shift[0], [(p.y, p.z), (p.x, p.z), (p.x, p.y)][a][1] * scale + shift[1]


def slab(size, at=(0, 0, 0), edge=0.04, wear=0.0, seed=0, cuts=0, material=0, turn=None):
    """A block with soft edges; `wear` makes them chipped."""
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1)
    bmesh.ops.scale(bm, vec=size, verts=bm.verts)
    if edge:
        bmesh.ops.bevel(bm, geom=bm.edges[:], offset=edge, segments=3, profile=0.6, affect="EDGES")
    if cuts:
        long = [e for e in bm.edges if e.calc_length() > max(size) * 0.3]
        bmesh.ops.subdivide_edges(bm, edges=long, cuts=cuts, use_grid_fill=True)
    if wear:
        bm.normal_update()
        for v in bm.verts:
            p = v.co * 3.1 + Vector((seed * 7.3, seed * 1.7, seed))
            corner = max(0, sum(abs(v.co[i]) / (size[i] / 2) for i in range(3)) - 1.9)
            v.co += v.normal * (noise.noise(p) * wear - corner * wear * (0.6 + noise.noise(p * 2.7)))
    if turn:
        bmesh.ops.rotate(bm, matrix=Euler(turn).to_matrix(), verts=bm.verts)
    bmesh.ops.translate(bm, vec=at, verts=bm.verts)
    for f in bm.faces:
        f.material_index = material
    return bm


def join(parts):
    bm = bmesh.new()
    for part in parts:
        me = bpy.data.meshes.new("part")
        part.to_mesh(me)
        part.free()
        bm.from_mesh(me)
        bpy.data.meshes.remove(me)
    bm.normal_update()
    return bm


def lathe(profile, steps=40, material=0, wobble=0.0, seed=0):
    """(radius, height) turned round z."""
    bm = bmesh.new()
    rings = []
    for r, h in profile:
        ring = []
        for i in range(steps):
            a = math.tau * i / steps
            k = 1 + wobble * noise.noise(Vector((math.cos(a) * 1.7, math.sin(a) * 1.7, seed + h)))
            ring.append(bm.verts.new((r * k * math.cos(a), r * k * math.sin(a), h)))
        rings.append(ring)
    for a, b in zip(rings, rings[1:]):
        for i in range(steps):
            f = bm.faces.new((a[i], a[(i + 1) % steps], b[(i + 1) % steps], b[i]))
            f.material_index = material
    for ring, up in ((rings[0], False), (rings[-1], True)):
        f = bm.faces.new(ring if up else ring[::-1])
        f.material_index = material
    bm.normal_update()
    return bm


def crystal(at, tall, wide, lean, seed, material=0, sides=6):
    """A splinter of ice: a leaning prism that ends in an uneven point."""
    rnd = random.Random(seed)
    bm = bmesh.new()
    low = [bm.verts.new((wide * math.cos(math.tau * (i + rnd.uniform(-0.15, 0.15)) / sides), wide * math.sin(math.tau * i / sides), 0)) for i in range(sides)]
    high = [bm.verts.new((v.co.x * rnd.uniform(0.62, 0.78), v.co.y * rnd.uniform(0.62, 0.78), tall * rnd.uniform(0.6, 0.76))) for v in low]
    tip = bm.verts.new((rnd.uniform(-0.2, 0.2) * wide, rnd.uniform(-0.2, 0.2) * wide, tall))
    for i in range(sides):
        j = (i + 1) % sides
        bm.faces.new((low[i], low[j], high[j], high[i]))
        bm.faces.new((high[i], high[j], tip))
    bm.faces.new(low[::-1])
    bmesh.ops.rotate(bm, matrix=Euler((lean[0], lean[1], rnd.uniform(0, 6))).to_matrix(), verts=bm.verts)
    bmesh.ops.translate(bm, vec=at, verts=bm.verts)
    for f in bm.faces:
        f.material_index = material
    return bm


def boulder(at, size, seed, flat=9, cut=0.72, rough=0.05, detail=3):
    """A ball cut by planes, then worn."""
    rnd = random.Random(seed)
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=detail + 1, radius=1)
    planes = [Vector((rnd.gauss(0, 1), rnd.gauss(0, 1), rnd.gauss(0.15, 0.8))).normalized() for _ in range(flat)]
    for v in bm.verts:
        for n in planes:
            over = v.co.dot(n) - cut * rnd.uniform(0.999, 1.001)
            if over > 0:
                v.co -= n * over
        v.co += v.co.normalized() * noise.fractal(v.co * 2.2 + Vector((seed, 0, 0)), 1, 2, 3) * rough
    bmesh.ops.scale(bm, vec=size, verts=bm.verts)
    bmesh.ops.translate(bm, vec=at, verts=bm.verts)
    bm.normal_update()
    return bm


def snowed(bm, snow, above=0.62, lift=0.02):
    """What looks up is under snow."""
    for f in bm.faces:
        if f.normal.z > above + noise.noise(f.calc_center_median() * 5) * 0.12:
            f.material_index = snow
    for v in {v for f in bm.faces if f.material_index == snow for v in f.verts if all(g.material_index == snow for g in v.link_faces)}:
        v.co.z += lift
    bm.normal_update()
    return bm


def save(name, *objects):
    if only and name not in only:
        for o in objects:
            bpy.data.objects.remove(o)
        return
    bpy.ops.object.select_all(action="DESELECT")
    for o in objects:
        o.select_set(True)
    bpy.context.view_layer.objects.active = objects[0]
    if len(objects) > 1:
        bpy.ops.object.join()
    o = bpy.context.view_layer.objects.active
    o.name = name
    file = OUT / f"{name}.glb"
    bpy.ops.export_scene.gltf(filepath=str(file), use_selection=True, export_image_format="JPEG", export_image_quality=72, export_yup=True, export_animations=False)
    print("SAVED", name, file.stat().st_size // 1024, "KB", len(o.data.polygons), "faces", [round(x, 2) for x in o.dimensions])
    bpy.data.objects.remove(o)


bpy.ops.wm.read_factory_settings(use_empty=True)

# -------------------------------------------------------------------------------------------------- Snow at Noon
sand = matter("sandstone", 0xE0AC7C, "plaster", "plaster_relief", 0.9)
sand_dark = matter("joint", 0x8A6244, None, None, 0.95)
glaze = matter("glazed", 0x2E9298, "plaster", "plaster_relief", 0.28)
glaze_dark = matter("glazed joint", 0x0F4348, None, None, 0.5)
brass = matter("brass", 0xD9A441, None, None, 0.28, 0.85)
for tall in (1, 2, 3):
    parts = []
    for k in range(tall):
        bm = slab((0.86, 0.86, 0.37), (0, 0, 0.2 + 0.4 * k), 0.035, 0.022, seed=tall * 10 + k, cuts=5)
        faces_uv(bm, 0.9, (k * 0.37, tall * 0.21))
        parts.append(bm)
        if k:
            parts.append(slab((0.78, 0.78, 0.08), (0, 0, 0.4 * k), 0, material=1))
    save(f"stone{tall}", keep(join(parts), "stone", [sand, sand_dark]))
    parts = []
    for k in range(tall):
        bm = slab((0.86, 0.86, 0.36), (0, 0, 0.19 + 0.4 * k), 0.05)
        faces_uv(bm, 0.9, (k * 0.31, 0))
        parts.append(bm)
        if k:
            parts.append(slab((0.79, 0.79, 0.09), (0, 0, 0.4 * k - 0.01), 0.01, material=2))
    top = 0.4 * tall - 0.03
    # A brass plate let into the top, and its stud: what one pushes by.
    parts.append(slab((0.56, 0.56, 0.04), (0, 0, top + 0.012), 0.015, material=2))
    parts.append(slab((0.44, 0.44, 0.03), (0, 0, top + 0.03), 0.01, material=1))
    stud = lathe([(0.1, 0), (0.1, 0.02), (0.075, 0.045), (0.0001, 0.055)], 24, 2)
    bmesh.ops.translate(stud, vec=(0, 0, top + 0.04), verts=stud.verts)
    parts.append(stud)
    save(f"block{tall}", keep(join(parts), "block", [glaze, glaze_dark, brass], 40))

rim = lathe([(0.44, 0), (0.44, 0.045), (0.42, 0.065), (0.35, 0.065), (0.335, 0.045), (0.33, 0.02)], 48, 0, 0.03, 4)
faces_uv(rim, 1.1)
cold = matter("meltwater", 0x2FA9D8, None, None, 0.05, 0, 0.9)
bright = matter("light", 0xBFF2FF, None, None, 0.1, 0, 1.6)
parts = [rim, lathe([(0.345, 0.018), (0.345, 0.03)], 48, 1)]
for r in (0.24, 0.13):
    parts.append(lathe([(r + 0.012, 0.03), (r + 0.012, 0.036), (r - 0.012, 0.036), (r - 0.012, 0.03)], 48, 2))
save("well", keep(join(parts), "well", [sand, cold, bright], 40))


def veined(size=512):
    """Polished marble, painted here: clouds, and veins where a warped wave is thin. Returns its file, without .jpg."""
    step = 1 / size
    data = np.empty((size, size, 4), "f4")
    for j in range(size):
        for i in range(size):
            p = Vector((i * step * 2.6, j * step * 2.6, 3.7))
            cloud = noise.fractal(p, 1, 2, 5)
            thin = abs(math.sin((p.x * 0.8 + p.y * 1.3 + 1.5 * noise.fractal(p * 0.9 + Vector((9, 2, 5)), 1, 2, 5)) * 2.4))
            fine = abs(math.sin((p.x * 1.9 - p.y * 0.7 + 1.9 * noise.fractal(p * 1.4 + Vector((1, 8, 2)), 1, 2, 5)) * 2.1))
            vein = 0.62 * math.exp(-thin * 9) + 0.3 * math.exp(-fine * 16)
            light = 0.9 + 0.08 * cloud
            for c, (stone, dark) in enumerate(((0.86, 0.2), (0.95, 0.36), (1.0, 0.46))):
                data[j, i, c] = min(1, max(0, light * stone * (1 - vein) + dark * vein))
            data[j, i, 3] = 1
    file = pathlib.Path(tempfile.mkdtemp()) / "marble"
    picture = bpy.data.images.new("marble", size, size)
    picture.pixels.foreach_set(data.ravel())
    picture.filepath_raw, picture.file_format = f"{file}.jpg", "JPEG"
    picture.save()
    return file


# A slab one slides on, in a thin frame of brass; its top is that of the floor.
if not only or "marble" in only:
    polished = matter("marble", 0xFFFFFF, veined(), None, 0.06, size=512)
    top = slab((0.88, 0.88, 0.3), (0, 0, -0.149), 0.012)
    faces_uv(top, 1.0, (0.5, 0.5))
    save("marble", keep(join([top, slab((0.96, 0.96, 0.29), (0, 0, -0.152), 0.03, material=1)]), "marble", [polished, brass], 40))

# A handful of snow: as it lies there, and as it is carried.
packed = matter("packed snow", 0xF4F9FF, "plaster", "plaster_relief", 0.85)


def ball(at, r, seed):
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=4, radius=r)
    for v in bm.verts:
        n = v.co.normalized()
        v.co += n * r * (0.09 * noise.fractal(n * 1.6 + Vector((seed, 0, 0)), 1, 2, 3) + 0.035 * noise.noise(n * 9 + Vector((0, seed, 0))))
    bmesh.ops.translate(bm, vec=at, verts=bm.verts)
    bm.normal_update()
    faces_uv(bm, 1.6, (seed * 0.3, 0))
    return bm


drift = bmesh.new()
bmesh.ops.create_grid(drift, x_segments=48, y_segments=48, size=0.42)
for v in drift.verts:
    r, a = v.co.length, math.atan2(v.co.y, v.co.x)
    edge = 0.36 + 0.07 * noise.noise(Vector((math.cos(a) * 1.5, math.sin(a) * 1.5, 4)))
    k = max(0.0, 1 - (r / edge) ** 2)
    v.co.z = (0.075 * k ** 0.6 + 0.02 * k * noise.fractal(v.co * 9, 1, 2, 3)) if k else -0.02
bmesh.ops.delete(drift, geom=[f for f in drift.faces if all(v.co.z < -0.015 for v in f.verts)], context="FACES")
drift.normal_update()
faces_uv(drift, 1.4)
save("snow_heap", keep(join([drift, ball((-0.11, 0.05, 0.14), 0.13, 1), ball((0.13, 0.08, 0.13), 0.12, 2), ball((0.02, -0.13, 0.13), 0.115, 3), ball((0.02, 0.02, 0.3), 0.12, 5)]), "heap", [packed], 60))
save("snowball", keep(ball((0, 0, 0), 0.13, 7), "snowball", [packed], 60))

# -------------------------------------------------------------------------------------------------- Gone Fishing
snow = matter("snow", 0xF6FAFF, "plaster", "plaster_relief", 0.9)
ice = matter("ice", 0x8FCBEA, "plaster", None, 0.12)
deep = matter("deep ice", 0x4A9FD0, "plaster", None, 0.08)
rock = matter("rock", 0x9AA6C0, "cliff", None, 0.95, size=512)
gold = matter("gold", 0xF2B83A, None, None, 0.22, 0.9, 0.12)

# The key: a trefoil bow, a collar, a bit with its notches.
parts = []
for i in range(3):
    a = math.tau * i / 3 + math.pi / 2
    bpy.ops.mesh.primitive_torus_add(major_radius=0.085, minor_radius=0.026, major_segments=28, minor_segments=10)
    o = bpy.context.active_object
    bm = bmesh.new()
    bm.from_mesh(o.data)
    bpy.data.objects.remove(o)
    bmesh.ops.rotate(bm, matrix=Matrix.Rotation(math.pi / 2, 3, "X"), verts=bm.verts)
    bmesh.ops.translate(bm, vec=(0.085 * math.cos(a), 0, 0.62 + 0.085 * math.sin(a)), verts=bm.verts)
    parts.append(bm)
parts.append(lathe([(0.032, 0.14), (0.034, 0.44), (0.055, 0.45), (0.055, 0.475), (0.036, 0.485), (0.05, 0.51), (0.03, 0.54)], 20))
parts.append(lathe([(0.02, 0.1), (0.036, 0.115), (0.036, 0.14)], 20))
for x, z, w, h in ((0.095, 0.2, 0.13, 0.045), (0.08, 0.27, 0.1, 0.045), (0.05, 0.235, 0.05, 0.11), (0.135, 0.225, 0.04, 0.05)):
    parts.append(slab((w, 0.045, h), (x, 0, z), 0.008))
save("ice_key", keep(join(parts), "key", [gold], 50))

parts = []
for i in range(9):
    x, y = (i % 3 - 1) * 0.27, (i // 3 - 1) * 0.27
    parts.append(crystal((x, y, 0), 0.72 if i == 4 else 0.42 + 0.13 * ((i * 7) % 3) / 2, 0.125 if i == 4 else 0.1, (y * 0.5, -x * 0.5), i, 1 if i == 4 else 0))
    for k in range(2):
        parts.append(crystal((x + 0.11 * math.cos(i * 2 + k * 3), y + 0.11 * math.sin(i * 2 + k * 3), 0), 0.17 + 0.05 * k, 0.045, (0.25 * math.sin(i + k), 0.25 * math.cos(i + k)), i * 5 + k + 40))
spikes = join(parts)
faces_uv(spikes, 1)
save("ice_spikes", keep(spikes, "spikes", [ice, deep], 5))
plate = join([slab((0.94, 0.94, 0.03), (0, 0, 0.014), 0.012, material=0), slab((0.8, 0.8, 0.03), (0, 0, 0.02), 0.01, material=1)])
faces_uv(plate, 1)
save("ice_plate", keep(plate, "plate", [gold, snow], 40))

bm = lathe([(0.47, 0), (0.465, 0.05), (0.43, 0.085), (0.37, 0.085), (0.335, 0.05), (0.32, 0.012)], 48, 0, 0.05, 9)
faces_uv(bm, 1.2)
dark = matter("dark water", 0x120B2E, None, None, 0.05)
violet = matter("violet light", 0x9A74FF, None, None, 0.3, 0, 1.6)
parts = [bm, lathe([(0.35, 0.008), (0.35, 0.02)], 48, 1)]
for arm in range(3):
    ribbon = bmesh.new()
    ends = []
    for i in range(26):
        f = i / 25
        a, r, w = math.tau * arm / 3 + f * 3.6, 0.03 + 0.28 * f, 0.004 + 0.026 * math.sin(math.pi * min(1, f * 1.15 + 0.02)) ** 1
        ends.append([ribbon.verts.new(((r + s * w) * math.cos(a), (r + s * w) * math.sin(a), 0.026)) for s in (1, -1)])
    for (a, b), (c, d) in zip(ends, ends[1:]):
        face = ribbon.faces.new((a, c, d, b))
        face.material_index = 2
    ribbon.normal_update()
    for face in ribbon.faces:
        if face.normal.z < 0:
            face.normal_flip()
    parts.append(ribbon)
save("ice_hole", keep(join(parts), "hole", [snow, dark, violet], 40))

block = slab((0.8, 0.8, 0.56), (0, 0, 0.29), 0.07, 0.02, 3, 5, 0)
cap = slab((0.8, 0.8, 0.12), (0, 0, 0.58), 0.055, 0.035, 8, 6, 1)
bm = join([block, cap])
faces_uv(bm, 1)
save("ice_cube", keep(bm, "cube", [ice, snow], 50))

# A fish: rings along x, a tail and fins as thin blades. Its nose looks along x.
coral, belly, fin = matter("coral", 0xF2603F, None, None, 0.35), matter("belly", 0xFFD9B8, None, None, 0.35), matter("fin", 0xFFA24A, None, None, 0.5)
black, white = matter("eye", 0x10131C, None, None, 0.08), matter("white of the eye", 0xFFFFFF, None, None, 0.2)
bm = bmesh.new()
rings, steps, along = [], 24, 26
for i in range(along + 1):
    f = i / along
    x = 0.25 - 0.47 * f
    tall = 0.128 * math.sin(math.pi * min(1, f * 0.94 + 0.05) ** 0.62) ** 0.85 + 0.012
    ring = [bm.verts.new((x, tall * 0.56 * math.cos(math.tau * k / steps), 0.3 + tall * math.sin(math.tau * k / steps) * (1 if math.sin(math.tau * k / steps) > 0 else 0.92))) for k in range(steps)]
    rings.append(ring)
for a, b in zip(rings, rings[1:]):
    for k in range(steps):
        face = bm.faces.new((a[k], b[k], b[(k + 1) % steps], a[(k + 1) % steps]))
        middle = face.calc_center_median()
        face.material_index = 1 if middle.z < 0.262 + 0.02 * math.sin(middle.x * 30) else 0
bm.faces.new(rings[0])
bm.faces.new(rings[-1][::-1])
bm.normal_update()
bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])


def blade(points, thick=0.012, lean=0.0, at=(0, 0, 0)):
    """A fin: an outline in x, z, thinner towards its edge."""
    b = bmesh.new()
    middle = Vector((sum(p[0] for p in points) / len(points), 0, sum(p[1] for p in points) / len(points)))
    edge = [b.verts.new((p[0], 0, p[1])) for p in points]
    sides = [b.verts.new(middle + Vector((0, s * thick, 0))) for s in (1, -1)]
    for i in range(len(edge)):
        j = (i + 1) % len(edge)
        b.faces.new((edge[i], edge[j], sides[0]))
        b.faces.new((edge[j], edge[i], sides[1]))
    bmesh.ops.recalc_face_normals(b, faces=b.faces[:])
    bmesh.ops.rotate(b, matrix=Matrix.Rotation(lean, 3, "X"), verts=b.verts)
    bmesh.ops.translate(b, vec=at, verts=b.verts)
    for face in b.faces:
        face.material_index = 2
    return b


parts = [bm, blade([(-0.19, 0.3), (-0.25, 0.36), (-0.36, 0.425), (-0.375, 0.41), (-0.325, 0.31), (-0.325, 0.29), (-0.375, 0.185), (-0.36, 0.17), (-0.25, 0.24)], 0.016),
         blade([(0.09, 0.415), (0.03, 0.5), (-0.06, 0.505), (-0.09, 0.47), (-0.14, 0.375), (-0.02, 0.41)], 0.014),
         blade([(-0.04, 0.19), (-0.09, 0.125), (-0.15, 0.13), (-0.13, 0.23)], 0.012)]
for side in (1, -1):
    parts.append(blade([(0, 0), (-0.05, -0.075), (-0.13, -0.09), (-0.12, -0.03), (-0.06, 0.02)], 0.01, side * 0.7, (0.07, side * 0.062, 0.27)))
    for r, out, index in ((0.028, 0.05, 4), (0.017, 0.066, 3)):
        eye = bmesh.new()
        bmesh.ops.create_uvsphere(eye, u_segments=16, v_segments=10, radius=r)
        bmesh.ops.translate(eye, vec=(0.165 + (0.004 if index == 3 else 0), side * out, 0.325), verts=eye.verts)
        for face in eye.faces:
            face.material_index = index
        parts.append(eye)
save("fish", keep(join(parts), "fish", [coral, belly, fin, black, white], 40))

# What it swims over: a life ring, red and white.
red = matter("buoy red", 0xE0452F, None, None, 0.45)
bpy.ops.mesh.primitive_torus_add(major_radius=0.33, minor_radius=0.062, major_segments=64, minor_segments=14, location=(0, 0, 0.05))
o = bpy.context.active_object
bm = bmesh.new()
bm.from_mesh(o.data)
bpy.data.objects.remove(o)
for face in bm.faces:
    c = face.calc_center_median()
    face.material_index = 0 if (math.atan2(c.y, c.x) / math.tau * 8 + 0.25) % 2 < 1.45 else 1
for v in bm.verts:
    v.co.z = (v.co.z) * 0.75 + 0.045
save("buoy", keep(bm, "buoy", [red, white], 60))

parts = [boulder((0, 0, 0.26), (0.36, 0.33, 0.44), 3), boulder((-0.25, -0.2, 0.13), (0.2, 0.2, 0.26), 8, detail=2), boulder((0.27, -0.14, 0.15), (0.19, 0.18, 0.3), 12, detail=2), boulder((0.1, 0.28, 0.1), (0.2, 0.17, 0.2), 21, detail=2)]
bm = snowed(join(parts), 1, 0.6)
faces_uv(bm, 1.3)
save("snow_rock", keep(bm, "rock", [rock, snow], 28))

for i, seed in enumerate((5, 17)):
    parts = [boulder((0, 0, 0.45), (1.0, 0.8, 1.35), seed, 11, 0.6, 0.03), boulder((0.85, 0.25, 0.1), (0.62, 0.55, 0.75), seed + 1, 10, 0.62, 0.03, 2), boulder((-0.75, 0.4, 0.05), (0.66, 0.6, 0.55), seed + 2, 10, 0.62, 0.03, 2), boulder((0.1, -0.8, 0.05), (0.75, 0.5, 0.5), seed + 3, 10, 0.6, 0.03, 2)]
    bm = snowed(join(parts), 1, 0.45, 0.03)
    for f in bm.faces:
        if f.material_index == 0 and f.calc_center_median().z < 0.12 + 0.1 * noise.noise(f.calc_center_median() * 3):
            f.material_index = 2
    faces_uv(bm, 0.5)
    save(f"iceberg{i + 1}", keep(bm, "iceberg", [ice, snow, deep], 24))
