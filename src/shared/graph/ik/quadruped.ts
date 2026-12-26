import * as THREE from "three";
import type { IkJoint } from "./fabrik";
import type { Skeleton } from "./skeletons";

/**
 * A four-legged skeleton: spine, neck, head, tail and four legs of three bones, facing +Z with its left on +X and the
 * ground at y = 0. A leg is solved in closed form — the cannon bone's lean is given by how the leg swings, the two
 * bones above it follow — with the elbow always behind and the stifle always in front, as they are on every animal.
 */

export interface QuadrupedParams {
  /** Metres at the withers. */
  height: number;
  /** Shoulder to hip ÷ height. */
  length: number;
  /** Shoulder joint ÷ height: how leggy it is. */
  legs: number;
  /** Hip height ÷ shoulder height. */
  rump: number;
  /** Between the two shoulders ÷ height. */
  width: number;
  neck: number;
  /** Degrees above the horizontal. */
  neckAngle: number;
  head: number;
  tail: number;
  tailAngle: number;
}

export const QUADRUPED_SPECIES: Record<string, { label: string; body: QuadrupedParams }> = {
  dog: { label: "Dog", body: { height: 0.6, length: 0.88, legs: 0.66, rump: 1.02, width: 0.24, neck: 0.36, neckAngle: 48, head: 0.36, tail: 0.6, tailAngle: 12 } },
  fox: { label: "Fox", body: { height: 0.4, length: 0.85, legs: 0.64, rump: 1, width: 0.33, neck: 0.28, neckAngle: 40, head: 0.4, tail: 1, tailAngle: -12 } },
  cat: { label: "Cat", body: { height: 0.28, length: 1.05, legs: 0.62, rump: 1.06, width: 0.26, neck: 0.3, neckAngle: 36, head: 0.34, tail: 1.05, tailAngle: 20 } },
  wolf: { label: "Wolf", body: { height: 0.8, length: 0.9, legs: 0.68, rump: 1, width: 0.24, neck: 0.4, neckAngle: 30, head: 0.36, tail: 0.6, tailAngle: -35 } },
  sheep: { label: "Sheep", body: { height: 0.78, length: 0.62, legs: 0.58, rump: 1, width: 0.34, neck: 0.3, neckAngle: 46, head: 0.34, tail: 0.18, tailAngle: -65 } },
  deer: { label: "Deer", body: { height: 1.1, length: 0.8, legs: 0.7, rump: 1.05, width: 0.2, neck: 0.58, neckAngle: 58, head: 0.3, tail: 0.14, tailAngle: -30 } },
  horse: { label: "Horse", body: { height: 1.45, length: 0.72, legs: 0.68, rump: 1.02, width: 0.24, neck: 0.52, neckAngle: 46, head: 0.4, tail: 0.5, tailAngle: -72 } },
  cow: { label: "Cow", body: { height: 1.4, length: 0.95, legs: 0.6, rump: 1.03, width: 0.32, neck: 0.42, neckAngle: 14, head: 0.38, tail: 0.6, tailAngle: -84 } },
  bear: { label: "Bear", body: { height: 1.05, length: 0.98, legs: 0.6, rump: 0.96, width: 0.4, neck: 0.34, neckAngle: 12, head: 0.36, tail: 0.08, tailAngle: -40 } },
};
export const QUADRUPED_DEFAULTS = QUADRUPED_SPECIES.dog.body;

export interface QuadrupedLeg {
  front: boolean;
  side: 1 | -1;
  /** Shoulder or hip, elbow or stifle, wrist or hock, paw, toes. */
  joints: [number, number, number, number, number];
  /** Upper bone, forearm or shin, cannon. */
  lengths: [number, number, number];
  /** Lean of the cannon at rest: radians, + its top forward. */
  lean: number;
  restPaw: THREE.Vector3;
}

export interface QuadrupedSkeleton extends Skeleton {
  params: QuadrupedParams;
  joint: { pelvis: number; spine: [number, number]; chest: number; neck: number; head: number; muzzle: number; tail: number[] };
  /** Left front, right front, left hind, right hind. */
  legs: QuadrupedLeg[];
  /** Shoulder and hip height, averaged: what sets the pace of everything. */
  hipHeight: number;
  /** Shoulder to hip, along the body. */
  trunk: number;
}

const DEG = Math.PI / 180;
const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

export function buildQuadrupedSkeleton(input: Partial<QuadrupedParams> = {}): QuadrupedSkeleton {
  const raw = { ...QUADRUPED_DEFAULTS, ...input };
  const keep = (x: number, lo: number, hi: number, or: number) => (Number.isFinite(x) ? Math.max(lo, Math.min(hi, x)) : or);
  const d = QUADRUPED_DEFAULTS;
  const p: QuadrupedParams = {
    height: keep(raw.height, 0.03, 50, d.height),
    length: keep(raw.length, 0.2, 4, d.length),
    legs: keep(raw.legs, 0.2, 0.92, d.legs),
    rump: keep(raw.rump, 0.5, 1.4, d.rump),
    width: keep(raw.width, 0.02, 1.5, d.width),
    neck: keep(raw.neck, 0.05, 3, d.neck),
    neckAngle: keep(raw.neckAngle, -40, 88, d.neckAngle),
    head: keep(raw.head, 0.05, 2, d.head),
    tail: keep(raw.tail, 0.02, 3, d.tail),
    tailAngle: keep(raw.tailAngle, -89, 80, d.tailAngle),
  };
  const H = p.height;
  const trunk = p.length * H;
  const S = p.legs * H;
  const P = S * p.rump;
  const depth = H - S;
  const joints: IkJoint[] = [];
  const rest: THREE.Vector3[] = [];
  const names: string[] = [];
  const add = (name: string, parent: number, at: THREE.Vector3) => {
    joints.push({ parent });
    rest.push(at);
    names.push(name);
    return joints.length - 1;
  };
  const pelvisAt = v(0, P + depth * 0.5, -trunk / 2);
  const chestAt = v(0, S + depth * 0.52, trunk / 2);
  const pelvis = add("Pelvis", -1, pelvisAt);
  const spine1 = add("Spine 1", pelvis, pelvisAt.clone().lerp(chestAt, 1 / 3).add(v(0, depth * 0.06, 0)));
  const spine2 = add("Spine 2", spine1, pelvisAt.clone().lerp(chestAt, 2 / 3).add(v(0, depth * 0.06, 0)));
  const chest = add("Chest", spine2, chestAt);
  const neckAt = chestAt.clone().add(v(0, depth * 0.2, H * 0.1));
  const neck = add("Neck", chest, neckAt);
  const a = p.neckAngle * DEG;
  const headAt = neckAt.clone().add(v(0, Math.sin(a), Math.cos(a)).multiplyScalar(p.neck * H));
  const head = add("Head", neck, headAt);
  const muzzle = add("Muzzle", head, headAt.clone().add(v(0, -0.42, 0.9).normalize().multiplyScalar(p.head * H)));
  const tail: number[] = [];
  const b = p.tailAngle * DEG;
  let last = add("Tail Base", pelvis, pelvisAt.clone().add(v(0, depth * 0.16, -H * 0.1)));
  tail.push(last);
  for (let i = 1; i <= 4; i++) {
    last = add(`Tail ${i}`, last, rest[last].clone().add(v(0, Math.sin(b), -Math.cos(b)).multiplyScalar((p.tail * H) / 4)));
    tail.push(last);
  }

  const legs: QuadrupedLeg[] = [];
  for (const front of [true, false]) {
    for (const side of [1, -1] as const) {
      const top = front ? S : P;
      const x = (side * p.width * H) / 2;
      const z = front ? trunk / 2 : -trunk / 2;
      const at = (y: number, dz: number) => v(x, y * top, z + dz * top);
      const [upper, mid, low, paw, toes] = front
        ? [at(1, 0), at(0.68, -0.13), at(0.35, 0.02), at(0.07, 0.01), at(0.025, 0.12)]
        : [at(1, 0), at(0.66, 0.17), at(0.34, -0.12), at(0.065, -0.04), at(0.025, 0.07)];
      const word = `${side > 0 ? "Left" : "Right"} ${front ? "Front" : "Hind"}`;
      const j0 = add(`${word} ${front ? "Shoulder" : "Hip"}`, front ? chest : pelvis, upper);
      const j1 = add(`${word} ${front ? "Elbow" : "Knee"}`, j0, mid);
      const j2 = add(`${word} ${front ? "Wrist" : "Hock"}`, j1, low);
      const j3 = add(`${word} Paw`, j2, paw);
      const j4 = add(`${word} Toes`, j3, toes);
      legs.push({
        front,
        side,
        joints: [j0, j1, j2, j3, j4],
        lengths: [upper.distanceTo(mid), mid.distanceTo(low), low.distanceTo(paw)],
        lean: Math.atan2(low.z - paw.z, low.y - paw.y),
        restPaw: paw.clone(),
      });
    }
  }
  return { rig: { joints, rest }, names, params: p, joint: { pelvis, spine: [spine1, spine2], chest, neck, head, muzzle, tail }, legs, hipHeight: (S + P) / 2, trunk };
}

/** The furthest a paw can be from its shoulder or hip with the leg nearly straight. */
export const legReach = (leg: QuadrupedLeg) => (leg.lengths[0] + leg.lengths[1] + leg.lengths[2]) * 0.975;

/**
 * Elbow, wrist and paw for a leg hung from `top` with its paw asked at `paw`. `fold` (0..1) curls the lower leg up
 * behind, as a swinging leg does. `forward` and `up` are the body's own at that end of the spine.
 */
export function solveQuadrupedLeg(leg: QuadrupedLeg, top: THREE.Vector3, paw: THREE.Vector3, fold: number, forward: THREE.Vector3, up: THREE.Vector3): [THREE.Vector3, THREE.Vector3, THREE.Vector3] {
  const [a, b, c] = leg.lengths;
  let foot = paw.clone();
  const line = top.clone().sub(foot);
  const reach = legReach(leg);
  if (line.length() > reach) foot = top.clone().sub(line.clone().setLength(reach));
  const lineNow = top.clone().sub(foot);
  const lean = Math.atan2(lineNow.dot(forward), Math.max(1e-6, lineNow.dot(up)));
  const stretched = THREE.MathUtils.smoothstep(lineNow.length() / reach, 0.88, 1);
  const curl = (leg.front ? 1.5 : 1.0) * fold;
  // Nearly straight, the cannon lines up with the rest of the leg: nothing else would reach.
  const angle = THREE.MathUtils.lerp(leg.lean + lean * (leg.front ? 0.85 : 0.75), lean, stretched) + curl * (1 - stretched);
  const side = up.clone().cross(forward).normalize();
  const aside = Math.atan2(lineNow.dot(side), Math.max(1e-6, Math.hypot(lineNow.dot(up), lineNow.dot(forward))));
  const along = up.clone().multiplyScalar(Math.cos(angle)).addScaledVector(forward, Math.sin(angle));
  along.multiplyScalar(Math.cos(aside)).addScaledVector(side, Math.sin(aside));
  const low = foot.clone().addScaledVector(along, c);

  const span = low.clone().sub(top);
  const most = (a + b) * 0.999;
  const least = Math.abs(a - b) * 1.02 + 1e-6;
  const d = Math.max(least, Math.min(most, span.length()));
  if (Math.abs(d - span.length()) > 1e-7) {
    // The two bones above decide; the cannon keeps its own length from where they end, toward the paw.
    low.copy(top).addScaledVector(span.normalize(), d);
    foot = low.clone().add(foot.clone().sub(low).setLength(c));
  }
  const dir = low.clone().sub(top).normalize();
  const bend = forward.clone().multiplyScalar(leg.front ? -1 : 1);
  bend.addScaledVector(dir, -bend.dot(dir));
  if (bend.lengthSq() < 1e-9) bend.copy(up).addScaledVector(dir, -up.dot(dir));
  const h = (a * a - b * b + d * d) / (2 * d);
  const mid = top.clone().addScaledVector(dir, h).addScaledVector(bend.normalize(), Math.sqrt(Math.max(0, a * a - h * h)));
  return [mid, low, foot];
}
