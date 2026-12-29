"""What the small game generators share: nodes, wires, groups, and a layout that draws itself.

A Sheet is one graph. Nodes are added section by section; each section becomes a frame, its nodes in columns, from what
is read to what is done with it.
"""
import json
import pathlib

ROOT = pathlib.Path(__file__).parent.parent
TALL = {"structure/group": 260, "structure/merge": 420, "math/expression": 330, "game/sky": 420, "physics/capsule-controller": 420, "rig/biped-motion": 420, "math/integrate": 200, "logic/compare": 130, "logic/boolean": 130, "io/keyboard": 130, "logic/counter": 180, "logic/trigger-zone": 220, "list/generate": 150, "math/distances": 180, "list/statistics": 200}


def V(x, y, z):
    return {"x": x, "y": y, "z": z}


# What the Tree node grows best: see docs/game-engine.md.
OAK = dict(species="cherry", seed=13, sizeScale=1.3, childCount=6, trunkHeight=3.4, trunkRadius=0.19, leavesPerBranch=7, leafSize=0.72, clumpRadius=1.9, leafColorA=0x3B6322, leafColorB=0x7A9A38)
LIME = dict(species="cherry", seed=29, sizeScale=1.15, childCount=6, trunkHeight=3.8, trunkRadius=0.17, leavesPerBranch=7, leafSize=0.66, clumpRadius=2, leafColorA=0x527C2C, leafColorB=0x97AC45)
BIRCH = dict(species="birch", seed=41, sizeScale=1.3, childCount=7, curvature=0.08, trunkHeight=4, trunkRadius=0.12, leavesPerBranch=8, leafSize=0.52, clumpRadius=2.1, leafColorA=0x5D8430, leafColorB=0xB1BE4C)
BUSH = dict(species="bush", seed=83, sizeScale=0.5, childCount=5, clumpsPerBranch=2, clumpRadius=1.9, leavesPerBranch=4, leafSize=0.55, radialSegments=4, leafColorA=0x456B2A, leafColorB=0x8DA645)


class Sheet:
    def __init__(self):
        self.nodes, self.wires, self.sections = [], [], []

    def section(self, title):
        self.sections.append((title, []))

    def add(self, id_, type_, **params):
        assert all(n["id"] != id_ for n in self.nodes), f"two nodes called {id_}"
        self.nodes.append({"id": id_, "type": type_, "params": {"name": id_.replace("_", " "), **params}, "position": {"x": 0, "y": 0}})
        if not self.sections:
            self.section("")
        self.sections[-1][1].append(id_)
        return id_

    def wire(self, source, target):
        (a, sa), (b, sb) = source.split(".", 1), target.split(".", 1)
        self.wires.append({"id": f"{source}->{target}", "fromNode": a, "fromSocket": sa, "toNode": b, "toSocket": sb})

    def formula(self, id_, formula, **letters):
        """An Expression; each letter is a wire, or a number."""
        self.add(id_, "math/expression", formula=formula, **{k: v for k, v in letters.items() if not isinstance(v, str)})
        for letter, source in letters.items():
            if isinstance(source, str):
                self.wire(source, f"{id_}.{letter}")

    def block(self, id_, at, size, colour, type_="object/box", **params):
        look = {"roughness": 0.9, "metalness": 0, **params}
        return self.add(id_, type_, location=V(*at), scale=V(*size), pivot=V(0, 0, 0), color=colour, **look)

    def merge(self, id_, parts, **params):
        self.add(id_, "structure/merge", **params)
        for i, part in enumerate(parts):
            self.wire(part if "." in part else f"{part}.geometry", f"{id_}.in{i}")
        return id_

    def picture(self, id_, name, repeat=1):
        """A photographed material of public/demos/textures (Poly Haven, CC0)."""
        repeat = repeat if isinstance(repeat, tuple) else (repeat, repeat)
        self.add(id_, "texture/image", filePath=f"demos/textures/{name}.jpg", uvScaleX=repeat[0], uvScaleY=repeat[1])

    def forest(self, points, kinds, bark=("bark", "bark_relief")):
        """Trees of several kinds on one list of points, each kind taking its share of them. `kinds`: name, how many
        of the points, scale from, scale to, what the Tree node is told. Returns what to wire a player's solids to."""
        for name, picture in zip(bark, ("bark", "bark_relief")):
            self.picture(name, picture, (2, 5))
        start, made = 0, []
        for i, (name, count, low, high, look) in enumerate(kinds):
            self.add(name, "object/tree", **{**dict(levels=3, trunkFlare=0.4, segments=3, radialSegments=5, leafLevels=2, foliageMode="clumps", clumpsPerBranch=3, canopyShade=0.5, lightDirection=V(0.5, 0.8, 0.4)), **look})
            self.merge(f"{name}_trunk", [f"{name}.trunk"], roughness=1, metalness=0, color=0xE9E6E0 if look["species"] == "birch" else 0xB8A898)
            self.wire(f"{bark[0]}.texture", f"{name}_trunk.texture")
            self.wire(f"{bark[1]}.texture", f"{name}_trunk.normal")
            self.merge(f"{name}_tree", [f"{name}_trunk", f"{name}.foliage"])
            self.add(f"{name}_places", "list/slice", start=start, count=count)
            self.wire(points, f"{name}_places.list")
            self.add(f"{name}_xyz", "list/split-vectors")
            self.wire(f"{name}_places.list", f"{name}_xyz.vectorList")
            self.add(f"{name}s", "structure/spawn", count=count, seed=3 + i, placement="pivot", alignToNormal=0, scaleMin=low, scaleMax=high, rotYVar=180)
            self.wire(f"{name}_tree.geometry", f"{name}s.items")
            for axis in "xyz":
                self.wire(f"{name}_xyz.{axis}List", f"{name}s.{axis}Values")
            start += count
            made.append(f"{name}s")
        return made

    def gather(self, id_, sources):
        self.add(id_, "list/group")
        for i, source in enumerate(sources):
            self.wire(source, f"{id_}.in{i}")

    def words(self, id_, text, at, size, colour, **params):
        """Letters that light themselves, about `size` high."""
        self.add(id_, "object/text", text=text, fontSize=64, depth=0.02, location=V(*at), scale=V(size, size, size), color=colour, shadeless=1, **params)

    def group(self, id_, inside, **params):
        """A group made of another Sheet: its "in" and "out" nodes are the boundary."""
        inside.lay(frames=False)
        sub = {"nodes": [{**n, "id": f"{id_}_{n['id']}"} for n in inside.nodes], "connections": [], "keyframes": {}, "markers": [], "exposedParams": []}
        for w in inside.wires:
            a, b = f"{id_}_{w['fromNode']}", f"{id_}_{w['toNode']}"
            sub["connections"].append({**w, "id": f"{a}.{w['fromSocket']}->{b}.{w['toSocket']}", "fromNode": a, "toNode": b})
        self.add(id_, "structure/group", **params)
        self.nodes[-1]["subgraph"] = sub

    def player(self, id_="player"):
        """The group the palette's Player is made of."""
        inside = json.loads((ROOT / "src/shared/graph/playerGroup.json").read_text())
        for n in inside["nodes"]:
            n["id"] = f"{id_}_{n['id']}"
        for c in inside["connections"]:
            c.update(fromNode=f"{id_}_{c['fromNode']}", toNode=f"{id_}_{c['toNode']}")
            c["id"] = f"{c['fromNode']}.{c['fromSocket']}->{c['toNode']}.{c['toSocket']}"
        self.add(id_, "structure/group")
        self.nodes[-1]["subgraph"] = {**inside, "keyframes": {}, "markers": [], "exposedParams": []}

    def lay(self, frames=True):
        by_id = {n["id"]: n for n in self.nodes}
        x = y = row = 0
        for title, ids in self.sections:
            depth = dict.fromkeys(ids, 0)
            # As many rounds as there are nodes at most: a loop would otherwise go on for ever.
            for _ in range(min(len(ids), 12)):
                for w in self.wires:
                    a, b = w["fromNode"], w["toNode"]
                    if a in depth and b in depth and ids.index(a) < ids.index(b):
                        depth[b] = max(depth[b], depth[a] + 1)
            columns = []
            for d in range(max(depth.values(), default=0) + 1):
                level = [i for i in ids if depth[i] == d]
                columns += [level[k:k + 5] for k in range(0, len(level), 5)]
            bottom = y
            for i, column in enumerate(columns):
                top = y + 80
                for name in column:
                    by_id[name]["position"] = {"x": x + 40 + i * 340, "y": top}
                    top += TALL.get(by_id[name]["type"], 290) + 50
                bottom = max(bottom, top)
            width = 40 + len(columns) * 340
            if frames:
                self.nodes.append({"id": f"frame{len(self.nodes)}", "type": "utility/frame", "params": {"title": title, "width": width, "height": bottom - y}, "position": {"x": x, "y": y}})
            row = max(row, bottom)
            x += width + 80
            if x > 4200:
                x, y, row = 0, row + 80, 0

    def graph(self):
        self.lay()
        return {"nodes": self.nodes, "connections": self.wires, "keyframes": {}, "markers": [], "exposedParams": []}

    def save(self, name):
        graph = self.graph()
        empty = {"nodes": [], "connections": [], "keyframes": {}, "markers": [], "exposedParams": []}
        like = json.loads((ROOT / "public/demos/demo_game_garden_door.tsuji").read_text())
        project = {**{k: v for k, v in like.items() if k != "canvases"}, "canvases": [graph] + [empty] * (len(like["canvases"]) - 1), "activeCanvas": 0}
        out = ROOT / "public/demos" / name
        out.write_text(json.dumps(project, ensure_ascii=False, separators=(",", ":")) + "\n")
        print(f"{name}: {len(self.nodes)} nodes, {len(self.wires)} wires, {out.stat().st_size // 1024} KB")
