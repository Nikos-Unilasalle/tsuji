import * as THREE from "three";
import { describe, expect, test } from "vitest";
import { EvalContext } from "../types";
import { motionBricksModelOptions, resolveBody, RIG_MOTIONBRICKS_NODE, signatureOf } from "./motionBricks";

const CTX: EvalContext = { time: 0, step: 0, nodeId: "mb-test" };

describe("RIG_MOTIONBRICKS_NODE", () => {
  test("with nothing wired and no browser, hands back a stable empty character and finite outputs", () => {
    const a = RIG_MOTIONBRICKS_NODE.evaluate({}, RIG_MOTIONBRICKS_NODE.defaultParams, CTX);
    const b = RIG_MOTIONBRICKS_NODE.evaluate({}, RIG_MOTIONBRICKS_NODE.defaultParams, { ...CTX, time: 1, step: 60 });
    expect(a.geometry).toBeInstanceOf(THREE.Group);
    expect(b.geometry).toBe(a.geometry);
    expect(b.ready).toBe(0);
    expect(b.moving).toBe(0);
    expect(Number.isFinite(b.heading as number)).toBe(true);
    expect((b.position as THREE.Vector3).toArray().every(Number.isFinite)).toBe(true);
  });

  test("bad input types do not throw", () => {
    expect(() =>
      RIG_MOTIONBRICKS_NODE.evaluate(
        { target: "x", drive: 3, run: "yes", reset: null },
        RIG_MOTIONBRICKS_NODE.defaultParams,
        { ...CTX, nodeId: "mb-bad" },
      ),
    ).not.toThrow();
  });
});

describe("resolveBody", () => {
  test("keeps a body the rig can drive", () => {
    expect(resolveBody("g1", "op3")).toBe("op3");
    expect(resolveBody("soma", "astronaut")).toBe("astronaut");
  });
  test("falls back to the rig's own body", () => {
    expect(resolveBody("soma", "op3")).toBe("mannequin");
    expect(resolveBody("g1", "mannequin")).toBe("g1");
    expect(resolveBody("g1", "nope")).toBe("g1");
  });
});

describe("motionBricksModelOptions", () => {
  test("SOMA packs only from the local pack, else the package default", () => {
    expect(motionBricksModelOptions("g1", "pack", "").model).toMatch(/model\/$/);
    expect(motionBricksModelOptions("g1", "lite", "")).toMatchObject({ lite: true });
    expect(motionBricksModelOptions("soma", "pack", "")).toEqual({ lite: false });
    expect(motionBricksModelOptions("soma", "pack", "", "http://x/vendor/models/soma/")).toEqual({
      model: "http://x/vendor/models/soma/",
      lite: false,
    });
    expect(motionBricksModelOptions("soma", "default", "", "http://x/vendor/models/soma/")).toEqual({ lite: false });
  });
  test("custom URL wins when given, else default", () => {
    expect(motionBricksModelOptions("soma", "custom", " https://x/m.onnx ").model).toBe("https://x/m.onnx");
    expect(motionBricksModelOptions("g1", "custom", "")).toEqual({ lite: false });
  });
});

describe("signatureOf (what reloads the model)", () => {
  const base = RIG_MOTIONBRICKS_NODE.defaultParams;
  test("body, gait, sway and display settings do not reload it", () => {
    const key = signatureOf(base);
    for (const change of [{ body: "polybot" }, { gait: "run" }, { showBody: 0 }, { idleSway: 2 }, { humanHeight: 1.6 }]) {
      expect(signatureOf({ ...base, ...change })).toBe(key);
    }
  });
  test("a param the panel fills in with its default does not reload it", () => {
    expect(signatureOf({ rig: "g1" })).toBe(signatureOf(base));
    expect(signatureOf({ ...base, modelUrl: "x" })).toBe(signatureOf(base));
  });
  test("rig, backend and weights do", () => {
    const key = signatureOf(base);
    expect(signatureOf({ ...base, rig: "soma" })).not.toBe(key);
    expect(signatureOf({ ...base, backend: "wasm" })).not.toBe(key);
    expect(signatureOf({ ...base, modelSource: "lite" })).not.toBe(key);
    expect(signatureOf({ ...base, modelSource: "custom", modelUrl: "a" })).not.toBe(signatureOf({ ...base, modelSource: "custom", modelUrl: "b" }));
  });
});
