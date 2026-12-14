import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { compileSdfTree, sdfEvaluator, sdfTreeSignature, type SdfTree } from "./sdfTree";
import { countRecords, simplifyTube, strokesToSdfTree, STROKE_RADIUS_PER_WIDTH, tubeSamples, type StrokeSdfOptions } from "./strokeSdf";
import type { GreaseStroke, StrokePoint } from "../nodes/greasePencil";
import { STROKES_TO_SDF_NODE } from "../nodes/strokesToSdf";
import { GREASE_PENCIL_NODE } from "../nodes/greasePencil";

const opts: StrokeSdfOptions = { blend: 0, carveBlend: 0, radiusScale: 1, tolerance: 0, budget: 256, useStrokeColor: true, color: null };
const ev = (t: SdfTree) => sdfEvaluator(compileSdfTree(t));
const pt = (x: number, y: number, pressure = 1): StrokePoint => ({ x, y, z: 0, pressure });
/** A straight stroke along x from x0 to x1, `n` points, width 10 → radius 0.2 at full pressure. */
const line = (x0: number, x1: number, n: number, extra: Partial<GreaseStroke> = {}, y = 0): GreaseStroke => ({
  id: `s${x0}${x1}${y}`,
  points: Array.from({ length: n }, (_, i) => pt(x0 + ((x1 - x0) * i) / (n - 1), y)),
  width: 10,
  color: "#ff0000",
  ...extra,
});

describe("strokes to SDF", () => {
  it("a stroke is a tube as thick as the ribbon: width × 0.02 × pressure", () => {
    const s = line(0, 1, 5);
    s.points[4].pressure = 0.5;
    const samples = tubeSamples(s, 1);
    expect(samples[0].r).toBeCloseTo(10 * STROKE_RADIUS_PER_WIDTH, 9);
    expect(samples[4].r).toBeCloseTo(0.1, 9);
    const d = ev(strokesToSdfTree([s], opts).tree!);
    expect(d(0, 0.2, 0)).toBeCloseTo(0, 4); // on the surface above the first point
    expect(d(1.1, 0, 0)).toBeCloseTo(0, 4); // past the thinner end
    expect(d(0.5, 0, 0)).toBeLessThan(-0.1);
  });

  it("simplification drops collinear points but keeps a corner and a radius change", () => {
    const straight = tubeSamples(line(0, 1, 50), 1);
    expect(simplifyTube(straight, 0.1)).toHaveLength(2);
    const corner = tubeSamples({ id: "c", width: 10, points: [pt(0, 0), pt(0.5, 0), pt(1, 0), pt(1, 0.5), pt(1, 1)] }, 1);
    expect(simplifyTube(corner, 0.1).map((s) => [s.p.x, s.p.y])).toEqual([[0, 0], [1, 0], [1, 1]]);
    const swell = tubeSamples({ id: "w", width: 10, points: [pt(0, 0, 0.2), pt(0.5, 0, 1), pt(1, 0, 0.2)] }, 1);
    expect(simplifyTube(swell, 0.1)).toHaveLength(3);
  });

  it("a carve stroke digs into what was drawn before it and paints nothing", () => {
    const clay = line(-1, 1, 3);
    const carve = line(0, 0.001, 2, { clay: { op: "subtract" }, width: 5 }); // a ball of radius 0.1 at the origin
    const r = strokesToSdfTree([clay, carve], opts);
    expect(r.tree).toMatchObject({ kind: "op", op: "subtract" });
    const d = ev(r.tree!);
    expect(d(0, 0, 0)).toBeGreaterThan(0); // hollowed
    expect(d(0.5, 0, 0)).toBeLessThan(0);
    const carvers: SdfTree[] = [];
    const walk = (t: SdfTree) => (t.kind === "op" ? t.children.forEach(walk) : t.kind === "shape" && t.color === null && carvers.push(t));
    walk(r.tree!);
    expect(carvers.length).toBeGreaterThan(0);
  });

  it("a carve stroke before any clay is left out and counted", () => {
    const r = strokesToSdfTree([line(0, 1, 3, { clay: { op: "subtract" } }), line(0, 1, 3, {}, 1)], opts);
    expect(r.idleCarves).toBe(1);
    expect(r.tree).not.toBeNull();
    expect(ev(r.tree!)(0.5, 0, 0)).toBeGreaterThan(0); // the carve never happened: nothing was there
  });

  it("strokes of one kind share one combine node, so the tree stays shallow", () => {
    const strokes = Array.from({ length: 40 }, (_, i) => line(0, 1, 2, {}, i));
    const r = strokesToSdfTree(strokes, { ...opts, blend: 0.05 });
    expect(r.tree).toMatchObject({ kind: "op", op: "union", blend: 0.05 });
    expect((r.tree as { children: unknown[] }).children).toHaveLength(40);
  });

  it("loosens simplification until the drawing fits the record budget", () => {
    // Wavy strokes: plenty of points that matter at a tight tolerance.
    const wavy = (y: number): GreaseStroke => ({
      id: `w${y}`,
      width: 4,
      points: Array.from({ length: 200 }, (_, i) => pt(i * 0.02, y + 0.15 * Math.sin(i * 0.3))),
    });
    const strokes = [0, 1, 2, 3, 4].map(wavy);
    const tight = strokesToSdfTree(strokes, { ...opts, tolerance: 0.01, budget: 100000 });
    expect(tight.records).toBeGreaterThan(256);
    const fit = strokesToSdfTree(strokes, { ...opts, tolerance: 0.01, budget: 256 });
    expect(fit.records).toBeLessThanOrEqual(256);
    expect(fit.overBudget).toBe(false);
    expect(fit.tolerance).toBeGreaterThan(0.01);
    expect(countRecords(fit.tree!)).toBe(fit.records);
    expect(compileSdfTree(fit.tree!).count).toBe(fit.records);
  });

  it("the same drawing gives the same signature (a held keyframe recompiles nothing)", () => {
    const a = strokesToSdfTree([line(0, 1, 9)], { ...opts, tolerance: 0.15 }).tree!;
    const b = strokesToSdfTree([line(0, 1, 9)], { ...opts, tolerance: 0.15 }).tree!;
    expect(sdfTreeSignature(a)).toBe(sdfTreeSignature(b));
  });

  it("closed strokes loop back to their start; lone points are balls", () => {
    const loop = tubeSamples({ id: "l", width: 10, closed: true, points: [pt(0, 0), pt(1, 0), pt(1, 1)] }, 1);
    expect(loop).toHaveLength(4);
    expect(loop[3].p.equals(loop[0].p)).toBe(true);
    const dot = strokesToSdfTree([{ id: "d", width: 10, points: [pt(0, 0), pt(0, 0)] }], opts).tree!;
    expect(dot).toMatchObject({ kind: "shape", shape: "sphere" });
  });

  it("stroke colours paint the clay, in linear RGB", () => {
    const t = strokesToSdfTree([line(0, 1, 2)], opts).tree!;
    expect(t).toMatchObject({ kind: "shape", color: [1, 0, 0] });
    const plain = strokesToSdfTree([line(0, 1, 2)], { ...opts, useStrokeColor: false, color: [0.5, 0.5, 0.5] }).tree!;
    expect(plain).toMatchObject({ color: [0.5, 0.5, 0.5] });
  });
});

describe("Strokes to SDF node", () => {
  const run = (geometry: unknown) =>
    STROKES_TO_SDF_NODE.evaluate({ geometry }, { ...STROKES_TO_SDF_NODE.defaultParams }, { nodeId: `n${Math.random()}` } as never) as Record<string, unknown>;

  it("reads the Grease Pencil group's strokes and sits where the group is", () => {
    const group = new THREE.Group();
    group.matrix.makeTranslation(2, 0, 0);
    group.userData.greaseStrokes = [line(0, 1, 5)];
    const out = run(group);
    const mesh = out.geometry as THREE.Mesh;
    expect(mesh.userData.sdfTree).toBeTruthy();
    expect(mesh.matrix.elements[12]).toBe(2);
  });

  it("Show Strokes off hides the drawing, not the clay made from it", () => {
    const nodeId = `gp${Math.random()}`;
    const evalGp = (showStrokes: boolean) => {
      const gp = GREASE_PENCIL_NODE.evaluate(
        {},
        { ...GREASE_PENCIL_NODE.defaultParams, showStrokes, frames: [{ frame: 0, strokes: [line(0, 1, 5)] }] },
        { nodeId, currentFrame: 0 } as never,
      ) as { geometry: THREE.Group };
      // What the evaluator does right after: the Visible socket sets the group.
      gp.geometry.visible = true;
      return gp.geometry;
    };
    const shown = (g: THREE.Object3D) => {
      let any = false;
      g.traverseVisible((o) => {
        if (o instanceof THREE.Mesh) any = true;
      });
      return any;
    };
    expect(shown(evalGp(true))).toBe(true);
    // The panel's checkbox stores 0/1.
    expect(shown(evalGp(0 as never))).toBe(false);
    expect(shown(evalGp(1 as never))).toBe(true);
    const hidden = evalGp(false);
    expect(shown(hidden)).toBe(false);
    expect((run(hidden).geometry as THREE.Mesh).userData.sdfTree).toBeTruthy();
    expect(shown(evalGp(true))).toBe(true);
  });

  it("outputs nothing without strokes", () => {
    expect(run(null).geometry).toBeNull();
    const empty = new THREE.Group();
    empty.userData.greaseStrokes = [];
    expect(run(empty).geometry).toBeNull();
  });
});
