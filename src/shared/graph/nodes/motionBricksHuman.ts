import * as THREE from "three";
import { buildHumanSkeleton } from "../ik/skeletons";

/*
 * The bridge from MotionBricks' SOMA human to tsuji's Human Skeleton (rig/human).
 *
 * The package retargets by turning named bones; tsuji's human is solved by IK from ten control points, so the
 * bridge hands over positions instead: each control is a SOMA joint (or, for a pole, a point pushed out from the
 * elbow or knee the way it bends), in world space, which rig/human takes as its inputs. The body matrix faces +Z
 * like tsuji's human (the package's characters face +X), and the hips' twist goes to Human Skeleton's Hips Turn.
 */

/** In HUMAN_CONTROLS order; the output socket ids match rig/human's input ids. */
export const HUMAN_BRIDGE_OUTPUTS = [
  { id: "pelvis", label: "Pelvis" },
  { id: "head", label: "Head" },
  { id: "leftHand", label: "Left Hand" },
  { id: "rightHand", label: "Right Hand" },
  { id: "leftFoot", label: "Left Foot" },
  { id: "rightFoot", label: "Right Foot" },
  { id: "leftElbowPole", label: "Left Elbow Pole" },
  { id: "rightElbowPole", label: "Right Elbow Pole" },
  { id: "leftKneePole", label: "Left Knee Pole" },
  { id: "rightKneePole", label: "Right Knee Pole" },
] as const;

export type JointLookup = (somaJoint: string) => THREE.Vector3 | null;

export interface HumanBridge {
  controls: Record<(typeof HUMAN_BRIDGE_OUTPUTS)[number]["id"], THREE.Vector3>;
  /** Degrees, YXZ, relative to the body matrix: Human Skeleton's Hips Turn. */
  hipsTurn: THREE.Vector3;
}

/** The ground point and heading (the package's: 0 faces +X) as a matrix facing +Z, like tsuji's human. */
export function bodyMatrixPlusZ(position: THREE.Vector3, heading: number): THREE.Matrix4 {
  return new THREE.Matrix4().makeRotationY(heading + Math.PI / 2).setPosition(position);
}

/** Where tsuji's Human Skeleton of this height has its pelvis at rest: what the SOMA pelvis is scaled to. */
export function humanPelvisHeight(height: number): number {
  const skeleton = buildHumanSkeleton({ height: Math.max(0.1, height) });
  return skeleton.relaxedRest[skeleton.joint.pelvis].y;
}

/**
 * A pole target off a bending joint: away from the line between its neighbours, by `reach`. A straight limb has no
 * bend to follow, so it falls back to `fallback` (behind the body for elbows, ahead for knees).
 */
export function poleTarget(
  start: THREE.Vector3,
  joint: THREE.Vector3,
  end: THREE.Vector3,
  fallback: THREE.Vector3,
  reach: number,
): THREE.Vector3 {
  const mid = start.clone().add(end).multiplyScalar(0.5);
  const out = joint.clone().sub(mid);
  const limb = start.distanceTo(end) + 1e-6;
  // Below a few degrees of bend the direction is noise: blend toward the fallback.
  const bend = Math.min(1, out.length() / (0.08 * limb));
  const dir = out.lengthSq() > 1e-12 ? out.normalize() : fallback.clone();
  dir.multiplyScalar(bend).addScaledVector(fallback, 1 - bend);
  if (dir.lengthSq() < 1e-12) dir.copy(fallback);
  return joint.clone().addScaledVector(dir.normalize(), reach);
}

/** The ten controls and the hips' twist from the SOMA joints as shown, or null while the model is not posing. */
export function humanBridge(joint: JointLookup, bodyMatrix: THREE.Matrix4, height: number): HumanBridge | null {
  const get = (name: string) => joint(name);
  const hips = get("Hips");
  const head = get("Head");
  const headEnd = get("HeadEnd");
  const sides = (["Left", "Right"] as const).map((side) => ({
    shoulder: get(`${side}Arm`),
    elbow: get(`${side}ForeArm`),
    hand: get(`${side}Hand`),
    hip: get(`${side}Leg`),
    knee: get(`${side}Shin`),
    foot: get(`${side}Foot`),
  }));
  if (!hips || !head || sides.some((s) => Object.values(s).some((v) => !v))) return null;
  const [l, r] = sides as { [K in keyof (typeof sides)[number]]: THREE.Vector3 }[];

  const rotation = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().extractRotation(bodyMatrix));
  const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(rotation);
  const back = forward.clone().negate();
  const reach = 0.3 * Math.max(0.1, height);

  // tsuji's Head joint sits mid-skull, between SOMA's Head (the skull's base) and HeadEnd (its crown).
  const headControl = headEnd ? head.clone().lerp(headEnd, 0.5) : head.clone();

  // The hip line in the body's own frame (+X is the character's left), as YXZ degrees.
  const toBody = rotation.clone().invert();
  const hipLine = l.hip.clone().sub(r.hip).applyQuaternion(toBody);
  const yaw = Math.atan2(-hipLine.z, hipLine.x);
  const roll = Math.atan2(hipLine.y, Math.hypot(hipLine.x, hipLine.z));
  const deg = 180 / Math.PI;

  return {
    controls: {
      pelvis: hips.clone(),
      head: headControl,
      leftHand: l.hand.clone(),
      rightHand: r.hand.clone(),
      leftFoot: l.foot.clone(),
      rightFoot: r.foot.clone(),
      leftElbowPole: poleTarget(l.shoulder, l.elbow, l.hand, back, reach),
      rightElbowPole: poleTarget(r.shoulder, r.elbow, r.hand, back, reach),
      leftKneePole: poleTarget(l.hip, l.knee, l.foot, forward, reach),
      rightKneePole: poleTarget(r.hip, r.knee, r.foot, forward, reach),
    },
    hipsTurn: new THREE.Vector3(0, yaw * deg, roll * deg),
  };
}

/**
 * A standing body is never still: MotionBricks holds one frozen pose when idle (NVIDIA's runtime loops mocap clips
 * there, which ship under an evaluation-only licence), so the bridge breathes and shifts its weight itself. Smooth
 * sums of incommensurate sines, a pure function of time, so a frame renders the same in the viewport and in an
 * export. The feet are left where they are and the IK keeps them planted; the pelvis, head and hands move.
 *
 * `weight` (0–1) fades it in once the character has stopped; `amount` scales it (1 is a calm stance).
 */
export function applyIdleSway(
  bridge: HumanBridge,
  bodyMatrix: THREE.Matrix4,
  time: number,
  weight: number,
  amount: number,
  height: number,
): HumanBridge {
  const k = Math.max(0, Math.min(1, weight)) * Math.max(0, amount);
  if (k <= 0) return bridge;
  const s = (Math.max(0.1, height) / 1.8) * k;
  const wave = (f: number, phase: number) => Math.sin(2 * Math.PI * f * time + phase);

  // Breath about every 4 s; a weight shift side to side about every 9 s, drifting in depth over ~13 s.
  const breath = wave(0.24, 0) * 0.5 + 0.5;
  const shift = wave(0.11, 0.7) * 0.8 + wave(0.047, 2.1) * 0.2;
  const drift = wave(0.077, 1.3);
  const look = wave(0.06, 0.4) * 0.7 + wave(0.13, 2.9) * 0.3;
  const nod = wave(0.09, 1.9);

  const rotation = new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().extractRotation(bodyMatrix));
  // Body frame: +X is the character's left, +Y up, +Z forward.
  const local = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z).applyQuaternion(rotation);

  // Leaning onto one leg drops the pelvis a little; breathing lifts the chest, read here through the head.
  const pelvisShift = local(0.022 * s * shift, -0.006 * s * Math.abs(shift) + 0.002 * s * breath, 0.008 * s * drift);
  const headShift = local(
    0.6 * pelvisShift.length() * Math.sign(shift) + 0.012 * s * look,
    0.004 * s * breath - 0.006 * s * Math.max(0, nod),
    0.008 * s * drift + 0.006 * s * nod,
  );
  const hand = (side: 1 | -1) =>
    local(0, 0.003 * s * breath, 0.012 * s * wave(0.1, side > 0 ? 0.5 : 2.4)).add(pelvisShift.clone().multiplyScalar(0.7));

  const c = bridge.controls;
  return {
    controls: {
      ...c,
      pelvis: c.pelvis.clone().add(pelvisShift),
      head: c.head.clone().add(headShift),
      leftHand: c.leftHand.clone().add(hand(1)),
      rightHand: c.rightHand.clone().add(hand(-1)),
      leftElbowPole: c.leftElbowPole.clone().add(hand(1)),
      rightElbowPole: c.rightElbowPole.clone().add(hand(-1)),
      leftKneePole: c.leftKneePole.clone().add(pelvisShift),
      rightKneePole: c.rightKneePole.clone().add(pelvisShift),
    },
    // The free leg's hip drops (weight on the left, +X, raises the left side: positive roll); a touch of twist with the look.
    hipsTurn: bridge.hipsTurn.clone().add(new THREE.Vector3(0, 2.0 * k * look, 3.0 * k * shift)),
  };
}

/** Moves the idle weight toward 1 while standing (after a short settle) and back to 0 quickly once moving. */
export function stepIdleWeight(weight: number, idleFor: number, idle: boolean, dt: number): number {
  if (!idle) return Math.max(0, weight - dt / 0.25);
  return idleFor < 0.5 ? weight : Math.min(1, weight + dt / 1.5);
}
