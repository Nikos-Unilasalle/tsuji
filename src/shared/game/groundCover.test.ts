import * as THREE from "three";
import { expect, it } from "vitest";
import { GROUND_COVER_NODE } from "../graph/nodes/gameWorld";

it("Wild Grass & Flowers grows by the maps wired in, where they say they lie", () => {
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(40, 40, 8, 8).rotateX(-Math.PI / 2));
  const mask = new THREE.DataTexture(new Uint8Array(4), 1, 1);
  mask.userData.mapPlacement = { center: new THREE.Vector2(3, -2), size: 25 };
  const uniforms = (inputs: Record<string, unknown>) => {
    const out = GROUND_COVER_NODE.evaluate({ landscape: ground, ...inputs }, GROUND_COVER_NODE.defaultParams, { nodeId: "cover", time: 0, step: 0 } as never);
    return (out.geometry as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>).material.uniforms;
  };
  const wired = uniforms({ grassMap: mask, flowerMap: new THREE.Texture() });
  expect(wired.uGrassMap.value).toBe(mask);
  expect(wired.uGrassPlace.value.toArray()).toEqual([3, -2, 25]);
  // A plain picture is stretched over the ground.
  expect(wired.uFlowerPlace.value.z).toBeCloseTo(40);
  // Unplugged, the ground decides again.
  expect(uniforms({}).uGrassPlace.value.z).toBe(0);
});
