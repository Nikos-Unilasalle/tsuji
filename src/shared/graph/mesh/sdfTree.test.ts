import { describe, expect, it } from "vitest";
import type { Vec3 } from "./sdfGrid";
import {
  compileSdfTree,
  isSdfTree,
  rasterizeSdfTree,
  sdfEvaluator,
  sdfTreeBounds,
  sdfTreeSignature,
  sdfTreeToPolyMesh,
  SDF_IDENTITY,
  transformSdfTree,
  type Mat4,
  type SdfShapeKind,
  type SdfTree,
} from "./sdfTree";

const translate = (x: number, y: number, z: number): Mat4 => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
const scale = (sx: number, sy: number, sz: number): Mat4 => [sx, 0, 0, 0, 0, sy, 0, 0, 0, 0, sz, 0, 0, 0, 0, 1];

function shape(kind: SdfShapeKind, size: Vec3, opts: { matrix?: Mat4; round?: number; color?: Vec3 | null } = {}): SdfTree {
  return { kind: "shape", shape: kind, size, round: opts.round ?? 0, matrix: opts.matrix ?? SDF_IDENTITY, color: opts.color === undefined ? null : opts.color };
}

const ev = (t: SdfTree) => sdfEvaluator(compileSdfTree(t));

/** Deterministic pseudo-random in [-r, r]. */
function rng(seed: number) {
  let s = seed >>> 0;
  return (r: number) => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return (s / 0xffffffff) * 2 * r - r;
  };
}

describe("sdf tree primitives", () => {
  it("sphere", () => {
    const d = ev(shape("sphere", [1, 0, 0]));
    expect(d(0, 0, 0)).toBeCloseTo(-1, 6);
    expect(d(2, 0, 0)).toBeCloseTo(1, 6);
  });

  it("box, sharp and rounded", () => {
    const d = ev(shape("box", [1, 0.5, 0.5]));
    expect(d(2, 0, 0)).toBeCloseTo(1, 6);
    expect(d(2, 1.5, 1.5)).toBeCloseTo(Math.sqrt(3), 6);
    expect(d(0, 0, 0)).toBeCloseTo(-0.5, 6);
    const r = ev(shape("box", [1, 0.5, 0.5], { round: 0.2 }));
    // Faces stay put, corners pull in.
    expect(r(1, 0, 0)).toBeCloseTo(0, 6);
    expect(r(1, 0.5, 0.5)).toBeGreaterThan(0.05);
  });

  it("cylinder, capsule, torus, cone", () => {
    const cyl = ev(shape("cylinder", [0.5, 0.5, 0]));
    expect(cyl(0, 2, 0)).toBeCloseTo(1.5, 6);
    expect(cyl(1, 0, 0)).toBeCloseTo(0.5, 6);
    const cap = ev(shape("capsule", [0.25, 0.5, 0]));
    expect(cap(0, 0.75, 0)).toBeCloseTo(0, 6);
    expect(cap(1, 0, 0)).toBeCloseTo(0.75, 6);
    const tor = ev(shape("torus", [1, 0.25, 0]));
    expect(tor(1, 0, 0)).toBeCloseTo(-0.25, 6);
    expect(tor(0, 0, 0)).toBeCloseTo(0.75, 6);
    const cone = ev(shape("cone", [0.5, 0.5, 0]));
    expect(cone(0, 0.5, 0)).toBeCloseTo(0, 6);
    expect(cone(0, -1, 0)).toBeCloseTo(0.5, 6);
    expect(cone(0, 0, 0)).toBeLessThan(0);
  });

  it("round cone: a ball at each end and the cone tangent to both", () => {
    const d = ev(shape("roundCone", [0.4, 0.5, 0.15]));
    expect(d(0, -0.9, 0)).toBeCloseTo(0, 6); // bottom pole: centre -0.5, radius 0.4
    expect(d(0, 0.65, 0)).toBeCloseTo(0, 6); // top pole: centre 0.5, radius 0.15
    expect(d(0, -0.5, 0)).toBeCloseTo(-0.4, 6);
    // The side: the tangent line's distance at mid-height lies between the two radii.
    const side = -d(0, 0, 0);
    expect(side).toBeGreaterThan(0.15);
    expect(side).toBeLessThan(0.4);
    // A distance bound: never changes faster than the point moves.
    const r = rng(7);
    for (let i = 0; i < 200; i++) {
      const p = [r(1.5), r(1.5), r(1.5)];
      const q = [p[0] + r(0.05), p[1] + r(0.05), p[2] + r(0.05)];
      const gap = Math.sqrt((p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2 + (p[2] - q[2]) ** 2);
      expect(Math.abs(d(p[0], p[1], p[2]) - d(q[0], q[1], q[2]))).toBeLessThanOrEqual(gap + 1e-6);
    }
  });

  it("round cone whose big ball swallows the small one is that ball", () => {
    const d = ev(shape("roundCone", [0.5, 0.1, 0.2]));
    expect(d(0, -0.1, 0)).toBeCloseTo(-0.5, 6);
    expect(d(1, -0.1, 0)).toBeCloseTo(0.5, 6);
  });

  it("ellipsoid is zero on its radii", () => {
    const d = ev(shape("ellipsoid", [1, 0.5, 0.25]));
    expect(d(1, 0, 0)).toBeCloseTo(0, 6);
    expect(d(0, 0.5, 0)).toBeCloseTo(0, 6);
    expect(d(0, 0, 0.25)).toBeCloseTo(0, 6);
    expect(d(0, 0, 0)).toBeLessThan(0);
  });
});

describe("sdf tree operators", () => {
  const a = shape("sphere", [1, 0, 0], { matrix: translate(-0.8, 0, 0), color: [1, 0, 0] });
  const b = shape("sphere", [1, 0, 0], { matrix: translate(0.8, 0, 0), color: [0, 0, 1] });
  const da = ev(a), db = ev(b);

  it("blend 0 is plain min / max", () => {
    const u = ev({ kind: "op", op: "union", blend: 0, children: [a, b] });
    const s = ev({ kind: "op", op: "subtract", blend: 0, children: [a, b] });
    const i = ev({ kind: "op", op: "intersect", blend: 0, children: [a, b] });
    const r = rng(1);
    for (let n = 0; n < 200; n++) {
      const [x, y, z] = [r(3), r(3), r(3)];
      expect(u(x, y, z)).toBeCloseTo(Math.min(da(x, y, z), db(x, y, z)), 5);
      expect(s(x, y, z)).toBeCloseTo(Math.max(da(x, y, z), -db(x, y, z)), 5);
      expect(i(x, y, z)).toBeCloseTo(Math.max(da(x, y, z), db(x, y, z)), 5);
    }
  });

  it("smooth union digs blend/4 where both are equidistant", () => {
    const k = 0.4;
    const u = ev({ kind: "op", op: "union", blend: k, children: [a, b] });
    // On the symmetry plane both distances are equal.
    expect(u(0, 1.5, 0)).toBeCloseTo(da(0, 1.5, 0) - k / 4, 5);
    // Far from the seam the blend has no effect.
    expect(u(-2.5, 0, 0)).toBeCloseTo(da(-2.5, 0, 0), 5);
  });

  it("is 1-Lipschitz (safe to march and to prune)", () => {
    const tree: SdfTree = {
      kind: "op",
      op: "subtract",
      blend: 0.15,
      children: [
        { kind: "op", op: "union", blend: 0.3, children: [shape("box", [0.6, 0.4, 0.5], { round: 0.1 }), shape("torus", [0.7, 0.2, 0], { matrix: scale(1, 2, 0.6) }), shape("cone", [0.4, 0.5, 0.1], { matrix: translate(0, 0.6, 0) })] },
        shape("capsule", [0.2, 0.6, 0], { matrix: translate(0.3, 0, 0.2) }),
      ],
    };
    const d = ev(tree);
    const r = rng(7);
    for (let n = 0; n < 2000; n++) {
      const p = [r(2), r(2), r(2)];
      const q = [p[0] + r(0.2), p[1] + r(0.2), p[2] + r(0.2)];
      const dist = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
      expect(Math.abs(d(p[0], p[1], p[2]) - d(q[0], q[1], q[2]))).toBeLessThanOrEqual(dist * (1 + 1e-4) + 1e-6);
    }
  });

  it("blends colours across a smooth seam, picks the nearest on a hard one", () => {
    const out: Vec3 = [0, 0, 0];
    const smooth = ev({ kind: "op", op: "union", blend: 0.5, children: [a, b] });
    smooth.withColor(0, 0.6, 0, out);
    expect(out[0]).toBeCloseTo(0.5, 5);
    expect(out[2]).toBeCloseTo(0.5, 5);
    smooth.withColor(-1.8, 0, 0, out);
    expect(out).toEqual([1, 0, 0]);
    const hard = ev({ kind: "op", op: "union", blend: 0, children: [a, b] });
    hard.withColor(0.1, 0.6, 0, out);
    expect(out).toEqual([0, 0, 1]);
  });

  it("a carving shape without colour leaves the cut in A's colour", () => {
    const carve = shape("sphere", [1, 0, 0], { matrix: translate(0.8, 0, 0), color: null });
    const s = ev({ kind: "op", op: "subtract", blend: 0.2, children: [a, carve] });
    const out: Vec3 = [0, 0, 0];
    // A point on the carved face.
    s.withColor(-0.2, 0, 0, out);
    expect(out).toEqual([1, 0, 0]);
  });

  it("uncoloured trees report the default colour", () => {
    const out: Vec3 = [0, 0, 0];
    ev(shape("sphere", [1, 0, 0])).withColor(0, 0, 0, out);
    expect(out).toEqual([1, 1, 1]);
  });
});

describe("sdf tree frames, bounds and programs", () => {
  it("transform moves shapes and scales distances and blends", () => {
    const t = transformSdfTree(shape("sphere", [1, 0, 0]), translate(2, 0, 0));
    expect(ev(t)(2, 0, 0)).toBeCloseTo(-1, 6);
    const big = transformSdfTree(shape("sphere", [1, 0, 0]), scale(2, 2, 2));
    expect(ev(big)(4, 0, 0)).toBeCloseTo(2, 5);
    const op = transformSdfTree({ kind: "op", op: "union", blend: 0.1, children: [shape("sphere", [1, 0, 0])] }, scale(3, 3, 3));
    expect(op.kind === "op" && op.blend).toBeCloseTo(0.3, 6);
  });

  it("bounds: union covers both, subtract is A, disjoint intersect is empty", () => {
    const a = shape("sphere", [1, 0, 0]);
    const b = shape("box", [0.5, 0.5, 0.5], { matrix: translate(3, 0, 0) });
    const u = sdfTreeBounds({ kind: "op", op: "union", blend: 0, children: [a, b] })!;
    expect(u.min[0]).toBeCloseTo(-1);
    expect(u.max[0]).toBeCloseTo(3.5);
    expect(sdfTreeBounds({ kind: "op", op: "subtract", blend: 0, children: [a, b] })).toEqual(sdfTreeBounds(a));
    expect(sdfTreeBounds({ kind: "op", op: "intersect", blend: 0, children: [a, b] })).toBeNull();
  });

  it("topology key ignores values, content key does not; compile is memoised", () => {
    const t1: SdfTree = { kind: "op", op: "union", blend: 0.1, children: [shape("sphere", [1, 0, 0]), shape("box", [1, 1, 1])] };
    const t2: SdfTree = { kind: "op", op: "union", blend: 0.3, children: [shape("sphere", [2, 0, 0]), shape("box", [1, 1, 1], { matrix: translate(1, 0, 0) })] };
    const t3: SdfTree = { kind: "op", op: "subtract", blend: 0.1, children: [shape("sphere", [1, 0, 0]), shape("box", [1, 1, 1])] };
    const p1 = compileSdfTree(t1);
    expect(compileSdfTree(t1)).toBe(p1);
    expect(compileSdfTree(t2).topologyKey).toBe(p1.topologyKey);
    expect(compileSdfTree(t2).key).not.toBe(p1.key);
    expect(compileSdfTree(t3).topologyKey).not.toBe(p1.topologyKey);
    expect(sdfTreeSignature(structuredClone(t1))).toBe(sdfTreeSignature(t1));
  });

  it("validates structure", () => {
    expect(isSdfTree(shape("sphere", [1, 0, 0]))).toBe(true);
    expect(isSdfTree({ kind: "shape", shape: "blob", size: [1, 0, 0], round: 0, matrix: SDF_IDENTITY, color: null })).toBe(false);
    expect(isSdfTree({ kind: "op", op: "union", blend: 0, children: [] })).toBe(false);
    expect(isSdfTree(null)).toBe(false);
  });

  it("rasterises and meshes a coloured sphere onto its radius", () => {
    const tree = shape("sphere", [0.75, 0, 0], { color: [0.2, 0.4, 0.6] });
    const raster = rasterizeSdfTree(tree, { resolution: 32 })!;
    expect(raster.capped).toBe(false);
    const mesh = sdfTreeToPolyMesh(tree, raster.grid, { relax: 1 });
    expect(mesh.faces.length).toBeGreaterThan(100);
    for (const p of mesh.positions) expect(Math.abs(Math.hypot(...p) - 0.75)).toBeLessThan(0.03);
    expect(mesh.faceColors?.[0]?.[0][2]).toBeCloseTo(0.6, 5);
  });

  it("an empty tree rasterises to null", () => {
    const a = shape("sphere", [1, 0, 0]);
    const b = shape("sphere", [1, 0, 0], { matrix: translate(5, 0, 0) });
    expect(rasterizeSdfTree({ kind: "op", op: "intersect", blend: 0, children: [a, b] })).toBeNull();
  });
});
