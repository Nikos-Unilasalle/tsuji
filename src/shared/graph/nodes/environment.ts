import * as THREE from "three";
import { NodeDefinition, ParamFieldDef } from "../types";
import { asColor, degreesInput, numberInput } from "./object";
import { EXRLoader } from "three/examples/jsm/loaders/EXRLoader.js";
import { HDRLoader } from "three/examples/jsm/loaders/HDRLoader.js";
import { createNodeCache } from "../nodeCaches";

export const BUILTIN_HDRI_PATHS = {
  forest: "/hdri/forest.hdr",
  studio: "/hdri/studio.hdr",
  sunset: "/hdri/sunset.hdr",
} as const;

export type BuiltinHdriPreset = keyof typeof BUILTIN_HDRI_PATHS;
export const DEFAULT_HDRI_PRESET: BuiltinHdriPreset = "sunset";
export const DEFAULT_HDRI_PATH = BUILTIN_HDRI_PATHS[DEFAULT_HDRI_PRESET];

function resolveBundledEnvUrl(filePath: string): string {
  if (/^https?:\/\//i.test(filePath)) return filePath;
  if (typeof document !== "undefined" && /^\.?\/?(demos|hdri|img)\//.test(filePath)) {
    return new URL(filePath.replace(/^\//, ""), document.baseURI).href;
  }
  return filePath;
}

function asVector(v: unknown, fallback: THREE.Vector3): THREE.Vector3 {
  return v instanceof THREE.Vector3 ? v : fallback;
}

export type BackgroundFit = "stretch" | "cover" | "contain";
export type SceneReflectionsMode = "off" | "ssr" | "probe-auto" | "probe-interval" | "probe-always";

export interface EnvironmentData {
  color: THREE.Color;
  intensity: number;
  showBackground: boolean;
  blurriness: number;
  texture: THREE.Texture | null;
  /** A flat, non-equirect image standing in for the background color — independent of `texture`, which still drives reflections/lighting either way. */
  backgroundImage: THREE.Texture | null;
  /** How backgroundImage fills a viewport whose aspect ratio doesn't match the image's — computed against actual canvas size in Viewport.tsx, not here (this node has no canvas to measure). */
  backgroundFit: BackgroundFit;
  /** Extra zoom on top of the fit, x/y independent — (1,1) = fit as computed, >1 = zoom in/crop more. */
  backgroundScale: THREE.Vector3;
  /** Extra pan on top of the fit, in UV units. */
  backgroundOffset: THREE.Vector3;
  /** Radians, pivoted on the image center. */
  backgroundRotation: number;
  /** Global scene ambient light level — 0 disables it. */
  ambientIntensity: number;
  /** Global scene directional (sun) light level — 0 disables it. */
  sunIntensity: number;
  /** Local cubemap / screen-space reflection mode for reflecting scene objects alongside the HDRI. */
  sceneReflections: SceneReflectionsMode;
  /** Cubemap face resolution (px) for probe reflections. */
  reflectionResolution: number;
  /** Frame interval when sceneReflections is "probe-interval". */
  reflectionInterval: number;
  /** World-space capture origin for the scene reflection probe. */
  reflectionPosition: THREE.Vector3;
  /** Screen-space reflection strength (0..1+). */
  ssrIntensity: number;
  /** Screen-space raymarch max distance in world units. */
  ssrMaxDistance: number;
  /** Screen-space depth thickness tolerance in world units. */
  ssrThickness: number;
  /** Roughness threshold above which SSR fades out to the HDRI. */
  ssrRoughnessCutoff: number;
}

const envTextureCache = createNodeCache<
  { lastPath?: string; texture?: THREE.Texture; lastBackgroundImagePath?: string; backgroundImage?: THREE.Texture }
>((s) => {
  s.texture?.dispose();
  s.backgroundImage?.dispose();
});

function getOrCreateEnvState(nodeId: string) {
  let state = envTextureCache.get(nodeId);
  if (!state) {
    state = {};
    envTextureCache.set(nodeId, state);
  }
  return state;
}

function installEnvTexture(
  state: { lastPath?: string; texture?: THREE.Texture },
  filePath: string,
  texture: THREE.Texture,
  srgb: boolean,
) {
  if (state.lastPath !== filePath) {
    texture.dispose();
    return;
  }
  texture.mapping = THREE.EquirectangularReflectionMapping;
  if (srgb) {
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.generateMipmaps = true;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
  } else {
    // HDR/EXR HalfFloat DataTextures must keep LinearFilter without hardware mipmaps
    // so PMREMGenerator samples clean linear radiance on all WebGL2 drivers.
    texture.colorSpace = THREE.LinearSRGBColorSpace;
    texture.generateMipmaps = false;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
  }
  texture.needsUpdate = true;
  if (state.texture && state.texture !== texture) {
    state.texture.dispose();
  }
  state.texture = texture;
}

function loadEnvTexture(nodeId: string, filePath: string, content?: Uint8Array | string) {
  const state = getOrCreateEnvState(nodeId);
  if (!filePath) return;
  if (!content && typeof document === "undefined") return;
  if (!content && state.lastPath === filePath && state.texture) return;
  state.lastPath = filePath;

  try {
    const ext = filePath.toLowerCase().split(".").pop();
    let url = resolveBundledEnvUrl(filePath);
    if (content) {
      const blob = new Blob([content instanceof Uint8Array ? new Uint8Array(content) : content]);
      url = URL.createObjectURL(blob);
    }

    const cleanupBlob = () => {
      if (content) URL.revokeObjectURL(url);
    };

    if (ext === "hdr") {
      new HDRLoader().load(
        url,
        (hdrTexture) => {
          cleanupBlob();
          installEnvTexture(state, filePath, hdrTexture, false);
        },
        undefined,
        (err) => {
          cleanupBlob();
          console.error("HDRLoader error loading HDR file:", filePath, err);
        }
      );
    } else if (ext === "exr") {
      new EXRLoader().load(
        url,
        (exrTexture) => {
          cleanupBlob();
          installEnvTexture(state, filePath, exrTexture, false);
        },
        undefined,
        (err) => {
          cleanupBlob();
          console.error("EXRLoader error loading EXR file:", filePath, err);
        }
      );
    } else {
      new THREE.TextureLoader().load(
        url,
        (texture) => {
          cleanupBlob();
          installEnvTexture(state, filePath, texture, true);
        },
        undefined,
        (err) => {
          cleanupBlob();
          console.error("TextureLoader error loading env texture file:", filePath, err);
        }
      );
    }
  } catch (err) {
    console.error("Failed to load environment HDRI map:", err);
  }
}

/**
 * Plain 2D image, default UV mapping — deliberately NOT run through
 * EquirectangularReflectionMapping like loadEnvTexture above. That mapping
 * wraps an image as a 360° panorama (right for an HDRI skybox, wrong for
 * "just show this picture behind the scene") — three.js draws a plain
 * Texture assigned to scene.background as a flat, screen-filling backdrop
 * instead, which is what "fixed image replacing the background color" means.
 */
function loadBackgroundImageTexture(nodeId: string, filePath: string, content?: Uint8Array | string) {
  const state = getOrCreateEnvState(nodeId);
  if (!filePath) return;
  if (!content && state.lastBackgroundImagePath === filePath && state.backgroundImage) return;
  state.lastBackgroundImagePath = filePath;

  try {
    let url = filePath;
    if (content) {
      const blob = content instanceof Uint8Array ? new Blob([content]) : new Blob([content]);
      url = URL.createObjectURL(blob);
    }

    new THREE.TextureLoader().load(
      url,
      (texture) => {
        if (content) URL.revokeObjectURL(url);
        texture.colorSpace = THREE.SRGBColorSpace;
        texture.needsUpdate = true;
        state.backgroundImage = texture;
      },
      undefined,
      (err) => {
        if (content) URL.revokeObjectURL(url);
        console.error("TextureLoader error loading background image:", filePath, err);
      }
    );
  } catch (err) {
    console.error("Failed to load background image:", err);
  }
}

/**
 * Environment & HDRI Node — configures 3D scene background color, HDRI environment map,
 * environment lighting reflection intensity, and background blurriness.
 */
export const ENVIRONMENT_NODE: NodeDefinition = {
  type: "lighting/environment",
  label: "Environment & HDRI",
  category: "lighting",
  managedByViewport: true,
  inputs: [
    { id: "color", label: "Background Color", type: "color" },
    { id: "texture", label: "HDRI / Env Map", type: "texture" },
    { id: "intensity", label: "Env Intensity", type: "value" },
    { id: "background", label: "Show Background", type: "value" },
    { id: "blurriness", label: "Bg Blur", type: "value" },
    { id: "backgroundScale", label: "Bg Image Scale", type: "vector" },
    { id: "backgroundOffset", label: "Bg Image Offset", type: "vector" },
    { id: "backgroundRotation", label: "Bg Image Rotation", type: "value" },
  ],
  outputs: [{ id: "environment", label: "Environment", type: "any" }],
  defaultParams: {
    color: new THREE.Color(0x3d424b),
    intensity: 1.0,
    background: 0,
    blurriness: 0.0,
    hdriPreset: DEFAULT_HDRI_PRESET,
    filePath: DEFAULT_HDRI_PATH,
    backgroundImagePath: "",
    backgroundFit: "cover",
    backgroundScale: new THREE.Vector3(1, 1, 1),
    backgroundOffset: new THREE.Vector3(0, 0, 0),
    backgroundRotation: 0,
    ambientIntensity: 0.65,
    sunIntensity: 1.2,
    sceneReflections: "ssr" as SceneReflectionsMode,
    reflectionResolution: "128",
    reflectionInterval: 15,
    reflectionPosition: new THREE.Vector3(0, 1, 0),
    ssrIntensity: 1.0,
    ssrMaxDistance: 8.0,
    ssrThickness: 0.25,
    ssrRoughnessCutoff: 0.35,
  },
  upgradeParams: (params) => {
    let next = params;
    if (next.hdriPreset === undefined) {
      const fp = typeof next.filePath === "string" ? next.filePath : "";
      const matchedPreset = (Object.entries(BUILTIN_HDRI_PATHS) as [BuiltinHdriPreset, string][]).find(
        ([, p]) => p === fp,
      )?.[0];
      next = {
        ...next,
        hdriPreset: matchedPreset ?? (fp ? "custom" : "none"),
      };
    }
    if (next.sceneReflections === undefined) {
      next = { ...next, sceneReflections: "off" };
    } else if (next.sceneReflections === "auto") {
      next = { ...next, sceneReflections: "probe-auto" };
    } else if (next.sceneReflections === "interval") {
      next = { ...next, sceneReflections: "probe-interval" };
    } else if (next.sceneReflections === "always") {
      next = { ...next, sceneReflections: "probe-always" };
    }
    return next;
  },
  dynamicParamFields: (): ParamFieldDef[] => [
    { id: "color", label: "Background Color", kind: "color" },
    { id: "intensity", label: "Env Intensity", kind: "number", step: 0.1 },
    { id: "background", label: "Show Background", kind: "boolean" },
    { id: "blurriness", label: "Bg Blur", kind: "number", step: 0.001 },
    {
      id: "hdriPreset",
      label: "HDRI",
      kind: "select",
      options: ["forest", "studio", "sunset", "custom", "none"],
      optionLabels: ["Forest", "Studio", "Sunset (Default)", "Custom File…", "None"],
      presets: {
        forest: { filePath: BUILTIN_HDRI_PATHS.forest },
        studio: { filePath: BUILTIN_HDRI_PATHS.studio },
        sunset: { filePath: BUILTIN_HDRI_PATHS.sunset },
        custom: { filePath: "" },
        none: { filePath: "" },
      },
    },
    {
      id: "filePath",
      label: "HDRI Map (.hdr, .jpg, .png)",
      kind: "file",
      accept: [".hdr", ".exr", ".jpg", ".jpeg", ".png", ".webp"],
      group: "General",
      showIf: { hdriPreset: ["custom"] },
      onLoaded: (nodeId, path, content) => {
        loadEnvTexture(nodeId, path, content);
      },
    },
    { id: "ambientIntensity", label: "Global Ambient Light", kind: "number", step: 0.05, group: "Lighting" },
    { id: "sunIntensity", label: "Global Sun Light", kind: "number", step: 0.05, group: "Lighting" },
    {
      id: "sceneReflections",
      label: "Mode",
      kind: "select",
      options: ["ssr", "probe-auto", "probe-interval", "probe-always", "off"],
      optionLabels: [
        "Screen-Space (Inter-object)",
        "Probe: Auto (on change)",
        "Probe: Every N Frames",
        "Probe: Every Frame",
        "Off (HDRI only)",
      ],
      group: "Scene Reflections",
    },
    {
      id: "ssrIntensity",
      label: "SSR Intensity",
      kind: "number",
      step: 0.05,
      group: "Scene Reflections",
      showIf: { sceneReflections: ["ssr"] },
    },
    {
      id: "ssrMaxDistance",
      label: "SSR Max Distance",
      kind: "number",
      step: 0.5,
      group: "Scene Reflections",
      showIf: { sceneReflections: ["ssr"] },
    },
    {
      id: "ssrThickness",
      label: "SSR Thickness",
      kind: "number",
      step: 0.02,
      group: "Scene Reflections",
      showIf: { sceneReflections: ["ssr"] },
    },
    {
      id: "ssrRoughnessCutoff",
      label: "SSR Max Roughness",
      kind: "number",
      step: 0.05,
      group: "Scene Reflections",
      showIf: { sceneReflections: ["ssr"] },
    },
    {
      id: "reflectionResolution",
      label: "Probe Resolution",
      kind: "select",
      options: ["64", "128", "256"],
      optionLabels: ["64 px (Fast)", "128 px (Balanced)", "256 px (Sharp)"],
      group: "Scene Reflections",
      showIf: { sceneReflections: ["probe-auto", "probe-interval", "probe-always"] },
    },
    {
      id: "reflectionInterval",
      label: "Update Every N Frames",
      kind: "number",
      step: 1,
      group: "Scene Reflections",
      showIf: { sceneReflections: ["probe-interval"] },
    },
    {
      id: "reflectionPosition",
      label: "Probe Position",
      kind: "vector",
      step: 0.1,
      group: "Scene Reflections",
      showIf: { sceneReflections: ["probe-auto", "probe-interval", "probe-always"] },
    },
    {
      id: "backgroundImagePath",
      label: "Fixed Background Image (flat, overrides color)",
      kind: "file",
      accept: [".jpg", ".jpeg", ".png", ".webp", ".bmp"],
      onLoaded: (nodeId, path, content) => {
        loadBackgroundImageTexture(nodeId, path, content);
      },
    },
    { id: "backgroundFit", label: "Bg Image Fit", kind: "select", options: ["cover", "contain", "stretch"] },
    { id: "backgroundScale", label: "Bg Image Scale (fallback)", kind: "vector", step: 0.05 },
    { id: "backgroundOffset", label: "Bg Image Offset (fallback)", kind: "vector", step: 0.02 },
    { id: "backgroundRotation", label: "Bg Image Rotation (°, fallback)", kind: "number", step: 1, degrees: true },
  ],
  evaluate: (inputs, params, ctx) => {
    const state = getOrCreateEnvState(ctx.nodeId);
    if (typeof params.filePath === "string") {
      if (!params.filePath) {
        state.lastPath = "";
        if (state.texture) {
          state.texture.dispose();
          state.texture = undefined;
        }
      } else if (params.filePath !== state.lastPath) {
        loadEnvTexture(ctx.nodeId, params.filePath);
      }
    }
    if (typeof params.backgroundImagePath === "string") {
      if (!params.backgroundImagePath && state.backgroundImage) {
        state.backgroundImage.dispose();
        state.backgroundImage = undefined;
        state.lastBackgroundImagePath = "";
      } else if (params.backgroundImagePath && params.backgroundImagePath !== state.lastBackgroundImagePath) {
        loadBackgroundImageTexture(ctx.nodeId, params.backgroundImagePath);
      }
    }

    const color = asColor(inputs.color, asColor(params.color, new THREE.Color(0x3d424b)));
    const intensity = Math.max(0, numberInput(inputs.intensity, params.intensity, 1.0));

    const rawBg = inputs.background !== undefined ? inputs.background : params.background;
    const showBackground = rawBg === undefined ? false : typeof rawBg === "number" ? rawBg !== 0 : Boolean(rawBg);

    const blurriness = Math.max(0, Math.min(1, numberInput(inputs.blurriness, params.blurriness, 0.0)));

    const inputTexture = inputs.texture instanceof THREE.Texture ? inputs.texture : null;
    const activeTexture = inputTexture || state.texture || null;

    if (activeTexture) {
      activeTexture.mapping = THREE.EquirectangularReflectionMapping;
    }

    const backgroundFit: BackgroundFit =
      params.backgroundFit === "contain" || params.backgroundFit === "stretch" ? params.backgroundFit : "cover";
    const backgroundScale = asVector(inputs.backgroundScale, asVector(params.backgroundScale, new THREE.Vector3(1, 1, 1)));
    const backgroundOffset = asVector(inputs.backgroundOffset, asVector(params.backgroundOffset, new THREE.Vector3(0, 0, 0)));
    // Wired in degrees, stored in radians (three's texture.rotation) — see degreesInput.
    const backgroundRotation = degreesInput(inputs, params, "backgroundRotation", ctx, 0);

    const rawReflectionMode = String(params.sceneReflections ?? "ssr");
    const sceneReflections: SceneReflectionsMode =
      rawReflectionMode === "off" ||
      rawReflectionMode === "ssr" ||
      rawReflectionMode === "probe-auto" ||
      rawReflectionMode === "probe-interval" ||
      rawReflectionMode === "probe-always"
        ? rawReflectionMode
        : rawReflectionMode === "auto"
          ? "probe-auto"
          : rawReflectionMode === "interval"
            ? "probe-interval"
            : rawReflectionMode === "always"
              ? "probe-always"
              : "ssr";
    const reflectionResolution = Math.max(32, Math.min(512, Math.round(Number(params.reflectionResolution) || 128)));
    const reflectionInterval = Math.max(1, Math.round(Number(params.reflectionInterval) || 15));
    const reflectionPosition = asVector(params.reflectionPosition, new THREE.Vector3(0, 1, 0));
    const ssrIntensity = Math.max(0, numberInput(inputs.ssrIntensity, params.ssrIntensity, 1.0));
    const ssrMaxDistance = Math.max(0.5, numberInput(inputs.ssrMaxDistance, params.ssrMaxDistance, 8.0));
    const ssrThickness = Math.max(0.01, numberInput(inputs.ssrThickness, params.ssrThickness, 0.25));
    const ssrRoughnessCutoff = Math.max(0.02, Math.min(1.0, numberInput(inputs.ssrRoughnessCutoff, params.ssrRoughnessCutoff, 0.35)));

    const envData: EnvironmentData = {
      color,
      intensity,
      showBackground,
      blurriness,
      texture: activeTexture,
      backgroundImage: state.backgroundImage ?? null,
      backgroundFit,
      backgroundScale,
      backgroundOffset,
      backgroundRotation,
      ambientIntensity: Math.max(0, numberInput(inputs.ambientIntensity, params.ambientIntensity, 0.65)),
      sunIntensity: Math.max(0, numberInput(inputs.sunIntensity, params.sunIntensity, 1.2)),
      sceneReflections,
      reflectionResolution,
      reflectionInterval,
      reflectionPosition,
      ssrIntensity,
      ssrMaxDistance,
      ssrThickness,
      ssrRoughnessCutoff,
    };

    return { environment: envData };
  },
};
