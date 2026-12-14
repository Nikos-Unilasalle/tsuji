import { describe, expect, it } from "vitest";
import { compileSdfTree, sdfEvaluator, type SdfTree } from "./sdfTree";
import { teddyAxis, thin } from "./strokeTeddy";
import { strokesToSdfTree, type StrokeSdfOptions } from "./strokeSdf";
import type { GreaseStroke } from "../nodes/greasePencil";

const opts: StrokeSdfOptions = { blend: 0, carveBlend: 0, radiusScale: 1, tolerance: 0.1, budget: 256, useStrokeColor: true, color: null, fillMethod: "teddy" };
const outline = (id: string, pts: [number, number][]): GreaseStroke => ({ id, closed: true, width: 4, points: pts.map(([x, y]) => ({ x, y, z: 0, pressure: 1 })) });
const disc = outline("disc", Array.from({ length: 48 }, (_, i) => [Math.cos((i / 48) * 2 * Math.PI), Math.sin((i / 48) * 2 * Math.PI)]));
const rect = outline("rect", [[-2, -0.5], [2, -0.5], [2, 0.5], [-2, 0.5]]);
const ell = outline("L", [[0, 0], [3, 0], [3, 1], [1, 1], [1, 3], [0, 3]]);
const ev = (t: SdfTree) => sdfEvaluator(compileSdfTree(t));

describe("Teddy fill", () => {
  it("thins a filled block down to a one-pixel line", () => {
    const nu = 12, nv = 5;
    const mask = new Uint8Array(nu * nv);
    for (let j = 1; j < 4; j++) for (let i = 1; i < 11; i++) mask[i + nu * j] = 1;
    thin(mask, nu, nv);
    const rows = new Set<number>();
    mask.forEach((m, k) => m && rows.add(Math.floor(k / nu)));
    expect(rows.size).toBe(1);
  });

  it("a disc is one ball as big as the disc: a sphere", () => {
    const axis = teddyAxis(disc)!;
    expect(axis.chains).toHaveLength(1);
    expect(axis.chains[0]).toHaveLength(1);
    expect(axis.chains[0][0].r).toBeCloseTo(1, 1);
    const d = ev(strokesToSdfTree([disc], opts).tree!);
    expect(d(0, 0, 0)).toBeCloseTo(-1, 1);
    expect(d(0, 0, 1)).toBeCloseTo(0, 1); // as deep as it is wide: round
  });

  it("a long rectangle is a capsule along its long side; its corners are pruned", () => {
    const axis = teddyAxis(rect)!;
    expect(axis.chains).toHaveLength(1);
    const chain = axis.chains[0];
    expect(Math.abs(chain[0].p.x - chain[chain.length - 1].p.x)).toBeGreaterThan(2.5);
    expect(chain.every((b) => Math.abs(b.p.y) < 0.1 && Math.abs(b.r - 0.5) < 0.1)).toBe(true);
    const d = ev(strokesToSdfTree([rect], opts).tree!);
    expect(d(0, 0, 0)).toBeCloseTo(-0.5, 1);
    expect(d(0, 0, 0.6)).toBeGreaterThan(0);
  });

  it("an L has a branch per arm, meeting at the corner; no stubs left", () => {
    const axis = teddyAxis(ell)!;
    const long = axis.chains.filter((c) => c.length > 5);
    expect(long).toHaveLength(2);
    expect(axis.chains.length).toBeLessThanOrEqual(3);
    const d = ev(strokesToSdfTree([ell], opts).tree!);
    expect(d(2.5, 0.5, 0)).toBeLessThan(-0.3); // in an arm
    expect(d(0.5, 2.5, 0)).toBeLessThan(-0.3);
    expect(d(2, 2, 0)).toBeGreaterThan(0); // the notch stays empty
  });

  it("makes no grid: Teddy fills are shapes only, not counted as fills", () => {
    const r = strokesToSdfTree([disc, rect, ell, outline("d2", [[5, 5], [6, 5], [6, 6], [5, 6]]), outline("d3", [[8, 8], [9, 8], [9, 9]])], opts);
    expect(r.fills).toBe(0);
    const grids: SdfTree[] = [];
    const walk = (t: SdfTree): void => {
      if (t.kind === "grid") grids.push(t);
      else if (t.kind === "op") t.children.forEach(walk);
      else if (t.kind === "domain") walk(t.child);
    };
    walk(r.tree!);
    expect(grids).toHaveLength(0);
  });
});
