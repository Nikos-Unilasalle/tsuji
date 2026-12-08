import * as THREE from "three";
import { describe, expect, it } from "vitest";
import type { PolyMesh } from "../quadMesh";
import { catmullClarkQuadMesh } from "./subdivide";
import { mirrorSkeletonX, ringLimitFactor, skinQuadCage, type SkinQuadOptions } from "./skinQuads";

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

  it("subdivides into a closed smooth body", () => {
    const pts = [v(0, 0, 0), v(0, 1, 0), v(-0.8, 1.7, 0), v(0.8, 1.7, 0)];
    const { mesh } = skinQuadCage(pts, [-1, 0, 1, 1], [0.2, 0.22, 0.12, 0.12], OPTS);
    expectSolid(catmullClarkQuadMesh(mesh, 2));
  });
});
