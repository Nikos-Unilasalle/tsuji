import { describe, expect, it } from "vitest";
import { compileSdfTree, sdfEvaluator, type SdfTree } from "./sdfTree";
import { alignSection, loftSkin } from "./strokeLoft";
import { strokesToSdfTree, type StrokeSdfOptions } from "./strokeSdf";
import type { GreaseStroke, StrokePoint } from "../nodes/greasePencil";

const opts: StrokeSdfOptions = { blend: 0, carveBlend: 0, radiusScale: 1, tolerance: 0, budget: 256, useStrokeColor: true, color: null };
const pt = (x: number, y: number, z: number): StrokePoint => ({ x, y, z, pressure: 1 });
const ev = (t: SdfTree) => sdfEvaluator(compileSdfTree(t));

/** A ring of radius r round the y axis at height y, starting at angle a0, n points. */
const ring = (id: string, y: number, r: number, a0 = 0, n = 24, reverse = false): GreaseStroke => {
  const points = Array.from({ length: n }, (_, i) => {
    const a = a0 + ((reverse ? -1 : 1) * i * 2 * Math.PI) / n;
    return pt(r * Math.cos(a), y, r * Math.sin(a));
  });
  return { id, points, closed: true, width: 4, clay: { mode: "loft" } };
};
/** An open stroke along x at height y, depth z. */
const line = (id: string, y: number, z = 0, reverse = false): GreaseStroke => {
  const xs = [-1, -0.5, 0, 0.5, 1];
  return { id, points: (reverse ? xs.reverse() : xs).map((x) => pt(x, y, z)), width: 10, clay: { mode: "loft" } };
};

describe("Loft strokes", () => {
  it("rings loft into a capped solid: inside between them, outside past the end rings", () => {
    const r = strokesToSdfTree([ring("a", 0, 0.5), ring("b", 1, 0.5), ring("c", 2, 0.3)], opts);
    expect(r.lofts).toBe(1);
    expect(r.tree).toMatchObject({ kind: "grid" });
    const d = ev(r.tree!);
    expect(d(0, 0.5, 0)).toBeLessThan(-0.3); // deep inside the barrel
    expect(d(0, 1.8, 0)).toBeLessThan(0); // narrowing to the last ring
    expect(d(0, 2.3, 0)).toBeGreaterThan(0); // capped: nothing past it
    expect(d(0.8, 0.5, 0)).toBeGreaterThan(0.2);
  });

  it("open strokes loft into a sheet as thick as the pen, not a solid", () => {
    const r = strokesToSdfTree([line("a", 0), line("b", 1, 0.2)], opts);
    const d = ev(r.tree!);
    expect(d(0, 0.5, 0.1)).toBeLessThan(0); // on the sheet
    expect(d(0, 0.5, 0.1 + 0.5)).toBeGreaterThan(0.25); // off it, in front (the sheet leans back: ~0.49 to its middle, minus 0.2)
    // Thickness: width 10 → radius 0.2, so ~0.2 either side.
    expect(d(0, 0.5, 0.1 + 0.3)).toBeGreaterThan(0);
  });

  it("aligns sections so the skin does not twist: reversed strokes and shifted rings", () => {
    const flipped = loftSkin([line("a", 0), line("b", 1, 0, true)], 1)!;
    const n = flipped.mesh.positions.length / 2;
    expect(flipped.mesh.positions[n][0]).toBeCloseTo(flipped.mesh.positions[0][0], 6); // re-reversed
    const a = ring("a", 0, 1).points;
    const turned = alignSection(a, ring("b", 0, 1, Math.PI / 2, 24, true).points, true);
    expect(turned.every((p, i) => Math.hypot(p.x - a[i].x, p.z - a[i].z) < 1e-9)).toBe(true);
  });

  it("a lone Loft stroke is a tube; Loft runs stop at a change of role", () => {
    expect(strokesToSdfTree([line("a", 0)], opts)).toMatchObject({ lofts: 0, tree: { kind: "op" } });
    const carve = { ...line("c", 0.5), clay: { mode: "loft" as const, op: "subtract" as const } };
    const r = strokesToSdfTree([ring("a", 0, 0.5), ring("b", 1, 0.5), carve, { ...carve, id: "d", points: line("d", 0.6).points }], opts);
    expect(r.lofts).toBe(2); // the solid, then the carved sheet
    expect(r.tree).toMatchObject({ kind: "op", op: "subtract" });
  });

  it("an unchanged run keeps its leaf (held frames recompile nothing)", () => {
    const strokes = [ring("a", 0, 0.5), ring("b", 1, 0.5)];
    expect(strokesToSdfTree(strokes, opts).tree).toBe(strokesToSdfTree(strokes, opts).tree);
  });
});
