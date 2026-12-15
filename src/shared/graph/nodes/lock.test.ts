import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { LOCK_NODE, LOCKED_OBJECTS_KEY } from "./lock";

const CTX = { time: 0, step: 0, nodeId: "lock" };

describe("Lock", () => {
  it("names every object wired in, and leaves them untouched", () => {
    const a = new THREE.Mesh();
    const b = new THREE.Group();
    const out = LOCK_NODE.evaluate({ in0: a, in1: b, in2: undefined }, { locked: true }, CTX);
    expect(out[LOCKED_OBJECTS_KEY]).toEqual([a, b]);
    expect(a.parent).toBeNull();
    expect(a.userData).toEqual({});
  });

  it("locks nothing when switched off", () => {
    const out = LOCK_NODE.evaluate({ in0: new THREE.Mesh() }, { locked: false }, CTX);
    expect(out[LOCKED_OBJECTS_KEY]).toEqual([]);
  });
});
