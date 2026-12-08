import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { compileSdfTree, sdfEvaluator, type SdfTree } from "../mesh/sdfTree";
import { readSkeleton } from "../ik/skeletonEdit";
import { readRadii, skinGraphMesh, skinGraphTree, SKIN_GRAPH_NODE } from "./skinGraph";
import { skeletonOp } from "../../three/skeletonEditor";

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
