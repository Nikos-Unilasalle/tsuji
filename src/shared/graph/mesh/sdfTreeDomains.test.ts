import { describe, expect, it } from "vitest";
import { sampleSdf, type Vec3 } from "./sdfGrid";
import { sphereGrid } from "./sdfTree.fixtures";
import { compileSdfTree, isSdfTree, SDF_IDENTITY, sdfEvaluator, sdfTreeBounds, transformSdfTree, type Mat4, type SdfDomainKind, type SdfShapeKind, type SdfTree } from "./sdfTree";

const translate = (x: number, y: number, z: number): Mat4 => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
const shape = (kind: SdfShapeKind, size: Vec3, matrix: Mat4 = SDF_IDENTITY, round = 0): SdfTree => ({ kind: "shape", shape: kind, size, round, matrix, color: null });
const domain = (d: SdfDomainKind, params: number[], child: SdfTree, matrix: Mat4 = SDF_IDENTITY): SdfTree => ({ kind: "domain", domain: d, params, matrix, child });
const d = (t: SdfTree) => sdfEvaluator(compileSdfTree(t));

/** Largest |Δd| / |Δp| over random close pairs inside the tree's bounds (grown by `pad`). */
function maxSlope(t: SdfTree, pairs = 1500, pad = 0.5): number {
  const f = d(t);
  const b = sdfTreeBounds(t)!;
  let seed = 11;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const at = (k: number) => b.min[k] - pad + rnd() * (b.max[k] - b.min[k] + 2 * pad);
  let worst = 0;
  for (let i = 0; i < pairs; i++) {
    const p = [at(0), at(1), at(2)];
    const q = p.map((v) => v + (rnd() - 0.5) * 0.2);
    const dist = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
    if (dist < 1e-6) continue;
    worst = Math.max(worst, Math.abs(f(p[0], p[1], p[2]) - f(q[0], q[1], q[2])) / dist);
  }
  return worst;
}

describe("sdf domains", () => {
  it("mirror copies a shape across its plane, with bounds covering both sides", () => {
    const t = domain("mirror", [0, 0], shape("sphere", [0.4, 0, 0], translate(1, 0, 0)));
    expect(d(t)(1, 0, 0)).toBeCloseTo(-0.4, 6);
    expect(d(t)(-1, 0, 0)).toBeCloseTo(-0.4, 6);
    expect(sdfTreeBounds(t)!.min[0]).toBeLessThanOrEqual(-1.4);
    // A shape on the negative side is mirrored onto the positive one just the same.
    const left = d(domain("mirror", [0, 0], shape("sphere", [0.4, 0, 0], translate(-1, 0, 0))));
    expect(left(-1, 0, 0)).toBeCloseTo(-0.4, 6);
    expect(left(1, 0, 0)).toBeCloseTo(-0.4, 6);
  });

  it("repeat lays out exactly `count` copies, centred", () => {
    const t = domain("repeat", [1, 0, 0, 3, 1, 1], shape("sphere", [0.2, 0, 0]));
    const f = d(t);
    for (const x of [-1, 0, 1]) expect(f(x, 0, 0)).toBeCloseTo(-0.2, 6);
    expect(f(2, 0, 0)).toBeCloseTo(0.8, 6);
    const b = sdfTreeBounds(t)!;
    expect(b.min[0]).toBeCloseTo(-1.2, 6);
    expect(b.max[0]).toBeCloseTo(1.2, 6);
  });

  it("shell hollows, displace roughens, both within their padded bounds", () => {
    const shell = domain("shell", [0.05], shape("sphere", [0.5, 0, 0]));
    expect(d(shell)(0, 0, 0)).toBeGreaterThan(0);
    expect(d(shell)(0.5, 0, 0)).toBeCloseTo(-0.05, 6);
    const bumpy = domain("displace", [0.1, 4, 3, 0], shape("sphere", [0.5, 0, 0]));
    const f = d(bumpy);
    let differs = false;
    for (let i = 0; i < 20; i++) if (Math.abs(f(0.5, i * 0.1 - 1, 0) - d(shape("sphere", [0.5, 0, 0]))(0.5, i * 0.1 - 1, 0)) > 1e-3) differs = true;
    expect(differs).toBe(true);
    expect(sdfTreeBounds(bumpy)!.max[0]).toBeCloseTo(0.6, 6);
  });

  it("stays a distance bound through twist, bend and displace (divided by their Lipschitz constants)", () => {
    const bar = shape("box", [0.15, 1, 0.4]);
    // Twist and bend: 1-Lipschitz over their own box; past it the distance to their guard box takes over.
    expect(maxSlope(domain("twist", [2.5], bar), 1500, 0)).toBeLessThanOrEqual(1.0001);
    expect(maxSlope(domain("bend", [1.2], shape("box", [1, 0.15, 0.3])), 1500, 0)).toBeLessThanOrEqual(1.0001);
    const far = d(domain("twist", [2.5], bar));
    expect(far(5, 0, 0)).toBeGreaterThan(0);
    expect(far(5, 0, 0)).toBeLessThan(5);
    expect(maxSlope(domain("displace", [0.15, 3, 3, 2], shape("sphere", [0.6, 0, 0])))).toBeLessThanOrEqual(1.0001);
    expect(maxSlope(domain("repeat", [0.8, 0.8, 0, 3, 2, 1], shape("sphere", [0.3, 0, 0])))).toBeLessThanOrEqual(1.0001);
  });

  it("twist turns the shape about the domain's Y axis", () => {
    const t = domain("twist", [Math.PI / 2], shape("box", [1, 1, 0.1]));
    // At y = 1 the box's long X side is turned onto Z.
    expect(d(t)(0, 0.95, 0.5)).toBeLessThan(0);
    expect(d(t)(0, 0, 0.5)).toBeGreaterThan(0);
  });

  it("moves with its frame; its child keeps the domain's frame", () => {
    const t = domain("mirror", [0, 0], shape("sphere", [0.3, 0, 0], translate(0.5, 0, 0)), translate(0, 2, 0));
    const f = d(t);
    expect(f(-0.5, 2, 0)).toBeCloseTo(-0.3, 6);
    const moved = transformSdfTree(t, translate(1, 0, 0));
    expect(d(moved)(0.5, 2, 0)).toBeCloseTo(-0.3, 6);
    expect(isSdfTree(moved)).toBe(true);
    expect(isSdfTree({ kind: "domain", domain: "nope", params: [], matrix: SDF_IDENTITY, child: shape("sphere", [1, 0, 0]) })).toBe(false);
  });

  it("only the domain kind is in the shader key, not its values", () => {
    const a = compileSdfTree(domain("twist", [1], shape("sphere", [0.5, 0, 0])));
    const b = compileSdfTree(domain("twist", [3], shape("sphere", [0.7, 0, 0])));
    const c = compileSdfTree(domain("bend", [1], shape("sphere", [0.5, 0, 0])));
    expect(a.topologyKey).toBe(b.topologyKey);
    expect(a.key).not.toBe(b.key);
    expect(c.topologyKey).not.toBe(a.topologyKey);
    expect(a.pointDepth).toBe(1);
  });
});

describe("sdf grid leaves", () => {
  it("samples the grid like sampleSdf, placed by its matrix", () => {
    const grid = sphereGrid(0.5);
    const t: SdfTree = { kind: "grid", grid, matrix: translate(2, 0, 0), color: [1, 0, 0] };
    const f = d(t);
    for (const p of [[2, 0, 0], [2.3, 0.1, 0], [2, 0.5, 0], [4, 0, 0]] as Vec3[]) {
      expect(f(p[0], p[1], p[2])).toBeCloseTo(sampleSdf(grid, p[0] - 2, p[1], p[2]), 5);
    }
    expect(sdfTreeBounds(t)!.min[0]).toBeLessThan(1.5);
    expect(isSdfTree(t)).toBe(true);
  });

  it("blends with analytic shapes; its samples are in the mesh key", () => {
    const grid = sphereGrid(0.5);
    const blended: SdfTree = { kind: "op", op: "union", blend: 0.2, children: [{ kind: "grid", grid, matrix: SDF_IDENTITY, color: null }, shape("sphere", [0.4, 0, 0], translate(0.8, 0, 0))] };
    expect(d(blended)(0.45, 0, 0)).toBeLessThan(0);
    const other = sphereGrid(0.6);
    const changed: SdfTree = { ...blended, children: [{ kind: "grid", grid: other, matrix: SDF_IDENTITY, color: null }, blended.children[1]] } as SdfTree;
    expect(compileSdfTree(changed).key).not.toBe(compileSdfTree(blended).key);
    expect(compileSdfTree(changed).topologyKey).toBe(compileSdfTree(blended).topologyKey);
  });
});
