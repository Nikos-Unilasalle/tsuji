import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { sameValues } from "./sameValues";

describe("sameValues", () => {
  it("takes a keyed vector read twice for the same", () => {
    expect(sameValues({ location: new THREE.Vector3(1, 2, 3) }, { location: new THREE.Vector3(1, 2, 3) })).toBe(true);
    expect(sameValues({ points: [new THREE.Vector3()] }, { points: [new THREE.Vector3()] })).toBe(true);
    expect(sameValues({ color: new THREE.Color(1, 0, 0) }, { color: new THREE.Color(0, 0, 0) })).toBe(false);
  });
  it("sees a changed, missing or added value, and does not look inside meshes", () => {
    expect(sameValues({ a: 1 }, { a: 2 })).toBe(false);
    expect(sameValues({ a: 1, b: undefined }, { a: 1, c: undefined })).toBe(false);
    expect(sameValues({ m: new THREE.Mesh() }, { m: new THREE.Mesh() })).toBe(false);
  });
});
