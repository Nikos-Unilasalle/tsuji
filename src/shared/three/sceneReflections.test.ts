import * as THREE from "three";
import { describe, expect, test, vi } from "vitest";
import { EnvironmentData } from "../graph/nodes/environment";
import { ReflectionCaptureRig, SceneReflectionProbe } from "./sceneReflections";

function makeEnv(overrides: Partial<EnvironmentData> = {}): EnvironmentData {
  return {
    color: new THREE.Color(0x3d424b),
    intensity: 1,
    showBackground: false,
    blurriness: 0,
    texture: null,
    backgroundImage: null,
    backgroundFit: "cover",
    backgroundScale: new THREE.Vector3(1, 1, 1),
    backgroundOffset: new THREE.Vector3(0, 0, 0),
    backgroundRotation: 0,
    ambientIntensity: 0.65,
    sunIntensity: 1.2,
    sceneReflections: "probe-auto",
    reflectionResolution: 128,
    reflectionInterval: 15,
    reflectionPosition: new THREE.Vector3(0, 1, 0),
    ssrIntensity: 1,
    ssrMaxDistance: 8,
    ssrThickness: 0.25,
    ssrRoughnessCutoff: 0.5,
    ...overrides,
  };
}

interface MockRigRecord {
  resolution: number;
  target: THREE.WebGLCubeRenderTarget;
  updateCalls: number;
  disposed: boolean;
  capturedStates: {
    environment: THREE.Texture | null;
    background: THREE.Texture | THREE.Color | null;
    autoClear: boolean;
    helperVisible: boolean | undefined;
  }[];
}

function makeFactory(helperRef?: THREE.Object3D) {
  const rigs: MockRigRecord[] = [];
  const factory = (resolution: number, near: number, far: number): ReflectionCaptureRig => {
    const target = new THREE.WebGLCubeRenderTarget(resolution, { type: THREE.HalfFloatType });
    const record: MockRigRecord = {
      resolution,
      target,
      updateCalls: 0,
      disposed: false,
      capturedStates: [],
    };
    const origDispose = target.dispose.bind(target);
    target.dispose = () => {
      record.disposed = true;
      origDispose();
    };
    const camera = new THREE.CubeCamera(near, far, target);
    camera.update = ((renderer: THREE.WebGLRenderer, scene: THREE.Scene) => {
      record.updateCalls++;
      record.capturedStates.push({
        environment: scene.environment,
        background: scene.background as THREE.Texture | THREE.Color | null,
        autoClear: renderer.autoClear,
        helperVisible: helperRef?.visible,
      });
    }) as unknown as typeof camera.update;
    rigs.push(record);
    return { target, camera };
  };
  return { factory, rigs };
}

function fakeRenderer(): THREE.WebGLRenderer {
  return { autoClear: false } as unknown as THREE.WebGLRenderer;
}

describe("SceneReflectionProbe", () => {
  test("returns raw HDRI texture without creating a cubemap when mode is off or ssr", () => {
    const hdri = new THREE.Texture();
    const { factory, rigs } = makeFactory();
    const probe = new SceneReflectionProbe(factory);

    expect(probe.update(fakeRenderer(), new THREE.Scene(), makeEnv({ sceneReflections: "off", texture: hdri }))).toBe(hdri);
    expect(probe.update(fakeRenderer(), new THREE.Scene(), makeEnv({ sceneReflections: "ssr", texture: hdri }))).toBe(hdri);
    expect(rigs.length).toBe(0);
  });

  test("auto mode bakes once for static scenes and re-bakes only when scene or HDRI changes", () => {
    const scene = new THREE.Scene();
    const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: 0xff0000 }));
    scene.add(box);

    const { factory, rigs } = makeFactory();
    const probe = new SceneReflectionProbe(factory);
    const renderer = fakeRenderer();
    const hdri = new THREE.Texture();
    const env = makeEnv({ sceneReflections: "probe-auto", texture: hdri });

    const out1 = probe.update(renderer, scene, env);
    expect(rigs[0].updateCalls).toBe(1);
    expect(out1).toBe(rigs[0].target.texture);
    expect((out1 as THREE.Texture & { pmremVersion?: number }).pmremVersion).toBe(1);

    // Identical scene on next frames -> zero bakes
    probe.update(renderer, scene, env);
    probe.update(renderer, scene, env);
    expect(rigs[0].updateCalls).toBe(1);

    // Moving the object triggers one re-bake
    box.position.set(2, 0, 0);
    probe.update(renderer, scene, env);
    expect(rigs[0].updateCalls).toBe(2);
    expect((out1 as THREE.Texture & { pmremVersion?: number }).pmremVersion).toBe(2);

    // HDRI texture update triggers re-bake
    hdri.needsUpdate = true;
    probe.update(renderer, scene, env);
    expect(rigs[0].updateCalls).toBe(3);
  });

  test("captures against raw HDRI, hides helpers, and restores scene/renderer state", () => {
    const scene = new THREE.Scene();
    const helper = new THREE.AxesHelper(1);
    helper.userData.isHelper = true;
    scene.add(helper);

    const hdri = new THREE.Texture();
    const prevEnv = new THREE.Texture();
    const prevBg = new THREE.Color(0x111111);
    scene.environment = prevEnv;
    scene.background = prevBg;

    const { factory, rigs } = makeFactory(helper);
    const probe = new SceneReflectionProbe(factory);
    const renderer = fakeRenderer();

    probe.update(renderer, scene, makeEnv({ sceneReflections: "probe-auto", texture: hdri, showBackground: false }));

    const cap = rigs[0].capturedStates[0];
    // Never feeds the probe's own cubemap back into itself, and captures HDRI sky
    // even when Show Background is false.
    expect(cap.environment).toBe(hdri);
    expect(cap.background).toBe(hdri);
    expect(cap.autoClear).toBe(true);
    expect(cap.helperVisible).toBe(false);

    // Restored after bake
    expect(scene.environment).toBe(prevEnv);
    expect(scene.background).toBe(prevBg);
    expect(renderer.autoClear).toBe(false);
    expect(helper.visible).toBe(true);
  });

  test("interval mode bakes every N frames and always mode bakes every frame", () => {
    const scene = new THREE.Scene();
    const { factory, rigs } = makeFactory();
    const probe = new SceneReflectionProbe(factory);
    const renderer = fakeRenderer();

    const intervalEnv = makeEnv({ sceneReflections: "probe-interval", reflectionInterval: 3 });
    for (let i = 0; i < 6; i++) probe.update(renderer, scene, intervalEnv);
    // Baked on frames 0 and 3
    expect(rigs[0].updateCalls).toBe(2);

    const alwaysEnv = makeEnv({ sceneReflections: "probe-always" });
    probe.update(renderer, scene, alwaysEnv);
    probe.update(renderer, scene, alwaysEnv);
    expect(rigs[0].updateCalls).toBe(4);
  });

  test("disposes the previous WebGLCubeRenderTarget when resolution changes or probe disposes", () => {
    const scene = new THREE.Scene();
    const { factory, rigs } = makeFactory();
    const probe = new SceneReflectionProbe(factory);
    const renderer = fakeRenderer();

    probe.update(renderer, scene, makeEnv({ reflectionResolution: 64 }));
    expect(rigs[0].resolution).toBe(64);
    expect(rigs[0].disposed).toBe(false);

    probe.update(renderer, scene, makeEnv({ reflectionResolution: 256 }));
    expect(rigs[0].disposed).toBe(true);
    expect(rigs[1].resolution).toBe(256);

    probe.dispose();
    expect(rigs[1].disposed).toBe(true);
    expect(vi.fn()).toBeDefined();
  });
});
