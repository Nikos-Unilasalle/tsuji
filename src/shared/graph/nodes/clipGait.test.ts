import * as THREE from "three";
import { beforeEach, describe, expect, it } from "vitest";
import type { EvalContext } from "../types";
import { readMotionClip } from "../ik/animationClip";
import { clipSpeed, clipStride } from "../ik/clipGait";
import { buildHumanSkeleton } from "../ik/skeletons";
import { nodeIssues } from "../nodeIssues";
import { createBipedWalk, RIG_BIPED_MOTION_NODE, stepBipedWalk, type PublishedGait } from "./bipedMotion";
import { RIG_HUMAN_NODE } from "./rig";

const REST: Record<string, [number, number, number]> = {
  Hips: [0, 100, 0], Neck: [0, 150, 0], Head: [0, 160, 0], HeadTop_End: [0, 180, 0],
  LeftArm: [17, 145, 0], LeftForeArm: [45, 145, 0], LeftHand: [73, 145, 0],
  RightArm: [-17, 145, 0], RightForeArm: [-45, 145, 0], RightHand: [-73, 145, 0],
  LeftUpLeg: [9, 94, 0], LeftLeg: [9, 51, 0], LeftFoot: [9, 8, 0], LeftToeBase: [9, 1, 12],
  RightUpLeg: [-9, 94, 0], RightLeg: [-9, 51, 0], RightFoot: [-9, 8, 0], RightToeBase: [-9, 1, 12],
};

/** A walk of 120 cm/s: each foot on the ground half of a one-second stride, going back 60 cm; the left comes down at 0.25 s. */
function walk({ strides = 1, travels = false, hands = 80 } = {}) {
  const root = new THREE.Group();
  const times = Array.from({ length: strides * 60 + 1 }, (_, i) => i / 60);
  const tracks = Object.entries(REST).map(([name, rest]) => {
    const bone = new THREE.Bone();
    bone.name = `mixamorig${name}`;
    bone.position.set(...rest);
    root.add(bone);
    const side = name.startsWith("Left") ? 0 : 0.5;
    const values = times.flatMap((t) => {
      let [x, y, z] = rest;
      if (/Foot|Toe|Left?Leg|RightLeg/.test(name) && !/UpLeg/.test(name)) {
        const p = (((t - 0.25 - side) % 1) + 1) % 1;
        const share = /Leg/.test(name) ? 0.5 : 1;
        z += share * (p < 0.5 ? 30 - 120 * p : -30 + 120 * (p - 0.5));
        y += share * (p < 0.5 ? 0 : 15 * Math.sin((p - 0.5) * 2 * Math.PI));
        if (share < 1) z += 10;
      }
      // Lower than it stands, as anyone is with a leg out in front.
      if (/Hips|UpLeg/.test(name)) y -= 10;
      if (/ForeArm|Hand/.test(name)) y = hands;
      return [x, y, z + (travels ? 120 * t : 0)];
    });
    return new THREE.VectorKeyframeTrack(`${bone.name}.position`, times, values);
  });
  return readMotionClip(root, [new THREE.AnimationClip("walk", strides, tracks)]);
}

const human = RIG_HUMAN_NODE.evaluate({}, RIG_HUMAN_NODE.defaultParams, { time: 0, step: 0, nodeId: "cg-human" }).geometry as THREE.Object3D;
const own = clipSpeed(walk(), buildHumanSkeleton())!;
let id = "";
let n = 0;
beforeEach(() => void (id = `cg-${n++}`));

function frame(f: number, z: number, inputs: Record<string, unknown>) {
  const ctx = { time: f / 30, step: 0, currentFrame: f, fps: 30, nodeId: id, connectedInputs: new Set(["skeleton", "matrix", ...Object.keys(inputs)]) } as EvalContext;
  const out = RIG_BIPED_MOTION_NODE.evaluate({ skeleton: human, matrix: new THREE.Matrix4().makeTranslation(0, 0, z), ...inputs }, RIG_BIPED_MOTION_NODE.defaultParams, ctx);
  const rig = (out.geometry as THREE.Object3D).userData.rig as { names: string[]; pose: THREE.Vector3[] };
  return { at: (name: string) => rig.pose[rig.names.indexOf(name)].clone().applyMatrix4(out.matrix as THREE.Matrix4), geometry: out.geometry as THREE.Object3D };
}

describe("a recorded walk", () => {
  it("has its pace, its strides and its first step read off its feet, travelling or in place", () => {
    for (const travels of [false, true]) {
      const stride = clipStride(walk({ travels }))!;
      expect(stride.speed).toBeGreaterThan(116);
      expect(stride.speed).toBeLessThan(124);
      expect(stride.count).toBe(1);
      expect(stride.strike).toBeCloseTo(0.25, 1);
    }
    expect(clipStride(walk({ strides: 3 }))!.count).toBe(3);
  });

  it.each([0.5, 1, 1.7])("keeps its feet where they come down on a body going %s × as fast", (ratio) => {
    const v = own * ratio;
    const clip = [walk({ strides: 2 })];
    let slid = 0;
    let down = 0;
    let before: THREE.Vector3 | null = null;
    for (let f = 0; f < 150; f++) {
      const foot = frame(f, (v * f) / 30, { walkClip: clip, runClip: clip }).at("Left Foot");
      // Well into its time on the ground.
      if (f > 60 && before && Math.max(foot.y, before.y) < 0.0725) {
        slid += foot.clone().sub(before).setY(0).length();
        down++;
      }
      before = foot;
    }
    expect(down).toBeGreaterThan(15);
    expect(slid / (down * (v / 30))).toBeLessThan(0.1);
  });

  it("only plays while the body goes ahead: standing, it stands", () => {
    const hands = (inputs: Record<string, unknown>, v: number) => {
      id += "x";
      let y = 0;
      for (let f = 0; f < 60; f++) y = frame(f, (v * f) / 30, inputs).at("Left Hand").y;
      return y;
    };
    const clip = { walkClip: [walk({ hands: 145 })] };
    expect(hands(clip, 1.2) - hands({}, 1.2)).toBeGreaterThan(0.3);
    expect(Math.abs(hands(clip, 0) - hands({}, 0))).toBeLessThan(1e-6);
    expect(Math.abs(hands(clip, -1.2) - hands({}, -1.2))).toBeLessThan(1e-6);
  });

  it("is the same frame whether played or jumped to", () => {
    const clip = { walkClip: [walk()] };
    for (let f = 0; f <= 80; f++) frame(f, (1.2 * f) / 30, clip);
    const played = frame(45, (1.2 * 45) / 30, clip).at("Left Foot");
    frame(80, (1.2 * 80) / 30, clip);
    expect(frame(45, (1.2 * 45) / 30, clip).at("Left Foot").distanceTo(played)).toBeLessThan(1e-9);
  });

  it("goes with the body into a game, up a slope with its feet on it", () => {
    const { geometry } = frame(0, 0, { walkClip: [walk()] });
    const gait = geometry.userData.gait as PublishedGait;
    expect(gait.clips?.walk).toBeTruthy();
    const slope = 0.2;
    const ground = { height: (_x: number, z: number) => slope * z, normal: () => new THREE.Vector3(0, 1, -slope).normalize() };
    const data = human.userData.humanRig;
    const walker = createBipedWalk(data, new THREE.Matrix4(), 0);
    let lowest = Infinity;
    for (let i = 1; i <= 120; i++) {
      const z = (1.2 * i) / 60;
      const pose = stepBipedWalk(walker, { data, body: new THREE.Matrix4().makeTranslation(0, slope * z, z), velocity: new THREE.Vector3(0, 0, 1.2), yawRate: 0, style: gait.style, clips: gait.clips, ground, time: i / 60, dt: 1 / 60 });
      if (i < 60) continue;
      for (const s of [4, 5]) lowest = Math.min(lowest, pose.controls[s].y - slope * pose.controls[s].z);
    }
    expect(lowest).toBeGreaterThan(0.06);
    expect(lowest).toBeLessThan(0.08);
  });

  it("says so when what is wired in is no walk", () => {
    frame(0, 0, { walkClip: Array.from({ length: 14 }, () => new THREE.Vector3()) });
    expect(nodeIssues(id)[0]).toMatch(/Clip output/);
    frame(1, 0, { walkClip: [walk()] });
    expect(nodeIssues(id)).toEqual([]);
  });
});
