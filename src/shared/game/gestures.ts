import * as THREE from "three";
import type { AvatarAction } from "./avatar";
import { CONTROL, POSE_PRESETS, poseFrom, poseMask, WHOLE_POSE, type PoseMask } from "../graph/ik/humanPose";
import type { BodyTurns, FootRoll, HumanSkeleton } from "../graph/ik/skeletons";

/** What a scene can ask of a body, as poses for a Human Skeleton. Lengths are shares of the body's height, so any proportions will do. */

export interface Gesture {
  controls: THREE.Vector3[];
  pelvisRotation: THREE.Quaternion;
  mask: PoseMask;
  turns?: BodyTurns;
  feet?: (FootRoll | undefined)[];
}

export const gestureOf = (skeleton: HumanSkeleton, controls: THREE.Vector3[], pelvisRotation = new THREE.Quaternion(), whole = false): Gesture => ({
  controls,
  pelvisRotation,
  mask: whole ? WHOLE_POSE : poseMask(controls, skeleton.relaxedControls, skeleton.relaxedControls[CONTROL.head].y, pelvisRotation),
});

const side = (s: number) => (s === 0 ? 1 : -1);
const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

const BUILDERS: Record<Exclude<AvatarAction, "none">, (sk: HumanSkeleton, held: number, time: number) => THREE.Vector3[]> = {
  reach: (sk) =>
    poseFrom(sk, (c, k) => {
      c[CONTROL.pelvis].add(v(0, -0.24 * k.H, -0.08 * k.H));
      c[CONTROL.head].add(v(0, -0.4 * k.H, 0.24 * k.H));
      c[CONTROL.hand[1]] = v(-0.06 * k.H, 0.12 * k.H, 0.34 * k.H);
      c[CONTROL.elbowPole[1]] = v(-0.4 * k.H, 0.4 * k.H, 0);
      c[CONTROL.hand[0]] = v(0.12 * k.H, 0.33 * k.H, 0.18 * k.H);
      for (const s of [0, 1]) c[CONTROL.kneePole[s]] = v(side(s) * 0.12 * k.H, 0.4 * k.H, 0.6 * k.H);
    }),
  // Raised in a third of a second, brought down hard, and held there.
  strike: (sk, held) =>
    poseFrom(sk, (c, k) => {
      const t = Math.min(1, held * 3.2);
      const up = v(-0.14 * k.H, k.headY + 0.12 * k.H, -0.06 * k.H);
      const down = v(-0.05 * k.H, k.pelvisY + 0.08 * k.H, 0.3 * k.H);
      const hit = Math.max(0, Math.min(1, (t - 0.45) / 0.25));
      c[CONTROL.hand[1]] = c[CONTROL.hand[1]].clone().lerp(up, Math.min(1, t / 0.4)).lerp(down, hit);
      c[CONTROL.elbowPole[1]] = v(-0.45 * k.H, k.chestY, -0.05 * k.H);
      c[CONTROL.head].add(v(0, -0.03 * k.H * hit, (0.02 + 0.08 * hit) * k.H));
    }),
  sit: (sk) =>
    poseFrom(sk, (c, k) => {
      const drop = k.pelvisY - 0.19 * k.H;
      c[CONTROL.pelvis].y -= drop;
      c[CONTROL.head].add(v(0, -drop - 0.02 * k.H, 0.07 * k.H));
      for (const s of [0, 1]) {
        c[CONTROL.foot[s]] = v(side(s) * 0.08 * k.H, c[CONTROL.foot[s]].y, 0.34 * k.H);
        c[CONTROL.kneePole[s]] = v(side(s) * 0.12 * k.H, 0.7 * k.H, 0.45 * k.H);
        c[CONTROL.hand[s]] = v(side(s) * 0.09 * k.H, 0.32 * k.H, 0.2 * k.H);
        c[CONTROL.elbowPole[s]] = v(side(s) * 0.4 * k.H, 0.3 * k.H, -0.1 * k.H);
      }
    }),
  phone: (sk) =>
    poseFrom(sk, (c, k) => {
      c[CONTROL.hand[1]] = v(-0.085 * k.H, k.headY - 0.03 * k.H, 0.045 * k.H);
      c[CONTROL.elbowPole[1]] = v(-0.35 * k.H, k.chestY - 0.35 * k.H, 0.15 * k.H);
      c[CONTROL.head].add(v(-0.012 * k.H, -0.005 * k.H, 0.02 * k.H));
    }),
  wave: (sk, _held, time) => {
    const c = POSE_PRESETS.wave.build(sk);
    c[CONTROL.hand[1]].x += Math.sin(time * 8) * 0.045 * c[CONTROL.head].y;
    return c;
  },
  cold: (sk, _held, time) => {
    const c = POSE_PRESETS.armsCrossed.build(sk);
    const H = c[CONTROL.head].y;
    const shiver = Math.sin(time * 38) * 0.004 * H;
    c[CONTROL.head].add(v(shiver, -0.02 * H, 0.05 * H));
    for (const s of [0, 1]) c[CONTROL.hand[s]].x += shiver;
    return c;
  },
};

export function builtInGesture(skeleton: HumanSkeleton, action: string, held: number, time: number): Gesture | null {
  const build = Object.prototype.hasOwnProperty.call(BUILDERS, action) ? BUILDERS[action as keyof typeof BUILDERS] : undefined;
  return build ? gestureOf(skeleton, build(skeleton, held, time)) : null;
}
