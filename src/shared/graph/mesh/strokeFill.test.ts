import { describe, expect, it } from "vitest";
import { compileSdfTree, sdfEvaluator, type SdfTree } from "./sdfTree";
import { fillLeaf } from "./strokeFill";
import { strokeMode, strokesToSdfTree, type StrokeSdfOptions } from "./strokeSdf";
import { polygonizeSdfTree, sdfTreeJobFor } from "../offthread/sdfTreeMesh";
import type { GreaseStroke, StrokePoint } from "../nodes/greasePencil";

const ev = (t: SdfTree) => sdfEvaluator(compileSdfTree(t));
const circle = (r: number, n = 96, cx = 0, cy = 0): StrokePoint[] => Array.from({ length: n }, (_, i) => ({ x: cx + r * Math.cos((i / n) * 2 * Math.PI), y: cy + r * Math.sin((i / n) * 2 * Math.PI), z: 0, pressure: 1 }));
const disc = (r: number, extra: Partial<GreaseStroke> = {}): GreaseStroke => ({ id: `d${r}`, points: circle(r), closed: true, width: 4, color: "#ffffff", ...extra });
const opts: StrokeSdfOptions = { blend: 0, carveBlend: 0, radiusScale: 1, tolerance: 0.4, budget: 256, useStrokeColor: true, color: null, fillDepth: 1 };

describe("fill strokes", () => {
  it("a disc at depth 1 inflates to a ball", () => {
    const leaf = fillLeaf(disc(1), { depth: 1 }, null)!;
    const d = ev(leaf.node);
    const R = leaf.inradius;
    expect(R).toBeGreaterThan(0.9);
    expect(R).toBeCloseTo(1, 1);
    expect(d(0, 0, 0)).toBeLessThan(-0.5);
    for (const [x, y, z] of [[R, 0, 0], [0, -R, 0], [0, 0, R], [0, 0, -R], [R / Math.SQRT2, 0, R / Math.SQRT2]]) expect(Math.abs(d(x, y, z))).toBeLessThan(0.03);
    expect(d(1.3, 0, 0)).toBeGreaterThan(0.2);
  });

  it("depth sets the height: 0.4 makes a flat cushion as wide as the outline", () => {
    const d = ev(fillLeaf(disc(1), { depth: 0.4 }, null)!.node);
    expect(d(0, 0, 0.3)).toBeLessThan(0);
    expect(d(0, 0, 0.5)).toBeGreaterThan(0);
    expect(d(0.8, 0, 0)).toBeLessThan(0);
  });

  it("the field stays a distance bound (1-Lipschitz) inside its grid, at any depth", () => {
    for (const depth of [0.3, 1, 2]) {
      const d = ev(fillLeaf({ id: "sq", closed: true, points: [[-1, -0.5], [1, -0.5], [1, 0.5], [-1, 0.5]].map(([x, y]) => ({ x, y, z: 0, pressure: 1 })) }, { depth }, null)!.node);
      let s = 9;
      const rnd = () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
      // Inside the grid (its box covers the outline and ± depth × 0.5): outside it, the grid sampler adds the distance to its box.
      const inside = () => [rnd() * 2 - 1, rnd() - 0.5, (rnd() * 2 - 1) * depth * 0.45];
      for (let i = 0; i < 3000; i++) {
        const p = inside(), q = p.map((v, k) => Math.max(-[1, 0.5, depth * 0.45][k], Math.min([1, 0.5, depth * 0.45][k], v + (rnd() - 0.5) * 0.05)));
        const gap = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
        expect(Math.abs(d(p[0], p[1], p[2]) - d(q[0], q[1], q[2]))).toBeLessThanOrEqual(gap * 1.0001 + 1e-6);
      }
    }
  });

  it("holes go through", () => {
    const d = ev(fillLeaf(disc(1, { holes: [circle(0.35)] }), { depth: 1 }, null)!.node);
    expect(d(0, 0, 0)).toBeGreaterThan(0);
    expect(d(0.68, 0, 0)).toBeLessThan(0);
  });

  it("works in any plane: an outline drawn flat on the ground inflates up and down", () => {
    const ground: GreaseStroke = { id: "g", closed: true, points: circle(1).map((p) => ({ x: p.x, y: 2, z: p.y, pressure: 1 })) };
    const d = ev(fillLeaf(ground, { depth: 1 }, null)!.node);
    expect(d(0, 2, 0)).toBeLessThan(-0.5);
    expect(Math.abs(d(0, 2.93, 0))).toBeLessThan(0.05);
    expect(d(0, 4, 0)).toBeGreaterThan(0.9);
  });

  it("nothing to fill: too few points or no area", () => {
    expect(fillLeaf({ id: "a", points: circle(1).slice(0, 2) }, { depth: 1 }, null)).toBeNull();
    expect(fillLeaf({ id: "b", points: [0, 1, 2, 3].map((i) => ({ x: i, y: 0, z: 0, pressure: 1 })) }, { depth: 1 }, null)).toBeNull();
  });

  it("closed or filled strokes default to Fill; the stroke's own mode wins", () => {
    expect(strokeMode({ id: "1", points: [], closed: true })).toBe("fill");
    expect(strokeMode({ id: "2", points: [], fill: true })).toBe("fill");
    expect(strokeMode({ id: "3", points: [] })).toBe("tube");
    expect(strokeMode({ id: "4", points: [], fill: true, clay: { mode: "tube" } })).toBe("tube");
    expect(strokeMode({ id: "5", points: [], clay: { mode: "fill" } })).toBe("fill");
  });

  it("a drawing mixes fills and tubes; a carving fill digs; an open Fill stroke falls back to a tube", () => {
    const body = disc(1, { color: "#ff0000" });
    const hole = disc(0.3, { id: "h", clay: { op: "subtract" } });
    const arm: GreaseStroke = { id: "arm", width: 10, points: [{ x: 0.8, y: 0, z: 0, pressure: 1 }, { x: 2, y: 0, z: 0, pressure: 1 }] };
    const scribble: GreaseStroke = { id: "s", width: 10, clay: { mode: "fill" }, points: [{ x: 0, y: 2, z: 0, pressure: 1 }, { x: 1, y: 2, z: 0, pressure: 1 }] };
    const r = strokesToSdfTree([body, hole, arm, scribble], opts);
    expect(r.fills).toBe(2);
    const d = ev(r.tree!);
    expect(d(0, 0, 0)).toBeGreaterThan(0); // carved through the middle
    expect(d(0.6, 0, 0)).toBeLessThan(0);
    expect(d(1.8, 0, 0)).toBeLessThan(0); // the arm
    expect(d(0.5, 2, 0)).toBeLessThan(0); // the scribble, as a tube
    const grids: SdfTree[] = [];
    const walk = (t: SdfTree) => (t.kind === "op" ? t.children.forEach(walk) : t.kind === "grid" && grids.push(t));
    walk(r.tree!);
    expect(grids.map((g) => (g as { color: unknown }).color)).toEqual([[1, 0, 0], null]);
  });

  it("an unchanged fill keeps its grid (signature and GPU upload stay cached)", () => {
    const s = disc(1);
    const grid = (t: SdfTree) => (t.kind === "grid" ? t.grid : null);
    const a = grid(strokesToSdfTree([s], opts).tree!);
    const b = grid(strokesToSdfTree([s], opts).tree!);
    expect(a).not.toBeNull();
    expect(b).toBe(a);
    const c = grid(strokesToSdfTree([s], { ...opts, fillDepth: 0.5 }).tree!);
    expect(c).not.toBe(a);
  });

  it("meshes", () => {
    const tree = strokesToSdfTree([disc(1)], opts).tree!;
    const mesh = polygonizeSdfTree(sdfTreeJobFor(tree, 48, 0));
    expect(mesh.count).toBeGreaterThan(500);
    const b = mesh.bounds;
    expect(b[3] - b[0]).toBeGreaterThan(1.8); // ~2 wide
    expect(b[5] - b[2]).toBeGreaterThan(1.6); // and ~2 deep: a ball, not a disc
  });
});
