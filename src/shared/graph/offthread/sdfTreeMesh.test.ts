import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { compileSdfTree, SDF_IDENTITY, sdfEvaluator, type Mat4, type SdfShapeKind, type SdfTree } from "../mesh/sdfTree";
import type { Vec3 } from "../mesh/sdfGrid";
import { UV_DENSITY } from "../mesh/uv";
import { MeshBuffers } from "./marchingCubes";
import { lastSdfTreeMeshStats, polygonizeSdfTree, sdfTreeJobFor, setSdfTreePruning } from "./sdfTreeMesh";
import { components, meshVolume, openEdges } from "./surfaceNets.fixtures";
import { sphereGrid } from "../mesh/sdfTree.fixtures";
import { instantiateWasmKernelsSync } from "./wasmKernels";

const translate = (x: number, y: number, z: number): Mat4 => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
const rotZ = (a: number, x = 0, y = 0, z = 0): Mat4 => [Math.cos(a), Math.sin(a), 0, 0, -Math.sin(a), Math.cos(a), 0, 0, 0, 0, 1, 0, x, y, z, 1];
const shape = (kind: SdfShapeKind, size: Vec3, matrix: Mat4 = SDF_IDENTITY, color: Vec3 | null = null, round = 0.05): SdfTree => ({ kind: "shape", shape: kind, size, round, matrix, color });

const mesh = (tree: SdfTree, resolution: number) => polygonizeSdfTree(sdfTreeJobFor(tree, resolution, UV_DENSITY));

/** A tree touching every primitive and operator, painted in parts. */
export const sampleTree: SdfTree = {
  kind: "op",
  op: "union",
  blend: 0.15,
  children: [
    {
      kind: "op",
      op: "subtract",
      blend: 0.08,
      children: [shape("box", [1, 0.6, 0.8], SDF_IDENTITY, [0.8, 0.2, 0.1]), shape("cylinder", [0.35, 1, 0], rotZ(Math.PI / 2))],
    },
    shape("sphere", [0.4, 0, 0], translate(0, 0.9, 0), [0.1, 0.7, 0.2]),
    shape("capsule", [0.15, 0.5, 0], rotZ(0.6, 1.2, 0.3, 0)),
    shape("torus", [0.5, 0.12, 0], translate(-1.3, 0, 0.2)),
    shape("cone", [0.3, 0.4, 0.05], translate(0, -0.9, 0.5), [0.2, 0.3, 0.9]),
    { kind: "op", op: "intersect", blend: 0.05, children: [shape("ellipsoid", [0.5, 0.3, 0.4], translate(0.9, -0.8, -0.6)), shape("box", [0.4, 0.4, 0.4], translate(1.1, -0.8, -0.6))] },
  ],
};

/** Every domain and a grid leaf, nested, blended with shapes. */
export const domainTree: SdfTree = {
  kind: "op",
  op: "union",
  blend: 0.1,
  children: [
    { kind: "domain", domain: "twist", params: [1.5], matrix: translate(-1.2, 0, 0), child: shape("box", [0.15, 0.6, 0.35], SDF_IDENTITY, [0.9, 0.3, 0.1]) },
    { kind: "domain", domain: "bend", params: [0.8], matrix: translate(0, -0.9, 0), child: shape("box", [0.8, 0.1, 0.2]) },
    {
      kind: "domain",
      domain: "mirror",
      params: [0, 0.02],
      matrix: SDF_IDENTITY,
      child: { kind: "domain", domain: "repeat", params: [0, 0.5, 0, 1, 2, 1], matrix: translate(0.6, 0.4, 0), child: shape("sphere", [0.18, 0, 0], SDF_IDENTITY, [0.2, 0.4, 0.9]) },
    },
    { kind: "domain", domain: "shell", params: [0.04], matrix: translate(0, 0, 0.9), child: shape("sphere", [0.35, 0, 0]) },
    { kind: "domain", domain: "displace", params: [0.05, 3, 2, 1], matrix: translate(1.2, -0.3, 0), child: shape("sphere", [0.3, 0, 0]) },
    { kind: "grid", grid: sphereGrid(0.3, 20), matrix: translate(0, 0.9, -0.6), color: [0.1, 0.8, 0.2] },
  ],
};

function expectIdentical(actual: MeshBuffers, expected: MeshBuffers): void {
  expect(actual.count).toBe(expected.count);
  expect(actual.position).toEqual(expected.position);
  expect(actual.normal).toEqual(expected.normal);
  expect(actual.uv).toEqual(expected.uv);
  expect(actual.index).toEqual(expected.index);
  expect(actual.color).toEqual(expected.color);
  expect(Array.from(actual.bounds)).toEqual(Array.from(expected.bounds));
}

describe("SDF tree kernel", () => {
  it("a sphere is closed, winds outward, and its vertices sit on the surface", () => {
    const tree = shape("sphere", [0.8, 0, 0], translate(1, -2, 0.5));
    const m = mesh(tree, 48);
    expect(m.count).toBeGreaterThan(500);
    expect(openEdges(m)).toBe(0);
    expect(components(m)).toBe(1);
    const exact = (4 / 3) * Math.PI * 0.8 ** 3;
    expect(meshVolume(m)).toBeGreaterThan(exact * 0.98);
    expect(meshVolume(m)).toBeLessThan(exact * 1.01);
    const d = sdfEvaluator(compileSdfTree(tree));
    let worst = 0;
    for (let i = 0; i < m.count; i++) {
      const x = m.position[i * 3], y = m.position[i * 3 + 1], z = m.position[i * 3 + 2];
      worst = Math.max(worst, Math.abs(d(x, y, z)));
      // Outward unit normal.
      const nx = m.normal[i * 3], ny = m.normal[i * 3 + 1], nz = m.normal[i * 3 + 2];
      expect(Math.hypot(nx, ny, nz)).toBeCloseTo(1, 4);
      expect(nx * (x - 1) + ny * (y + 2) + nz * (z - 0.5)).toBeGreaterThan(0);
    }
    expect(worst).toBeLessThan(1e-4);
    expect(m.color).toBeUndefined();
  });

  it("meshes every primitive and operator into closed surfaces, with colours", () => {
    const m = mesh(sampleTree, 96);
    expect(openEdges(m)).toBe(0);
    expect(m.color!.length).toBe(m.count * 3);
    // The red box and the green sphere both show (unpainted parts take their neighbours' colour).
    let red = 0, green = 0;
    for (let i = 0; i < m.count; i++) {
      const r = m.color![i * 3], g = m.color![i * 3 + 1];
      if (r > 0.75 && g < 0.25) red++;
      if (r < 0.15 && g > 0.65) green++;
    }
    expect(red).toBeGreaterThan(50);
    expect(green).toBeGreaterThan(50);
  });

  it("only samples bricks near the surface", () => {
    const tree = shape("sphere", [1, 0, 0]);
    mesh(tree, 256);
    const { sampledBricks, totalBricks } = lastSdfTreeMeshStats;
    expect(totalBricks).toBeGreaterThan(30000);
    // A sphere's shell is a small fraction of its box: well under a fifth of the bricks.
    expect(sampledBricks).toBeLessThan(totalBricks / 5);
    expect(sampledBricks).toBeGreaterThan(0);
  });

  it("pruning loses nothing: same mesh as with every brick sampled", () => {
    // Fine bricks next to thin features, where a wrong prune would show.
    const job = () => sdfTreeJobFor(sampleTree, 160, UV_DENSITY);
    const pruned = polygonizeSdfTree(job());
    const prunedBricks = lastSdfTreeMeshStats.sampledBricks;
    setSdfTreePruning(false);
    try {
      expectIdentical(pruned, polygonizeSdfTree(job()));
      expect(lastSdfTreeMeshStats.sampledBricks).toBe(lastSdfTreeMeshStats.totalBricks);
    } finally {
      setSdfTreePruning(true);
    }
    expect(prunedBricks).toBeLessThan(lastSdfTreeMeshStats.totalBricks / 2);
    expect(openEdges(pruned)).toBe(0);
  });

  it("meshes domains and grid leaves; pruning still loses nothing", () => {
    const job = () => sdfTreeJobFor(domainTree, 96, UV_DENSITY);
    const pruned = polygonizeSdfTree(job());
    expect(pruned.count).toBeGreaterThan(2000);
    expect(lastSdfTreeMeshStats.sampledBricks).toBeLessThan(lastSdfTreeMeshStats.totalBricks);
    setSdfTreePruning(false);
    try {
      expectIdentical(pruned, polygonizeSdfTree(job()));
    } finally {
      setSdfTreePruning(true);
    }
  });

  it("an empty tree meshes to nothing", () => {
    const far = shape("sphere", [1, 0, 0], translate(5, 0, 0));
    const m = mesh({ kind: "op", op: "intersect", blend: 0, children: [shape("sphere", [1, 0, 0]), far] }, 64);
    expect(m.count).toBe(0);
  });

  it("the Rust build computes the same mesh, bit for bit", () => {
    const wasm = instantiateWasmKernelsSync(readFileSync(join(__dirname, "tsuji_kernels.wasm")));
    const job = sdfTreeJobFor(sampleTree, 80, UV_DENSITY);
    const js = polygonizeSdfTree({ ...job, records: job.records.slice(), bounds: job.bounds.slice() });
    expectIdentical(wasm.sdfTree(job), js);
    const domains = sdfTreeJobFor(domainTree, 72, UV_DENSITY);
    expectIdentical(wasm.sdfTree(domains), polygonizeSdfTree(sdfTreeJobFor(domainTree, 72, UV_DENSITY)));
    const plain = sdfTreeJobFor(shape("torus", [1, 0.3, 0], rotZ(0.3)), 64, UV_DENSITY);
    expectIdentical(wasm.sdfTree(plain), polygonizeSdfTree(plain));
    // Round cones: a tapering one, and one whose big ball swallows the small one.
    const cones: SdfTree = { kind: "op", op: "union", blend: 0.05, children: [shape("roundCone", [0.4, 0.5, 0.15], rotZ(0.7)), shape("roundCone", [0.5, 0.1, 0.2], translate(1.2, 0, 0))] };
    const coneJob = sdfTreeJobFor(cones, 64, UV_DENSITY);
    expectIdentical(wasm.sdfTree(coneJob), polygonizeSdfTree(sdfTreeJobFor(cones, 64, UV_DENSITY)));
  });
});
