import * as THREE from "three";
import { EnvironmentData } from "../graph/nodes/environment";

export interface ReflectionCaptureRig {
  target: THREE.WebGLCubeRenderTarget;
  camera: THREE.CubeCamera;
}

export type CaptureRigFactory = (resolution: number, near: number, far: number) => ReflectionCaptureRig;

const DEFAULT_NEAR = 0.1;
const DEFAULT_FAR = 100;

function defaultCreateCaptureRig(resolution: number, near: number, far: number): ReflectionCaptureRig {
  const target = new THREE.WebGLCubeRenderTarget(resolution, {
    type: THREE.HalfFloatType,
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
  });
  const camera = new THREE.CubeCamera(near, far, target);
  return { target, camera };
}

function isEditorHelper(obj: THREE.Object3D): boolean {
  return Boolean(
    obj.userData?.isHelper ||
      obj.userData?.workbenchRig ||
      obj instanceof THREE.AxesHelper ||
      obj instanceof THREE.CameraHelper,
  );
}

function pushMatrix(sig: number[], m: THREE.Matrix4): void {
  const e = m.elements;
  for (let i = 0; i < 16; i++) sig.push(e[i]);
}

function pushMaterial(sig: number[], material: THREE.Material | undefined): void {
  if (!material) {
    sig.push(0);
    return;
  }
  const m = material as THREE.MeshStandardMaterial;
  sig.push(
    (material as unknown as { id: number }).id,
    m.visible ? 1 : 0,
    m.side,
    m.transparent ? 1 : 0,
    m.opacity ?? 1,
    m.color ? m.color.getHex() : 0,
    m.emissive ? m.emissive.getHex() : 0,
    m.emissiveIntensity ?? 0,
    m.roughness ?? 1,
    m.metalness ?? 0,
    m.map ? m.map.id : 0,
    m.map ? m.map.version : 0,
    m.emissiveMap ? m.emissiveMap.version : 0,
  );
}

function sameNumbers(a: number[], b: number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i] && !(a[i] !== a[i] && b[i] !== b[i])) return false;
  }
  return true;
}

/**
 * Captures local scene geometry + lights + HDRI sky into a reusable cubemap so
 * reflective/metallic PBR materials reflect nearby objects as well as the HDRI.
 *
 * Three.js's built-in PMREM cache converts `target.texture` to a roughness-filtered
 * CubeUV environment map on demand and only re-runs when `pmremVersion` bumps, so
 * idle frames and unchanged scenes pay zero GPU capture cost.
 */
export class SceneReflectionProbe {
  private rig: ReflectionCaptureRig | null = null;
  private lastResolution = 0;
  private previousSig: number[] = [];
  private currentSig: number[] = [];
  private hasPrevious = false;
  private previousEnvSig: number[] = [];
  private currentEnvSig: number[] = [];
  private hasPreviousEnv = false;
  private frameCounter = 0;
  private readonly createRig: CaptureRigFactory;

  constructor(createRig: CaptureRigFactory = defaultCreateCaptureRig) {
    this.createRig = createRig;
  }

  /** Forces the next `update` call to re-bake regardless of mode. */
  invalidate(): void {
    this.hasPrevious = false;
    this.hasPreviousEnv = false;
    this.frameCounter = 0;
  }

  /**
   * Updates the reflection cubemap when required by `env.sceneReflections` and
   * returns the texture that should be assigned to `scene.environment`.
   */
  update(renderer: THREE.WebGLRenderer, scene: THREE.Scene, env: EnvironmentData | null): THREE.Texture | null {
    if (
      !env ||
      (env.sceneReflections !== "probe-auto" &&
        env.sceneReflections !== "probe-interval" &&
        env.sceneReflections !== "probe-always")
    ) {
      return env?.texture ?? null;
    }

    const res = Math.max(32, Math.min(512, Math.round(env.reflectionResolution || 128)));
    const rigRecreated = !this.rig || this.lastResolution !== res;
    if (rigRecreated) {
      this.rig?.target.dispose();
      this.rig = this.createRig(res, DEFAULT_NEAR, DEFAULT_FAR);
      this.lastResolution = res;
      this.hasPrevious = false;
    }

    const envChanged = this.checkEnvChanged(env, res);
    let shouldBake = rigRecreated || envChanged;

    if (env.sceneReflections === "probe-always") {
      shouldBake = true;
    } else if (env.sceneReflections === "probe-interval") {
      const interval = Math.max(1, Math.round(env.reflectionInterval || 15));
      if (this.frameCounter % interval === 0) shouldBake = true;
      this.frameCounter++;
    } else {
      // "auto": bake whenever anything visible in the scene or probe changes.
      if (this.checkSceneChanged(scene, env, res)) shouldBake = true;
    }

    const rig = this.rig!;
    if (shouldBake) {
      this.bake(renderer, scene, env, rig);
    }

    return rig.target.texture;
  }

  private checkEnvChanged(env: EnvironmentData, res: number): boolean {
    const sig = this.currentEnvSig;
    sig.length = 0;
    sig.push(
      res,
      env.reflectionPosition.x,
      env.reflectionPosition.y,
      env.reflectionPosition.z,
      env.intensity,
      env.ambientIntensity,
      env.sunIntensity,
      env.color.getHex(),
      env.texture ? env.texture.id : 0,
      env.texture ? env.texture.version : 0,
    );
    const changed = !this.hasPreviousEnv || !sameNumbers(sig, this.previousEnvSig);
    this.currentEnvSig = this.previousEnvSig;
    this.previousEnvSig = sig;
    this.hasPreviousEnv = true;
    return changed;
  }

  private checkSceneChanged(scene: THREE.Scene, env: EnvironmentData, res: number): boolean {
    const sig = this.currentSig;
    sig.length = 0;
    sig.push(
      res,
      env.reflectionPosition.x,
      env.reflectionPosition.y,
      env.reflectionPosition.z,
      env.intensity,
      env.ambientIntensity,
      env.sunIntensity,
      env.color.getHex(),
      env.texture ? env.texture.id : 0,
      env.texture ? env.texture.version : 0,
    );

    scene.updateMatrixWorld();
    scene.traverseVisible((obj) => {
      if (isEditorHelper(obj)) return;
      const light = obj as THREE.Light & { target?: THREE.Object3D };
      if (light.isLight) {
        sig.push(1, light.id, light.intensity, light.color.getHex());
        pushMatrix(sig, light.matrixWorld);
        if (light.target) {
          light.target.updateMatrixWorld();
          pushMatrix(sig, light.target.matrixWorld);
        }
        return;
      }

      const renderable = obj as THREE.Mesh;
      if (!(renderable.isMesh || (obj as THREE.Line).isLine || (obj as THREE.Points).isPoints || (obj as THREE.Sprite).isSprite)) {
        return;
      }
      sig.push(2, renderable.id);
      pushMatrix(sig, renderable.matrixWorld);

      const geometry = renderable.geometry as THREE.BufferGeometry | undefined;
      if (geometry) {
        sig.push(geometry.id, geometry.drawRange.start, geometry.drawRange.count);
        if (geometry.index) sig.push(geometry.index.version, geometry.index.count);
        const pos = geometry.attributes.position;
        if (pos) {
          const interleaved = pos as THREE.InterleavedBufferAttribute;
          sig.push(interleaved.isInterleavedBufferAttribute ? interleaved.data.version : (pos as THREE.BufferAttribute).version, pos.count);
        }
      }

      const instanced = renderable as unknown as THREE.InstancedMesh;
      if (instanced.isInstancedMesh) sig.push(instanced.count, instanced.instanceMatrix.version);

      const morph = renderable.morphTargetInfluences;
      if (morph) for (let i = 0; i < morph.length; i++) sig.push(morph[i]);

      const mats = Array.isArray(renderable.material) ? renderable.material : [renderable.material];
      for (const m of mats) pushMaterial(sig, m);
    });

    const changed = !this.hasPrevious || !sameNumbers(sig, this.previousSig);
    this.currentSig = this.previousSig;
    this.previousSig = sig;
    this.hasPrevious = true;
    return changed;
  }

  private bake(renderer: THREE.WebGLRenderer, scene: THREE.Scene, env: EnvironmentData, rig: ReflectionCaptureRig): void {
    const prevEnv = scene.environment;
    const prevBg = scene.background;
    const prevBlur = (scene as { backgroundBlurriness?: number }).backgroundBlurriness ?? 0;
    const prevFog = scene.fog;
    const prevAutoClear = renderer.autoClear;

    const hiddenHelpers: THREE.Object3D[] = [];
    scene.traverseVisible((obj) => {
      if (isEditorHelper(obj)) {
        hiddenHelpers.push(obj);
        obj.visible = false;
      }
    });

    // Capture against the raw HDRI (never the previous baked cubemap) so shiny
    // metals do not recursively darken/brighten across bakes, and always show
    // the HDRI behind objects in the cubemap even when Show Background is off.
    scene.environment = env.texture ?? null;
    scene.background = env.texture ?? env.color;
    (scene as { backgroundBlurriness?: number }).backgroundBlurriness = 0;
    scene.fog = null;
    renderer.autoClear = true;

    rig.camera.position.copy(env.reflectionPosition);
    rig.camera.updateMatrixWorld(true);

    try {
      rig.camera.update(renderer, scene);
      const tex = rig.target.texture as THREE.Texture & { pmremVersion?: number };
      tex.pmremVersion = (tex.pmremVersion ?? 0) + 1;
    } finally {
      for (const obj of hiddenHelpers) obj.visible = true;
      scene.environment = prevEnv;
      scene.background = prevBg;
      (scene as { backgroundBlurriness?: number }).backgroundBlurriness = prevBlur;
      scene.fog = prevFog;
      renderer.autoClear = prevAutoClear;
    }
  }

  dispose(): void {
    this.rig?.target.dispose();
    this.rig = null;
    this.hasPrevious = false;
    this.hasPreviousEnv = false;
  }
}
