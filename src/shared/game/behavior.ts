import * as THREE from "three";
import type { HumanSkeleton } from "../graph/ik/skeletons";
import { clipScale, clipTime, poseFromClip, sampleClip, type MotionClip } from "../graph/ik/animationClip";
import { readClipWire, type ClipGaits } from "../graph/ik/clipGait";
import { CONTROL, poseFrom, readPoseWire, type PoseParts } from "../graph/ik/humanPose";
import type { GaitStyle } from "../graph/ik/gaitModel";
import { refSlug } from "../graph/drivenParams";

/**
 * What a character does, action by action, and what each looks like (the Character Behavior node).
 *
 * An action is a recorded clip, a pose or a dance wired in, or, with nothing wired, the default: Biped Motion's own
 * walk, run, jump and fall, and the built-in gestures for the rest. The node hands this over on its geometry, with the
 * body it is for; whoever moves that body (humanFigure.ts) plays it.
 */

export const ACTION_SLOTS = [
  { id: "idle", label: "Idle" },
  { id: "walk", label: "Walk" },
  { id: "run", label: "Run" },
  { id: "jump", label: "Jump" },
  { id: "fall", label: "Fall" },
  { id: "crouch", label: "Crouch" },
  { id: "crouchWalk", label: "Crouch Walk" },
  { id: "take", label: "Take" },
  { id: "putDown", label: "Put Down" },
] as const;
export type ActionSlot = (typeof ACTION_SLOTS)[number]["id"];

/** What a wire brings: a clip, to be played at its own moment, or a pose as it is now. */
export interface ActionSource {
  clip?: MotionClip;
  pose?: unknown[];
}

export interface CustomAction {
  name: string;
  key: string;
  /** A built-in gesture, or the name of a Biped Pose or Dance: what it looks like with nothing wired in. */
  gesture: string;
  /** Told to the Story as it is done. */
  event: string;
  seconds: number;
  source?: ActionSource;
}

export interface CharacterBehavior {
  body: THREE.Object3D | null;
  slots: Partial<Record<ActionSlot, ActionSource>>;
  custom: CustomAction[];
  crouchKey: string;
  crouchSpeed: number;
  /** When the hand touches, as a share of the action. */
  takeContact: number;
  putContact: number;
}

/** Seconds a built-in gesture lasts. */
const GESTURE_TIME = 1.2;

export function behaviorOf(wired: unknown): CharacterBehavior | null {
  return wired instanceof THREE.Object3D ? ((wired.userData.behavior as CharacterBehavior | undefined) ?? null) : null;
}

/** Reads a Clip wire or a Pose wire, whichever it is. */
export function readActionWire(value: unknown): ActionSource | undefined {
  const clip = readClipWire(value);
  if (clip) return { clip };
  return Array.isArray(value) && value.length >= 10 ? { pose: value } : undefined;
}

export function actionPose(source: ActionSource, skeleton: HumanSkeleton, time: number, loop = true): PoseParts | undefined {
  if (source.clip) return poseFromClip(source.clip, skeleton, clipTime(source.clip, time, loop));
  return readPoseWire(source.pose, skeleton.relaxedControls);
}

/** The action a name stands for: one of the node's own, or one of the author's. */
export function actionNamed(b: CharacterBehavior, name: string): { source?: ActionSource; gesture: string; seconds: number } | null {
  const slug = refSlug(name);
  const custom = b.custom.find((c) => refSlug(c.name) === slug);
  if (custom) return { source: custom.source, gesture: custom.gesture, seconds: custom.seconds > 0 ? custom.seconds : (custom.source?.clip?.duration ?? GESTURE_TIME) };
  const slot = slug === "take" ? "take" : slug === "putdown" || slug === "put_down" ? "putDown" : null;
  return slot && { source: b.slots[slot], gesture: "reach", seconds: b.slots[slot]?.clip?.duration ?? GESTURE_TIME };
}

/** Both clips of whoever walks this way; crouched, the crouched walk's instead, handed over halfway down. */
export function clipsFor(b: CharacterBehavior | null, own: ClipGaits | undefined, crouch: number): ClipGaits | undefined {
  const low = b?.slots.crouchWalk?.clip;
  if (crouch > 0.5) return low && { walk: low, run: low, weight: crouch * 2 - 1 };
  return { walk: b?.slots.walk?.clip ?? own?.walk, run: b?.slots.run?.clip ?? own?.run, weight: 1 - crouch * 2 };
}

/** Bent low, for as long as it is held: the default crouch, standing and walking. */
export const CROUCH_STYLE: Partial<GaitStyle> = { crouch: 0.42, lean: 40, stride: 0.75, clearance: 1.3, bob: 0.3, armSwing: 0.35, armBend: 0.6, headStabilize: 1 };
/** How tall the body is, bent like that. */
export const CROUCH_HEIGHT = 1.3;

// ---------------------------------------------------------------------------
// Off the ground

interface Leap {
  /** 0..1 in the clip: leaving the ground, highest, back on it. */
  off: number;
  top: number;
  land: number;
}
const leaps = new WeakMap<MotionClip, Leap | null>();

/** How high the lower foot is off the ground the clip stands on, in the file's unit. */
function lift(clip: MotionClip, time: number): number {
  const { joints: j } = sampleClip(clip, time, false);
  const { rest } = clip;
  return Math.max(0, Math.min(...(["leftfoot", "lefttoebase", "rightfoot", "righttoebase"] as const).map((n) => j[n].y - rest[n].y)));
}

function leapOf(clip: MotionClip): Leap | null {
  if (leaps.has(clip)) return leaps.get(clip)!;
  const n = clip.frames - 1;
  const leg = clip.rest.leftupleg.distanceTo(clip.rest.leftfoot);
  const up = Array.from({ length: n + 1 }, (_, f) => lift(clip, (clip.duration * f) / n));
  let best: [number, number] | null = null;
  for (let f = 0, from = -1; f <= n + 1; f++) {
    if (f <= n && up[f] > 0.05 * leg) {
      if (from < 0) from = f;
    } else if (from >= 0) {
      if (!best || f - from > best[1] - best[0]) best = [from, f - 1];
      from = -1;
    }
  }
  let leap: Leap | null = null;
  if (best && best[1] - best[0] >= 3) {
    let top = best[0];
    for (let f = best[0]; f <= best[1]; f++) if (up[f] > up[top]) top = f;
    leap = { off: best[0] / n, top: top / n, land: best[1] / n };
  }
  leaps.set(clip, leap);
  return leap;
}

/**
 * A body off the ground, going up at `vertical` having left it at `launch`: the clip's own leap at the same point of
 * its arc, the height it gains in the file taken out, since the body is lifted already.
 */
export function airPose(source: ActionSource, skeleton: HumanSkeleton, vertical: number, launch: number, falling: boolean, time: number): PoseParts | undefined {
  const { clip } = source;
  if (!clip) return actionPose(source, skeleton, time);
  const leap = leapOf(clip);
  const share = THREE.MathUtils.clamp(falling ? -vertical / launch : 1 - vertical / launch, 0, 1);
  const at = leap ? (falling ? THREE.MathUtils.lerp(leap.top, leap.land, share) : THREE.MathUtils.lerp(leap.off, leap.top, share)) * clip.duration : clipTime(clip, time, true);
  const pose = poseFromClip(clip, skeleton, at);
  const down = lift(clip, at) * clipScale(clip, skeleton);
  for (const c of pose.controls) c.y -= down;
  return pose;
}

// ---------------------------------------------------------------------------
// Hands

/** Something held at the waist, in the right hand: the arm alone, whatever the rest is doing. */
export function holdArm(skeleton: HumanSkeleton): { hand: THREE.Vector3; pole: THREE.Vector3 } {
  let out!: { hand: THREE.Vector3; pole: THREE.Vector3 };
  poseFrom(skeleton, (_c, k) => {
    out = { hand: new THREE.Vector3(-0.1 * k.H, k.pelvisY + 0.09 * k.H, 0.23 * k.H), pole: new THREE.Vector3(-0.28 * k.H, k.pelvisY - 0.1 * k.H, -0.25 * k.H) };
  });
  return out;
}
export const TAKING_HAND = { hand: CONTROL.hand[1], pole: CONTROL.elbowPole[1] };
