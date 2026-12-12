import { describe, expect, test } from "vitest";
import * as THREE from "three";
import {
  DEFAULT_WORKBENCH_SETTINGS,
  createStudioLightRig,
  normalizeWorkbenchSettings,
  workbenchPassActive,
} from "./workbenchShading";

describe("workbench settings", () => {
  test("defaults match Blender's Screen cavity (Ridge / Valley 1.000)", () => {
    expect(DEFAULT_WORKBENCH_SETTINGS).toEqual({ cavity: true, ridge: 1, valley: 1, ao: true });
  });

  test("garbage falls back to the defaults, numbers are clamped to 0–2.5", () => {
    expect(normalizeWorkbenchSettings(null)).toEqual(DEFAULT_WORKBENCH_SETTINGS);
    expect(normalizeWorkbenchSettings({ cavity: "yes", ridge: 9, valley: -1, ao: false })).toEqual({
      cavity: true,
      ridge: 2.5,
      valley: 0,
      ao: false,
    });
  });

  test("the pass is skipped when it has nothing to do", () => {
    expect(workbenchPassActive({ cavity: false, ridge: 1, valley: 1, ao: false })).toBe(false);
    expect(workbenchPassActive({ cavity: true, ridge: 0, valley: 0, ao: false })).toBe(false);
    expect(workbenchPassActive({ cavity: true, ridge: 0, valley: 0.5, ao: false })).toBe(true);
    expect(workbenchPassActive({ cavity: false, ridge: 0, valley: 0, ao: true })).toBe(true);
  });
});

describe("studio light rig", () => {
  test("the key light follows the camera (always lights the side you look at)", () => {
    const rig = createStudioLightRig();
    const key = rig.group.children.find((c) => (c as THREE.DirectionalLight).isDirectionalLight) as THREE.DirectionalLight;
    const cam = new THREE.PerspectiveCamera();
    for (const pos of [new THREE.Vector3(0, 2, 5), new THREE.Vector3(0, 2, -5), new THREE.Vector3(5, 1, 0)]) {
      cam.position.copy(pos);
      cam.lookAt(0, 0, 0);
      cam.updateMatrixWorld();
      rig.update(cam);
      // Light comes from the camera's side of the subject.
      expect(key.position.clone().normalize().dot(pos.clone().normalize())).toBeGreaterThan(0.3);
    }
  });

  test("casts no shadows (no shadow-map re-renders while orbiting)", () => {
    const rig = createStudioLightRig();
    rig.group.traverse((o) => expect((o as THREE.Light).castShadow ?? false).toBe(false));
  });
});
