import * as THREE from "three";
import { describe, expect, it } from "vitest";
import type { PolyMesh } from "../quadMesh";
import { catmullClarkQuadMesh } from "./subdivide";
import { mirrorSkeletonX, packSkinWeights, ringLimitFactor, skinQuadCage, subdivideWeights, type SkinQuadOptions } from "./skinQuads";

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const OPTS: SkinQuadOptions = { sides: 4, cap: "round", fitLimit: true };

/** Every directed edge used once and its reverse once: a closed surface, wound one way. */
function closedAndOriented(mesh: PolyMesh): { ok: boolean; problems: string[] } {
  const directed = new Map<string, number>();
  for (const f of mesh.faces) {
    for (let k = 0; k < f.length; k++) {
      const e = `${f[k]}>${f[(k + 1) % f.length]}`;
      directed.set(e, (directed.get(e) ?? 0) + 1);
    }
  }
  const problems: string[] = [];
  directed.forEach((n, e) => {
    const [a, b] = e.split(">");
    if (n !== 1) problems.push(`${e} used ${n}×`);
    if (directed.get(`${b}>${a}`) !== 1) problems.push(`${e} has no twin`);
  });
  return { ok: problems.length === 0, problems: problems.slice(0, 8) };
}

function signedVolume(mesh: PolyMesh): number {
  let vol = 0;
  for (const f of mesh.faces) {
    const a = mesh.positions[f[0]];
    for (let k = 1; k + 1 < f.length; k++) {
      const b = mesh.positions[f[k]], c = mesh.positions[f[k + 1]];
      vol += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
    }
  }
  return vol;
}

function expectSolid(mesh: PolyMesh) {
  const check = closedAndOriented(mesh);
  expect(check.problems).toEqual([]);
  expect(signedVolume(mesh)).toBeGreaterThan(0);
}

/** Separate surfaces in the mesh (faces sharing a vertex are one). */
function pieces(mesh: PolyMesh): number {
  const parent = mesh.positions.map((_p, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (const f of mesh.faces) for (const x of f) parent[find(x)] = find(f[0]);
  return new Set(mesh.faces.map((f) => find(f[0]))).size;
}

const quadShare = (mesh: PolyMesh) => mesh.faces.filter((f) => f.length === 4).length / mesh.faces.length;

describe("skinQuadCage", () => {
  it("a single bone is a closed tube of quads", () => {
    const { mesh, warnings } = skinQuadCage([v(0, 0, 0), v(0, 1, 0)], [-1, 0], [0.2, 0.15], OPTS);
    expect(warnings).toEqual([]);
    expectSolid(mesh);
    expect(quadShare(mesh)).toBe(1);
  });

  it("a bent chain, flat caps, 8 sides", () => {
    const pts = [v(0, 0, 0), v(0, 1, 0), v(0.7, 1.6, 0), v(1.5, 1.6, 0.3)];
    const { mesh } = skinQuadCage(pts, [-1, 0, 1, 2], [0.2, 0.15, 0.12, 0.1], { sides: 8, cap: "flat", fitLimit: false });
    expectSolid(mesh);
    expect(quadShare(mesh)).toBe(1);
  });

  it("odd sides close the ends with an n-gon", () => {
    const { mesh } = skinQuadCage([v(0, 0, 0), v(1, 0, 0)], [-1, 0], [0.2, 0.2], { sides: 5, cap: "flat", fitLimit: false });
    expectSolid(mesh);
    expect(mesh.faces.filter((f) => f.length === 5)).toHaveLength(2);
  });

  it("a Y junction is closed and mostly quads", () => {
    const pts = [v(0, 0, 0), v(0, 1, 0), v(-0.8, 1.7, 0), v(0.8, 1.7, 0)];
    const { mesh, warnings } = skinQuadCage(pts, [-1, 0, 1, 1], [0.2, 0.22, 0.12, 0.12], OPTS);
    expect(warnings).toEqual([]);
    expectSolid(mesh);
    expect(quadShare(mesh)).toBeGreaterThan(0.8);
  });

  it("a flat four-way cross and a 3-D six-way star", () => {
    const cross = skinQuadCage([v(0, 0, 0), v(1, 0, 0), v(-1, 0, 0), v(0, 1, 0), v(0, -1, 0)], [-1, 0, 0, 0, 0], [0.25, 0.1, 0.1, 0.1, 0.1], OPTS);
    expect(cross.warnings).toEqual([]);
    expectSolid(cross.mesh);
    const star = skinQuadCage(
      [v(0, 0, 0), v(1, 0, 0), v(-1, 0, 0), v(0, 1, 0), v(0, -1, 0), v(0, 0, 1), v(0, 0, -1)],
      [-1, 0, 0, 0, 0, 0, 0],
      [0.3, 0.12, 0.12, 0.12, 0.12, 0.12, 0.12],
      { sides: 6, cap: "round", fitLimit: true },
    );
    expect(star.warnings).toEqual([]);
    expectSolid(star.mesh);
  });

  it("two junctions joined by one bone share it without a gap", () => {
    // Spine of two junctions, each with two limbs.
    const pts = [v(0, 0, 0), v(0, 1, 0), v(-0.6, -0.5, 0), v(0.6, -0.5, 0), v(-0.7, 1.3, 0), v(0.7, 1.3, 0), v(0, 1.6, 0)];
    const { mesh, warnings } = skinQuadCage(pts, [-1, 0, 0, 0, 1, 1, 1], [0.2, 0.2, 0.1, 0.1, 0.08, 0.08, 0.12], OPTS);
    expect(warnings).toEqual([]);
    expectSolid(mesh);
  });

  it("close bones are pushed apart rather than swallowed", () => {
    const pts = [v(0, 0, 0), v(0, -1, 0), v(0.2, 1, 0), v(-0.2, 1, 0)];
    const { mesh, warnings } = skinQuadCage(pts, [-1, 0, 0, 0], [0.2, 0.15, 0.1, 0.1], OPTS);
    expect(warnings).toEqual([]);
    expectSolid(mesh);
  });

  it("a thin short limb on a fat junction becomes a part of its own instead of a broken junction", () => {
    // Fat chest, neck, belly, and two tiny arms that cannot stay on the hull.
    const pts = [v(0, 0, 0), v(0, 0.6, 0.2), v(0, -0.6, 0), v(0.3, 0.05, 0.25), v(0.32, -0.05, 0.42)];
    const m = mirrorSkeletonX(pts, [-1, 0, 0, 0, 3], [0.35, 0.2, 0.3, 0.06, 0.045]);
    const { mesh, warnings, weights } = skinQuadCage(m.points, m.parents, m.radii, OPTS);
    expect(warnings).toEqual([]);
    expectSolid(mesh);
    expect(weights.every((w) => w.reduce((s, [, x]) => s + x, 0) > 0.999)).toBe(true);
  });

  it("legs that leave a fat body side by side join it, past their first joint if need be", () => {
    // An elephant: the body is fatter than a thigh is long, and the legs hang parallel.
    const pts = [v(0, 1.2, -0.5), v(0, 1.25, 0.2), v(0, 1.3, 0.8), v(0, 1.6, 1.3), v(0, 1.2, 1.7), v(0, 0.6, 1.9),
      v(0.35, 0.8, -0.5), v(0.35, 0.1, -0.5), v(0.35, 0.8, 0.8), v(0.35, 0.1, 0.8)];
    const m = mirrorSkeletonX(pts, [-1, 0, 1, 2, 3, 4, 0, 6, 2, 8], [0.6, 0.65, 0.6, 0.35, 0.15, 0.08, 0.2, 0.15, 0.2, 0.15]);
    const { mesh, warnings, weights } = skinQuadCage(m.points, m.parents, m.radii, OPTS);
    expect(warnings).toEqual([]);
    expectSolid(mesh);
    // One body: no leg left as a separate tube stuck into it.
    expect(pieces(mesh)).toBe(1);
    expect(weights.every((w) => w.reduce((s, [, x]) => s + x, 0) > 0.999)).toBe(true);
    // Still a leg: something reaches down to the feet.
    expect(Math.min(...mesh.positions.map((p) => p[1]))).toBeLessThan(0.15);
  });

  it("two parallel bones from one joint both stay open on the junction", () => {
    const pts = [v(0, 0, 0), v(0, 0, 1), v(-0.3, -0.3, 0), v(-0.3, -1, 0), v(0.3, -0.3, 0), v(0.3, -1, 0)];
    const { mesh, warnings } = skinQuadCage(pts, [-1, 0, 0, 2, 0, 4], [0.5, 0.45, 0.15, 0.12, 0.15, 0.12], OPTS);
    expect(warnings).toEqual([]);
    expectSolid(mesh);
    expect(pieces(mesh)).toBe(1);
  });

  it("a lone joint is a ball; disconnected parts each close", () => {
    const { mesh } = skinQuadCage([v(0, 0, 0), v(3, 0, 0), v(3, 1, 0)], [-1, -1, 1], [0.3, 0.1, 0.1], OPTS);
    expectSolid(mesh);
  });

  it("fitting the limit makes the subdivided tube about the joint radius", () => {
    const r = 0.2;
    const { mesh } = skinQuadCage([v(0, -2, 0), v(0, 2, 0)], [-1, 0], [r, r], OPTS);
    const smooth = catmullClarkQuadMesh(mesh, 3);
    // Mid-tube cross-section: the distance from the axis of points near y = 0.
    const mid = smooth.positions.filter((p) => Math.abs(p[1]) < 0.05).map((p) => Math.hypot(p[0], p[2]));
    expect(mid.length).toBeGreaterThan(0);
    for (const d of mid) expect(Math.abs(d - r) / r).toBeLessThan(0.06);
    expect(ringLimitFactor(4)).toBeCloseTo(0.657, 2);
  });

  it("symmetry mirrors joints off the plane and keeps the ones on it", () => {
    const m = mirrorSkeletonX([v(0, 0, 0), v(0.5, 0.5, 0), v(-1, 1, 0)], [-1, 0, 1], [0.2, 0.1, 0.05]);
    expect(m.points).toHaveLength(5);
    expect(m.parents).toEqual([-1, 0, 1, 0, 3]);
    expect(m.points[2].x).toBe(1); // folded onto +X
    expect(m.points[3].x).toBe(-0.5);
    expect(m.radii).toEqual([0.2, 0.1, 0.05, 0.1, 0.05]);
    const { mesh, warnings } = skinQuadCage(m.points, m.parents, m.radii, OPTS);
    expect(warnings).toEqual([]);
    expectSolid(mesh);
  });

  it("dragging a neck and head to the mirror plane never leaves a joint bare or the body lopsided", () => {
    // Hips, neck, head, snout, tail, foot; the first three bones off the plane by `x`.
    const offsets: [number, number, number][] = [[0.3, 0.3, 0.3], [0.3, 0.2, 0], [0.2, 0.2, 0.02], [0.2, 0.05, 0], [0.12, 0.1, 0.1], [0.05, 0, 0], [0, 0, 0]];
    for (const [neck, head, snout] of offsets) {
      const pts = [v(0, 0.75, 0), v(neck, 1.9, -0.1), v(head, 2.5, 0.6), v(snout, 1.9, 1.8), v(0, 0.72, -0.5), v(0.36, 0.3, 0.1)];
      const m = mirrorSkeletonX(pts, [-1, 0, 1, 2, 0, 0], [0.34, 0.26, 0.3, 0.05, 0.2, 0.12]);
      const { mesh, warnings } = skinQuadCage(m.points, m.parents, m.radii, OPTS);
      expect(warnings).toEqual([]);
      expectSolid(mesh);
      const cage = mesh.positions.map((p) => v(...p));
      // The hull used to run straight from the hips to the snout, past the neck.
      m.points.forEach((p, i) => expect(Math.min(...cage.map((q) => q.distanceTo(p))) / m.radii[i]).toBeLessThan(2));
      for (const q of cage) expect(Math.min(...cage.map((o) => Math.hypot(o.x + q.x, o.y - q.y, o.z - q.z)))).toBeLessThan(0.05);
    }
  });

  it("symmetry puts a joint nearly on the plane on it, unless its parent has a twin", () => {
    const spine = mirrorSkeletonX([v(0.02, 0, 0), v(-0.08, 1, 0)], [-1, 0], [0.2, 0.2]);
    expect(spine.points.map((p) => p.x)).toEqual([0, 0]);
    // Hands joined in front: each arm keeps its own.
    const hands = mirrorSkeletonX([v(0, 0, 0), v(0.6, 0, 0), v(0, 0, 0.6)], [-1, 0, 1], [0.2, 0.1, 0.1]);
    expect(hands.parents).toEqual([-1, 0, 1, 0, 3]);
  });

  it("flat ends stay flat after subdivision, at about the joint radius", () => {
    // Before, the end was one bare n-gon: Catmull-Clark melted it into a dome,
    // and with 4 sides into a point below the joint.
    const r = 0.2;
    for (const sides of [4, 5, 8]) {
      const { mesh } = skinQuadCage([v(0, 0, 0), v(0, 1, 0)], [-1, 0], [r, r], { sides, cap: "flat", fitLimit: true });
      const smooth = catmullClarkQuadMesh(mesh, 2);
      expectSolid(smooth);
      const top = Math.max(...smooth.positions.map((p) => p[1]));
      expect(top).toBeGreaterThanOrEqual(1);
      expect(top).toBeLessThan(1 + 0.05);
      // The face is one plane reaching most of the way to the radius.
      const face = smooth.positions.filter((p) => top - p[1] < 1e-9).map((p) => Math.hypot(p[0], p[2]));
      expect(Math.max(...face)).toBeGreaterThan(0.75 * r);
    }
  });

  it("subdivides into a closed smooth body", () => {
    const pts = [v(0, 0, 0), v(0, 1, 0), v(-0.8, 1.7, 0), v(0.8, 1.7, 0)];
    const { mesh } = skinQuadCage(pts, [-1, 0, 1, 1], [0.2, 0.22, 0.12, 0.12], OPTS);
    expectSolid(catmullClarkQuadMesh(mesh, 2));
  });
});

describe("skin weights by construction", () => {
  const sum = (w: [number, number][]) => w.reduce((s, [, x]) => s + x, 0);

  it("every cage vertex is fully weighted, to bones of the skeleton", () => {
    const pts = [v(0, 0, 0), v(0, 1, 0), v(-0.8, 1.7, 0), v(0.8, 1.7, 0), v(0, 2, 0)];
    const parents = [-1, 0, 1, 1, 1];
    const { mesh, weights } = skinQuadCage(pts, parents, [0.2, 0.22, 0.12, 0.12, 0.1], OPTS);
    expect(weights).toHaveLength(mesh.positions.length);
    for (const w of weights) {
      expect(sum(w)).toBeCloseTo(1, 9);
      for (const [b] of w) expect(b >= 0 && b < pts.length).toBe(true);
    }
  });

  it("a tube follows its bone mid-way and shares the joint between two bones", () => {
    // Root 0 -> 1 -> 2, a straight chain: bone 1 is 0->1, bone 2 is 1->2.
    const { mesh, weights } = skinQuadCage([v(0, 0, 0), v(0, 1, 0), v(0, 2, 0)], [-1, 0, 1], [0.1, 0.1, 0.1], OPTS);
    mesh.positions.forEach((p, i) => {
      const w = new Map(weights[i]);
      if (Math.abs(p[1] - 1) < 1e-9) expect([w.get(1), w.get(2)]).toEqual([0.5, 0.5]);
      else if (p[1] < 1) expect(w.get(1)).toBe(1);
      else expect(w.get(2)).toBe(1);
    });
  });

  it("junction rings share a child bone with the bone the junction rides", () => {
    const pts = [v(0, 0, 0), v(0, 1, 0), v(-0.8, 1.7, 0), v(0.8, 1.7, 0)];
    const { mesh, weights } = skinQuadCage(pts, [-1, 0, 1, 1], [0.2, 0.22, 0.12, 0.12], OPTS);
    const bones = new Set(weights.flatMap((w) => w.map(([b]) => b)));
    expect([...bones].sort()).toEqual([1, 2, 3]);
    // A vertex just off the junction toward the left arm: half arm (2), half spine (1).
    const near = mesh.positions.findIndex((p, i) => p[0] < -0.25 && p[1] > 0.9 && p[1] < 1.1 && weights[i].length === 2);
    expect(near).toBeGreaterThanOrEqual(0);
    expect(new Map(weights[near])).toEqual(new Map([[2, 0.5], [1, 0.5]]));
  });

  it("subdivided weights: Catmull-Clark is linear, so positions subdivide the same way", () => {
    const { mesh } = skinQuadCage([v(0, 0, 0), v(0, 1, 0), v(0.6, 1.5, 0), v(-0.6, 1.5, 0)], [-1, 0, 1, 1], [0.2, 0.2, 0.1, 0.1], OPTS);
    // Positions shifted to be positive, carried as three "bones".
    const asWeights = mesh.positions.map((p) => [[0, p[0] + 5], [1, p[1] + 5], [2, p[2] + 5]] as [number, number][]);
    const smooth = catmullClarkQuadMesh(mesh, 2).positions;
    const carried = subdivideWeights(mesh, asWeights, 2);
    expect(carried).toHaveLength(smooth.length);
    smooth.forEach((p, i) => {
      const w = new Map(carried[i]);
      expect(w.get(0)! - 5).toBeCloseTo(p[0], 9);
      expect(w.get(1)! - 5).toBeCloseTo(p[1], 9);
      expect(w.get(2)! - 5).toBeCloseTo(p[2], 9);
    });
  });

  it("packs the heaviest bones per geometry vertex, renormalised", () => {
    const packed = packSkinWeights([[[3, 0.6], [1, 0.3], [2, 0.1]], [[0, 1]]], [1, 0, 0], 2);
    expect(Array.from(packed.indices)).toEqual([0, 0, 3, 1, 3, 1]);
    expect(packed.weights[2]).toBeCloseTo(2 / 3, 6);
    expect(packed.weights[3]).toBeCloseTo(1 / 3, 6);
  });
});
