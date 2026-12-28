import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { WATER_NODE } from "../graph/nodes/gameWorld";
import { createShoreGeometry } from "./waterSurface";

/** A beach going down to the south, 0.1 for 1, with a cliff on its west side. */
const res = 20;
const size = 20;
const heights = new Float32Array((res + 1) ** 2);
for (let z = 0; z <= res; z++) for (let x = 0; x <= res; x++) heights[z * (res + 1) + x] = x < 3 ? 8 - z * 0.8 : (10 - z) * 0.3;

describe("the shore of a Water Surface", () => {
  it("covers the ground the waves reach, lies on it and faces up", () => {
    const g = createShoreGeometry({ size, res, heights }, 0, 0.3);
    const p = g.attributes.position;
    expect(p.count).toBeGreaterThan(20);
    for (let i = 0; i < p.count; i++) {
      const [x, z] = [p.getX(i) + size / 2, p.getZ(i) + size / 2];
      expect(p.getY(i)).toBeCloseTo(heights[Math.round(z) * (res + 1) + Math.round(x)] + 0.012, 4);
      // None far up the beach, none out in the deep, none up the cliff.
      expect(p.getY(i)).toBeLessThan(1);
      expect(p.getY(i)).toBeGreaterThan(-2.7);
      expect(x).toBeGreaterThanOrEqual(3);
    }
    const [a, b, c] = [0, 1, 2].map((k) => new THREE.Vector3().fromBufferAttribute(p, g.index!.getX(k)));
    expect(b.sub(a).cross(c.sub(a)).y).toBeGreaterThan(0);
  });

  it("is there when asked for only, and never around a pool", () => {
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(40, 40, 8, 8).rotateX(-Math.PI / 2).rotateZ(0.1));
    const shore = (id: string, params: Record<string, unknown>) => {
      const mesh = WATER_NODE.evaluate({ landscape: ground }, { ...WATER_NODE.defaultParams, ...params }, { nodeId: id, time: 0, step: 0 } as never).geometry as THREE.Mesh;
      return mesh.children.filter((c) => c.visible).length;
    };
    expect(shore("old", {})).toBe(0);
    expect(shore("sea", { swash: 0.3 })).toBe(1);
    expect(shore("sea", { swash: 0 })).toBe(0);
    expect(shore("pool", { swash: 0.3, radius: 5 })).toBe(0);
  });
});
