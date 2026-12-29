import * as THREE from "three";
import { canonicalBoneName } from "./importedSkin";
import { CONTROL, type HumanPose } from "./humanPose";
import { solveHuman, wristTurnToward, type BodyTurns, type FootRoll, type HumanSkeleton, type SolveOptions, type WristTurn } from "./skeletons";

/**
 * A recorded animation (Mixamo's bone names) played by Tsuji's Human Skeleton.
 *
 * The file is read once into plain samples: where its joints are and how its hips and head are turned, at each frame.
 * Nothing of it is tied to a body, so the same clip fits any proportions. Playing it hands over the ten controls: the
 * pelvis and the feet where the clip has them, scaled to the legs, so planted feet stay planted; the arms from the
 * directions of the clip's own, off the shoulders as this body has them.
 */

const JOINTS = [
  "hips", "neck", "skull",
  "leftarm", "leftforearm", "lefthand", "leftfingers",
  "rightarm", "rightforearm", "righthand", "rightfingers",
  "leftupleg", "leftleg", "leftfoot", "lefttoebase",
  "rightupleg", "rightleg", "rightfoot", "righttoebase",
] as const;
type Joint = (typeof JOINTS)[number];
const SIDES = ["left", "right"] as const;

export interface MotionClip {
  /** Seconds. */
  duration: number;
  frames: number;
  /** JOINTS × 3 per frame, facing +Z, in the file's own unit. */
  positions: Float32Array;
  /** Hips then head, 4 each per frame: how far each is turned from rest. */
  turns: Float32Array;
  /** The same joints standing at rest. */
  rest: Record<Joint, THREE.Vector3>;
  /** How far the body travels over the whole clip, along the ground. */
  travel: THREE.Vector3;
  /** Where it stands on average, that travel taken out. */
  centre: THREE.Vector3;
}

const SAMPLE_RATE = 30;
const MAX_FRAMES = 30 * 60 * 10;
const UP = new THREE.Vector3(0, 1, 0);

/** The clip inside a loaded file; an Error saying what is missing when there is none that a human can play. */
export function readMotionClip(root: THREE.Object3D, clips: THREE.AnimationClip[]): MotionClip {
  // Exporters leave empty takes beside the real one.
  const clip = [...clips].filter((c) => c.tracks.length > 0 && c.duration > 0).sort((a, b) => b.tracks.length - a.tracks.length)[0];
  if (!clip) throw new Error("There is no animation in this file.");
  const bones = new Map<string, THREE.Object3D>();
  root.traverse((o) => {
    const name = canonicalBoneName(o.name);
    if (name && !bones.has(name)) bones.set(name, o);
  });
  const needed = JOINTS.filter((j) => j !== "skull" && !j.endsWith("fingers") && !j.endsWith("toebase"));
  const missing = ["head", ...needed].filter((n) => !bones.has(n));
  if (missing.length > 0) throw new Error(`Its bones are not named the way Mixamo names them (missing: ${missing.slice(0, 4).join(", ")}${missing.length > 4 ? "…" : ""}).`);

  root.updateMatrixWorld(true);
  const at = (name: string) => bones.get(name)!.getWorldPosition(new THREE.Vector3());
  const turned = (name: string) => bones.get(name)!.getWorldQuaternion(new THREE.Quaternion());
  // Whatever way the file faces, it is read facing +Z.
  const across = at("leftupleg").sub(at("rightupleg"));
  const face = new THREE.Quaternion().setFromAxisAngle(UP, Math.atan2(across.z, across.x));
  const faceBack = face.clone().invert();
  const restHead = turned("head").invert();
  const restHips = turned("hips").invert();
  // Tsuji's head joint sits mid-skull.
  const crown = bones.has("headtopend") ? at("headtopend") : at("head").addScaledVector(at("head").sub(at("neck")), 1.2);
  const skull = crown.sub(at("head")).multiplyScalar(0.5);
  const headTurn = () => turned("head").multiply(restHead);
  const joint = (j: Joint): THREE.Vector3 => {
    if (j === "skull") return at("head").add(skull.clone().applyQuaternion(headTurn()));
    const side = j.startsWith("left") ? "left" : "right";
    if (j.endsWith("fingers")) return bones.has(`${side}handmiddle1`) ? at(`${side}handmiddle1`) : at(`${side}hand`).multiplyScalar(2).sub(at(`${side}forearm`));
    if (j.endsWith("toebase") && !bones.has(j)) return at(`${side}foot`).add(new THREE.Vector3(0, 0, 1).applyQuaternion(faceBack));
    return at(j);
  };
  const rest = Object.fromEntries(JOINTS.map((j) => [j, joint(j).applyQuaternion(face)])) as Record<Joint, THREE.Vector3>;

  const frames = Math.min(MAX_FRAMES, Math.max(2, Math.round(clip.duration * SAMPLE_RATE) + 1));
  const positions = new Float32Array(frames * JOINTS.length * 3);
  const turns = new Float32Array(frames * 8);
  const mixer = new THREE.AnimationMixer(root);
  const action = mixer.clipAction(clip);
  action.setLoop(THREE.LoopOnce, 1);
  action.clampWhenFinished = true;
  action.play();
  for (let f = 0; f < frames; f++) {
    mixer.setTime((clip.duration * f) / (frames - 1));
    root.updateMatrixWorld(true);
    JOINTS.forEach((j, i) => joint(j).applyQuaternion(face).toArray(positions, (f * JOINTS.length + i) * 3));
    [turned("hips").multiply(restHips), headTurn()].forEach((q, i) => face.clone().multiply(q).multiply(faceBack).toArray(turns, f * 8 + i * 4));
  }
  mixer.stopAllAction();
  mixer.uncacheRoot(root);

  const hips = (f: number) => new THREE.Vector3().fromArray(positions, f * JOINTS.length * 3).setY(0);
  const travel = hips(frames - 1).sub(hips(0));
  const centre = new THREE.Vector3();
  for (let f = 0; f < frames; f++) centre.add(hips(f)).addScaledVector(travel, -f / (frames - 1));
  return { duration: clip.duration, frames, positions, turns, rest, travel, centre: centre.divideScalar(frames) };
}

/** The clip's own clock at `time` seconds: round and round, or held on its last frame. */
export function clipTime(clip: MotionClip, time: number, loop: boolean): number {
  if (!Number.isFinite(time)) return 0;
  return loop ? THREE.MathUtils.euclideanModulo(time, clip.duration) : THREE.MathUtils.clamp(time, 0, clip.duration);
}

/** Each joint as the clip has it at `time`, standing over the origin; `travels` leaves it its way along the ground. */
export function sampleClip(clip: MotionClip, time: number, travels: boolean) {
  const along = THREE.MathUtils.clamp(time / clip.duration, 0, 1);
  const x = along * (clip.frames - 1);
  const a = Math.min(clip.frames - 2, Math.floor(x));
  const k = x - a;
  const shift = clip.centre.clone().addScaledVector(clip.travel, travels ? 0 : along);
  const joints = {} as Record<Joint, THREE.Vector3>;
  JOINTS.forEach((j, i) => {
    const p = (f: number) => new THREE.Vector3().fromArray(clip.positions, (f * JOINTS.length + i) * 3);
    joints[j] = p(a).lerp(p(a + 1), k).sub(shift);
  });
  const turn = (i: number) => {
    const q = (f: number) => new THREE.Quaternion().fromArray(clip.turns, f * 8 + i * 4);
    return q(a).slerp(q(a + 1), k);
  };
  return { joints, hips: turn(0), head: turn(1) };
}

export interface ClipPose extends Omit<HumanPose, "matrix"> {
  feet: FootRoll[];
  turns: BodyTurns;
  wrists: WristTurn[];
}

/** This skeleton's legs to the file's. */
export function clipScale({ rest }: MotionClip, skeleton: HumanSkeleton): number {
  const { joint, relaxedRest: own } = skeleton;
  const legs = own[joint.hip[0]].distanceTo(own[joint.knee[0]]) + own[joint.knee[0]].distanceTo(own[joint.foot[0]]);
  const theirs = SIDES.reduce((sum, side) => sum + rest[`${side}upleg`].distanceTo(rest[`${side}leg`]) + rest[`${side}leg`].distanceTo(rest[`${side}foot`]), 0) / 2;
  return legs / Math.max(1e-6, theirs);
}

/** This skeleton as the clip has its own body at `time`. */
export function poseFromClip(clip: MotionClip, skeleton: HumanSkeleton, time: number, options: SolveOptions & { travels?: boolean; /** × how far the feet reach ahead and behind. */ stretch?: number } = {}): ClipPose {
  const { stretch = 1 } = options;
  const { joints: j, hips, head } = sampleClip(clip, time, options.travels ?? false);
  const { rest } = clip;
  const { joint, rig } = skeleton;
  const own = skeleton.relaxedRest;
  const span = (p: Record<Joint, THREE.Vector3>, a: Joint, b: Joint) => p[a].distanceTo(p[b]);
  const scale = clipScale(clip, skeleton);
  const ankle = (rest.leftfoot.y + rest.rightfoot.y) / 2;
  // Heights are counted from the ankles, which this body may carry higher or lower.
  const place = (p: THREE.Vector3) => new THREE.Vector3(p.x * scale, own[joint.foot[0]].y + (p.y - ankle) * scale, p.z * scale);

  const hipMiddle = own[joint.hip[0]].clone().add(own[joint.hip[1]]).multiplyScalar(0.5);
  const pelvis = place(j.leftupleg.clone().add(j.rightupleg).multiplyScalar(0.5)).sub(hipMiddle.sub(own[joint.pelvis]).applyQuaternion(hips));
  const trunk = own[joint.head].distanceTo(own[joint.pelvis]) / Math.max(1e-6, span(rest, "hips", "skull"));
  const controls = skeleton.relaxedControls.map((c) => c.clone());
  controls[CONTROL.pelvis] = pelvis;
  controls[CONTROL.head] = pelvis.clone().addScaledVector(j.skull.clone().sub(j.hips), trunk);

  const reach = 0.3 * Math.max(0.05, skeleton.relaxedControls[CONTROL.head].y);
  const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(hips);
  const feet = SIDES.map((side, s) => {
    const [hip, knee, foot, toe] = [j[`${side}upleg`], j[`${side}leg`], j[`${side}foot`], j[`${side}toebase`]];
    // Hips wider or narrower than the file's have their feet as much further apart. Counted across the foot, not across
    // the body: a planted foot stays put while the body turns over it.
    const ahead = toe.clone().sub(foot).setY(0);
    const flat = Math.max(1e-6, rest[`${side}toebase`].clone().sub(rest[`${side}foot`]).setY(0).length());
    ahead.divideScalar(flat).lerp(forward, 1 - Math.min(1, ahead.length())).setY(0).normalize();
    const wider = own[joint.hip[s]].x - rest[`${side}upleg`].x * scale;
    const apart = new THREE.Vector3(ahead.z, 0, -ahead.x).multiplyScalar(wider);
    const further = new THREE.Vector3(0, 0, foot.z * scale * (stretch - 1));
    controls[CONTROL.foot[s]] = place(foot).add(apart).add(further);
    controls[CONTROL.kneePole[s]] = place(knee).add(apart).addScaledVector(further, 0.5).addScaledVector(bendOf(hip, knee, foot, forward), reach);
    const pitchOf = (from: THREE.Vector3, to: THREE.Vector3) => Math.atan2(from.y - to.y, Math.hypot(to.x - from.x, to.z - from.z));
    return { pitch: pitchOf(foot, toe) - pitchOf(rest[`${side}foot`], rest[`${side}toebase`]), forward: ahead };
  });

  // The trunk first: the arms hang off the shoulders as this body ends up holding them.
  const spine = j.neck.clone().sub(j.hips).normalize();
  const swing = new THREE.Quaternion().setFromUnitVectors(UP, spine);
  const chestTurn = turnAbout(spine, new THREE.Vector3(1, 0, 0).applyQuaternion(swing), j.leftarm.clone().sub(j.rightarm));
  const chestForward = new THREE.Vector3(0, 0, 1).applyQuaternion(swing).applyAxisAngle(spine, chestTurn);
  const look = turnAbout(spine, chestForward, new THREE.Vector3(0, 0, 1).applyQuaternion(head));
  const solve = { ...options, pelvisRotation: hips, feet, chestTurn };
  const trunkOnly = solveHuman(skeleton, controls, { ...solve, armPull: 0 });
  const back = forward.clone().negate();
  SIDES.forEach((side, s) => {
    const shoulder = trunkOnly[rig.joints[joint.elbow[s]].parent];
    const [a, b, c] = [j[`${side}arm`], j[`${side}forearm`], j[`${side}hand`]];
    const elbow = shoulder.clone().addScaledVector(b.clone().sub(a).normalize(), own[joint.elbow[s]].distanceTo(own[rig.joints[joint.elbow[s]].parent]));
    controls[CONTROL.hand[s]] = elbow.clone().addScaledVector(c.clone().sub(b).normalize(), own[joint.hand[s]].distanceTo(own[joint.elbow[s]]));
    controls[CONTROL.elbowPole[s]] = elbow.addScaledVector(bendOf(a, b, c, back), reach);
  });
  const solved = solveHuman(skeleton, controls, solve);
  const wrists = SIDES.map((side, s) => wristTurnToward(skeleton, solved, controls[CONTROL.elbowPole[s]], s as 0 | 1, j[`${side}fingers`].clone().sub(j[`${side}hand`])));
  return { controls, pelvisRotation: hips, feet, turns: { chest: chestTurn, look }, wrists, whole: true };
}

/** Radians about `axis` from one direction to another. */
function turnAbout(axis: THREE.Vector3, from: THREE.Vector3, to: THREE.Vector3): number {
  const a = from.clone().addScaledVector(axis, -from.dot(axis));
  const b = to.clone().addScaledVector(axis, -to.dot(axis));
  return a.lengthSq() > 1e-12 && b.lengthSq() > 1e-12 ? Math.atan2(a.clone().cross(b).dot(axis), a.dot(b)) : 0;
}

/** Which way a limb bends at `joint`; a straight one has no say, and bends toward `fallback`. */
function bendOf(start: THREE.Vector3, joint: THREE.Vector3, end: THREE.Vector3, fallback: THREE.Vector3): THREE.Vector3 {
  const line = end.clone().sub(start);
  const length = Math.max(1e-6, line.length());
  line.divideScalar(length);
  const out = joint.clone().sub(start);
  out.addScaledVector(line, -out.dot(line));
  const sure = Math.min(1, out.length() / (0.04 * length));
  return out.normalize().multiplyScalar(sure).addScaledVector(fallback, 1 - sure).normalize();
}
