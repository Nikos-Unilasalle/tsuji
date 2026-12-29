import * as THREE from "three";
import { GRAVITY } from "./gaitModel";
import { blendPose, CONTROL, poseFrom, poseMask, WHOLE_POSE, type HumanPose } from "./humanPose";
import type { HumanSkeleton } from "./skeletons";

/**
 * What a body does when it is not walking or running: standing, jumping, falling, landing.
 *
 * Biped Motion and Quadruped Motion both go through the same `stepAir`, and so do a game's Player and Animals, which
 * are lifted by a character controller instead of by the node: one definition of a jump, wherever it is played.
 */

export const MOTION_SHOWS = ["auto", "idle", "walk", "run", "jump", "fall"] as const;
export type MotionShow = (typeof MOTION_SHOWS)[number];
export const readShow = (value: unknown): MotionShow => ((MOTION_SHOWS as readonly unknown[]).includes(value) ? (value as MotionShow) : "auto");

/** How it leaves the ground, for any body. */
export interface LeapStyle {
  /** Metres its feet rise, when the node does the jumping. */
  height: number;
  /** Seconds spent gathering before it goes. */
  windup: number;
  /** How deep it folds on landing, × natural. */
  landing: number;
}

export interface AirState {
  /** Height above the ground, world units, and vertical speed: the node's own jump. */
  y: number;
  v: number;
  /** Seconds of gathering left; negative, not gathering. */
  wind: number;
  held: boolean;
  /** 0 on the ground … 1 in the air. */
  air: number;
  /** 0 rising … 1 falling. */
  fall: number;
  /** 1 as it lands hard … 0. */
  land: number;
  /** 0 … 1 crouched, ready to go. */
  gather: number;
  worst: number;
  /** The body's height last step, where something else lifts it. */
  lastUp: number | null;
  rise: number;
  flying: boolean;
}

export const createAir = (): AirState => ({ y: 0, v: 0, wind: -1, held: false, air: 0, fall: 0, land: 0, gather: 0, worst: 0, lastUp: null, rise: 0, flying: false });

const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
export const damp = (a: number, b: number, rate: number, dt: number) => a + (b - a) * (1 - Math.exp(-rate * dt));

/** Eases a body between ground and air for its vertical speed. `hip`: its hip height in the world, which sets what fast means. */
export function easeAir(s: AirState, flying: boolean, vertical: number, hip: number, landing: number, dt: number): boolean {
  const c = Math.sqrt(GRAVITY * Math.max(0.02, hip));
  const landed = !flying && s.worst < 0;
  if (flying) s.worst = Math.min(s.worst, vertical, -1e-6);
  else {
    if (landed) s.land = Math.min(1, -s.worst / (2 * c)) * Math.max(0, landing);
    s.worst = 0;
  }
  // Small animals are quick about it: a cat is folded before a horse has left the ground.
  const quick = Math.sqrt(0.95 / Math.max(0.05, hip));
  s.air = damp(s.air, flying ? 1 : 0, (flying ? 10 : 16) * quick, dt);
  s.fall = damp(s.fall, flying ? clamp01((0.15 * c - vertical) / (0.8 * c)) : 0, 9 * quick, dt);
  s.land = damp(s.land, 0, 6 * quick, dt);
  s.gather = damp(s.gather, s.wind >= 0 ? 1 : 0, 16 * quick, dt);
  s.flying = flying;
  return landed;
}

export interface LeapInput {
  /** The trigger: a jump starts as it goes up. */
  jump: boolean;
  /** Told by whoever moves the body; missing, only the node's own jump leaves the ground. */
  grounded?: boolean;
  /** Held in the air, falling, to look at it. */
  hang?: boolean;
  /** The body's height as it is given. */
  up: number;
  hip: number;
  leap: LeapStyle;
  dt: number;
}

/** One step of the air for a Motion node, which does its own jumping. Returns whether it has just landed. */
export function stepAir(s: AirState, input: LeapInput): boolean {
  const { dt, leap } = input;
  if (input.hang) return easeAir(s, true, -3 * Math.sqrt(GRAVITY * Math.max(0.02, input.hip)), input.hip, 0, dt);
  const rising = input.jump && !s.held;
  s.held = input.jump;
  if (rising && s.y <= 0 && s.wind < 0 && input.grounded !== false) s.wind = Math.max(0, leap.windup);
  let left = dt;
  if (s.wind >= 0 && dt > 0) {
    s.wind -= dt;
    if (s.wind < 0) {
      left = -s.wind;
      s.wind = -1;
      s.v = Math.sqrt(2 * GRAVITY * Math.max(0, leap.height));
      s.y = 1e-9;
    }
  }
  if (s.y > 0 && s.wind < 0) {
    s.y += s.v * left - 0.5 * GRAVITY * left * left;
    s.v -= GRAVITY * left;
    if (s.y <= 0) {
      s.worst = Math.min(s.worst, s.v);
      s.y = 0;
      s.v = 0;
    }
  }
  if (dt > 0) {
    if (s.lastUp !== null) s.rise = damp(s.rise, (input.up - s.lastUp) / dt, 30, dt);
    s.lastUp = input.up;
  } else s.lastUp ??= input.up;
  const lifted = input.grounded === false;
  return easeAir(s, s.y > 0 || lifted, s.y > 0 ? s.v : s.rise, input.hip, leap.landing, dt);
}

/** Seconds from one jump to the next while a jump is being looked at. */
export const leapPeriod = (leap: LeapStyle) => Math.max(0, leap.windup) + 2 * Math.sqrt((2 * Math.max(0, leap.height)) / GRAVITY) + 0.9;

// ---------------------------------------------------------------------------
// Two legs

export interface BipedIdle {
  breath: number;
  /** Weight going from one leg to the other. */
  shift: number;
  /** Drift of the hanging hands. */
  arms: number;
  /** Looks around, degrees each way. */
  look: number;
  /** How quickly all of it goes. */
  pace: number;
}

export interface BipedAirPose {
  /** 0 hanging … 0.5 out for balance … 1 overhead. */
  arms: number;
  knees: number;
  /** One leg ahead, one behind. */
  split: number;
  /** Degrees forward. */
  lean: number;
  /** Arms wheeling. */
  flail: number;
}

type PoseParts = Omit<HumanPose, "matrix">;

export interface BipedStates {
  idle: BipedIdle;
  leap: LeapStyle;
  jump: BipedAirPose;
  fall: BipedAirPose;
  /** Poses wired in, which replace the ones described above. */
  idlePose?: PoseParts;
  jumpPose?: PoseParts;
  fallPose?: PoseParts;
}

export const DEFAULT_LEAP: LeapStyle = { height: 0.45, windup: 0.14, landing: 1 };
export const BIPED_IDLE: BipedIdle = { breath: 1, shift: 0.5, arms: 1, look: 8, pace: 1 };
/** As it stood before the idle had settings of its own: hands drifting, nothing else. */
export const BIPED_IDLE_PLAIN: BipedIdle = { breath: 0, shift: 0, arms: 1, look: 0, pace: 1 };
export const BIPED_JUMP: BipedAirPose = { arms: 0.5, knees: 1, split: 1, lean: 4, flail: 0 };
export const BIPED_FALL: BipedAirPose = { arms: 0.72, knees: 0.55, split: 0.6, lean: 7, flail: 0.35 };
export const BIPED_STATES: BipedStates = { idle: BIPED_IDLE_PLAIN, leap: DEFAULT_LEAP, jump: BIPED_JUMP, fall: BIPED_FALL };

const sideOf = (s: number) => (s === 0 ? 1 : -1);

export function bipedAirControls(skeleton: HumanSkeleton, a: BipedAirPose, time: number): THREE.Vector3[] {
  return poseFrom(skeleton, (c, k) => {
    const { H } = k;
    c[CONTROL.foot[0]].add(new THREE.Vector3(0, 0.2 * H * a.knees, 0.12 * H * a.split));
    c[CONTROL.foot[1]].add(new THREE.Vector3(0, 0.12 * H * a.knees, -0.18 * H * a.split));
    const trunk = Math.max(0.05, k.headY - k.pelvisY);
    const lean = THREE.MathUtils.degToRad(a.lean);
    c[CONTROL.head].z += Math.sin(lean) * trunk;
    c[CONTROL.head].y -= (1 - Math.cos(lean)) * trunk;
    for (const s of [0, 1]) {
      const side = sideOf(s);
      const down = new THREE.Vector3(side * 0.12 * H, k.pelvisY - 0.02 * H, 0.03 * H);
      const out = new THREE.Vector3(side * 0.27 * H, k.chestY - 0.14 * H, (s === 0 ? -0.04 : 0.12) * H);
      const up = new THREE.Vector3(side * 0.2 * H, k.headY + 0.08 * H, 0.05 * H);
      const hand = a.arms < 0.5 ? down.lerp(out, clamp01(a.arms * 2)) : out.clone().lerp(up, clamp01(a.arms * 2 - 1));
      const turn = time * 11 + s * 2.4;
      hand.add(new THREE.Vector3(side * 0.02, Math.sin(turn) * 0.09, Math.cos(turn) * 0.11).multiplyScalar(H * a.flail));
      c[CONTROL.hand[s]] = hand;
      c[CONTROL.elbowPole[s]] = new THREE.Vector3(side * 0.4 * H, k.chestY - 0.25 * H + 0.3 * H * clamp01(a.arms * 2 - 1), -0.2 * H);
      c[CONTROL.kneePole[s]].z += 0.2 * H;
    }
  });
}

/** Standing: `weight` 1, in stride: 0. */
export function standBiped(skeleton: HumanSkeleton, pose: PoseParts, idle: BipedIdle, time: number, weight: number): PoseParts {
  if (weight < 0.005 || (idle.breath === 0 && idle.shift === 0)) return pose;
  const H = skeleton.relaxedControls[CONTROL.head].y;
  const t = time * idle.pace;
  const breath = Math.sin(t * 1.65) * idle.breath * weight;
  // Rests on one leg, then the other: long holds, unhurried changes.
  const lean = Math.tanh(2.2 * Math.sin(t * 0.47)) * idle.shift * weight;
  const controls = pose.controls.map((c) => c.clone());
  controls[CONTROL.pelvis].add(new THREE.Vector3(lean * 0.022 * H, -Math.abs(lean) * 0.004 * H, 0));
  controls[CONTROL.head].add(new THREE.Vector3(lean * 0.006 * H, breath * 0.0035 * H, -breath * 0.0025 * H));
  for (const s of [0, 1]) controls[CONTROL.hand[s]].add(new THREE.Vector3(sideOf(s) * breath * 0.003 * H + lean * 0.014 * H, breath * 0.0045 * H, 0));
  const roll = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), lean * 0.07);
  return { ...pose, controls, pelvisRotation: pose.pelvisRotation.clone().multiply(roll) };
}

/** Where the head looks while standing: glances, each held a moment. Radians. */
export function idleLook(idle: BipedIdle, time: number, weight: number): number {
  const t = time * idle.pace * 0.31;
  return THREE.MathUtils.degToRad(idle.look) * weight * Math.tanh(1.8 * Math.sin(t)) * (0.7 + 0.3 * Math.sin(t * 2.3));
}

export function layPose(skeleton: HumanSkeleton, pose: PoseParts, over: PoseParts, weight: number, legs = 1): PoseParts {
  if (weight * Math.max(legs, 1e-9) < 0.005) return pose;
  const mask = over.whole ? WHOLE_POSE : poseMask(over.controls, skeleton.relaxedControls, skeleton.relaxedControls[CONTROL.head].y, over.pelvisRotation);
  const low = new Set<number>([CONTROL.pelvis, ...CONTROL.foot, ...CONTROL.kneePole]);
  return blendPose(pose, over, (i) => (low.has(i) ? weight * legs : weight) * mask.controls[i], weight * legs * mask.pelvisTurn);
}

/** The jump, the fall, the crouch before and after, over whatever the legs were doing. */
export function airBiped(skeleton: HumanSkeleton, pose: PoseParts, states: BipedStates, s: AirState, time: number): PoseParts {
  const fold = Math.max(s.land, s.gather * 0.9);
  let out = pose;
  if (fold > 0.005) {
    const drop = fold * 0.1 * skeleton.relaxedControls[CONTROL.head].y;
    const controls = pose.controls.map((c) => c.clone());
    controls[CONTROL.pelvis].y -= drop;
    controls[CONTROL.head].y -= drop * 1.15;
    controls[CONTROL.head].z += drop * 0.5;
    for (const i of CONTROL.hand) controls[i].add(new THREE.Vector3(0, -drop * 0.7, -drop * 1.4 * s.gather));
    out = { ...pose, controls };
  }
  if (s.air <= 0.005) return out;
  const still = new THREE.Quaternion();
  const up = states.jumpPose ?? { controls: bipedAirControls(skeleton, states.jump, time), pelvisRotation: still };
  const down = states.fallPose ?? { controls: bipedAirControls(skeleton, states.fall, time), pelvisRotation: still };
  return blendPose(out, blendPose(up, down, () => s.fall, s.fall), () => s.air, s.air);
}
