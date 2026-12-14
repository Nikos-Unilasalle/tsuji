import { describe, expect, it } from "vitest";
import { compileSdfTree, sdfEvaluator, type SdfTree } from "./sdfTree";
import { alignSection, loftLeaf, loftSkin } from "./strokeLoft";
import { evaluateGraph } from "../evaluate";
import { DEFAULT_REGISTRY } from "../nodes/index";
import { GREASE_PENCIL_NODE } from "../nodes/greasePencil";
import { STROKES_TO_SDF_NODE } from "../nodes/strokesToSdf";
import type { Graph } from "../types";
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

describe("Loft speed", () => {
  const hat = [ring("a", 0, 0.6, 0, 48), ring("b", 0.5, 0.4, 0, 48), ring("c", 1.2, 0.05, 0, 48)];
  const dims = (t: SdfTree | null): number[] => {
    const grids: number[][] = [];
    const walk = (n: SdfTree | null): void => {
      if (!n) return;
      if (n.kind === "grid") grids.push([...n.grid.dims]);
      if (n.kind === "op") n.children.forEach(walk);
    };
    walk(t);
    return grids[0] ?? [];
  };

  it("a draft loft (playback) has an eighth of the voxels, much the same shape", () => {
    const full = loftLeaf(hat, 1, null)!, draft = loftLeaf(hat, 1, null, true)!;
    const count = (n: typeof full) => (n.kind === "grid" ? n.grid.dims.reduce((a, b) => a * b, 1) : 0);
    expect(count(draft)).toBeLessThan(count(full) / 5);
    const f = ev(full), d = ev(draft);
    for (const [x, y, z] of [[0, 0.25, 0], [0.5, 0.1, 0], [0, 1.4, 0], [0.9, 0.3, 0]]) expect(Math.abs(f(x, y, z) - d(x, y, z))).toBeLessThan(0.05);
  });

  it("the node drafts while playing and goes back to full when stopped", () => {
    const graph = {
      nodes: [
        { id: "gp", type: GREASE_PENCIL_NODE.type, position: { x: 0, y: 0 }, params: { ...GREASE_PENCIL_NODE.defaultParams, frames: [{ frame: 0, strokes: hat }] } },
        { id: "clay", type: STROKES_TO_SDF_NODE.type, position: { x: 0, y: 0 }, params: { ...STROKES_TO_SDF_NODE.defaultParams } },
      ],
      connections: [{ id: "w", fromNode: "gp", fromSocket: "geometry", toNode: "clay", toSocket: "geometry" }],
    } as unknown as Graph;
    const at = (isPlaying: boolean) => {
      const r = evaluateGraph(graph, DEFAULT_REGISTRY, { time: 0, step: 0, nodeId: "t", currentFrame: 0, fps: 30, isPlaying, sessionId: "loft-draft" } as never);
      return dims(((r.get("clay")?.geometry as { userData?: { sdfTree?: SdfTree } }) ?? {}).userData?.sdfTree ?? null);
    };
    const stopped = at(false);
    const playing = at(true);
    expect(playing[0]).toBeLessThan(stopped[0]);
    expect(at(false)).toEqual(stopped);
  });
});
