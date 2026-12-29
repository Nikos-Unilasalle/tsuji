import * as THREE from "three";
import { describe, expect, it } from "vitest";
import type { EvalContext } from "../types";
import { RIG_ANIMATION_CLIP_NODE } from "./animationClip";
import { DEFAULT_REGISTRY } from "./index";
import { RIG_BIPED_MOTION_NODE } from "./bipedMotion";
import { RIG_HUMAN_NODE } from "./rig";

const at = (nodeId: string, frame: number, connected: string[] = []): EvalContext =>
  ({ time: frame / 30, step: 0, nodeId, currentFrame: frame, fps: 30, connectedInputs: new Set(connected) }) as EvalContext;

describe("Animation Clip", () => {
  it("is registered, and stands on a skeleton of its own with no pose to give until a file is loaded", () => {
    expect(DEFAULT_REGISTRY.get("rig/animation-clip")?.label).toBe("Animation Clip");
    const out = RIG_ANIMATION_CLIP_NODE.evaluate({}, RIG_ANIMATION_CLIP_NODE.defaultParams, at("clip-empty", 0));
    expect((out.joints as unknown[]).length).toBeGreaterThan(10);
    expect(out.pose).toEqual([]);
  });

  it("can be hidden, and stays out of the render while it only serves another node", () => {
    const show = (params: object, connectedOutputs: string[], inputs = {}) => {
      const out = RIG_ANIMATION_CLIP_NODE.evaluate(inputs, { ...RIG_ANIMATION_CLIP_NODE.defaultParams, ...params }, { ...at("clip-seen", 0), connectedOutputs: new Set(connectedOutputs) });
      const group = out.geometry as THREE.Object3D;
      return { visible: group.visible, rendered: group.children.some((c) => c instanceof THREE.InstancedMesh && !c.userData.isHelper), joints: (out.joints as unknown[]).length };
    };
    expect(show({}, [])).toMatchObject({ visible: true, rendered: true });
    expect(show({}, ["clip"])).toMatchObject({ visible: true, rendered: false });
    expect(show({}, ["pose"])).toMatchObject({ visible: true, rendered: false });
    // Hidden, it goes on giving what it gives.
    const hidden = show({ visible: 0 }, ["clip"]);
    expect(hidden.visible).toBe(false);
    expect(hidden.joints).toBeGreaterThan(10);
    expect(show({}, [], { visible: 0 }).visible).toBe(false);
  });

  it("reports a file it cannot read instead of throwing", () => {
    const node = { id: "clip-bad", type: "rig/animation-clip", params: RIG_ANIMATION_CLIP_NODE.defaultParams, position: { x: 0, y: 0 } };
    const field = RIG_ANIMATION_CLIP_NODE.dynamicParamFields!(node).find((f) => f.id === "filePath");
    if (!field || field.kind !== "file") throw new Error("no file field");
    field.onLoaded?.(node.id, "bad.fbx", new TextEncoder().encode("not an fbx at all"));
    expect(RIG_ANIMATION_CLIP_NODE.dynamicParamFields!(node).find((f) => f.id === "loadError")).toBeTruthy();
  });

  it("moves in a Biped Motion's Idle Pose without starting its walk over at every frame", () => {
    const human = RIG_HUMAN_NODE.evaluate({}, RIG_HUMAN_NODE.defaultParams, at("clip-human", 0)).geometry as THREE.Object3D;
    const rest = human.userData.humanRig.skeleton.relaxedControls as THREE.Vector3[];
    let speed = 0;
    for (let f = 0; f <= 60; f++) {
      const idlePose = [...rest.map((c) => c.clone().add(new THREE.Vector3(0.01 * Math.sin(f), 0, 0))), new THREE.Vector3()];
      const matrix = new THREE.Matrix4().makeTranslation(0, 0, (1.3 * f) / 30);
      const out = RIG_BIPED_MOTION_NODE.evaluate({ skeleton: human, matrix, idlePose }, { ...RIG_BIPED_MOTION_NODE.defaultParams, locomotion: "follow" }, at("clip-walk", f, ["skeleton", "matrix", "idlePose"]));
      speed = out.gaitSpeed as number;
    }
    expect(speed).toBeGreaterThan(1);
  });
});
