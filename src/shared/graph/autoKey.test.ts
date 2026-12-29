import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { isAutoKeyed, withFirstKeys } from "./autoKey";
import { resolveDefinition } from "./groups";
import { DEFAULT_REGISTRY } from "./nodes";
import type { NodeInstance } from "./types";

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const keyed = (type: string, param: string) => {
  const node: NodeInstance = { id: "n", type, params: {}, position: { x: 0, y: 0 } };
  return isAutoKeyed(node, resolveDefinition(node, DEFAULT_REGISTRY), param);
};

describe("auto-key", () => {
  it("keys the axes that moved, with the value they leave from at the first frame", () => {
    expect(withFirstKeys({}, "box", "location", v(0, 1, 0), v(3, 1, 0), 20)).toEqual({
      box: { "location.x": [{ frame: 0, value: 0 }, { frame: 20, value: 3 }] },
    });
    expect(withFirstKeys(undefined, "box", "amount", 1, 2, 0)).toEqual({ box: { amount: [{ frame: 0, value: 2 }] } });
  });

  it("leaves alone what has keys, and what has not changed", () => {
    const store = { box: { "location.x": [{ frame: 5, value: 9 }] } };
    expect(withFirstKeys(store, "box", "location", v(9, 0, 0), v(1, 0, 0), 20)).toBe(store);
    expect(withFirstKeys(store, "box", "location", v(0, 0, 0), v(0, 2, 0), 20)?.box["location.x"]).toBe(store.box["location.x"]);
    expect(withFirstKeys(store, "box", "amount", 2, 2, 20)).toBe(store);
    const whole = { box: { location: [{ frame: 0, value: v(0, 0, 0) }] } };
    expect(withFirstKeys(whole, "box", "location", v(0, 0, 0), v(1, 0, 0), 20)).toBe(whole);
  });

  it("keys a pose as a whole", () => {
    const rest = [v(0, 0, 0), v(0, 1, 0)];
    const keys = withFirstKeys({}, "rig", "pointsList", rest, [v(0, 0, 0), v(1, 1, 0)], 12)!.rig.pointsList;
    expect(keys.map((k) => k.frame)).toEqual([0, 12]);
    expect(keys[0].value[1]).toEqual({ x: 0, y: 1, z: 0 });
  });

  it("is for what one animates, not for tools and output settings", () => {
    expect(["location", "rotation", "scale"].every((p) => keyed("object/box", p))).toBe(true);
    expect(keyed("geometry/wave-ripple", "amplitude")).toBe(true);
    expect(keyed("rig/human", "pointsList")).toBe(true);
    expect(keyed("structure/group", "location")).toBe(true);
    expect(keyed("curve/grease-pencil", "location")).toBe(true);
    for (const [type, param] of [["curve/grease-pencil", "brushSize"], ["render", "fps"], ["structure/group", "clipLength"], ["object/box", "pivot"], ["object/box", "name"], ["object/sculpt", "brushSize"], ["object/box", "pointsList"]]) {
      expect(keyed(type, param), `${type}.${param}`).toBe(false);
    }
  });
});
