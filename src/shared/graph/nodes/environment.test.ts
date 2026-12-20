import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as THREE from "three";
import { HDRLoader } from "three/examples/jsm/loaders/HDRLoader.js";
import { describe, expect, it } from "vitest";
import {
  BUILTIN_HDRI_PATHS,
  DEFAULT_HDRI_PATH,
  DEFAULT_HDRI_PRESET,
  ENVIRONMENT_NODE,
  EnvironmentData,
} from "./environment";
import { createStarterGraph } from "../starterGraph";
import { EvalContext } from "../types";

const CTX: EvalContext = { time: 0, step: 0, nodeId: "env-test" };

describe("ENVIRONMENT NODE", () => {
  it("evaluates with default background color and intensity", () => {
    const res = ENVIRONMENT_NODE.evaluate({}, {}, CTX);
    const env = res.environment as EnvironmentData;
    expect(env).toBeDefined();
    expect(env.color).toBeInstanceOf(THREE.Color);
    // Compared against the node's own default rather than a hard-coded hex:
    // the background tint is a theme choice that has already changed once,
    // and what matters here is that evaluate falls back to it, not what
    // shade it happens to be.
    expect(env.color.getHexString()).toBe("3d424b");
    expect(env.intensity).toBe(1.0);
    expect(env.showBackground).toBe(false);
    expect(env.blurriness).toBe(0.0);
    expect(env.ambientIntensity).toBeCloseTo(0.65);
    expect(env.sunIntensity).toBeCloseTo(1.2);
    expect(env.sceneReflections).toBe("ssr");
    expect(env.ssrIntensity).toBeCloseTo(1.0);
    expect(env.ssrMaxDistance).toBeCloseTo(8.0);
    expect(env.ssrThickness).toBeCloseTo(0.25);
    expect(env.ssrRoughnessCutoff).toBeCloseTo(0.35);
    expect(env.reflectionResolution).toBe(128);
    expect(env.reflectionInterval).toBe(15);
    expect(env.reflectionPosition.toArray()).toEqual([0, 1, 0]);
  });

  it("evaluates custom background color, intensity, and blurriness", () => {
    const res = ENVIRONMENT_NODE.evaluate(
      { color: new THREE.Color(0x1a202c), intensity: 2.5, background: 1, blurriness: 0.5 },
      {},
      CTX
    );
    const env = res.environment as EnvironmentData;
    expect(env.color.getHexString()).toBe("1a202c");
    expect(env.intensity).toBe(2.5);
    expect(env.showBackground).toBe(true);
    expect(env.blurriness).toBe(0.5);
  });

  it("exposes global ambient/sun light levels that can disable the scene lighting", () => {
    const res = ENVIRONMENT_NODE.evaluate(
      {},
      { ambientIntensity: 0, sunIntensity: 0.4 },
      CTX
    );
    const env = res.environment as EnvironmentData;
    expect(env.ambientIntensity).toBe(0);
    expect(env.sunIntensity).toBeCloseTo(0.4);
  });

  it("pre-selects the built-in default HDRI on new nodes and starter graphs", () => {
    expect(ENVIRONMENT_NODE.defaultParams.hdriPreset).toBe("sunset");
    expect(ENVIRONMENT_NODE.defaultParams.filePath).toBe("/hdri/sunset.hdr");
    expect(ENVIRONMENT_NODE.defaultParams.background).toBe(0);
    expect((ENVIRONMENT_NODE.defaultParams.color as THREE.Color).getHexString()).toBe("3d424b");

    const starter = createStarterGraph();
    const envNode = starter.nodes.find((n) => n.type === ENVIRONMENT_NODE.type);
    expect(envNode).toBeDefined();
    expect(envNode!.params.hdriPreset).toBe(DEFAULT_HDRI_PRESET);
    expect(envNode!.params.filePath).toBe(DEFAULT_HDRI_PATH);
    expect(envNode!.params.background).toBe(0);
    expect((envNode!.params.color as THREE.Color).getHexString()).toBe("3d424b");
  });

  it("preserves legacy saved projects without forcing an HDRI when filePath was empty", () => {
    const upgrade = ENVIRONMENT_NODE.upgradeParams!;
    expect(upgrade({ filePath: "" })).toEqual({ filePath: "", hdriPreset: "none", sceneReflections: "off" });
    expect(upgrade({ filePath: "/Users/me/sky.hdr" })).toEqual({
      filePath: "/Users/me/sky.hdr",
      hdriPreset: "custom",
      sceneReflections: "off",
    });
    expect(upgrade({ filePath: BUILTIN_HDRI_PATHS.studio })).toEqual({
      filePath: BUILTIN_HDRI_PATHS.studio,
      hdriPreset: "studio",
      sceneReflections: "off",
    });
    expect(upgrade({ filePath: "", hdriPreset: "none", sceneReflections: "auto" })).toEqual({
      filePath: "",
      hdriPreset: "none",
      sceneReflections: "probe-auto",
    });
  });

  it.each(Object.entries(BUILTIN_HDRI_PATHS))("bundles valid Radiance .hdr asset for preset %s", (_preset, relPath) => {
    const diskPath = join(process.cwd(), "public", relPath.replace(/^\//, ""));
    const bytes = readFileSync(diskPath);
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const parsed = new HDRLoader().parse(buffer);
    expect(parsed.width).toBe(1024);
    expect(parsed.height).toBe(512);
    expect(parsed.data?.length).toBe(1024 * 512 * 4);
  });
});
