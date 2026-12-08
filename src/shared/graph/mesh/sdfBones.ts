import * as THREE from "three";
import type { SdfTree } from "./sdfTree";
import type { Vec3 } from "./sdfGrid";

/*
 * Balls swept along segments, as SDF shapes: what Skin Graph builds bones
 * from and Strokes to SDF builds tubes from.
 */

const UP = new THREE.Vector3(0, 1, 0);

/** The round cone from ball (a, ra) to ball (b, rb): its own +Y runs from a to b. */
export function boneShape(a: THREE.Vector3, ra: number, b: THREE.Vector3, rb: number, color: Vec3 | null): SdfTree {
  const along = b.clone().sub(a);
  const length = along.length();
  const turn = length > 1e-9 ? new THREE.Quaternion().setFromUnitVectors(UP, along.divideScalar(length)) : new THREE.Quaternion();
  const m = new THREE.Matrix4().compose(a.clone().add(b).multiplyScalar(0.5), turn, new THREE.Vector3(1, 1, 1));
  return { kind: "shape", shape: "roundCone", size: [ra, length / 2, rb], round: 0, matrix: [...m.elements], color };
}

export function ballShape(at: THREE.Vector3, r: number, color: Vec3 | null): SdfTree {
  const m = new THREE.Matrix4().makeTranslation(at.x, at.y, at.z);
  return { kind: "shape", shape: "sphere", size: [r, 0, 0], round: 0, matrix: [...m.elements], color };
}
