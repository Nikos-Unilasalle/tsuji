import * as THREE from "three";
import { describe, expect, it } from "vitest";
import type { EvalContext, NodeDefinition } from "../types";
import { withoutSdfColors, type SdfTree } from "../mesh/sdfTree";
import { disposeSdfMaterialSlot, wiredSdfMaterial, type SdfMaterialSlot } from "./sdfMaterial";
import { readSdfTree, SDF_CSG_NODE, SDF_SHAPE_NODE } from "./sdfTreeNodes";
import { SDF_STACK_NODE } from "./sdfStack";

let n = 0;
const ctx = (): EvalContext => ({ time: 0, step: 0, nodeId: `sdfmat-${n++}` });
function run(def: NodeDefinition, inputs: Record<string, unknown>, params: Record<string, unknown> = {}, c = ctx()) {
  return def.evaluate(inputs, { ...(def.defaultParams as Record<string, unknown>), ...params }, c);
}

/** A Material node's output, as materialParamsFromValue reads it. */
const values = (over: Record<string, unknown> = {}) => ({
  color: new THREE.Color(0x3366ff),
  emissive: new THREE.Color(0),
  emissiveIntensity: 1,
  shadeless: false,
  roughness: 0.2,
  metalness: 0.9,
  wireframe: false,
  opacity: 1,
  transmission: 0,
  thickness: 0.5,
  ...over,
});

describe("wiredSdfMaterial", () => {
  it("builds the node's own material from a Material node's values, by kind", () => {
    const slot: SdfMaterialSlot = {};
    const standard = wiredSdfMaterial(slot, values())!;
    expect(standard.material).toBeInstanceOf(THREE.MeshStandardMaterial);
    expect((standard.material as THREE.MeshStandardMaterial).color.getHex()).toBe(0x3366ff);
    expect((standard.material as THREE.MeshStandardMaterial).metalness).toBeCloseTo(0.9);
    expect(standard.raymarch).toBe(true);
    // Same kind: the same material, edited in place.
    const again = wiredSdfMaterial(slot, values({ roughness: 0.7 }))!;
    expect(again.material).toBe(standard.material);
    expect(wiredSdfMaterial(slot, values({ transmission: 0.5 }))!.material).toBeInstanceOf(THREE.MeshPhysicalMaterial);
    expect(wiredSdfMaterial(slot, values({ shadeless: true }))!.material).toBeInstanceOf(THREE.MeshBasicMaterial);
  });

  it("draws with a copy of a custom material, never the wired one", () => {
    const slot: SdfMaterialSlot = {};
    const toon = new THREE.MeshToonMaterial({ color: 0xff0000 });
    const first = wiredSdfMaterial(slot, toon)!;
    expect(first.material).not.toBe(toon);
    expect(first.material).toBeInstanceOf(THREE.MeshToonMaterial);
    expect(first.raymarch).toBe(true);
    // The source changes: the copy follows on the next evaluation.
    toon.color.set(0x00ff00);
    expect((wiredSdfMaterial(slot, toon)!.material as THREE.MeshToonMaterial).color.getHex()).toBe(0x00ff00);
  });

  it("shares a shader material's uniforms and keeps it off the raymarcher", () => {
    const slot: SdfMaterialSlot = {};
    const shader = new THREE.ShaderMaterial({ uniforms: { time: { value: 0 } } });
    const wired = wiredSdfMaterial(slot, shader)!;
    expect((wired.material as THREE.ShaderMaterial).uniforms).toBe(shader.uniforms);
    expect(wired.raymarch).toBe(false);
  });

  it("lets go of its material once nothing is wired", () => {
    const slot: SdfMaterialSlot = {};
    wiredSdfMaterial(slot, values());
    expect(wiredSdfMaterial(slot, undefined)).toBeNull();
    expect(slot.material).toBeUndefined();
    disposeSdfMaterialSlot(slot);
  });
});

describe("withoutSdfColors", () => {
  it("clears every colour and is stable per tree", () => {
    const shape = (color: [number, number, number] | null): SdfTree => ({ kind: "shape", shape: "sphere", size: [1, 0, 0], round: 0, matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], color });
    const tree: SdfTree = { kind: "op", op: "union", blend: 0.1, children: [shape([1, 0, 0]), shape(null)] };
    const plain = withoutSdfColors(tree);
    expect(plain.kind === "op" && plain.children.every((c) => c.kind === "shape" && c.color === null)).toBe(true);
    expect(withoutSdfColors(tree)).toBe(plain);
    expect(tree.kind === "op" && tree.children[0].kind === "shape" && tree.children[0].color).toEqual([1, 0, 0]);
  });
});

describe("SDF nodes with a Material wired", () => {
  it("SDF Shape draws with its copy of the material, tinted by its colour unless told otherwise", () => {
    const c = ctx();
    const mesh = run(SDF_SHAPE_NODE, { material: values() }, {}, c).geometry as THREE.Mesh;
    const material = mesh.material as THREE.MeshStandardMaterial;
    expect(material.color.getHex()).toBe(0x3366ff);
    expect(material.vertexColors).toBe(true);
    expect(mesh.geometry.getAttribute("color")).toBeTruthy();

    const untinted = run(SDF_SHAPE_NODE, { material: values() }, { materialTint: false }, c).geometry as THREE.Mesh;
    expect(untinted.geometry.getAttribute("color")).toBeUndefined();
    expect((untinted.material as THREE.Material).vertexColors).toBe(false);
    // Downstream still gets the coloured tree.
    const tree = readSdfTree(untinted)!;
    expect(tree.kind === "shape" && tree.color).not.toBeNull();

    const unwired = run(SDF_SHAPE_NODE, {}, {}, c).geometry as THREE.Mesh;
    expect(unwired.material).not.toBe(material);
    expect((unwired.material as THREE.MeshStandardMaterial).color.getHex()).toBe(0xffffff);
  });

  it("SDF Combine draws with the wired material instead of A's", () => {
    const a = run(SDF_SHAPE_NODE, {}, {}).geometry as THREE.Mesh;
    const b = run(SDF_SHAPE_NODE, {}, { location: new THREE.Vector3(0.6, 0, 0) }).geometry as THREE.Mesh;
    const out = run(SDF_CSG_NODE, { geometry: a, b, material: values({ metalness: 0.3 }) }).geometry as THREE.Mesh;
    expect(out.material).not.toBe(a.material);
    expect((out.material as THREE.MeshStandardMaterial).color.getHex()).toBe(0x3366ff);
    expect((out.material as THREE.MeshStandardMaterial).metalness).toBeCloseTo(0.3);
  });

  it("SDF Stack draws with the wired material", () => {
    const out = run(SDF_STACK_NODE, { material: values() }).geometry as THREE.Mesh;
    expect((out.material as THREE.MeshStandardMaterial).color.getHex()).toBe(0x3366ff);
  });
});
