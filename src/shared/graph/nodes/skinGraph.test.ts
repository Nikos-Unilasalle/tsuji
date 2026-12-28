import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { compileSdfTree, sdfEvaluator, type SdfTree } from "../mesh/sdfTree";
import { readSkeleton } from "../ik/skeletonEdit";
import { readRadii, skinGraphMesh, skinGraphTree, SKIN_GRAPH_NODE, SKIN_TEMPLATES } from "./skinGraph";
import { skeletonOp } from "../../three/skeletonEditor";
import { carriedSkinWeights } from "../ik/skinning";
import { SKIN_NODE } from "./skin";

const v = (x: number, y: number, z = 0) => new THREE.Vector3(x, y, z);
const opts = { blend: 0, symmetry: false, color: null };
const ev = (t: SdfTree) => sdfEvaluator(compileSdfTree(t));

describe("skin graph surface", () => {
  it("a bone is a round cone through both joints' balls", () => {
    const data = readSkeleton({ pointsList: [v(0, 0), v(1, 0)], parents: [-1, 0] });
    const d = ev(skinGraphTree(data, [0.3, 0.1], opts));
    expect(d(-0.3, 0, 0)).toBeCloseTo(0, 5); // behind the first joint, its radius away
    expect(d(1.1, 0, 0)).toBeCloseTo(0, 5); // past the second
    expect(d(0, 0, 0)).toBeCloseTo(-0.3, 5);
  });

  it("a lone joint is a ball", () => {
    const data = readSkeleton({ pointsList: [v(2, 1)], parents: [-1] });
    const tree = skinGraphTree(data, [0.25], opts);
    expect(tree.kind === "shape" && tree.shape).toBe("sphere");
    expect(ev(tree)(2, 1.25, 0)).toBeCloseTo(0, 6);
  });

  it("branches meet in one union, blended", () => {
    const data = readSkeleton({ pointsList: [v(0, 0), v(0, 1), v(-1, 1.5), v(1, 1.5)], parents: [-1, 0, 1, 1] });
    const tree = skinGraphTree(data, [0.2, 0.2, 0.1, 0.1], { ...opts, blend: 0.1 });
    expect(tree.kind).toBe("op");
    if (tree.kind === "op") {
      expect(tree.children.length).toBe(3);
      expect(tree.blend).toBe(0.1);
    }
  });

  it("symmetry mirrors one side onto the other", () => {
    const data = readSkeleton({ pointsList: [v(0.5, 0), v(1, 0)], parents: [-1, 0] });
    const d = ev(skinGraphTree(data, [0.1, 0.1], { ...opts, symmetry: true }));
    expect(d(-0.75, 0, 0)).toBeCloseTo(d(0.75, 0, 0), 6);
    expect(d(-0.75, 0, 0)).toBeLessThan(0);
  });

  it("reads radii padded and floored", () => {
    expect(readRadii([0.2, "x", -1], 4)).toEqual([0.2, 0.2, 0.001, 0.001]);
    expect(readRadii(undefined, 2)).toEqual([0.1, 0.1]);
  });

  it("starts as a limb with a radius per joint", () => {
    const p = SKIN_GRAPH_NODE.defaultParams as Record<string, unknown>;
    expect((p.radii as number[]).length).toBe((p.pointsList as unknown[]).length);
  });
});

describe("joint edits keep radii in step", () => {
  const node = () => ({ pointsList: [v(0, 0), v(0, 1), v(0, 2)], parents: [-1, 0, 1], names: ["A", "B", "C"], radii: [0.3, 0.2, 0.1] });

  it("a new joint takes its parent's radius", () => {
    expect(skeletonOp("add", node(), [1])!.params!.radii).toEqual([0.3, 0.2, 0.1, 0.2]);
  });

  it("splitting a bone averages its two ends", () => {
    const radii = skeletonOp("subdivide", node(), [2])!.params!.radii as number[];
    expect(radii.slice(0, 3)).toEqual([0.3, 0.2, 0.1]);
    expect(radii[3]).toBeCloseTo(0.15, 9);
  });

  it("deleting drops the deleted joints' radii", () => {
    expect(skeletonOp("delete", node(), [1])!.params!.radii).toEqual([0.3, 0.1]);
  });

  it("a mirrored copy keeps its source's radius", () => {
    const radii = skeletonOp("mirror", { ...node(), pointsList: [v(0, 0), v(1, 1), v(1, 2)] }, [2, 1])!.params!.radii;
    expect(radii).toEqual([0.3, 0.2, 0.1, 0.2, 0.1]);
  });

  it("a plain skeleton gains no radii", () => {
    const { radii: _drop, ...plain } = node();
    expect(skeletonOp("add", plain, [0])!.params!.radii).toBeUndefined();
  });
});

describe("skin graph mesh output", () => {
  const data = { points: [v(0, 0), v(0, 0.6), v(0.5, 1), v(0, 1.2)], parents: [-1, 0, 1, 1], names: ["a", "b", "c", "d"] };
  const radii = [0.2, 0.18, 0.07, 0.1];

  it("subdivides the cage, mostly quads", () => {
    const flat = skinGraphMesh(data, radii, { sides: 4, subdiv: 0, cap: "round", symmetry: false });
    const smooth = skinGraphMesh(data, radii, { sides: 4, subdiv: 2, cap: "round", symmetry: false });
    expect(flat.warnings).toEqual([]);
    expect(flat.mesh.faces.length).toBe(flat.cageFaces);
    // Catmull-Clark: every face of the cage becomes one quad per corner, twice over.
    expect(smooth.mesh.faces.every((f) => f.length === 4)).toBe(true);
    expect(smooth.mesh.faces.length).toBeGreaterThan(smooth.cageFaces * 12);
  });

  it("symmetry adds the mirrored arm and stays symmetric", () => {
    const m = skinGraphMesh(data, radii, { sides: 4, subdiv: 0, cap: "round", symmetry: true });
    const xs = m.mesh.positions.map((p) => p[0]);
    expect(Math.min(...xs)).toBeCloseTo(-Math.max(...xs), 6);
    expect(m.cageFaces).toBeGreaterThan(skinGraphMesh(data, radii, { sides: 4, subdiv: 0, cap: "round", symmetry: false }).cageFaces);
  });
});

describe("skin graph rig", () => {
  const ctx = (nodeId: string) => ({ time: 0, step: 0, nodeId });
  const arm = { pointsList: [v(0, 0), v(0, 1), v(0, 2)], parents: [-1, 0, 1], names: ["Root", "Mid", "Tip"], radii: [0.15, 0.12, 0.1] };
  const graph = (extra: Record<string, unknown>, id: string) => SKIN_GRAPH_NODE.evaluate({}, { ...SKIN_GRAPH_NODE.defaultParams, ...arm, ...extra }, ctx(id));

  it("publishes its joints as a rig and its weights on the mesh", () => {
    const out = graph({}, "sg-rig");
    const rig = (out.rig as THREE.Object3D).userData.rig;
    expect(rig.parents).toEqual([-1, 0, 1]);
    expect(rig.pose.map((p: THREE.Vector3) => p.y)).toEqual([0, 1, 2]);
    const geometry = (out.geometry as THREE.Mesh).geometry;
    const carried = carriedSkinWeights(geometry, [-1, 0, 1], 4);
    expect(carried).not.toBeNull();
    // Another rig's weights are not taken.
    expect(carriedSkinWeights(geometry, [-1, 0, 0], 4)).toBeNull();
    // Rigid ends: the tip cap follows the last bone alone.
    const pos = geometry.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      if (pos.getY(i) > 1.6) expect([carried!.indices[i * 4], carried!.weights[i * 4]]).toEqual([2, 1]);
    }
  });

  it("symmetry: the rig has the mirrored joints the body was built on", () => {
    const out = graph({ pointsList: [v(0, 0), v(0.5, 0.5), v(1, 0.5)], symmetry: true }, "sg-sym");
    const rig = (out.rig as THREE.Object3D).userData.rig;
    expect(rig.parents).toEqual([-1, 0, 1, 0, 3]);
    expect(rig.names.slice(3)).toEqual(["Mid (mirror)", "Tip (mirror)"]);
    expect(carriedSkinWeights((out.geometry as THREE.Mesh).geometry, rig.parents, 4)).not.toBeNull();
  });

  it("a Skin wired to Mesh and Rig binds with the built-in weights and leaves the body as built", () => {
    const out = graph({}, "sg-bind");
    const body = out.geometry as THREE.Mesh;
    const skinned = SKIN_NODE.evaluate({ geometry: body, rig: out.rig }, { ...SKIN_NODE.defaultParams, mode: "CPU" }, ctx("sg-skin")).geometry as THREE.Mesh;
    const a = body.geometry.attributes.position.array as Float32Array;
    const b = skinned.geometry.attributes.position.array as Float32Array;
    expect(b.length).toBe(a.length);
    expect(Math.max(...Array.from(a, (x, i) => Math.abs(x - b[i])))).toBeLessThan(1e-5);
  });

  it("a file saved in the old Pose mode opens at its rest pose", () => {
    const rest = arm.pointsList.map((p) => p.clone());
    const posed = [v(0, 0), v(0, 1), v(-1, 1)];
    const up = SKIN_GRAPH_NODE.upgradeParams!({ ...arm, mode: "Pose", restPoints: rest, pointsList: posed });
    expect(up.pointsList).toBe(rest);
    expect("mode" in up || "restPoints" in up).toBe(false);
    expect(SKIN_GRAPH_NODE.upgradeParams!({ ...arm, mode: "Edit", restPoints: [], pointsList: posed }).pointsList).toBe(posed);
  });
});

describe("skin graph templates", () => {
  const field = SKIN_GRAPH_NODE.dynamicParamFields!({ id: "t", type: SKIN_GRAPH_NODE.type, position: { x: 0, y: 0 }, params: SKIN_GRAPH_NODE.defaultParams } as never).find((f) => f.id === "template") as { presets: Record<string, Record<string, unknown>> };

  it.each(Object.keys(SKIN_TEMPLATES))("%s builds a clean body and rig", (id) => {
    const params = { ...SKIN_GRAPH_NODE.defaultParams, ...field.presets[id] };
    const data = readSkeleton(params);
    const built = skinGraphMesh(data, readRadii(params.radii, data.points.length), { sides: 4, subdiv: 2, cap: "round", symmetry: Boolean(params.symmetry) });
    expect(built.warnings).toEqual([]);
    expect(built.weights).toHaveLength(built.mesh.positions.length);
    const out = SKIN_GRAPH_NODE.evaluate({}, params, { time: 0, step: 0, nodeId: `tpl-${id}` });
    expect((out.rig as THREE.Object3D).userData.rig.parents.length).toBe(built.parents.length);
  });

  it.each(Object.keys(SKIN_TEMPLATES))("%s is one body at any Sides: limbs, tail and torso joined, not stuck in", (id) => {
    const params = { ...SKIN_GRAPH_NODE.defaultParams, ...field.presets[id] };
    const data = readSkeleton(params);
    const radii = readRadii(params.radii, data.points.length);
    // Subdivision keeps the pieces of the cage; 0 and 1 only differ by how the cage is sized.
    for (const subdiv of [0, 1]) {
      for (let sides = 4; sides <= 16; sides++) {
        const { mesh, warnings } = skinGraphMesh(data, radii, { sides, subdiv, cap: "round", symmetry: Boolean(params.symmetry) });
        const root = mesh.positions.map((_p, i) => i);
        const find = (i: number): number => (root[i] === i ? i : (root[i] = find(root[i])));
        for (const f of mesh.faces) for (const x of f) root[find(x)] = find(f[0]);
        expect({ sides, warnings, pieces: new Set(mesh.faces.map((f) => find(f[0]))).size }).toEqual({ sides, warnings: [], pieces: 1 });
        // Closed: every edge joins two faces.
        const edges = new Map<string, number>();
        for (const f of mesh.faces) f.forEach((x, k) => {
          const y = f[(k + 1) % f.length];
          const e = x < y ? `${x}_${y}` : `${y}_${x}`;
          edges.set(e, (edges.get(e) ?? 0) + 1);
        });
        expect([...edges.values()].every((c) => c === 2)).toBe(true);
      }
    }
  });
});
