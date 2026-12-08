import * as THREE from "three";
import { describe, expect, it } from "vitest";
import type { EvalContext, NodeDefinition } from "../types";
import { createQuadBox } from "../quadMesh";
import { polyMeshToGeometry } from "../mesh/polyIO";
import { sampleSdf } from "../mesh/sdfGrid";
import { compileSdfTree, sdfEvaluator } from "../mesh/sdfTree";
import { readSdfTree, SDF_CSG_NODE, SDF_SHAPE_NODE, sdfTreeNodeStatus } from "./sdfTreeNodes";
import { readSdfGrid, SDF_OFFSET_NODE } from "./volumeNodes";
import { isRaymarchEnabled } from "../../three/raymarchMaterial";
import { DeferredExecutor, setJobExecutor } from "../offthread/jobs";
import { freezeObjectToGeometryData, OBJECT_FROZEN_NODE } from "./frozenGeometry";

let n = 0;
const ctx = (): EvalContext => ({ time: 0, step: 0, nodeId: `sdft-${n++}` });

function run(def: NodeDefinition, inputs: Record<string, unknown>, params: Record<string, unknown> = {}, c = ctx()) {
  return def.evaluate(inputs, { ...(def.defaultParams as Record<string, unknown>), ...params }, c);
}

const at = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

describe("SDF Shape", () => {
  it("emits a mesh carrying its tree, with no NaN and a status", () => {
    const c = ctx();
    const out = run(SDF_SHAPE_NODE, {}, {}, c);
    const obj = out.geometry as THREE.Mesh;
    const tree = readSdfTree(obj)!;
    expect(tree.kind).toBe("shape");
    expect(obj.geometry.getAttribute("position").count).toBeGreaterThan(100);
    expect(obj.geometry.getAttribute("color")).toBeTruthy();
    expect(out.matrix).toBeInstanceOf(THREE.Matrix4);
    expect(sdfTreeNodeStatus(c.nodeId)?.some((l) => l.text.includes("1 shape"))).toBe(true);
  });

  it("keeps the same object and geometry on an unchanged rebuild", () => {
    const c = ctx();
    const first = run(SDF_SHAPE_NODE, {}, { shape: "box" }, c).geometry as THREE.Mesh;
    const geometry = first.geometry;
    const second = run(SDF_SHAPE_NODE, {}, { shape: "box" }, c).geometry as THREE.Mesh;
    expect(second).toBe(first);
    expect(second.geometry).toBe(geometry);
    expect(readSdfTree(second)).toBe(readSdfTree(first));
  });

  it("moving it changes the pose, not the mesh", () => {
    const c = ctx();
    const first = run(SDF_SHAPE_NODE, {}, { location: at(0, 0, 0) }, c).geometry as THREE.Mesh;
    const geometry = first.geometry;
    const moved = run(SDF_SHAPE_NODE, {}, { location: at(2, 0, 0) }, c).geometry as THREE.Mesh;
    expect(moved.geometry).toBe(geometry);
    expect(moved.matrix.elements[12]).toBeCloseTo(2);
  });

  it("paint off carries no colour", () => {
    const tree = readSdfTree(run(SDF_SHAPE_NODE, {}, { paint: false }).geometry)!;
    expect(tree.kind === "shape" && tree.color).toBeNull();
  });

  it("every shape meshes", () => {
    for (const shape of ["sphere", "box", "cylinder", "capsule", "torus", "cone", "ellipsoid"]) {
      const obj = run(SDF_SHAPE_NODE, {}, { shape, resolution: 24 }).geometry as THREE.Mesh;
      expect(obj.geometry.getAttribute("position").count, shape).toBeGreaterThan(20);
    }
  });
});

describe("SDF Combine (volume/sdf-csg)", () => {
  it("unites two placed shapes in A's frame", () => {
    const a = run(SDF_SHAPE_NODE, {}, { radius: 0.5, location: at(-1, 0, 0) }).geometry;
    const b = run(SDF_SHAPE_NODE, {}, { radius: 0.5, location: at(1, 0, 0) }).geometry;
    const out = run(SDF_CSG_NODE, { geometry: a, b }, { blend: 0 });
    const obj = out.geometry as THREE.Mesh;
    const tree = readSdfTree(obj)!;
    expect(tree.kind).toBe("op");
    // The output has A's pose; B sits 2 units to its right in that frame.
    expect(obj.matrix.elements[12]).toBeCloseTo(-1);
    const d = sdfEvaluator(compileSdfTree(tree));
    expect(d(0, 0, 0)).toBeCloseTo(-0.5, 5);
    expect(d(2, 0, 0)).toBeCloseTo(-0.5, 5);
    expect(d(1, 0, 0)).toBeCloseTo(0.5, 5);
  });

  it("subtracts with a smooth blend", () => {
    const a = run(SDF_SHAPE_NODE, {}, { shape: "box", size: at(1, 1, 1), round: 0 }).geometry;
    const b = run(SDF_SHAPE_NODE, {}, { radius: 0.4, location: at(0.5, 0.5, 0.5) }).geometry;
    const tree = readSdfTree(run(SDF_CSG_NODE, { geometry: a, b }, { operation: "subtract", blend: 0.1 }).geometry)!;
    const d = sdfEvaluator(compileSdfTree(tree));
    expect(d(0.45, 0.45, 0.45)).toBeGreaterThan(0);
    expect(d(-0.3, -0.3, -0.3)).toBeLessThan(0);
  });

  it("folds C and D in and keeps identity when nothing changed", () => {
    const c = ctx();
    const shapes = [-1.5, -0.5, 0.5, 1.5].map((x) => run(SDF_SHAPE_NODE, {}, { radius: 0.3, location: at(x, 0, 0) }).geometry);
    const inputs = { geometry: shapes[0], b: shapes[1], c: shapes[2], d: shapes[3] };
    const first = run(SDF_CSG_NODE, inputs, {}, c).geometry as THREE.Mesh;
    const tree = readSdfTree(first)!;
    expect(tree.kind === "op" && tree.children.length).toBe(4);
    const geometry = first.geometry;
    const again = run(SDF_CSG_NODE, inputs, {}, c).geometry as THREE.Mesh;
    expect(again).toBe(first);
    expect(again.geometry).toBe(geometry);
    expect(readSdfTree(again)).toBe(tree);
  });

  it("passes a plain mesh A through untouched, with a warning", () => {
    const c = ctx();
    const plain = new THREE.Mesh(polyMeshToGeometry(createQuadBox(1, 1, 1)), new THREE.MeshStandardMaterial());
    const out = run(SDF_CSG_NODE, { geometry: plain }, {}, c);
    expect(out.geometry).toBe(plain);
    expect(sdfTreeNodeStatus(c.nodeId)?.[0].warn).toBe(true);
  });

  it("with nothing wired returns no geometry", () => {
    const out = run(SDF_CSG_NODE, {});
    expect(out.geometry).toBeNull();
  });
});

describe("SDF trees in the grid-based Volume nodes", () => {
  it("SDF Shape → SDF Offset samples the tree exactly", () => {
    const shape = run(SDF_SHAPE_NODE, {}, { radius: 0.5 }).geometry;
    const out = run(SDF_OFFSET_NODE, { geometry: shape }, { distance: 0.1, resolution: 32 });
    const grid = readSdfGrid(out.geometry)!;
    expect(grid).toBeTruthy();
    // Away from the centre, where trilinear reads the distance cone's tip shallow.
    expect(Math.abs(sampleSdf(grid, 0.3, 0, 0) + 0.3)).toBeLessThan(0.01);
    expect(Math.abs(sampleSdf(grid, 0, 0.6, 0))).toBeLessThan(0.01);
  });
});

describe("raymarched display", () => {
  const free: EvalContext = { time: 0, step: 0, nodeId: "", connectedOutputs: new Set() };
  const wired: EvalContext = { time: 0, step: 0, nodeId: "", connectedOutputs: new Set(["geometry"]) };

  it("a shape nothing reads draws a proxy box with a patched material", () => {
    const id = `rm-${n++}`;
    const obj = run(SDF_SHAPE_NODE, {}, { display: "raymarch", shape: "torus" }, { ...free, nodeId: id }).geometry as THREE.Mesh;
    expect(obj.geometry.getAttribute("position").count).toBe(24);
    expect(obj.geometry.getAttribute("color")).toBeUndefined();
    const material = obj.material as THREE.MeshStandardMaterial;
    expect(isRaymarchEnabled(material)).toBe(true);
    expect(material.side).toBe(THREE.BackSide);
    expect(material.vertexColors).toBe(false);
    expect(obj.customDepthMaterial).toBeTruthy();
    expect(readSdfTree(obj)?.kind).toBe("shape");
    expect(sdfTreeNodeStatus(id)?.[0].text).toContain("raymarched");
  });

  it("meshes again once something reads it, and back", () => {
    const id = `rm-${n++}`;
    const params = { display: "raymarch" };
    const meshed = run(SDF_SHAPE_NODE, {}, params, { ...wired, nodeId: id }).geometry as THREE.Mesh;
    expect(meshed.geometry.getAttribute("position").count).toBeGreaterThan(100);
    expect(isRaymarchEnabled(meshed.material as THREE.Material)).toBe(false);
    expect((meshed.material as THREE.Material).side).toBe(THREE.FrontSide);
    const marched = run(SDF_SHAPE_NODE, {}, params, { ...free, nodeId: id }).geometry as THREE.Mesh;
    expect(marched).toBe(meshed);
    expect(isRaymarchEnabled(marched.material as THREE.Material)).toBe(true);
    const again = run(SDF_SHAPE_NODE, {}, params, { ...wired, nodeId: id }).geometry as THREE.Mesh;
    expect(again.customDepthMaterial).toBeUndefined();
    expect((again.material as THREE.MeshStandardMaterial).vertexColors).toBe(true);
  });

  it("a raymarched CSG draws with its own copy of A's material, leaving A's alone", () => {
    const a = run(SDF_SHAPE_NODE, {}, { display: "raymarch" }, { ...wired, nodeId: `rm-${n++}` }).geometry as THREE.Mesh;
    const b = run(SDF_SHAPE_NODE, {}, { location: at(0.6, 0, 0) }, { ...wired, nodeId: `rm-${n++}` }).geometry;
    const out = run(SDF_CSG_NODE, { geometry: a, b }, { display: "raymarch" }, { ...free, nodeId: `rm-${n++}` }).geometry as THREE.Mesh;
    expect(out.material).not.toBe(a.material);
    expect(isRaymarchEnabled(out.material as THREE.Material)).toBe(true);
    expect(isRaymarchEnabled(a.material as THREE.Material)).toBe(false);
    expect(out.geometry.getAttribute("position").count).toBe(24);
  });

  it("new nodes start raymarched, saved ones keep the mesh", () => {
    expect(SDF_SHAPE_NODE.newNodeParams?.display).toBe("raymarch");
    expect(SDF_CSG_NODE.newNodeParams?.display).toBe("raymarch");
    expect(SDF_CSG_NODE.newNodeParams?.resolution).toBe(192);
    expect((SDF_SHAPE_NODE.defaultParams as Record<string, unknown>).display).toBe("mesh");
  });
});

describe("off-thread meshing", () => {
  it("shows the previous mesh while the worker meshes the new tree", async () => {
    const executor = new DeferredExecutor();
    setJobExecutor(executor);
    try {
      const c = ctx();
      // First evaluation: nothing to show yet, so it meshes inline.
      const first = run(SDF_SHAPE_NODE, {}, { radius: 0.5 }, c).geometry as THREE.Mesh;
      const geometry = first.geometry;
      const small = geometry.getAttribute("position").count;
      expect(small).toBeGreaterThan(100);
      expect(executor.jobs).toBe(0);

      const bigger = run(SDF_SHAPE_NODE, {}, { radius: 0.5, resolution: 160 }, c).geometry as THREE.Mesh;
      expect(bigger.geometry).toBe(geometry);
      expect(geometry.getAttribute("position").count).toBe(small);
      expect(sdfTreeNodeStatus(c.nodeId)?.some((l) => l.text === "Meshing…")).toBe(true);

      await executor.flush();
      run(SDF_SHAPE_NODE, {}, { radius: 0.5, resolution: 160 }, c);
      expect(executor.jobs).toBe(1);
      expect(geometry.getAttribute("position").count).toBeGreaterThan(small * 4);
      expect(sdfTreeNodeStatus(c.nodeId)?.some((l) => l.text === "Meshing…")).toBe(false);
    } finally {
      setJobExecutor(null);
    }
  });

  it("raymarching asks for no mesh at all", async () => {
    const executor = new DeferredExecutor();
    setJobExecutor(executor);
    try {
      const c = { time: 0, step: 0, nodeId: `rm-${n++}`, connectedOutputs: new Set<string>() };
      run(SDF_SHAPE_NODE, {}, { display: "raymarch" }, c);
      run(SDF_SHAPE_NODE, {}, { display: "raymarch", radius: 0.9 }, c);
      await executor.flush();
      expect(executor.jobs).toBe(0);
      expect(sdfTreeNodeStatus(c.nodeId)?.some((l) => l.text.includes("vertices"))).toBe(false);
    } finally {
      setJobExecutor(null);
    }
  });

  it("accepts resolutions past the old 128 cap", () => {
    const c = ctx();
    run(SDF_SHAPE_NODE, {}, { shape: "box", resolution: 300 }, c);
    expect(sdfTreeNodeStatus(c.nodeId)?.some((l) => /grid 30\d × 30\d × 30\d/.test(l.text))).toBe(true);
  });
});

describe("Freeze", () => {
  /** Largest distance of a frozen vertex from (cx, 0, 0). */
  const reach = (positions: number[], cx = 0) => {
    let r = 0;
    for (let i = 0; i < positions.length; i += 3) r = Math.max(r, Math.hypot(positions[i] - cx, positions[i + 1], positions[i + 2]));
    return r;
  };

  it("a raymarched shape freezes as its surface, not its proxy box", () => {
    const c = { time: 0, step: 0, nodeId: `fz-${n++}`, connectedOutputs: new Set<string>() };
    const obj = run(SDF_SHAPE_NODE, {}, { display: "raymarch", radius: 0.5, location: at(2, 0, 0) }, c).geometry as THREE.Mesh;
    expect(obj.geometry.getAttribute("position").count).toBe(24);
    const data = freezeObjectToGeometryData(obj)!;
    expect(data.positions.length / 3).toBeGreaterThan(500);
    // A sphere of radius 0.5 around x = 2, in world space; the proxy's corners would reach ~0.87.
    expect(reach(data.positions, 2)).toBeLessThan(0.51);
    expect(reach(data.positions, 2)).toBeGreaterThan(0.49);
  });

  it("a raymarched CSG freezes as its surface", () => {
    const wiredCtx = (id: string) => ({ time: 0, step: 0, nodeId: id, connectedOutputs: new Set(["geometry"]) });
    const a = run(SDF_SHAPE_NODE, {}, { radius: 0.5 }, wiredCtx(`fz-${n++}`)).geometry;
    const b = run(SDF_SHAPE_NODE, {}, { radius: 0.5, location: at(0.6, 0, 0) }, wiredCtx(`fz-${n++}`)).geometry;
    const out = run(SDF_CSG_NODE, { geometry: a, b }, { display: "raymarch", blend: 0 }, { time: 0, step: 0, nodeId: `fz-${n++}`, connectedOutputs: new Set() }).geometry as THREE.Mesh;
    expect(out.geometry.getAttribute("position").count).toBe(24);
    const data = freezeObjectToGeometryData(out)!;
    expect(data.positions.length / 3).toBeGreaterThan(500);
    let maxX = -Infinity;
    for (let i = 0; i < data.positions.length; i += 3) maxX = Math.max(maxX, data.positions[i]);
    expect(maxX).toBeCloseTo(1.1, 1);
  });

  it("keeps the painted colours, raymarched or meshed, and the frozen node shows them", () => {
    for (const display of ["raymarch", "mesh"]) {
      const c = { time: 0, step: 0, nodeId: `fz-${n++}`, connectedOutputs: new Set<string>() };
      const obj = run(SDF_SHAPE_NODE, {}, { display, radius: 0.5, color: "#ff0000" }, c).geometry as THREE.Mesh;
      const data = freezeObjectToGeometryData(obj)!;
      expect(data.colors?.length, display).toBe(data.positions.length);
      // Red, as painted (the shape's material is white, so the tint changes nothing).
      expect(data.colors![0], display).toBeCloseTo(1, 3);
      expect(data.colors![1], display).toBeCloseTo(0, 3);
      const frozen = OBJECT_FROZEN_NODE.evaluate({}, { ...(OBJECT_FROZEN_NODE.defaultParams as Record<string, unknown>), ...data }, { time: 0, step: 0, nodeId: `fz-${n++}` }).geometry as THREE.Mesh;
      expect(frozen.geometry.getAttribute("color").count).toBe(data.positions.length / 3);
      expect((frozen.material as THREE.MeshStandardMaterial).vertexColors).toBe(true);
    }
  });

  it("a mesh without vertex colours freezes none", () => {
    const plain = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: 0x00ff00 }));
    expect(freezeObjectToGeometryData(plain)!.colors).toBeUndefined();
  });

  it("a meshed shape still freezes its own mesh", () => {
    const obj = run(SDF_SHAPE_NODE, {}, { radius: 0.5 }).geometry as THREE.Mesh;
    const data = freezeObjectToGeometryData(obj)!;
    expect(data.positions.length / 3).toBe(obj.geometry.getAttribute("position").count);
  });
});
