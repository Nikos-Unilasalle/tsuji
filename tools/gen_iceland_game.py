#!/usr/bin/env python3
"""Writes public/demos/demo_game_iceland.tsuji, « Ce que gardent les pierres », an adventure game made of nodes.

The land (iceland/landscape.txt), the script (iceland/story.txt) and the objects (iceland/props.py) are text; this file
only places them. Almost nothing is wired: the player, the land and the sky find each other, and the script moves the
nodes' settings by name. Run it again after changing any of the three.
"""
import json
import pathlib
import sys

HERE = pathlib.Path(__file__).parent
sys.path.insert(0, str(HERE / "iceland"))
import music as M  # noqa: E402
import props as P  # noqa: E402

nodes, wires, frames = [], [], []
_col = {}
_group = ["Jeu", 0, 0]


def group(title, x, y, color=0x3B82F6):
    """Nodes made after this land in a frame of their own, eight to a column."""
    _group[:] = [title, x, y]
    _col[title] = 0
    frames.append([title, x, y, color])


def N(id_, type_, **params):
    title, x, y = _group
    i = _col[title]
    _col[title] += 1
    nodes.append({"id": id_, "type": type_, "params": params, "position": {"x": x + (i // 6) * 300, "y": y + 60 + (i % 6) * 210}})
    return id_


def W(a, b):
    """Wire "node.socket" to "node.socket"."""
    (fn, fs), (tn, ts) = a.rsplit(".", 1), b.rsplit(".", 1)
    wires.append({"id": f"{fn}.{fs}->{tn}.{ts}", "fromNode": fn, "fromSocket": fs, "toNode": tn, "toSocket": ts})


def V(x, y, z):
    return {"x": x, "y": y, "z": z}


def thing(id_, x, z, shapes=None, form=None, up=0.0, glow=None, **params):
    """An Interactive Object standing on the ground at x, z, and the Kitbash it shows. `form` names the Kitbash for the script."""
    if shapes:
        look = {"glow": glow} if glow is not None else {}
        N(id_ + "_forme", "modeling/kitbash", name=form or "", shapes="\n".join(shapes), solid=False, **look)
        W(id_ + "_forme.geometry", id_ + ".geometry")
    N(id_, "game/thing", **{"name": id_, "location": V(x, up, z), "when": "never", "solid": bool(shapes), **params})
    return id_


def spot(prompt, radius, **params):
    """What makes a thing answer the E key."""
    return {"when": "use", "prompt": prompt, "radius": radius, **params}


# --------------------------------------------------------------------------- the story, and what it drives
group("L'histoire", 0, 0, 0xF59E0B)
N("histoire", "game/story", story="main", script=(HERE / "iceland/story.txt").read_text(), titleScreen=True, language="fr", save=True,
  journal="Pierres : {pierres} sur 5\nÉclats : {eclats} sur 12")
ZONES = """
orgue_zone | -52 240 17 | enter | | pierres == 0
hameau | -26 170 13 | enter
moutons | -48 146 9 | enter
chevaux | 92 140 9 | enter
cascade_zone | 50 122 24 | enter | | pierres >= 1
derriere_eau | 54 80 5 | enter | | pierres >= 1
brume_zone | -66 107 15 | enter
cairn1 | -88 102 5 | enter | | pierres >= 2
cairn2 | -110 86 5 | enter | | pierres >= 2
cairn3 | -133 86 5 | enter | | pierres >= 2
cairn4 | -150 60 5 | enter | | pierres >= 2
cairn5 | -169 42 5 | enter | | pierres >= 2
sortie_brume | -183 18 10 | enter | | pierres >= 2
geysers_zone | -186 -6 16 | enter
geyser_proche | -164 -34 11 | enter | | pierres >= 2
terrasse_zone | -153 -78 14 | enter
trolls_zone | -101 -123 12 | enter | | pierres >= 3
glacier_zone | -66 -143 8 | enter | | pierres >= 3
glace_coeur | 40 -189 7 | enter | | pierres >= 3
strate_basse | 42.2 -192.4 2 | use | Toucher la couche du bas | pierres == 3
strate_milieu | 46 -192.4 2 | use | Toucher la couche du milieu | pierres == 3
strate_haute | 49.8 -192.4 2 | use | Toucher la couche du haut | pierres == 3
sortie_glace | 94 -152 7 | enter | | pierres >= 4
lave_touche | 128 -106 6.5 1.35 | enter | | eruption == 1
lave_touche | 119 -116 7.2 1.35 | enter | | eruption == 1
lave_touche | 112 -126 7.4 1.35 | enter | | eruption == 1
lave_touche | 111 -137 7.4 1.35 | enter | | eruption == 1
lave_touche | 112 -148 7 1.35 | enter | | eruption == 1
lave_touche | 116 -160 7 1.35 | enter | | eruption == 1
montee | 132 -130 8 | enter | | pierres >= 4
mi_pente | 212 -132 10 | enter | | pierres >= 4
cratere_zone | 212 -63 9 | enter | | pierres >= 4
descente | 206 -12 13 | enter | | pierres >= 5
sources_zone | 212 120 9 | enter | | pierres >= 5
telephone | 205 132 3.4 | use | Appeler Inès | appel >= 1
lac | 104 196 9 | enter
lagon | -199 -6 9 | enter
""".strip()
N("zones", "game/zones", zones=ZONES)
N("echo", "game/pulse", speed=34, range=150, cooldown=1.6, event="ecoute")

# --------------------------------------------------------------------------- the player
group("Camille", 1000, 0, 0x22C55E)
N("camille", "game/player", name="camille", location=V(6, 0, 240), slump=1, maxSlope=49.3)

# --------------------------------------------------------------------------- land, sky, sea
group("L'île", 2300, 0, 0x14B8A6)
N("ile", "game/landscape", features=(HERE / "iceland/landscape.txt").read_text(), size=640, resolution=512, seed=3, rockSlope=0.74, strata=0.7, snowLine=62, snowSoftness=7, seaLevel=0.2,
  rockA=0x6E655C, rockB=0x3F3A38, lodDistance=95)
N("ciel", "game/sky", name="ciel", hour=17, overcast=0.2, clouds=0.5, mist=0.1, noonElevation=36, azimuth=-12, sunStrength=1.12, skyStrength=1.5, clearDensity=0.0021, mistDensity=0.062, glowColor=0xFF4310, glowDirection=V(0.9, 0.12, -0.35), shadowRange=36, wind=1.2,
  bloom=0.32, vignette=0.34, grain=0.022)
N("mer", "game/water", level=0, extent=1500, waves=1.0, clarity=0.4, foamWidth=1.3, shallow=0x3F8C8C, deep=0x0C2B3C)
N("herbe", "game/ground-cover", name="herbe", perSide=290, area=62, height=0.36, width=0.055, baseColor=0x3B4A24, tipColor=0x7E8A46, dryColor=0xA8955A, flowerA=0x6547C4, flowerB=0xB996F5)
N("riviere_haut", "game/flow", points="24 -108 4, 30 -40 7, 42 0 8, 52 30 8, 52 58 8, 52 69 8", offset=1.15, speed=0.9)
N("chute", "game/flow", points="52 27.6 66 7.6, 52 27.3 71 7.6, 52 26.2 76 7.8, 52 22.6 80.6 8.2, 52 16 84 8.8, 52 9 86.4 9.6, 52 4.2 88 10.6", speed=1.15)
N("riviere_bas", "game/flow", points="52 90 15, 51 104 12, 44 132 8, 54 150 8, 62 166 9, 50 188 9, 40 206 10, 50 232 13, 53 250 18, 54 268 26", offset=1.35, speed=0.8)
N("coulee", "game/flow", name="coulee", kind="lava", points="142 -96 8, 128 -106 13, 119 -116 15, 112 -127 16, 111 -138 16, 112 -149 15, 117 -164 15, 122 -190 18, 128 -222 22, 132 -250 26", offset=0.45, speed=0.75)
N("lac_lave", "game/flow", name="lac_lave", kind="lava", points="158 61.5 -74 30, 172 61.5 -74 34, 196 61.5 -74 34, 212 61.5 -74 30", speed=0.35)
N("bassin_chaud", "game/water", level=4.75, extent=11, radius=9.2, center=V(205, 0, 122), waves=0.25, clarity=0.55, foamWidth=0.25, shallow=0x8FD3DC, deep=0x4FA6BC, glow=0.08)
for i, (x, z, r, a, b, deep) in enumerate([(-199, -6, 7.2, 0x57C7C9, 0x1B7F9E, 1.3), (-177, 6, 5.2, 0x8AD8C2, 0x2A9AA0, 1.1), (-206, -30, 5.2, 0x4FB4D8, 0x14608F, 1.0)]):
    N(f"source{i}", "game/water", center=V(x, 0, z), onGround=True, level=round(deep - 0.26, 2), extent=r + 1, radius=r, waves=0.2, clarity=0.8, foamWidth=0.2, shallow=a, deep=b, glow=0.06)

# --------------------------------------------------------------------------- stones by the hundred
group("Éboulis", 3900, 0, 0x14B8A6)
CLEAR = "6 240 5, -58 235 9, -28 166 10, 0 212 3, -16 186 3, -8 160 3, 14 132 3, 34 106 3, 52 86 6, 205 122 15, 222 126 7, -160 -40 5, -156 -76 5, -128 -104 5, 112 -132 20, 209 -62 6, 74 229 9, 90 130 6"
for id_, seed, det, col, moss, p in [
    ("galets", 1, 1, "#26262a", "#26262a", dict(count=170, center=V(0, 0, 236), radius=120, minHeight=0.4, maxHeight=3.2, maxGrass=0.3, spacing=2.2, scaleMin=0.25, scaleMax=1.5, sink=0.12)),
    ("rochers", 2, 2, "#4d4843", "#5f7a33", dict(count=210, center=V(20, 0, 130), radius=150, minHeight=3, maxHeight=45, maxSlope=30, minGrass=0.1, spacing=5, scaleMin=0.4, scaleMax=2.3, sink=0.2)),
    ("scories", 3, 2, "#2b2729", "#5d6d33", dict(count=230, center=V(-138, 0, 72), radius=66, minHeight=2, maxSlope=60, spacing=2.6, scaleMin=0.6, scaleMax=2.8, sink=0.25)),
    ("plateau", 4, 2, "#46413d", "#5c7034", dict(count=150, center=V(-40, 0, -60), radius=110, minHeight=20, maxSlope=34, maxGrass=0.6, spacing=6, scaleMin=0.5, scaleMax=2.4, sink=0.2)),
    ("cendres", 5, 2, "#1f1c1e", "#1f1c1e", dict(count=230, center=V(176, 0, -88), radius=95, minHeight=20, maxSlope=42, maxGrass=0.1, spacing=4, scaleMin=0.4, scaleMax=2.6, sink=0.2)),
]:
    N(id_ + "_pierre", "modeling/kitbash", shapes=f"rock 0 0 0  1.5 1.05 1.25  0 20 0  {col} seed={seed} rough=0.34 detail={det} moss={moss}", solid=False)
    N(id_, "game/landscape-scatter", seed=seed, avoid=CLEAR, solid=True, **p)
    W(id_ + "_pierre.geometry", id_ + ".geometry")

# --------------------------------------------------------------------------- the beach and the organ
group("La plage et l'orgue", 5200, 0, 0x64748B)
thing("voiture", 9.5, 241.5, P.jeep(), turn=-28, tilt=0.6, **spot("Regarder la voiture", 3.4, then="think Batterie morte. Un paquet de biscuits, une carte, deux cents photos de cailloux."))
thing("avion", 78, 226, P.plane(), turn=-62, tilt=0.4, **spot("Entrer dans l'avion", 8, again=False, then="""think Un avion posé là depuis 1973. Tout l'équipage est rentré à pied, paraît-il.
think Il y a des accidents dont on se relève. C'est écrit nulle part, alors je le note.
note L'avion de la plage | Un DC-3 sur le sable noir. Personne n'est mort. Il est resté, les gens sont repartis."""))
thing("baleine", -24, 246, P.whale(), turn=70, solid=False, **spot("Toucher les os", 4.4, again=False, then="think Des côtes de baleine. Plus grandes que moi. Le sable les rend, une tempête sur dix."))
thing("orgue", -58, 230, P.organ_cliff())
for i, h in enumerate((2.6, 2.2, 1.85, 1.55, 1.3)):
    x, z = [(-62.8, 234.2), (-60.4, 235.2), (-58, 235.5), (-55.6, 235.2), (-53.2, 234.2)][i]
    thing(f"col{i + 1}", x, z, P.organ_key(h), form=f"touche{i + 1}", up=-0.4, glow=0.12, **spot("Frapper", 1.6, onlyIf="porte == 0 & seen orgue_demande"))
thing("ecoute_pierre", -58, 239, P.standing_stone(), **spot("Écouter la pierre", 2.7, onlyIf="porte == 0"))
thing("niche_close", -58, 231.6, P.niche(False), visibleIf="porte == 0")
thing("niche_ouverte", -58, 231.6, P.niche(True), visibleIf="porte == 1")
thing("pierre_basalte", -58, 231.9, P.stone_pedestal("#8fb6c9", 0.7, "hex"), solid=False, visibleIf="porte == 1 & pierres == 0", **spot("Prendre la pierre", 4.8))
for i, (x, z, h, r) in enumerate([(-98, 276, 30, 6), (-77, 287, 24, 4.6), (-119, 291, 19, 4)]):
    N(f"pile{i}", "modeling/kitbash", shapes="\n".join(P.sea_stack(h, r, 40 + i * 3)), solid=False, location=V(x, 0, z))

# --------------------------------------------------------------------------- the hamlet and the fall
group("Le hameau et la cascade", 6700, 0, 0x84CC16)
thing("maison1", -34, 160, P.turf_house("#8d2f28"), turn=20, up=-0.1, form="fenetres")
thing("maison2", -26.6, 157.6, P.turf_house("#2f5d6b", seed=2), turn=14, up=-0.1, form="fenetres")
thing("maison3", -19.6, 156.8, P.turf_house("#c29a3a", 3.6, 5.4, seed=3), turn=6, up=-0.1, form="fenetres")
thing("eglise", -40, 178, P.church(), turn=65, up=-0.05, form="fenetres")
thing("elfes", -11, 170.4, P.elf_rock(), turn=8, form="fenetres", **spot("Regarder les petites portes", 4, again=False, then="""think Une porte de vingt centimètres, repeinte de frais. Pour le huldufólk, le peuple caché.
think Sigrún disait : « On n'y croit pas. Mais on contourne leurs rochers. »
note Le peuple caché | On n'y croit pas. Mais on contourne leurs rochers.
sound chime 2 0.4"""))
thing("cloture", -64, 158, P.fence(9), turn=-8)
thing("pont_rochers", 64, 96, ["rock 0 0 0  5 3.4 4  #45403c seed=51 moss=#55702f rough=0.25", "rock 5.5 -0.4 1.5  3 2.2 2.6  #45403c seed=52 moss=#55702f"])
thing("rochers_chute", 40.5, 97, ["rock 0 0 0  5.5 4 4.4  #3c3835 seed=53 moss=#55702f rough=0.25", "rock 2.6 -0.6 2.6  2.4 1.6 2.2  #3c3835 seed=54 moss=#55702f"])
N("faille", "modeling/cave-tunnel", solid=True, points="62.5 80.6 3.6, 67.5 79.6 3.3, 71.4 75.6 3.2, 73.4 70 3.5, 74.2 65 3.7", arc=230, lift=1.0, thickness=1.6, roughness=0.3, outer=0x3F3A37, inner=0x5C5D66, glow=0.16, shininess=30, seed=5)
thing("spath1", 72.2, 63.4, P.crystals(5, "#dff4ff", 9, 0.8, 0.8), solid=False)
thing("spath2", 76.4, 65.8, P.crystals(8, "#cfeeff", 8, 0.7, 0.8), solid=False)
thing("pierre_spath", 74.2, 64.4, P.stone_pedestal("#eafaff", 1.6, "crystal"), solid=False, visibleIf="pierres == 1", **spot("Prendre le cristal", 3.7))

# --------------------------------------------------------------------------- lava field
group("Le champ de lave", 8200, 0, 0x6B7280)
CAIRNS = [(-86, 103), (-108, 85), (-134, 85), (-151, 61), (-170, 41)]
N("cairns_modele", "modeling/kitbash", shapes="\n".join(P.cairn(1)), solid=False)
N("cairns", "game/pickups", items="\n".join(f"cairn_{i + 1} {x} {z} 0 ?" for i, (x, z) in enumerate(CAIRNS)), radius=0, bob=0, spin=0)
W("cairns_modele.geometry", "cairns.geometry")
thing("lanterne_brume", -158, 47, P.lantern(), solid=False, visibleIf="lanternes == 1")
N("silhouette", "game/avatar", name="silhouette", location=V(-157, 0, 47.6), looksAtPlayer=False, visible=0, coat=0x39434F, hat=0x54616E, pack=0x2C343C, turn=200)
thing("terrier", -112, 160.6, P.raccoon_den())
N("raton_forme", "object/raccoon", color=0x857B72, roughness=0.95, metalness=0)
thing("raton", -112, 161.5, up=0.32, size=0.55, solid=False, **spot("Regarder dans le terrier", 3.8, again=False, then="""sound chime 2 0.7
think Un raton laveur. En Islande. … Je ne pose plus de questions.
note Le raton laveur | Espèce absente d'Islande. Il a eu l'air aussi surpris que moi."""))
W("raton_forme.geometry", "raton.geometry")

# --------------------------------------------------------------------------- hot ground
group("Les geysers", 9400, 0, 0xF97316)


def plume(id_, preset, x, z, up=0.0, name="", **params):
    return N(id_, "game/plume", name=name, preset=preset, location=V(x, up, z), **params)


plume("geyser1", "geyser", -160, -40, 0.1, event="vol1", period=9, burst=3.2, phase=0, launchSpeed=27, launchRadius=2.3, launchDirection=V(2.4, 0, -8.6))
plume("geyser2", "geyser", -156, -76, 0.1, event="vol2", period=9, burst=3.2, phase=4.5, launchSpeed=30, launchRadius=2.3, launchDirection=V(9.8, 0, -9.4), seed=2)
plume("geyser3", "geyser", -200, -22, 0.1, period=14, burst=4, phase=3, size=1.3, seed=3)
for g, x, z in (("1", -160, -40), ("2", -156, -76), ("3", -200, -22)):
    thing(f"vasque{g}", x, z, P.mud_rim(2.5, int(g) * 20), solid=False)
    N(f"souffle{g}", "sound/effect", kind="whoosh", volume=1.1, spatial=True, innerRadius=8, outerRadius=70)
    W(f"geyser{g}.eruption", f"souffle{g}.trigger")
    W(f"vasque{g}.position", f"souffle{g}.position")
for i, (x, z, s) in enumerate([(-190, -34, 1.0), (-172, -14, 0.8), (-196, 4, 0.9), (-181, -24, 0.7), (-146, -70, 0.8), (-164, -84, 0.7)]):
    thing(f"fumerolle{i}", x, z, P.fumarole_cone(), size=s)
    plume(f"vapeur{i}", "steam", x, z, 0.8, size=s, seed=i + 5, count=46)
plume("vapeur_lagon", "steam", -199, -6, 0.5, size=1.3, seed=30, radius=5, count=60)
thing("passerelle", -187, 8, P.boardwalk(30), turn=-4, solid=False)
thing("pierre_geyserite", -128, -104, P.stone_pedestal("#f3ead8", 0.7), solid=False, visibleIf="pierres == 2", **spot("Prendre la pierre", 2.6))

# --------------------------------------------------------------------------- the pass, the ice
group("Le col et le glacier", 11000, 0, 0x38BDF8)
for i, (x, z, turn) in enumerate([(-90, -118, 200), (-78, -122, 230), (-104, -136, 330)]):
    N(f"troll{i + 1}_forme", "modeling/kitbash", shapes="\n".join(P.troll(100 + i * 10, gift=i == 0)), solid=False)
    N(f"troll{i + 1}", "game/unseen-mover", start=V(x, 0, z), turn=turn, speed=(4.2, 1.8, 1.8)[i], stopAt=(9.2, 10.5, 10.5)[i], radius=2.2, leash=(34, 20, 20)[i], onlyIf="trolls == 1", event="troll_touche" if i == 0 else "troll_autre")
    W(f"troll{i + 1}_forme.geometry", f"troll{i + 1}.geometry")
for i, (x, z) in enumerate([(-52, -149), (-34, -138), (-12, -154.5), (36.5, -187.5)]):
    thing(f"lanterne{i + 1}", x, z, P.lantern(), form=f"lanterne{i + 1}", glow=0, solid=False, when="near", radius=(4, 4, 4.5, 7)[i])
    plume(f"braises{i + 1}", "fireflies", x, z, 1.0, name=f"lanterne{i + 1}", power=0, radius=1.6, count=26, seed=i + 3)
N("grotte_glace", "modeling/cave-tunnel", solid=True, points="-11 -149.5 5.4, 4 -160 5.6, 14 -168 5.8, 34 -188 6.4, 46 -190.6 7.4, 58 -190 6.4, 80 -172 5.8, 92 -157 5.4", arc=225, lift=1.1, thickness=2.6, roughness=0.22, outer=0xDDECF5, inner=0x2F93D0, glow=0.5, shininess=90, seed=9)
thing("mur_cendre", 46, -194.6, P.ash_wall(), solid=True)
for i, (y, col) in enumerate([(0.75, "#e2dccd"), (1.75, "#4a4038"), (2.75, "#6f7176")]):
    thing(f"strate{i + 1}", 46, -193.6, P.ash_layer(y, col, 1.0), form=f"strate{i + 1}", glow=0.05, solid=False)
for i, (x, z, s) in enumerate([(26, -183, 1.0), (38, -193.4, 1.2), (57, -193.4, 1.1), (68, -180, 1.0), (8, -161, 0.9)]):
    thing(f"glaces{i}", x, z, P.crystals(20 + i, "#bfeaff", 9, s, 0.55), solid=False)
N("flocons", "game/weather", name="flocons", kind="snow", amount=0, count=14000, wind=V(9, 0, 5), size=1.1, speed=1.7)

# --------------------------------------------------------------------------- the fire
group("Le volcan", 12800, 0, 0xEF4444)
for i, (x, z) in enumerate([(105, -133.4), (109.1, -131.4), (113.2, -132.6), (117.2, -130)]):
    thing(f"gue{i}", x, z, P.stepping_stone(90 + i), up=-0.05)
for i, (x, z, s) in enumerate([(143, -96, 1.0), (137, -101, 0.7), (149, -90, 0.75)]):
    plume(f"fontaine{i}", "lava", x, z, 0.2, name="fontaines", size=s, seed=40 + i, count=300)
plume("fontaine_cratere", "lava", 184, -74, 5, name="fontaines", size=1.7, seed=50, count=420)
plume("panache", "smoke", 184, -74, 14, name="panache", size=1.4, seed=51, wind=V(3, 0, -1.5))
plume("braises_gue", "embers", 112, -132, 0.6, name="fontaines", radius=13, count=240, seed=52)
plume("vapeur_gue", "smoke", 124, -205, 2, name="fontaines", size=0.8, seed=53, colorA=0xC9C4C6, colorB=0xE2E0E2)
N("cendres_air", "game/weather", name="cendres", kind="ash", amount=0, count=2600, wind=V(1.2, 0, 0.6), seed=7)
thing("pierre_neuve", 207, -63, P.stone_pedestal("#ff6a2a", 1.5), solid=False, visibleIf="pierres == 4", **spot("Ramasser la pierre", 3.4, onlyIf="seen cratere"))
N("feu", "light/point", name="feu", location=V(120, 40, -118), color=0xFF6A24, intensity=0, distance=75, decay=1.6, castShadow=0)

# --------------------------------------------------------------------------- the warm shore
group("Le rivage tiède", 14400, 0, 0xFBBF24)
thing("cabane", 224, 126, P.cabin(), turn=-72, form="fenetres")
thing("table", 213, 129.4, P.picnic(), turn=30)
thing("tour_phare", 251, 159, P.lighthouse(), turn=-60, form="fenetres")
thing("phare_vue", 247, 153, name="phare", **spot("Regarder le phare", 5, again=False, then="think Le phare tourne même quand personne ne le regarde. Surtout quand personne ne le regarde."))
plume("vapeur_bassin", "steam", 205, 122, 0.4, radius=6, size=1.2, count=60, seed=60)
plume("embruns", "spray", 52, 93, 0.5, count=140, radius=4.2, size=1.3, seed=64)
plume("lucioles", "fireflies", 209, 126, 0.8, radius=11, count=60, seed=61)
N("sigrun", "game/avatar", name="sigrun", location=V(212.4, 0, 131.2), visible=0, turn=-130, backpack=False, size=0.94, coat=0x3F5F7F, trim=0xE8E0D0, trousers=0x4A3D36, boots=0x2E2723, hat=0xD9A13A, skin=0xE8BFA0, hair=0xE9E6E0)
N("lumiere_cabane", "light/point", name="lumiere_cabane", location=V(214, 8.2, 128), color=0xFFB066, intensity=4, distance=34, decay=1.5, castShadow=0)
N("lumiere_faille", "light/point", location=V(73.6, 9.4, 67), color=0xCFE9FF, intensity=16, distance=15, decay=1.5, castShadow=0)
N("lumiere_glace", "light/point", location=V(45, 36.4, -188.5), color=0x9ADAFF, intensity=30, distance=26, decay=1.4, castShadow=0)

# --------------------------------------------------------------------------- the living
group("Les vivants", 15800, 0, 0xEC4899)
N("renard", "game/creature", name="renard", mode="stay", species="fox", home=V(-30, 0, 208), distance=4.2, colorA=0xE8E4DE, colorB=0xFFFFFF, size=1.25, seed=4)
N("moutons", "game/creature", species="sheep", mode="wander", count=8, home=V(-50, 0, 146), range=13, shy=3.4, colorA=0xE9E3D6, colorB=0xCFC6B4, seed=2)
N("chevaux", "game/creature", species="horse", mode="wander", count=4, home=V(93, 0, 138), range=13, shy=0, colorA=0x7A4B2E, colorB=0xE5CFA3, variety=0.4, seed=7)
for i, (x, y, z, r, n, col, size) in enumerate([(-96, 26, 268, 34, 46, 0xF1F4F6, 1.0), (40, 30, 236, 60, 14, 0xF1F4F6, 1.1), (250, 15, 166, 22, 34, 0x24262B, 0.7), (56, 44, 74, 26, 12, 0xF1F4F6, 0.9), (-60, 62, -30, 40, 7, 0x1A1A1E, 1.3)]):
    N(f"oiseaux{i}", "game/birds", position=V(x, y, z), radius=r, count=n, height=9, color=col, size=size, seed=i + 1)
N("eclat", "modeling/kitbash", shapes="\n".join(P.shard()), solid=False)
N("eclats", "game/pickups", radius=1.7, height=0.95, items="""olivine 84 233
ponce -30 243.5
jaspe -47 229
surtarbrandur 44 214
zeolite 70.6 77 1.0
calcedoine 101 203
palagonite -126 58 1.2 ?
soufre -190 -31.4 1.3
rhyolite -161 -70
gabbro 78 -174.4 0.9 ?
obsidienne 226 -108
plume 247 163""")
W("eclat.geometry", "eclats.geometry")

# --------------------------------------------------------------------------- sound
group("Sons", 17000, 0, 0xF43F5E)
N("son_vent", "sound/ambience", name="son_vent", kind="wind", level=0.2)
N("son_blizzard", "sound/ambience", name="son_blizzard", kind="blizzard", level=0)
for id_, kind, x, y, z, lvl, a, b in [
    ("son_mer", "sea", 10, 2, 268, 0.6, 26, 120), ("son_mer2", "sea", 252, 2, 170, 0.4, 14, 80), ("son_chute", "waterfall", 52, 9, 88, 0.62, 10, 85), ("son_riviere", "river", 56, 5, 158, 0.34, 8, 42),
    ("son_soufre", "steam", -186, 9, -20, 0.6, 14, 60), ("son_boue", "mud", -197, 8, -10, 0.5, 5, 30), ("son_grotte", "cave", 46, 34, -188, 0.6, 24, 62), ("son_foyer", "fire", 212, 6, 128, 0.5, 5, 26),
]:
    N(id_, "sound/ambience", kind=kind, level=lvl, spatial=True, position=V(x, y, z), innerRadius=a, outerRadius=b)
N("son_lave", "sound/ambience", name="son_lave", kind="lava", level=0, spatial=True, position=V(118, 33, -124), innerRadius=16, outerRadius=130)

# --------------------------------------------------------------------------- music
group("Musique", 18200, 0, 0xFDA4AF)
M.score(N, W)
assert not M.check()

# --------------------------------------------------------------------------- the picture
group("L'image", 19800, 0, 0xF97316)
N("rendu", "render", timelineEnabled=False, frameCount=0, fps=60, resolutionPreset="16:9 (1920x1080)", msaa=4)

# frames behind each group
for i, (title, x, y, color) in enumerate(frames):
    n = _col[title]
    cols = max(1, -(-n // 6))
    nodes.append({"id": f"cadre{i}", "type": "utility/frame", "params": {"title": title, "color": color, "width": cols * 300 + 20, "height": 60 + min(6, n) * 210 + 20}, "position": {"x": x - 30, "y": y}})

# groups are laid out left to right, never overlapping
offset, shift = 0, {}
for title, x, y, _ in frames:
    shift[title] = offset - x
    offset += max(1, -(-_col[title] // 6)) * 300 + 140
i = 0
for title, *_ in frames:
    for _ in range(_col[title]):
        nodes[i]["position"]["x"] += shift[title]
        i += 1
for k, (title, *_) in enumerate(frames):
    nodes[i + k]["position"]["x"] += shift[title]

graph = {"nodes": nodes, "connections": wires, "keyframes": {}, "markers": [], "exposedParams": []}
empty = {"nodes": [], "connections": [], "keyframes": {}, "markers": [], "exposedParams": []}
project = {"canvases": [graph] + [empty] * 5, "activeCanvas": 0, "keyframeEasing": "arrival", "rotationModel": "modes"}
ids = [n["id"] for n in nodes]
assert len(ids) == len(set(ids)), "duplicate ids: " + str([i for i in ids if ids.count(i) > 1][:5])
known = set(ids)
for w in wires:
    assert w["fromNode"] in known and w["toNode"] in known, w["id"]
out = HERE.parent / "public/demos/demo_game_iceland.tsuji"
out.write_text(json.dumps(project, ensure_ascii=False, indent=1))
print(f"{out.name}: {len(nodes)} nodes, {len(wires)} wires, {out.stat().st_size // 1024} KB")
