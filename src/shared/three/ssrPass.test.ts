import * as THREE from "three";
import { describe, expect, test } from "vitest";
import { ComposerSsrPass, SsrPass } from "./ssrPass";

describe("SsrPass", () => {
  test("constructs, configures composer adapter, and disposes cleanly headless", () => {
    const pass = new SsrPass();
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 100);
    const adapter = new ComposerSsrPass(pass, scene, camera);

    expect(adapter.needsSwap).toBe(true);
    adapter.configure(scene, camera, {
      intensity: 0.85,
      maxDistance: 10,
      thickness: 0.3,
      roughnessCutoff: 0.45,
    });
    pass.dispose();
  });

  test("preserves scene depth in standalone mode and skips matte/sky fragments", () => {
    const pass = new SsrPass() as unknown as {
      ssrMaterial: THREE.ShaderMaterial;
      compositeMaterial: THREE.ShaderMaterial;
    };
    expect(pass.compositeMaterial.fragmentShader).toContain("gl_FragDepth = d;");
    expect(pass.compositeMaterial.depthFunc).toBe(THREE.AlwaysDepth);
    expect(pass.ssrMaterial.fragmentShader).toContain("roughness >= roughnessCutoff");
    expect(pass.ssrMaterial.fragmentShader).toContain("g.a < 0.45");
  });
});
