import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { DEFAULT_REGISTRY } from ".";
import { paintTerrain, savedTerrainPaint } from "./terrain";
import { initBvhRaycast } from "../../three/bvh";
import { blankPaint, decodePaint, encodePaint, paintStroke, refitPaint, ruleAmount } from "../../three/terrainLayers";

initBvhRaycast();
const TERRAIN = DEFAULT_REGISTRY.get("object/terrain")!;
let count = 0;

/** A 40 m square, flat on the left, a 45° ramp up to 10 m, then a plateau. */
function hill(): Record<number, number> {
  const offsets: Record<number, number> = {};
  for (let j = 0; j <= 64; j++) for (let i = 0; i <= 64; i++) offsets[j * 65 + i] = Math.max(0, Math.min(10, (i / 64) * 40 - 20));
  return offsets;
}
function terrain(params: Record<string, unknown> = {}) {
  const id = `terrain${count++}`;
  const base: Record<string, unknown> = { ...TERRAIN.defaultParams, resolution: "64x64", layerCount: 3, edgeBreak: 0, paintResolution: "256", sculptOffsets: hill(), ...params };
  const run = (patch: Record<string, unknown> = {}, inputs: Record<string, unknown> = {}) => {
    Object.assign(base, patch);
    return TERRAIN.evaluate(inputs, base, { nodeId: id, time: 0, step: 0, connectedOutputs: new Set(["mask0", "mask1", "mask2", "mask3", "mask4"]) } as never) as Record<string, any>;
  };
  return { id, run };
}
/** What a mask says at a place of the world. */
function white(mask: THREE.DataTexture, x: number, z: number): number {
  const { center, size } = mask.userData.mapPlacement as { center: THREE.Vector2; size: number };
  const { width, data } = mask.image as { width: number; data: Uint8Array };
  const u = (x - center.x) / size + 0.5;
  const v = 0.5 - (z - center.y) / size;
  return data[(Math.floor(v * width) * width + Math.floor(u * width)) * 4] / 255;
}

describe("a terrain's layers", () => {
  it("has a texture in and a mask out for each, and none unless asked", () => {
    const ids = (side: "dynamicInputs" | "dynamicOutputs", params: Record<string, unknown>, wires: never[] = []) => TERRAIN[side]!(wires, undefined, params).map((s) => s.id);
    expect(ids("dynamicInputs", { layerCount: 2 })).toEqual(expect.arrayContaining(["heightmap", "layer0", "layer1", "location"]));
    expect(ids("dynamicOutputs", { layerCount: 2 })).toEqual(expect.arrayContaining(["geometry", "heightmap", "mask0", "mask1"]));
    expect(ids("dynamicOutputs", { layerCount: 0 })).not.toContain("mask0");
    // A wire in the way keeps its socket.
    expect(ids("dynamicOutputs", { layerCount: 1 }, [{ fromSocket: "mask2" }] as never)).toContain("mask2");
    expect(TERRAIN.newNodeParams?.layerCount).toBe(3);
    expect(TERRAIN.defaultParams.layerCount).toBe(0);
  });

  it("lays rock on the slope and grass on the flat, by itself", () => {
    const { mask0, mask1, mask2 } = terrain().run();
    expect(white(mask0, -12, 0)).toBeGreaterThan(0.95);
    expect(white(mask1, 5, 0)).toBeGreaterThan(0.95);
    expect(white(mask1, 16, 0)).toBeLessThan(0.05);
    expect(white(mask2, 5, 0)).toBe(0);
  });

  it("always adds up to a covered ground", () => {
    const out = terrain({ layerCount: 5, layerFrom3: 8, layerFrom4: 1 }).run();
    for (const [x, z] of [[-15, 3], [1, 0], [4, -9], [9, 9], [15, 15]]) {
      const sum = [0, 1, 2, 3, 4].reduce((s, i) => s + white(out[`mask${i}`], x, z), 0);
      expect(sum).toBeCloseTo(1, 1);
    }
    expect(ruleAmount({ rule: "low", from: 1, blend: 0.5 }, 0, 0)).toBe(1);
    expect(ruleAmount({ rule: "low", from: 1, blend: 0.5 }, 3, 0)).toBe(0);
  });

  it("is painted where the brush goes, and given back to the rules by erasing", () => {
    const t = terrain();
    t.run();
    const stroke = { layer: 2, radius: 3, strength: 1, falloff: "flat", at: { x: -10, z: 8 } };
    for (let i = 0; i < 4; i++) expect(paintTerrain(t.id, { ...stroke, tool: "paint" })).toBe(true);
    let out = t.run();
    expect(white(out.mask2, -10, 8)).toBeCloseTo(1, 1);
    expect(white(out.mask0, -10, 8)).toBeLessThan(0.05);
    // Not mirrored: the same spot across the middle is untouched.
    expect(white(out.mask2, -10, -8)).toBe(0);
    expect(white(out.mask2, 10, 8)).toBe(0);
    for (let i = 0; i < 4; i++) paintTerrain(t.id, { ...stroke, tool: "erase" });
    out = t.run();
    expect(white(out.mask0, -10, 8)).toBeGreaterThan(0.95);
  });

  it("goes on laying rock on a hill raised afterwards, but not over the paint", () => {
    const t = terrain({ sculptOffsets: {} });
    expect(white(t.run().mask1, 5, 0)).toBe(0);
    for (let i = 0; i < 4; i++) paintTerrain(t.id, { tool: "paint", layer: 2, radius: 2, strength: 1, falloff: "flat", at: { x: 5, z: 10 } });
    const out = t.run({ sculptOffsets: hill() });
    expect(white(out.mask1, 5, 0)).toBeGreaterThan(0.9);
    expect(white(out.mask2, 5, 10)).toBeGreaterThan(0.9);
    expect(white(out.mask1, 5, 10)).toBeLessThan(0.1);
  });

  it("is saved small, and comes back the same; an undone stroke is undone", () => {
    const t = terrain();
    t.run();
    for (let i = -15; i < 15; i += 1) paintTerrain(t.id, { tool: "paint", layer: 2, radius: 2, strength: 0.8, falloff: "smooth", at: { x: i + 1, z: i / 2 }, from: { x: i, z: i / 2 } });
    const before = t.run().mask2.image.data.slice();
    const saved = savedTerrainPaint(t.id)!;
    expect(saved.length).toBeLessThan(30_000);
    const again = terrain({ layerPaint: saved }).run().mask2.image.data as Uint8Array;
    expect(again.every((v, i) => Math.abs(v - before[i]) <= 1)).toBe(true);
    t.run({ layerPaint: saved });
    expect(white(t.run({ layerPaint: "" }).mask2, 0, 0)).toBe(0);
    expect(white(t.run({ layerPaint: saved }).mask2, 0, 0)).toBeGreaterThan(0.5);
    expect(decodePaint("layers1:256:3:garbage")).toBeNull();
    expect(encodePaint(blankPaint(64, 2))).toBe("");
  });

  it("keeps the painting when its sharpness or the number of layers changes", () => {
    const paint = blankPaint(256, 3);
    for (let i = 0; i < 4; i++) paintStroke(paint, { width: 40, depth: 40 }, { tool: "paint", layer: 1, radius: 5, strength: 1, falloff: "flat", at: { x: 10, z: -10 } });
    const at = (p: typeof paint, slot: number) => p.weights[(Math.floor(0.25 * p.res) * p.res + Math.floor(0.75 * p.res)) * (p.count + 1) + slot];
    expect(at(paint, 2)).toBeCloseTo(1, 2);
    expect(at(refitPaint(paint, 512, 5), 2)).toBeCloseTo(1, 2);
    const fewer = refitPaint(paint, 256, 1);
    expect(at(fewer, 0)).toBeCloseTo(1, 2);
  });

  it("places its masks where it is moved, and in a square when it is longer than wide", () => {
    const { mask1 } = terrain({ location: new THREE.Vector3(100, 0, 50) }).run();
    expect(white(mask1, 105, 50)).toBeGreaterThan(0.95);
    const long = terrain({ depth: 20 }).run();
    expect(long.mask0.userData.mapPlacement.size).toBe(40);
    expect(white(long.mask1, 5, 5)).toBeGreaterThan(0.9);
    expect(white(long.mask0, -10, 15)).toBe(0);
  });

  it("wears its layers, unless a material is wired in", () => {
    const t = terrain();
    const own = t.run().geometry.material as THREE.MeshStandardMaterial;
    expect(own.customProgramCacheKey()).toBe("ground|ccc");
    const picture = new THREE.DataTexture(new Uint8Array(16), 2, 2);
    t.run({}, { layer0: picture, layer1: picture });
    expect(own.customProgramCacheKey()).toBe("ground|tsc");
    // The picture itself is left as it was wired.
    expect(picture.wrapS).toBe(THREE.ClampToEdgeWrapping);
    const bare = t.run({ layerCount: 0 });
    expect(bare.geometry.material).not.toBe(own);
    expect(bare.mask0).toBeUndefined();
    // A wire left on a layer taken away does not bring it back.
    expect(t.run({ layerCount: 1 }).mask2).toBeUndefined();
  });
});

describe("Scatter on Surface, by a mask", () => {
  const SCATTER = DEFAULT_REGISTRY.get("physics/sample")!;
  const scatter = (geometry: unknown, params: Record<string, unknown>, mask?: THREE.Texture) =>
    SCATTER.evaluate({ geometry, mask }, { ...SCATTER.defaultParams, ...params }, { nodeId: `scatter${count++}`, time: 0, step: 0, connectedInputs: new Set(mask ? ["geometry", "mask"] : ["geometry"]) } as never) as { points: THREE.Vector3[]; normals: THREE.Vector3[] };

  it("puts everything on the slope that the rock covers", () => {
    const { geometry, mask1 } = terrain().run();
    const { points, normals } = scatter(geometry, { count: 200 }, mask1);
    expect(points).toHaveLength(200);
    expect(normals).toHaveLength(200);
    expect(points.every((p) => p.x > -0.8 && p.x < 10.8)).toBe(true);
  });

  it("keeps to slopes, heights and distances", () => {
    const { geometry } = terrain().run();
    expect(scatter(geometry, { count: 100, maxSlope: 20 }).points.every((p) => p.x < 0.8 || p.x > 9.2)).toBe(true);
    expect(scatter(geometry, { count: 100, minHeight: 9 }).points.every((p) => p.y >= 9)).toBe(true);
    const { points } = scatter(geometry, { count: 5000, spacing: 3 });
    expect(points.length).toBeGreaterThan(60);
    expect(points.length).toBeLessThan(400);
    for (let i = 0; i < points.length; i++) for (let j = 0; j < i; j++) expect(points[i].distanceTo(points[j])).toBeGreaterThanOrEqual(3);
  });

  it("scatters as before when nothing is asked", () => {
    const { geometry } = terrain().run();
    expect(scatter(geometry, { count: 30 }).points[7].toArray()).toEqual(scatter(geometry, { count: 30 }).points[7].toArray());
    expect(scatter(geometry, { count: 30 }).points).toHaveLength(30);
  });
});
