import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { compileSdfTree, SDF_RECORD, sdfEvaluator, sdfTreeBounds, type SdfShapeKind, type SdfShapeNode, type SdfTree } from "../graph/mesh/sdfTree";
import { guardedField } from "./sdfRaymarchGuards.fixtures";
import { guardedOperands, sdfFieldGlsl } from "./sdfRaymarch";
import { strokeBenchTree } from "./sdfRaymarchBench";

/*
 * The combine guards (sdfTree.ts writeGuard, sdfRaymarch.ts unrolled): the
 * GPU field skips a combine's right operand where its box bound shows it
 * cannot matter. Replayed on the CPU (sdfRaymarchGuards.fixtures.ts): the
 * field must never exceed the full one (marching never overshoots), and
 * must equal it to the bit near the surface, where hits and normals are
 * taken.
 */

/** The bench's hit tolerance for a tree: 2e-4 of its diagonal (sdfRaymarch.ts uSdfEps). */
function epsOf(tree: SdfTree): number {
  const b = sdfTreeBounds(tree)!;
  return Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]) * 2e-4;
}

/** Checks the guarded field against the full one at `points`; returns how many were near the surface. */
function expectSafeAndExactNearSurface(tree: SdfTree, points: number[][]): { near: number; skipped: number } {
  const program = compileSdfTree(tree);
  const eps = epsOf(tree);
  const full = sdfEvaluator(program);
  const field = guardedField(program, eps);
  let near = 0;
  for (const [x, y, z] of points) {
    const want = full(x, y, z);
    const got = field.at(x, y, z);
    expect(got).toBeLessThanOrEqual(want + 1e-12);
    if (Math.abs(want) <= 20 * eps) {
      near++;
      expect(got).toBe(want);
    }
  }
  return { near, skipped: field.skipped() };
}

/** Points along the surface: random points pulled onto it by a few Newton steps of the full field. */
function surfacePoints(tree: SdfTree, n: number, seed: number, lo: number[], hi: number[]): number[][] {
  const f = sdfEvaluator(compileSdfTree(tree));
  const h = 1e-4;
  return randomPoints(n, seed, lo, hi).map(([x, y, z]) => {
    for (let s = 0; s < 8; s++) {
      const d = f(x, y, z);
      const g = [f(x + h, y, z) - f(x - h, y, z), f(x, y + h, z) - f(x, y - h, z), f(x, y, z + h) - f(x, y, z - h)].map((v) => v / (2 * h));
      const l2 = g[0] * g[0] + g[1] * g[1] + g[2] * g[2] || 1;
      x -= (d * g[0]) / l2;
      y -= (d * g[1]) / l2;
      z -= (d * g[2]) / l2;
    }
    return [x, y, z];
  });
}

function randomPoints(n: number, seed: number, lo: number[], hi: number[]): number[][] {
  let s = seed;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  return Array.from({ length: n }, () => [0, 1, 2].map((k) => lo[k] + (hi[k] - lo[k]) * rnd()));
}

const at = (x: number, y: number, z: number, s = 1, rot = 0): number[] => new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(rot, rot * 0.7, 0)), new THREE.Vector3(s, s, s)).elements;
const shape = (kind: SdfShapeKind, matrix: number[], size: [number, number, number], round = 0): SdfShapeNode => ({ kind: "shape", shape: kind, size, round, matrix, color: null });

describe("SDF combine guards", () => {
  it("a stroke drawing: never above the full field, equal to the bit near the surface", () => {
    const tree = strokeBenchTree(10);
    expect(guardedOperands(compileSdfTree(tree)).size).toBeGreaterThan(10);
    const lo = [-3, -1, -2], hi = [3, 3.5, 2];
    const r = expectSafeAndExactNearSurface(tree, [...randomPoints(3000, 7, lo, hi), ...surfacePoints(tree, 500, 3, lo, hi)]);
    expect(r.near).toBeGreaterThan(400);
    expect(r.skipped).toBeGreaterThan(3000); // and it does skip, a lot
  });

  it("blends, carving, rotated and scaled shapes: never above the full field, equal near the surface", () => {
    const blob: SdfTree & { kind: "op" } = {
      kind: "op",
      op: "union",
      blend: 0.3,
      children: [shape("sphere", at(0, 0, 0), [0.5, 0, 0]), shape("box", at(0.6, 0.2, 0, 1, 0.4), [0.3, 0.2, 0.25], 0.05), shape("torus", at(-0.5, 0.3, 0.1, 1.5, 1), [0.3, 0.08, 0]), shape("cone", at(0.2, -0.6, 0), [0.3, 0.3, 0.1], 0.02)],
    };
    const tree: SdfTree = {
      kind: "op",
      op: "subtract",
      blend: 0.1,
      children: [
        { kind: "op", op: "union", blend: 0.2, children: [shape("capsule", at(-2, 0, 0), [0.3, 0.6, 0]), blob, { ...blob, children: blob.children.map((c) => ({ ...(c as SdfShapeNode), matrix: at(1.8, 0.5, 0, 0.7, 2) })) }] },
        { kind: "op", op: "union", blend: 0.05, children: [shape("sphere", at(0.1, 0.1, 0.45), [0.2, 0, 0]), shape("cylinder", at(-2, 0, 0.3, 1, 1.2), [0.1, 0.5, 0], 0.02), shape("roundCone", at(0, -0.5, 0.4), [0.15, 0.3, 0.05])] },
      ],
    };
    expect(guardedOperands(compileSdfTree(tree)).size).toBeGreaterThanOrEqual(3);
    const lo = [-3, -1.5, -1.5], hi = [3, 1.5, 1.5];
    const r = expectSafeAndExactNearSurface(tree, [...randomPoints(4000, 11, lo, hi), ...surfacePoints(tree, 500, 5, lo, hi)]);
    expect(r.near).toBeGreaterThan(400);
    expect(r.skipped).toBeGreaterThan(0);
  });

  it("guards only what bounds safely: no intersect, no ellipsoid; a stretched shape keeps the code but turns its guard off", () => {
    const three = (s: SdfTree) => ({ kind: "op" as const, op: "union" as const, blend: 0, children: [s, shape("sphere", at(0.5, 0, 0), [0.2, 0, 0])] });
    const left = shape("sphere", at(-3, 0, 0), [0.5, 0, 0]);
    const flags = (tree: SdfTree) => {
      const p = compileSdfTree(tree);
      const rec = p.records.subarray((p.count - 1) * SDF_RECORD, p.count * SDF_RECORD);
      return [rec[3], rec[11]];
    };
    expect(flags({ kind: "op", op: "union", blend: 0, children: [left, three(shape("sphere", at(0, 0, 0), [0.3, 0, 0]))] })).toEqual([1, 1]);
    expect(flags({ kind: "op", op: "subtract", blend: 0, children: [left, three(shape("sphere", at(0, 0, 0), [0.3, 0, 0]))] })).toEqual([1, 1]);
    expect(flags({ kind: "op", op: "intersect", blend: 0, children: [left, three(shape("sphere", at(0, 0, 0), [0.3, 0, 0]))] })).toEqual([0, 0]);
    expect(flags({ kind: "op", op: "union", blend: 0, children: [left, three(shape("ellipsoid", at(0, 0, 0), [0.3, 0.2, 0.1]))] })).toEqual([0, 0]);
    const stretched = new THREE.Matrix4().makeScale(1, 3, 1).elements;
    expect(flags({ kind: "op", op: "union", blend: 0, children: [left, three(shape("sphere", stretched, [0.3, 0, 0]))] })).toEqual([1, 0]);
    // Too small to be worth a test: a lone shape.
    expect(flags({ kind: "op", op: "union", blend: 0, children: [left, shape("sphere", at(0, 0, 0), [0.3, 0, 0])] })).toEqual([0, 0]);
  });

  it("guard data does not touch the topology key: dragging a shape recompiles nothing", () => {
    const tree = (x: number): SdfTree => ({ kind: "op", op: "union", blend: 0.1, children: [shape("sphere", at(-1, 0, 0), [0.4, 0, 0]), { kind: "op", op: "union", blend: 0, children: [shape("sphere", at(x, 0, 0), [0.3, 0, 0]), shape("box", at(x + 0.3, 0, 0), [0.2, 0.2, 0.2])] }] });
    const a = compileSdfTree(tree(1));
    const b = compileSdfTree(tree(2));
    expect(a.topologyKey).toBe(b.topologyKey);
    expect(a.key).not.toBe(b.key);
    expect(sdfFieldGlsl(a)).toBe(sdfFieldGlsl(b));
  });

  it("the generated field has a guard block per guarded operand and balanced braces", () => {
    const program = compileSdfTree(strokeBenchTree(4));
    const glsl = sdfFieldGlsl(program);
    expect(glsl.match(/if \( gd >= /g)?.length).toBe(guardedOperands(program).size);
    expect(glsl.split("{").length).toBe(glsl.split("}").length);
    // The colour pass stays unguarded.
    const color = glsl.slice(glsl.indexOf("float sdfMapColor"), glsl.indexOf("bool sdfTrace"));
    expect(color).not.toContain("gd >=");
  });
});
