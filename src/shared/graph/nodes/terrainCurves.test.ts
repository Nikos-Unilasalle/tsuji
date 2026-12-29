import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { DEFAULT_REGISTRY } from ".";
import type { Connection } from "../types";
import { polylineCurve } from "../curveLists";
import { updateTerrainHeightsAndNormals } from "../../three/terrainEngine";

const TERRAIN = DEFAULT_REGISTRY.get("object/terrain")!;
let count = 0;
const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** 40 m a side, 128 cells. `shape` gives the height of the ground before any curve. */
function terrain(shape: (x: number, z: number) => number, params: Record<string, unknown> = {}) {
  const sculptOffsets: Record<number, number> = {};
  for (let j = 0; j <= 128; j++) for (let i = 0; i <= 128; i++) sculptOffsets[j * 129 + i] = shape((i / 128) * 40 - 20, (j / 128) * 40 - 20);
  const base: Record<string, unknown> = { ...TERRAIN.defaultParams, layerCount: 3, edgeBreak: 0, paintResolution: "256", sculptOffsets, ...params };
  const nodeId = `curves${count++}`;
  return (inputs: Record<string, unknown>, patch: Record<string, unknown> = {}) => {
    Object.assign(base, patch);
    const out = TERRAIN.evaluate(inputs, base, { nodeId, time: 0, step: 0 } as never) as Record<string, any>;
    const mesh = out.geometry as THREE.Mesh;
    /** The height in the terrain's own space, at the nearest vertex. */
    const at = (x: number, z: number) => mesh.geometry.attributes.position.getY(Math.round(((z + 20) / 40) * 128) * 129 + Math.round(((x + 20) / 40) * 128));
    const white = (mask: THREE.DataTexture, x: number, z: number) => (mask.image.data as Uint8Array)[(Math.floor((0.5 - z / 40) * 256) * 256 + Math.floor((x / 40 + 0.5) * 256)) * 4] / 255;
    return { out, mesh, at, white };
  };
}
const across = () => polylineCurve([V(-20, 0, 0), V(0, 0, 0), V(20, 0, 0)]);
const bumpy = (x: number) => 3 + Math.sin(x * 1.5);

describe("curves of a terrain", () => {
  it("has one more input than curves wired, and an output for each", () => {
    const wires = [{ id: "a", fromNode: "c", fromSocket: "curve", toNode: "t", toSocket: "curve0" }] as Connection[];
    const ids = (side: "dynamicInputs" | "dynamicOutputs", w: Connection[]) => TERRAIN[side]!(w, undefined, { layerCount: 2 }).map((s) => s.id);
    expect(ids("dynamicInputs", [])).toContain("curve0");
    expect(ids("dynamicInputs", wires)).toEqual(expect.arrayContaining(["curve0", "curve1", "layer0"]));
    expect(ids("dynamicOutputs", [])).not.toContain("laid0");
    expect(ids("dynamicOutputs", wires)).toEqual(expect.arrayContaining(["laid0", "mask0"]));
    const fields = TERRAIN.dynamicParamFields!({ id: "t", type: TERRAIN.type, params: { layerCount: 2 }, position: { x: 0, y: 0 } }, wires).map((f) => f.id);
    expect(fields).toEqual(expect.arrayContaining(["curveWork0", "curveWidth0", "curveLayer0"]));
    expect(fields).not.toContain("curveWork1");
    // What the panel shows of a curve just wired is what it does.
    for (const id of fields.filter((f) => /^curve/.test(f))) expect(TERRAIN.defaultParams).toHaveProperty(id);
    expect(TERRAIN.defaultParams).toMatchObject({ curveWork0: "path", curveDownhill5: true });
  });

  it("levels a path from edge to edge, and leaves the rest alone", () => {
    const { at } = terrain((x) => bumpy(x))({ curve0: across() }, { curveWidth0: 4, curveBanks0: 3, curveEven0: 12 });
    for (const x of [-10, -3, 4, 11]) {
      // Flat across, and smoother along than the bumps were.
      expect(at(x, 1.5)).toBeCloseTo(at(x, -1.5), 3);
      expect(at(x, 1.5)).toBeCloseTo(at(x, 0), 1);
      expect(Math.abs(at(x, 0) - 3)).toBeLessThan(0.45);
      expect(at(x, 8)).toBeCloseTo(bumpy(Math.round(((x + 20) / 40) * 128) * (40 / 128) - 20), 3);
    }
  });

  it("digs a river that never climbs, through a rise if it must, and never above its banks", () => {
    // Down towards +x, with a ridge in the way; and the whole slope leans sideways.
    const shape = (x: number, z: number) => 5 - x * 0.1 + 3 * Math.exp(-((x - 4) ** 2) / 6) + z * 0.1;
    const { at, out } = terrain(shape)({ curve0: across() }, { curveWork0: "river", curveWidth0: 4, curveDepth0: 1.2, curveBanks0: 4, curveEven0: 0 });
    let last = Infinity;
    for (let x = -18; x <= 18; x += 2) {
      expect(at(x, 0)).toBeLessThanOrEqual(last + 1e-4);
      last = at(x, 0);
      expect(at(x, 0)).toBeLessThan(at(x, 2.6) - 0.6);
    }
    // Where the banks are: the water it is meant for touches both.
    const laid = out.laid0 as THREE.Curve<THREE.Vector3>;
    for (const t of [0.1, 0.4, 0.8]) {
      const p = laid.getPointAt(t);
      expect(p.y).toBeLessThanOrEqual(shape(p.x, -2) + 0.05);
      expect(p.y - at(p.x, p.z)).toBeGreaterThan(1);
    }
    // Away from it the hill is whole.
    expect(at(4, 10)).toBeCloseTo(shape(4.0625, 10), 1);
  });

  it("brings the ground to the curve's own height, over a hollow too", () => {
    const { at } = terrain(() => 0)({ curve0: polylineCurve([V(-20, 0, 0), V(20, 4, 0)]) }, { curveWork0: "height", curveWidth0: 3, curveBanks0: 2 });
    expect(at(-10, 0)).toBeCloseTo(1, 1);
    expect(at(10, 1)).toBeCloseTo(3, 1);
    expect(at(10, 6)).toBe(0);
  });

  it("lays its layer along it, over the rules and under the painting", () => {
    const { out, white } = terrain(() => 0)({ curve0: across() }, { curveWidth0: 4, curveLayer0: "2" });
    expect(white(out.mask2, 5, 0)).toBeGreaterThan(0.98);
    expect(white(out.mask0, 5, 0)).toBeLessThan(0.02);
    expect(white(out.mask2, 5, 6)).toBe(0);
    const wide = terrain(() => 0)({ curve0: across() }, { curveWidth0: 4, curveLayer0: "2", curveSpill0: 5 });
    expect(wide.white(wide.out.mask2, 5, 6)).toBeGreaterThan(0.9);
  });

  it("follows the curve and the terrain as they move, and works again only then", () => {
    const run = terrain(() => 1);
    const first = run({ curve0: across() }, { curveWork0: "river", curveDepth0: 1, curveWidth0: 4 });
    expect(first.at(0, 0)).toBeCloseTo(0, 1);
    const version = (first.mesh.geometry.getAttribute("position") as THREE.BufferAttribute).version;
    const again = run({ curve0: across() });
    expect((again.mesh.geometry.getAttribute("position") as THREE.BufferAttribute).version).toBe(version);
    expect(again.out.laid0).toBe(first.out.laid0);
    // The curve stays in the world: the terrain slid under it is dug elsewhere.
    const slid = run({ curve0: across() }, { location: V(0, 10, 5) });
    expect(slid.at(0, 0)).toBeCloseTo(1, 3);
    expect(slid.at(0, -5)).toBeCloseTo(0, 1);
    expect((slid.out.laid0 as THREE.Curve<THREE.Vector3>).getPointAt(0.5).toArray()).toEqual([expect.closeTo(0, 1), expect.closeTo(11, 2), expect.closeTo(0, 3)]);
    expect(run({}).at(0, -5)).toBe(1);
  });

  it("keeps the curves while the ground is being sculpted", () => {
    const { mesh, at } = terrain(() => 1)({ curve0: across() }, { curveWork0: "river", curveDepth0: 1, curveWidth0: 4 });
    // What a stroke of the brush does.
    updateTerrainHeightsAndNormals(mesh.geometry, mesh.userData.terrainConfig, null, new Float32Array(129 * 129).fill(3), null);
    expect(at(0, 0)).toBeCloseTo(2, 1);
    expect(at(0, 10)).toBe(3);
  });

  it("takes several curves in one input", () => {
    const { out, at } = terrain(() => 1)({ curve0: [across(), polylineCurve([V(0, 0, 20), V(0, 0, 0)])] }, { curveWork0: "river", curveDepth0: 1, curveWidth0: 4 });
    expect(out.laid0).toHaveLength(2);
    expect(at(0, 10)).toBeCloseTo(0, 1);
    expect(at(10, 0)).toBeCloseTo(0, 1);
    // Where they meet, one bed, no bar across it.
    for (const z of [0, 1, 2, 3]) expect(at(0, z)).toBeLessThan(0.3);
  });
});
