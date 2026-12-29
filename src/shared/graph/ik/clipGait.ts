import * as THREE from "three";
import { blendPose, CONTROL, type PoseParts } from "./humanPose";
import { clipScale, clipTime, poseFromClip, sampleClip, type MotionClip } from "./animationClip";
import type { GaitSolution } from "./gaitModel";
import type { HumanSkeleton, SolveOptions } from "./skeletons";

/**
 * A recorded walk or run in the stride of a body that sets its own pace.
 *
 * What the clip covers with each stride is read off its feet: a foot on the ground goes back under the body exactly as
 * fast as the body goes on, whether the file travels or walks in place. Faster or slower than that, the stride grows or
 * shrinks and the steps quicken or slow, together making up the body's speed, so a planted foot stays where it is.
 */

export interface ClipGaits {
  walk?: MotionClip;
  run?: MotionClip;
  /** How much of the body they have, 0..1 (all of it, unless said). */
  weight?: number;
}

interface ClipStride {
  /** In the file's own unit, per second. */
  speed: number;
  /** Strides (left foot down to left foot down) in one turn of the clip. */
  count: number;
  /** Where in the clip, 0..1, the left foot first comes down. */
  strike: number;
}

const strides = new WeakMap<MotionClip, ClipStride | null>();
const ids = new WeakMap<MotionClip, number>();
let lastId = 0;

/** Names a clip, for whoever keeps what it worked out from one. */
export function clipId(clip: MotionClip | undefined): number {
  if (!clip) return 0;
  if (!ids.has(clip)) ids.set(clip, ++lastId);
  return ids.get(clip)!;
}

/** What goes down a Clip wire: a list of one. */
export function readClipWire(value: unknown): MotionClip | undefined {
  const clip = Array.isArray(value) ? (value[0] as MotionClip | undefined) : undefined;
  return clip && clip.positions instanceof Float32Array && clip.duration > 0 ? clip : undefined;
}

/** The clip's stride, or null when it does not go anywhere on its feet. */
export function clipStride(clip: MotionClip): ClipStride | null {
  if (!strides.has(clip)) strides.set(clip, measure(clip));
  return strides.get(clip)!;
}

function measure(clip: MotionClip): ClipStride | null {
  const { rest, duration } = clip;
  const n = clip.frames - 1;
  const leg = rest.leftupleg.distanceTo(rest.leftleg) + rest.leftleg.distanceTo(rest.leftfoot);
  const frames = Array.from({ length: n }, (_, f) => sampleClip(clip, (duration * f) / n, false).joints);
  const at = (f: number) => frames[((f % n) + n) % n];
  const back: number[] = [];
  const strikes: number[] = [];
  for (const side of ["left", "right"] as const) {
    // The foot is down while its lowest point, heel or toes, is at its lowest.
    const height = (f: number) => Math.min(at(f)[`${side}foot`].y - rest[`${side}foot`].y, at(f)[`${side}toebase`].y - rest[`${side}toebase`].y);
    const low = Math.min(...frames.map((_, f) => height(f)));
    const down = frames.map((_, f) => height(f) < low + 0.03 * leg);
    if (down.every(Boolean) || !down.some(Boolean)) continue;
    frames.forEach((_, f) => {
      if (!down[f] || !down[(f + 1) % n]) return;
      // Whichever of the two carries the foot at that moment.
      const j = at(f)[`${side}foot`].y - rest[`${side}foot`].y < at(f)[`${side}toebase`].y - rest[`${side}toebase`].y ? (`${side}foot` as const) : (`${side}toebase` as const);
      back.push(((at(f)[j].z - at(f + 1)[j].z) * n) / duration);
    });
    if (side === "right") continue;
    // Coming down counts once the foot has been properly up since the last time: feet scuff.
    let raised = frames.some((_, f) => height(f) > low + 0.05 * leg) ? false : true;
    for (let f = 0; f < 2 * n; f++) {
      if (height(f) > low + 0.05 * leg) raised = true;
      else if (raised && down[f % n]) {
        if (f >= n) strikes.push(f - n);
        raised = false;
      }
    }
  }
  if (back.length === 0 || strikes.length === 0) return null;
  back.sort((a, b) => a - b);
  // A file that travels says itself how far.
  const speed = clip.travel.z > 0.5 * leg ? clip.travel.z / duration : back[Math.floor(back.length / 2)];
  if (!(speed > 0.15 * leg)) return null;
  return { speed, count: strikes.length, strike: strikes[0] / n };
}

/** The pace the clip was recorded at, on a body of this skeleton: units per second. Null when it goes nowhere. */
export function clipSpeed(clip: MotionClip, skeleton: HumanSkeleton): number | null {
  const stride = clipStride(clip);
  return stride && stride.speed * clipScale(clip, skeleton);
}

/** How much longer or shorter the clip's stride gets to go `ratio` times its own speed; its steps make up the rest. */
export const strideStretch = (ratio: number) => THREE.MathUtils.clamp(Math.pow(Math.max(ratio, 1e-6), 0.4), 0.45, 1.3);

/** One of the clips, as the body goes now. */
export interface ClipShare {
  clip: MotionClip;
  weight: number;
  stretch: number;
  /** Strides per second. */
  frequency: number;
}

/** What each clip has to say at this speed (units per second): the walk's, the run's, or both while changing over; `ahead` 0 while the body goes some other way. */
export function clipShares(clips: ClipGaits | undefined, skeleton: HumanSkeleton, speed: number, runBlend: number, ahead = 1): ClipShare[] {
  const out: ClipShare[] = [];
  const has = ahead * (clips?.weight ?? 1);
  for (const [clip, weight] of [[clips?.walk, (1 - runBlend) * has], [clips?.run, runBlend * has]] as const) {
    if (!clip || weight < 0.005) continue;
    const own = clipSpeed(clip, skeleton);
    if (!own) continue;
    const stretch = strideStretch(speed / own);
    out.push({ clip, weight, stretch, frequency: (speed * clipStride(clip)!.count) / (own * clip.duration * stretch) });
  }
  return out;
}

/** The gait stepping at the clips' cadence, so that its feet and theirs come down together. */
export function paceByClips(sol: GaitSolution, shares: ClipShare[]): GaitSolution {
  if (shares.length === 0) return sol;
  const weight = shares.reduce((sum, s) => sum + s.weight, 0);
  const frequency = sol.frequency * (1 - weight) + shares.reduce((sum, s) => sum + s.frequency * s.weight, 0);
  if (!(frequency > 1e-6)) return sol;
  const period = 1 / frequency;
  const stride = sol.speed * period;
  return {
    ...sol,
    frequency,
    stride,
    stepLength: stride / 2,
    cadence: frequency * 120,
    stanceTime: sol.duty * period,
    swingTime: (1 - sol.duty) * period,
    flightTime: Math.max(0, 0.5 - sol.duty) * period,
    doubleSupport: Math.max(0, sol.duty - 0.5) * period,
  };
}

/** What is under a point of the body's space, and which way it leans there. */
export type Underfoot = (at: THREE.Vector3) => { y: number; normal: THREE.Vector3 };

/** `pose` taken over by the clips, `strideCount` whole strides and `phase` into the walk (0: the left foot comes down). */
export function strideByClips(skeleton: HumanSkeleton, pose: PoseParts, shares: ClipShare[], strideCount: number, phase: number, weight: number, options: SolveOptions, underfoot?: Underfoot): PoseParts {
  if (shares.length === 0 || weight < 0.005) return pose;
  let mixed: PoseParts | null = null;
  let total = 0;
  for (const { clip, weight: share, stretch } of shares) {
    const { count, strike } = clipStride(clip)!;
    const time = clipTime(clip, (strike + (strideCount + phase) / count) * clip.duration, true);
    const { controls, pelvisRotation, feet, turns } = poseFromClip(clip, skeleton, time, { ...options, stretch });
    const own: PoseParts = { controls, pelvisRotation, feet, turns };
    total += share;
    mixed = mixed ? blendPose(mixed, own, () => share / total, share / total) : own;
  }
  const over = mixed!;
  if (underfoot) {
    // Recorded on the flat: each foot and its knee go up and down with the ground, and the body down to the lower one.
    const under = CONTROL.foot.map((i) => underfoot(over.controls[i]));
    const drop = Math.min(0.3 * skeleton.relaxedControls[CONTROL.pelvis].y, Math.max(0, -under[0].y, -under[1].y));
    for (const i of [CONTROL.pelvis, CONTROL.head, ...CONTROL.hand, ...CONTROL.elbowPole]) over.controls[i].y -= drop;
    [0, 1].forEach((s) => {
      over.controls[CONTROL.foot[s]].y += under[s].y;
      over.controls[CONTROL.kneePole[s]].y += (under[s].y - drop) / 2;
      over.feet![s] = { ...over.feet![s]!, ground: under[s] };
    });
  }
  const k = THREE.MathUtils.clamp(weight * total, 0, 1);
  const out = blendPose(pose, over, () => k, k);
  if (underfoot) out.feet = out.feet?.map((f, s) => f && { ...f, ground: underfoot(out.controls[CONTROL.foot[s]]) });
  return out;
}
