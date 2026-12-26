import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { clipTime, poseFromClip, readMotionClip } from "./animationClip";
import { CONTROL, readPoseWire, writePoseList } from "./humanPose";
import { layPose } from "./motionStates";
import { buildHumanSkeleton, solveHuman } from "./skeletons";

/** A body in Mixamo's names and centimetres, in a T-pose; `turn` is the way its file faces. */
function mixamo(turn = 0) {
  const root = new THREE.Group();
  root.rotation.y = turn;
  const bones: Record<string, THREE.Bone> = {};
  const add = (name: string, parent: string | null, x: number, y: number, z: number) => {
    const bone = new THREE.Bone();
    bone.name = `mixamorig${name}`;
    bone.position.set(x, y, z);
    (parent ? bones[parent] : root).add(bone);
    bones[name] = bone;
  };
  add("Hips", null, 0, 100, 0);
  add("Spine", "Hips", 0, 25, 0);
  add("Neck", "Spine", 0, 25, 0);
  add("Head", "Neck", 0, 10, 0);
  add("HeadTop_End", "Head", 0, 20, 0);
  for (const [side, s] of [["Left", 1], ["Right", -1]] as const) {
    add(`${side}Arm`, "Spine", s * 17, 20, 0);
    add(`${side}ForeArm`, `${side}Arm`, s * 28, 0, 0);
    add(`${side}Hand`, `${side}ForeArm`, s * 28, 0, 0);
    add(`${side}UpLeg`, "Hips", s * 9, -6, 0);
    add(`${side}Leg`, `${side}UpLeg`, 0, -43, 0);
    add(`${side}Foot`, `${side}Leg`, 0, -43, 0);
    add(`${side}ToeBase`, `${side}Foot`, 0, -8, 12);
  }
  return root;
}
const turnX = (deg: number) => new THREE.Quaternion().setFromEuler(new THREE.Euler(THREE.MathUtils.degToRad(deg), 0, 0)).toArray();
const turnZ = (deg: number) => new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, THREE.MathUtils.degToRad(deg))).toArray();
/** The arms lowered, the left forearm folded forward by the end, the hips going 200 cm ahead with a sway of 4 on the way. */
const clip = () =>
  new THREE.AnimationClip("mixamo.com", 2, [
    new THREE.VectorKeyframeTrack("mixamorigHips.position", [0, 1, 2], [0, 100, 0, 4, 100, 100, 0, 100, 200]),
    new THREE.QuaternionKeyframeTrack("mixamorigLeftArm.quaternion", [0, 2], [...turnZ(-80), ...turnZ(-80)]),
    new THREE.QuaternionKeyframeTrack("mixamorigRightArm.quaternion", [0, 2], [...turnZ(80), ...turnZ(80)]),
    new THREE.QuaternionKeyframeTrack("mixamorigLeftLeg.quaternion", [0, 2], [...turnX(0), ...turnX(60)]),
  ]);
const read = (turn = 0) => readMotionClip(mixamo(turn), [new THREE.AnimationClip("Take 001", 0, []), clip()]);
const angle = (a: THREE.Vector3, b: THREE.Vector3) => THREE.MathUtils.radToDeg(a.angleTo(b));

describe("a recorded animation on the Human Skeleton", () => {
  const skeleton = buildHumanSkeleton({ height: 1.2, arms: 1.2, legs: 0.8, shoulderWidth: 1.3 });
  const { joint } = skeleton;
  const solve = (time: number, turn = 0) => {
    const pose = poseFromClip(read(turn), skeleton, time);
    return { pose, p: solveHuman(skeleton, pose.controls, { armPull: 0.3, pelvisRotation: pose.pelvisRotation, feet: pose.feet, chestTurn: pose.turns.chest }) };
  };

  it("holds the limbs of a body of other proportions the way the file has them", () => {
    const { p } = solve(2);
    const down = (s: number) => new THREE.Vector3(s * Math.cos(THREE.MathUtils.degToRad(80)), -Math.sin(THREE.MathUtils.degToRad(80)), 0);
    [1, -1].forEach((sign, s) => {
      const shoulder = p[skeleton.rig.joints[joint.elbow[s]].parent];
      // Shoulder to hand: in an arm this straight, a hand a millimetre short bends the elbow by degrees.
      expect(angle(p[joint.hand[s]].clone().sub(shoulder), down(sign))).toBeLessThan(2);
      expect(angle(p[joint.elbow[s]].clone().sub(shoulder), down(sign))).toBeLessThan(8);
    });
    const shin = p[joint.foot[0]].clone().sub(p[joint.knee[0]]);
    expect(angle(shin, new THREE.Vector3(0, -0.5, -Math.sqrt(3) / 2))).toBeLessThan(5);
  });

  it("stands with its feet on the ground", () => {
    const { pose } = solve(0);
    for (const s of [0, 1]) expect(pose.controls[CONTROL.foot[s]].y).toBeCloseTo(skeleton.foot.ankleY, 5);
  });

  it("turns its shoulders and its head with the file's, and keeps its feet planted meanwhile", () => {
    const y = (deg: number) => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(deg)).toArray();
    const c = readMotionClip(mixamo(), [
      new THREE.AnimationClip("look", 1, [
        new THREE.QuaternionKeyframeTrack("mixamorigSpine.quaternion", [0, 1], [...y(0), ...y(25)]),
        new THREE.QuaternionKeyframeTrack("mixamorigHead.quaternion", [0, 1], [...y(0), ...y(30)]),
      ]),
    ]);
    const pose = poseFromClip(c, skeleton, 1);
    const p = solveHuman(skeleton, pose.controls, { armPull: 0.3, pelvisRotation: pose.pelvisRotation, feet: pose.feet, chestTurn: pose.turns.chest });
    const across = p[skeleton.rig.joints[joint.elbow[0]].parent].clone().sub(p[skeleton.rig.joints[joint.elbow[1]].parent]);
    expect(THREE.MathUtils.radToDeg(Math.atan2(-across.z, across.x))).toBeCloseTo(25, 0);
    expect(THREE.MathUtils.radToDeg(pose.turns.look)).toBeCloseTo(30, 0);
    const before = poseFromClip(c, skeleton, 0);
    for (const s of [0, 1]) expect(pose.controls[CONTROL.foot[s]].distanceTo(before.controls[CONTROL.foot[s]])).toBeLessThan(1e-6);
  });

  it("stays in place, its sway kept, unless it is let travel", () => {
    const c = read();
    const pelvis = (t: number, travels = false) => poseFromClip(c, skeleton, t, { travels }).controls[CONTROL.pelvis];
    expect(pelvis(2).z - pelvis(0).z).toBeCloseTo(0, 5);
    expect(pelvis(1).x - pelvis(0).x).toBeGreaterThan(0.01);
    expect(pelvis(2, true).z - pelvis(0, true).z).toBeGreaterThan(0.8);
  });

  it("faces forward whichever way the file does", () => {
    const a = solve(1).p;
    const b = solve(1, 2).p;
    a.forEach((v, i) => expect(v.distanceTo(b[i])).toBeLessThan(1e-3));
  });

  it("loops, or holds its last frame", () => {
    const c = read();
    expect(clipTime(c, 2.5, true)).toBeCloseTo(0.5);
    expect(clipTime(c, 2.5, false)).toBe(2);
  });

  it("says what is wrong with a file it cannot play", () => {
    expect(() => readMotionClip(mixamo(), [])).toThrow(/no animation/);
    const other = mixamo();
    other.traverse((o) => (o.name = o.name.replace("mixamorigLeft", "Bone")));
    expect(() => readMotionClip(other, [clip()])).toThrow(/Mixamo/);
  });

  it("goes down a Pose wire whole: its smallest movements are kept", () => {
    const rest = skeleton.relaxedControls;
    const still = { controls: rest, pelvisRotation: new THREE.Quaternion() };
    const controls = rest.map((c) => c.clone().add(new THREE.Vector3(0.002, 0, 0)));
    const feet = [0, 1].map(() => ({ pitch: 0.2, forward: new THREE.Vector3(1, 0, 0) }));
    const turns = { chest: 0.1, look: -0.2 };
    const wired = readPoseWire(writePoseList({ ...still, controls, feet, turns, whole: true }), rest)!;
    const laid = layPose(skeleton, still, wired, 1);
    expect(laid.controls[CONTROL.head].x).toBeCloseTo(0.002, 6);
    expect(laid.feet![0]!.pitch).toBeCloseTo(0.2, 6);
    expect(laid.turns!.chest).toBeCloseTo(0.1, 6);
    expect(laid.turns!.look).toBeCloseTo(-0.2, 6);
    // A pose made by hand still only counts where it was moved.
    expect(layPose(skeleton, still, readPoseWire(writePoseList({ ...still, controls }), rest)!, 1).controls[CONTROL.head].x).toBeCloseTo(0, 6);
  });
});
