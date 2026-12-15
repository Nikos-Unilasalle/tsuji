import * as THREE from "three";
import { describe, expect, test } from "vitest";
import {
  applyIdleSway,
  bodyMatrixPlusZ,
  HUMAN_BRIDGE_OUTPUTS,
  humanBridge,
  humanPelvisHeight,
  poleTarget,
  stepIdleWeight,
} from "./motionBricksHuman";
import { HUMAN_CONTROLS } from "../ik/skeletons";
import { RIG_HUMAN_NODE } from "./rig";

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** A SOMA-like stance facing +Z: left at +X, elbows bent back, knees bent forward. */
const STANCE: Record<string, THREE.Vector3> = {
  Hips: v(0, 1, 0),
  Head: v(0, 1.55, 0),
  HeadEnd: v(0, 1.75, 0),
  LeftArm: v(0.2, 1.45, 0),
  LeftForeArm: v(0.22, 1.18, -0.05),
  LeftHand: v(0.22, 0.92, 0.02),
  RightArm: v(-0.2, 1.45, 0),
  RightForeArm: v(-0.22, 1.18, -0.05),
  RightHand: v(-0.22, 0.92, 0.02),
  LeftLeg: v(0.1, 0.95, 0),
  LeftShin: v(0.1, 0.5, 0.04),
  LeftFoot: v(0.1, 0.08, 0),
  RightLeg: v(-0.1, 0.95, 0),
  RightShin: v(-0.1, 0.5, 0.04),
  RightFoot: v(-0.1, 0.08, 0),
};
const lookup = (name: string) => STANCE[name]?.clone() ?? null;

describe("human bridge", () => {
  test("output ids and order match Human Skeleton's control inputs", () => {
    expect(HUMAN_BRIDGE_OUTPUTS.map((o) => o.label)).toEqual([...HUMAN_CONTROLS]);
    const inputIds = RIG_HUMAN_NODE.inputs.map((s) => s.id);
    for (const { id } of HUMAN_BRIDGE_OUTPUTS) expect(inputIds).toContain(id);
    expect(inputIds).toContain("hipsTurn");
  });

  test("body matrix faces +Z at the package's heading of -90° (its forward is cos h, 0, -sin h)", () => {
    const h = 0.7;
    const m = bodyMatrixPlusZ(v(1, 0, 2), h);
    const fwd = v(0, 0, 1).transformDirection(m);
    expect(fwd.x).toBeCloseTo(Math.cos(h));
    expect(fwd.z).toBeCloseTo(-Math.sin(h));
    expect(v(0, 0, 0).applyMatrix4(m).toArray()).toEqual([1, 0, 2]);
  });

  test("controls come from the matching joints, poles bend the right way", () => {
    const body = bodyMatrixPlusZ(v(0, 0, 0), -Math.PI / 2); // facing +Z
    const b = humanBridge(lookup, body, 1.8)!;
    expect(b).not.toBeNull();
    expect(b.controls.pelvis.toArray()).toEqual([0, 1, 0]);
    expect(b.controls.leftFoot.x).toBeGreaterThan(0);
    expect(b.controls.head.y).toBeCloseTo(1.65);
    expect(b.controls.leftElbowPole.z).toBeLessThan(STANCE.LeftForeArm.z);
    expect(b.controls.leftKneePole.z).toBeGreaterThan(STANCE.LeftShin.z);
    expect(b.hipsTurn.y).toBeCloseTo(0);
    expect(b.hipsTurn.z).toBeCloseTo(0);
  });

  test("hips twisted toward the left foot read as a positive yaw", () => {
    const body = bodyMatrixPlusZ(v(0, 0, 0), -Math.PI / 2);
    const twisted = (name: string) =>
      name === "LeftLeg" ? v(0.1, 0.95, -0.03) : name === "RightLeg" ? v(-0.1, 0.95, 0.03) : lookup(name);
    const b = humanBridge(twisted, body, 1.8)!;
    expect(b.hipsTurn.y).toBeGreaterThan(5);
  });

  test("missing joints give null, a straight limb falls back to the given pole side", () => {
    expect(humanBridge(() => null, new THREE.Matrix4(), 1.8)).toBeNull();
    const pole = poleTarget(v(0, 2, 0), v(0, 1, 0), v(0, 0, 0), v(0, 0, -1), 0.5);
    expect(pole.toArray().every(Number.isFinite)).toBe(true);
    expect(pole.z).toBeCloseTo(-0.5);
  });

  test("pelvis height grows with the human's height", () => {
    expect(humanPelvisHeight(1.8)).toBeGreaterThan(0.8);
    expect(humanPelvisHeight(2)).toBeGreaterThan(humanPelvisHeight(1.6));
  });
});

describe("idle sway", () => {
  const body = bodyMatrixPlusZ(v(0, 0, 0), -Math.PI / 2);
  const base = () => humanBridge(lookup, body, 1.8)!;

  test("does nothing at weight 0 or amount 0", () => {
    const b = base();
    expect(applyIdleSway(b, body, 3.3, 0, 1, 1.8)).toBe(b);
    expect(applyIdleSway(b, body, 3.3, 1, 0, 1.8)).toBe(b);
  });

  test("moves pelvis, head and hands a few centimetres, never the feet, and is a pure function of time", () => {
    const b = base();
    let maxPelvis = 0;
    for (let t = 0; t < 20; t += 0.25) {
      const s = applyIdleSway(b, body, t, 1, 1, 1.8);
      expect(s.controls.leftFoot.equals(b.controls.leftFoot)).toBe(true);
      expect(s.controls.rightFoot.equals(b.controls.rightFoot)).toBe(true);
      const d = s.controls.pelvis.distanceTo(b.controls.pelvis);
      expect(d).toBeLessThan(0.05);
      maxPelvis = Math.max(maxPelvis, d);
      expect(Object.values(s.controls).every((p) => p.toArray().every(Number.isFinite))).toBe(true);
    }
    expect(maxPelvis).toBeGreaterThan(0.01);
    const a = applyIdleSway(b, body, 7.1, 1, 1, 1.8).controls.head;
    expect(applyIdleSway(b, body, 7.1, 1, 1, 1.8).controls.head.equals(a)).toBe(true);
  });

  test("fades in after settling, out quickly when moving", () => {
    expect(stepIdleWeight(0, 0.2, true, 0.1)).toBe(0);
    expect(stepIdleWeight(0, 1, true, 0.75)).toBeCloseTo(0.5);
    expect(stepIdleWeight(1, 0, false, 0.1)).toBeCloseTo(0.6);
    expect(stepIdleWeight(0.1, 0, false, 0.5)).toBe(0);
  });
});
