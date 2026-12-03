import * as THREE from "three";
import { describe, expect, it } from "vitest";
import type { EvalContext, NodeDefinition } from "../types";
import { compileSdfTree, sdfEvaluator } from "../mesh/sdfTree";
import { createQuadBox } from "../quadMesh";
import { polyMeshToGeometry } from "../mesh/polyIO";
import { readSdfTree, SDF_CSG_NODE, SDF_SHAPE_NODE, sdfTreeNodeStatus } from "./sdfTreeNodes";
import { SDF_BEND_NODE, SDF_DISPLACE_NODE, SDF_MIRROR_NODE, SDF_REPEAT_NODE, SDF_SHELL_NODE, SDF_TWIST_NODE } from "./sdfDomainNodes";
import { MESH_TO_SDF_NODE } from "./volumeNodes";
import { isRaymarchEnabled } from "../../three/raymarchMaterial";

let n = 0;
const ctx = (extra: Partial<EvalContext> = {}): EvalContext => ({ time: 0, step: 0, nodeId: `dom-${n++}`, ...extra });

function run(def: NodeDefinition, inputs: Record<string, unknown>, params: Record<string, unknown> = {}, c = ctx()) {
  return def.evaluate(inputs, { ...(def.defaultParams as Record<string, unknown>), ...params }, c);
}

const at = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const field = (obj: unknown) => sdfEvaluator(compileSdfTree(readSdfTree(obj)!));

describe("SDF domain nodes", () => {
  it("Mirror copies a shape across its plane, through the input's own pose", () => {
    const sphere = run(SDF_SHAPE_NODE, {}, { radius: 0.3, location: at(5, 0, 0) }).geometry as THREE.Mesh;
    // The shape sits at x = 5 in the world, at its own origin locally: mirror around a centre 1 unit to its left.
    const out = run(SDF_MIRROR_NODE, { geometry: sphere }, { axis: "x", center: at(-1, 0, 0) }).geometry as THREE.Mesh;
    expect(readSdfTree(out)?.kind).toBe("domain");
    expect(out.matrix.elements[12]).toBeCloseTo(5);
    const f = field(out);
    expect(f(0, 0, 0)).toBeCloseTo(-0.3, 5);
    expect(f(-2, 0, 0)).toBeCloseTo(-0.3, 5);
  });

  it("Repeat lays out the copies asked for", () => {
    const sphere = run(SDF_SHAPE_NODE, {}, { radius: 0.2 }).geometry;
    const f = field(run(SDF_REPEAT_NODE, { geometry: sphere }, { count: at(3, 2, 1), spacing: at(1, 0.6, 0) }).geometry);
    for (const x of [-1, 0, 1]) for (const y of [-0.3, 0.3]) expect(f(x, y, 0)).toBeCloseTo(-0.2, 5);
    expect(f(0, 0.9, 0)).toBeGreaterThan(0);
  });

  it("Twist turns around the chosen axis; its angle socket reads degrees", () => {
    // A flat bar along X: thin in Y, wide in Z.
    const bar = run(SDF_SHAPE_NODE, {}, { shape: "box", size: at(2, 0.2, 0.6), round: 0 }).geometry;
    const c = ctx({ connectedInputs: new Set(["angle"]) });
    // 90 (degrees, wired) per unit around X: untwisted at x = 0, its width turned onto Y near x = 1.
    const twisted = run(SDF_TWIST_NODE, { geometry: bar, angle: 90 }, { axis: "x" }, c).geometry;
    const f = field(twisted);
    expect(f(0, 0, 0.25)).toBeLessThan(0);
    expect(f(0, 0.25, 0)).toBeGreaterThan(0);
    expect(f(0.99, 0.25, 0)).toBeLessThan(0);
    expect(f(0.99, 0, 0.25)).toBeGreaterThan(0);
  });

  it("Bend, Shell and Displace each wrap the input in their domain", () => {
    const sphere = run(SDF_SHAPE_NODE, {}, { radius: 0.5 }).geometry;
    expect(readSdfTree(run(SDF_BEND_NODE, { geometry: sphere }).geometry)?.kind).toBe("domain");
    const shell = field(run(SDF_SHELL_NODE, { geometry: sphere }, { thickness: 0.05 }).geometry);
    expect(shell(0, 0, 0)).toBeGreaterThan(0);
    expect(shell(0.5, 0, 0)).toBeLessThan(0);
    const bumpy = run(SDF_DISPLACE_NODE, { geometry: sphere }, { amount: 0.1 }).geometry as THREE.Mesh;
    expect(bumpy.geometry.getAttribute("position").count).toBeGreaterThan(100);
  });

  it("raymarches like the other SDF nodes while nothing reads it", () => {
    const sphere = run(SDF_SHAPE_NODE, {}, { radius: 0.5 }).geometry;
    const out = run(SDF_TWIST_NODE, { geometry: sphere }, { display: "raymarch" }, ctx({ connectedOutputs: new Set() })).geometry as THREE.Mesh;
    expect(out.geometry.getAttribute("position").count).toBe(24);
    expect(isRaymarchEnabled(out.material as THREE.Material)).toBe(true);
  });

  it("says what to wire when the input is not an SDF", () => {
    const c = ctx();
    const plain = new THREE.Mesh(polyMeshToGeometry(createQuadBox(1, 1, 1)), new THREE.MeshStandardMaterial());
    expect(run(SDF_SHELL_NODE, { geometry: plain }, {}, c).geometry).toBe(plain);
    expect(sdfTreeNodeStatus(c.nodeId)?.[0].text).toContain("Mesh to SDF");
  });
});

describe("meshes as grid leaves", () => {
  it("Mesh to SDF → SDF Combine blends an imported mesh with an analytic shape", () => {
    const box = new THREE.Mesh(polyMeshToGeometry(createQuadBox(1, 1, 1)), new THREE.MeshStandardMaterial({ color: 0x00ff00 }));
    const volume = run(MESH_TO_SDF_NODE, { geometry: box }, { resolution: 32 }).geometry;
    const sphere = run(SDF_SHAPE_NODE, {}, { radius: 0.4, location: at(0.8, 0, 0) }).geometry;
    const c = ctx();
    const out = run(SDF_CSG_NODE, { geometry: volume, b: sphere }, { blend: 0.1 }, c).geometry as THREE.Mesh;
    const tree = readSdfTree(out)!;
    expect(tree.kind === "op" && tree.children[0].kind).toBe("grid");
    // As A, its material is the result's and already tints it: the leaf paints nothing.
    expect(tree.kind === "op" && tree.children[0].kind === "grid" && tree.children[0].color).toBeNull();
    const f = field(out);
    expect(f(0, 0, 0)).toBeLessThan(-0.4);
    expect(f(1.1, 0, 0)).toBeLessThan(0);
    expect(f(2, 0, 0)).toBeGreaterThan(0);
    expect(sdfTreeNodeStatus(c.nodeId)?.some((l) => l.warn)).toBe(false);
    // As B, the mesh's material colour paints its leaf.
    const swapped = readSdfTree(run(SDF_CSG_NODE, { geometry: sphere, b: volume }, { blend: 0.1 }).geometry)!;
    const leaf = swapped.kind === "op" ? swapped.children[1] : null;
    expect(leaf?.kind === "grid" && leaf.color?.[1]).toBeCloseTo(1, 3);
  });
});
