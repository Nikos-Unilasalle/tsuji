import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { depthQuantiles, depthRange } from "./depthCapture";

describe("depthRange", () => {
  it("measures a box's view-space depth from the camera", () => {
    const cam = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
    cam.position.set(0, 0, 10);
    cam.updateMatrixWorld(true);
    const box = new THREE.Box3(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1));
    expect(depthRange(box, cam.matrixWorldInverse, cam.near, cam.far)).toEqual({ near: 9, far: 11 });
  });

  it("clamps to the camera planes and rejects empty or out-of-range boxes", () => {
    const cam = new THREE.PerspectiveCamera(50, 1, 2, 10.5);
    cam.position.set(0, 0, 10);
    cam.updateMatrixWorld(true);
    const box = new THREE.Box3(new THREE.Vector3(-1, -1, -1), new THREE.Vector3(1, 1, 1));
    expect(depthRange(box, cam.matrixWorldInverse, cam.near, cam.far)).toEqual({ near: 9, far: 10.5 });
    expect(depthRange(new THREE.Box3(), cam.matrixWorldInverse, cam.near, cam.far)).toBeNull();
    const behind = new THREE.Box3(new THREE.Vector3(-1, -1, 20), new THREE.Vector3(1, 1, 22));
    expect(depthRange(behind, cam.matrixWorldInverse, cam.near, cam.far)).toBeNull();
  });
});

describe("depthQuantiles", () => {
  const px = (pairs: Array<[number, number]>) => Float32Array.from(pairs.flatMap(([d, a]) => [d, 0, 0, a]));

  it("ignores empty pixels (alpha 0)", () => {
    expect(depthQuantiles(px([[5, 1], [999, 0], [7, 1]]), 0, 1)).toEqual({ lo: 5, hi: 7 });
  });

  it("drops outliers at the tails", () => {
    const pairs: Array<[number, number]> = Array.from({ length: 98 }, (_, i) => [10 + i * 0.01, 1]);
    pairs.push([0.1, 1], [500, 1]);
    const q = depthQuantiles(px(pairs))!;
    expect(q.lo).toBeGreaterThanOrEqual(10);
    expect(q.hi).toBeLessThan(11);
  });

  it("returns null when nothing was hit", () => {
    expect(depthQuantiles(px([[3, 0]]))).toBeNull();
  });
});
