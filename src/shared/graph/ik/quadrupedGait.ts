import * as THREE from "three";
import { GRAVITY, swingAlong, swingHeight } from "./gaitModel";
import { damp, type AirState, type LeapStyle } from "./motionStates";
import { legReach, solveQuadrupedLeg, type QuadrupedSkeleton } from "./quadruped";

/**
 * How four legs go. One clock runs at the cadence the speed asks for (Alexander's stride law, the same for a cat and a
 * horse at the same Froude number); a gait is only when in that cycle each paw strikes, and for how long it stays.
 * Going from one gait to another slides those moments over, so a trot gathers into a gallop instead of jumping to it.
 * Paws are planted in the world and land where the body will be, as Biped Motion's feet do.
 */

export interface QuadrupedGait {
  label: string;
  /** When each paw strikes: left front, right front, left hind, right hind. */
  strikes: [number, number, number, number];
  /** Share of the stride a paw is down. */
  duty: number;
  /** 0 the body rises twice a stride, 1 it rocks once from haunches to shoulders. */
  rock: number;
}

export const QUADRUPED_GAITS = {
  walk: { label: "Walk", strikes: [0.25, 0.75, 0, 0.5], duty: 0.64, rock: 0 },
  trot: { label: "Trot", strikes: [0, 0.5, 0.5, 0], duty: 0.43, rock: 0 },
  tolt: { label: "Tölt (running walk)", strikes: [0.25, 0.75, 0, 0.5], duty: 0.43, rock: 0 },
  pace: { label: "Pace", strikes: [0.06, 0.56, 0, 0.5], duty: 0.44, rock: 0 },
  canter: { label: "Canter", strikes: [0.66, 0.36, 0.33, 0], duty: 0.36, rock: 0.75 },
  gallop: { label: "Gallop", strikes: [0.62, 0.5, 0.12, 0], duty: 0.27, rock: 1 },
  bound: { label: "Bound", strikes: [0.5, 0.45, 0.04, 0], duty: 0.25, rock: 1 },
} satisfies Record<string, QuadrupedGait>;
export type QuadrupedGaitKey = keyof typeof QUADRUPED_GAITS;
export const WALK_GAITS: QuadrupedGaitKey[] = ["walk", "pace"];
/** `auto`: trot, then gallop once that is quicker. */
export const RUN_GAITS = ["auto", "trot", "tolt", "pace", "canter", "gallop", "bound"] as const;

/** Every × is relative to what an animal of these proportions does by itself. */
export interface QuadrupedStyle {
  stride: number;
  clearance: number;
  stepWidth: number;
  bob: number;
  sway: number;
  /** The back bending with the stride. */
  spine: number;
  nod: number;
  /** Lowered by this share of its leg height. */
  crouch: number;
  /** Degrees the neck is carried above (−, below) its rest. */
  head: number;
  tail: number;
  wag: number;
}
export const QUADRUPED_NATURAL: QuadrupedStyle = { stride: 1, clearance: 1, stepWidth: 0.75, bob: 1, sway: 1, spine: 1, nod: 1, crouch: 0, head: 0, tail: 0, wag: 1 };

export const QUADRUPED_STYLES: Record<string, { label: string; style: Partial<QuadrupedStyle> }> = {
  natural: { label: "Natural", style: {} },
  prowl: { label: "Prowling", style: { stride: 0.8, clearance: 0.8, crouch: 0.2, head: -38, bob: 0.3, nod: 0.2, tail: -10, stepWidth: 0.4, wag: 0.5 } },
  proud: { label: "Proud", style: { stride: 0.82, clearance: 2.1, head: 16, bob: 1.6, nod: 0.6, tail: 22 } },
  weary: { label: "Weary", style: { stride: 0.72, clearance: 0.5, crouch: 0.05, head: -32, nod: 2, sway: 1.6, tail: -20, wag: 0.3, bob: 0.7 } },
  playful: { label: "Playful", style: { stride: 0.85, clearance: 1.7, bob: 2.3, spine: 1.5, head: 10, tail: 30, wag: 2.2 } },
  flat: { label: "Flat Out", style: { stride: 1.15, clearance: 1.1, crouch: 0.07, head: -24, spine: 1.7, tail: 8, wag: 0.4 } },
};

export interface QuadrupedIdle {
  breath: number;
  shift: number;
  /** Degrees each way. */
  look: number;
  /** 0 never … 1 always with its nose in the grass. */
  graze: number;
  sit: number;
  lie: number;
  wag: number;
  pace: number;
}
export const QUADRUPED_IDLE: QuadrupedIdle = { breath: 1, shift: 1, look: 22, graze: 0, sit: 0, lie: 0, wag: 1, pace: 1 };

export interface QuadrupedAirPose {
  /** Legs folded under ×. */
  tuck: number;
  /** Fore legs ahead, hind legs behind ×. */
  stretch: number;
  /** Degrees, + nose up. */
  pitch: number;
  flail: number;
  tail: number;
}
export const QUADRUPED_JUMP: QuadrupedAirPose = { tuck: 1, stretch: 1, pitch: 16, flail: 0, tail: 15 };
export const QUADRUPED_FALL: QuadrupedAirPose = { tuck: 0.6, stretch: 1, pitch: -12, flail: 0.25, tail: 35 };

export interface QuadrupedStates {
  idle: QuadrupedIdle;
  leap: LeapStyle;
  jump: QuadrupedAirPose;
  fall: QuadrupedAirPose;
}
export const QUADRUPED_STATES: QuadrupedStates = { idle: QUADRUPED_IDLE, leap: { height: 0.5, windup: 0.12, landing: 1 }, jump: QUADRUPED_JUMP, fall: QUADRUPED_FALL };

/** A way of moving, whole: what Quadruped Motion publishes, and an animal of the game is given. */
export interface QuadrupedWay {
  style: QuadrupedStyle;
  /** Its own way of running, where it has one. */
  run?: QuadrupedStyle;
  walkGait: QuadrupedGaitKey;
  runGait: (typeof RUN_GAITS)[number];
  mode: "auto" | "walk" | "run";
  states: QuadrupedStates;
}
export const QUADRUPED_WAY: QuadrupedWay = { style: QUADRUPED_NATURAL, walkGait: "walk", runGait: "auto", mode: "auto", states: QUADRUPED_STATES };

interface Paw {
  planted: THREE.Vector3;
  liftOff: THREE.Vector3;
  target: THREE.Vector3;
  inSwing: boolean;
  skip: boolean;
  /** When it strikes, sliding toward the gait's own moment. */
  strike: number;
}

export interface QuadrupedState {
  phase: number;
  paws: Paw[];
  running: boolean;
  runBlend: number;
  galloping: boolean;
  duty: number;
  rock: number;
  /** 1 in stride … 0 standing. */
  motion: number;
  drop: [number, number];
  graze: number;
  sit: number;
  lie: number;
  steps: number;
  standing: boolean;
  gait: QuadrupedGaitKey;
}

export interface QuadrupedGround {
  height(x: number, z: number): number;
}

export interface QuadrupedFrame {
  skeleton: QuadrupedSkeleton;
  way: QuadrupedWay;
  /** The body: on the ground between its four feet, facing +Z. */
  body: THREE.Matrix4;
  /** World units per second. */
  velocity: THREE.Vector3;
  yawRate: number;
  air: AirState;
  ground?: QuadrupedGround;
  /** Overrides the idle's own, 0..1. */
  doing?: { graze?: number; sit?: number; lie?: number };
  /** Radians the head is turned to one side, over the idle's own glances. */
  gaze?: number;
  now: number;
  dt: number;
}

export interface QuadrupedResult {
  /** Every joint, in the body's space. */
  positions: THREE.Vector3[];
  /** Paws in the world. */
  paws: THREE.Vector3[];
  swing: boolean[];
  speed: number;
  froude: number;
  stride: number;
  cadence: number;
  duty: number;
}

const frac = (x: number) => x - Math.floor(x);
const lerp = THREE.MathUtils.lerp;
const clamp = THREE.MathUtils.clamp;
const TAU = Math.PI * 2;
const UP = new THREE.Vector3(0, 1, 0);

const homesOf = (skeleton: QuadrupedSkeleton, width: number) => skeleton.legs.map((leg) => new THREE.Vector3(leg.restPaw.x * width, leg.restPaw.y, leg.restPaw.z));

export function createQuadruped(skeleton: QuadrupedSkeleton, body: THREE.Matrix4): QuadrupedState {
  const strikes = QUADRUPED_GAITS.walk.strikes;
  return {
    phase: 0.1,
    paws: homesOf(skeleton, 1).map((h, i) => {
      const at = h.applyMatrix4(body);
      return { planted: at, liftOff: at.clone(), target: at.clone(), inSwing: false, skip: false, strike: strikes[i] };
    }),
    running: false,
    runBlend: 0,
    galloping: false,
    duty: 0.64,
    rock: 0,
    motion: 0,
    drop: [0, 0],
    graze: 0,
    sit: 0,
    lie: 0,
    steps: 0,
    standing: true,
    gait: "walk",
  };
}

export const cloneQuadruped = (s: QuadrupedState): QuadrupedState => ({
  ...s,
  drop: [...s.drop],
  paws: s.paws.map((p) => ({ ...p, planted: p.planted.clone(), liftOff: p.liftOff.clone(), target: p.target.clone() })),
});

/** Puts the paws back under the body: after a jump, or being set down somewhere else. */
export function replantQuadruped(s: QuadrupedState, skeleton: QuadrupedSkeleton, body: THREE.Matrix4): void {
  const fresh = createQuadruped(skeleton, body).paws;
  s.paws.forEach((p, i) => Object.assign(p, { ...fresh[i], strike: p.strike }));
}

export const quadrupedFroude = (speed: number, hip: number) => (speed * speed) / (GRAVITY * Math.max(0.01, hip));
/** What it goes at when nothing hurries it, and flat out, for its size. World units per second. */
export const quadrupedPace = (hip: number) => ({ walk: Math.sqrt(0.2 * GRAVITY * hip), run: Math.sqrt(3.2 * GRAVITY * hip) });

const mix = (a: QuadrupedStyle, b: QuadrupedStyle, t: number): QuadrupedStyle => {
  const out = { ...a };
  for (const k of Object.keys(out) as (keyof QuadrupedStyle)[]) out[k] += (b[k] - a[k]) * t;
  return out;
};

export function stepQuadruped(s: QuadrupedState, f: QuadrupedFrame): QuadrupedResult {
  const { skeleton, way, body, dt, now, air } = f;
  const unit = Math.max(1e-6, new THREE.Vector3().setFromMatrixScale(body).y);
  const hip = skeleton.hipHeight * unit;
  const up = UP.clone().transformDirection(body);
  const flat = f.velocity.clone().addScaledVector(up, -f.velocity.dot(up));
  const speed = flat.length();
  const froude = quadrupedFroude(speed, hip);

  // Which gait, and how far into it.
  s.running = way.mode === "auto" ? froude > (s.running ? 0.42 : 0.58) : way.mode === "run";
  s.runBlend += ((s.running ? 1 : 0) - s.runBlend) * Math.min(1, dt * 5);
  s.galloping = froude > (s.galloping ? 2.2 : 2.9);
  s.gait = !s.running ? way.walkGait : way.runGait === "auto" ? (s.galloping ? "gallop" : "trot") : way.runGait;
  const gait: QuadrupedGait = QUADRUPED_GAITS[s.gait];
  const style = way.run ? mix(way.style, way.run, s.runBlend) : way.style;

  const h = hip;
  const stride = clamp(2.4 * h * Math.pow(Math.max(froude, 0.006), 0.32) * clamp(style.stride, 0.2, 3), 0.25 * h, lerp(2.4, 6.5, s.runBlend) * h);
  // No leg sweeps further than it reaches: past that the paw simply stays down for less.
  const duty = Math.min(gait.duty, (0.92 * h) / stride);
  s.duty = damp(s.duty, duty, 7, dt);
  s.rock = damp(s.rock, gait.rock, 5, dt);
  const cadence = speed / stride;

  const homes = homesOf(skeleton, lerp(1, clamp(style.stepWidth, -0.5, 3), Math.min(1, froude * 6)));
  const world = homes.map((p) => p.clone().applyMatrix4(body));
  const pawY = (i: number) => skeleton.legs[i].restPaw.y * unit;
  const lay = (p: THREE.Vector3, i: number) => {
    if (f.ground) p.y = f.ground.height(p.x, p.z) + pawY(i);
    return p;
  };
  world.forEach(lay);
  const flatDistance = (a: THREE.Vector3, b: THREE.Vector3) => {
    const d = a.clone().sub(b);
    return d.addScaledVector(up, -d.dot(up)).length();
  };
  s.paws.forEach((p, i) => {
    if (flatDistance(p.inSwing ? p.liftOff : p.planted, world[i]) > 3 * h) Object.assign(p, { planted: world[i].clone(), liftOff: world[i].clone(), target: world[i].clone(), inSwing: false });
  });

  const turning = Math.abs(f.yawRate) * skeleton.trunk * unit * 0.5;
  const moving = speed + turning > 0.06 * Math.sqrt(GRAVITY * h);
  const tolerance = 0.07 * h;
  const settleRate = 0.9 / Math.sqrt(h);
  const unsettled = s.paws.some((p, i) => (p.inSwing && !p.skip) || flatDistance(p.planted, world[i]) > tolerance);
  const rate = moving ? Math.max(cadence, turning > speed ? settleRate : 0) : unsettled ? settleRate : 0;
  s.standing = rate === 0;
  s.phase = frac(s.phase + rate * dt);
  s.motion = damp(s.motion, s.standing ? 0 : 1, s.standing ? 4 : 7, dt);
  const period = rate > 1e-6 ? 1 / rate : 1;
  const pivot = new THREE.Vector3().setFromMatrixPosition(body);
  const placed = (i: number, ahead: number) => {
    const at = pivot.clone().add(world[i].clone().sub(pivot).applyAxisAngle(up, f.yawRate * ahead)).addScaledVector(flat, ahead);
    const away = at.clone().sub(world[i]);
    away.addScaledVector(up, -away.dot(up));
    if (away.length() > 0.85 * h) at.copy(world[i]).add(away.setLength(0.85 * h));
    return lay(at, i);
  };

  const clearance = h * lerp(0.1, 0.24, s.runBlend) * clamp(style.clearance, 0, 5);
  const folds = [0, 0, 0, 0];
  /** How much each paw asks of the body: all while it is down, and more and more as it comes to land. */
  const bearing = [1, 1, 1, 1];
  const paws = s.paws.map((p, i) => {
    // The strike slides to its new moment by the shorter way round.
    const off = frac(gait.strikes[i] - p.strike + 0.5) - 0.5;
    p.strike = frac(p.strike + off * Math.min(1, dt * 4));
    const local = frac(s.phase - p.strike);
    const swinging = local >= s.duty;
    if (swinging && !p.inSwing) {
      p.inSwing = true;
      p.liftOff.copy(p.planted);
      p.skip = !moving && flatDistance(p.planted, world[i]) < tolerance;
    } else if (!swinging && p.inSwing) {
      p.inSwing = false;
      if (!p.skip) {
        p.planted.copy(p.target);
        if (air.air < 0.5) s.steps++;
      }
    }
    if (!p.inSwing || p.skip) {
      lay(p.planted, i);
      p.target.copy(p.planted);
      return p.planted.clone();
    }
    const u = (local - s.duty) / (1 - s.duty);
    p.target.copy(placed(i, (1 - u) * (1 - s.duty) * period + s.duty * period * 0.5));
    const at = p.liftOff.clone().lerp(p.target, swingAlong(u, s.runBlend, s.duty));
    if (f.ground) at.y = Math.max(at.y, f.ground.height(at.x, at.z) + pawY(i));
    bearing[i] = THREE.MathUtils.smoothstep(u, 0.55, 0.95);
    folds[i] = Math.sin(Math.PI * Math.min(1, u / 0.8)) * lerp(0.6, 1, s.runBlend);
    return at.addScaledVector(up, clearance * swingHeight(u, 0.42));
  });

  // -------------------------------------------------------------------- the body, in its own space
  const inverse = body.clone().invert();
  const local = paws.map((p) => p.clone().applyMatrix4(inverse));
  const H = skeleton.params.height;
  const hs = skeleton.hipHeight;
  const { joint, rig } = skeleton;
  const rest = rig.rest;
  const idle = way.states.idle;
  const still = (1 - s.motion) * (1 - air.air);
  const t = now * idle.pace;

  const doing = f.doing ?? {};
  // Grazing by itself, it looks up now and then.
  const wants = doing.graze ?? (idle.graze >= 1 ? 1 : idle.graze <= 0 ? 0 : 0.5 + 0.5 * Math.sin(t * 0.33) < idle.graze ? 1 : 0);
  s.graze = damp(s.graze, still > 0.5 ? wants : 0, still > 0.5 ? 1.8 : 6, dt);
  s.sit = damp(s.sit, still > 0.5 ? (doing.sit ?? idle.sit) : 0, still > 0.5 ? 3 : 7, dt);
  s.lie = damp(s.lie, still > 0.5 ? (doing.lie ?? idle.lie) : 0, still > 0.5 ? 2 : 6, dt);
  const sit = clamp(s.sit, 0, 1) * (1 - air.air);
  const lie = clamp(s.lie, 0, 1) * (1 - air.air);

  const wave = TAU * s.phase;
  const bobSize = hs * lerp(0.022, 0.05, s.runBlend) * clamp(style.bob, 0, 6) * s.motion;
  const bob = bobSize * (1 - s.rock) * Math.cos(2 * wave - (s.running ? Math.PI * 0.9 : 0.6)) + bobSize * s.rock * Math.sin(wave - 0.6);
  const rock = s.rock * s.motion * Math.sin(wave + 0.9);
  const flex = s.rock * s.motion * clamp(style.spine, 0, 3) * Math.sin(wave - 2.4);
  const breath = Math.sin(t * 1.9) * idle.breath * still;
  const shift = Math.tanh(2 * Math.sin(t * 0.41)) * idle.shift * still * (1 - sit) * (1 - lie);
  const sway = skeleton.params.width * H * 0.09 * (clamp(style.sway, 0, 6) * s.motion * (1 - s.runBlend) * Math.sin(wave + 0.8) + shift * 0.6);

  const air01 = air.air;
  const airPose = (k: keyof QuadrupedAirPose) => lerp(way.states.jump[k], way.states.fall[k], air.fall);
  const pitch = THREE.MathUtils.degToRad(airPose("pitch")) * air01 + rock * 0.09;
  const fold = Math.max(air.land, air.gather);
  const lowered = hs * (clamp(style.crouch, -0.1, 0.6) * (0.4 + 0.6 * s.motion) + 0.24 * fold);

  const under = (z: number) => {
    if (!f.ground) return 0;
    const at = new THREE.Vector3(0, 0, z).applyMatrix4(body);
    at.y = f.ground.height(at.x, at.z);
    return clamp(at.applyMatrix4(inverse).y, -0.45 * hs, 0.45 * hs) * (1 - air01);
  };
  const half = skeleton.trunk / 2;
  const slope = [under(half), under(-half)];

  // Sitting and lying are where the feet go, too.
  const S = skeleton.params.legs * H;
  local.forEach((p, i) => {
    const leg = skeleton.legs[i];
    const ground = slope[leg.front ? 0 : 1];
    if (sit > 0.001 && !leg.front) p.lerp(new THREE.Vector3(leg.restPaw.x * 1.35, leg.restPaw.y + ground, -half + 0.42 * S), sit);
    if (lie > 0.001) p.lerp(new THREE.Vector3(leg.restPaw.x * (leg.front ? 1 : 1.5), leg.restPaw.y + ground, leg.front ? half + 0.42 * S : -half + 0.45 * S), lie);
    if (air01 > 0.001) {
      const top = rest[leg.joints[0]];
      const tuck = airPose("tuck");
      const stretch = airPose("stretch");
      const wheel = airPose("flail") * 0.16 * S * Math.sin(now * 13 + i * 2.1);
      const [y, z, curl] = leg.front
        ? [lerp(0.36 * tuck, 0.14 * tuck, air.fall), lerp(0.16, 0.36, air.fall) * stretch, lerp(0.95 * tuck, 0.15, air.fall)]
        : [lerp(0.16 * tuck, 0.34 * tuck, air.fall), lerp(-0.55 * stretch, 0.12, air.fall), lerp(0.3, 0.7 * tuck, air.fall)];
      p.lerp(new THREE.Vector3(leg.restPaw.x, leg.restPaw.y + y * S, top.z + z * S + wheel), air01);
      folds[i] = lerp(folds[i], clamp(curl, 0, 1), air01);
    }
  });

  // Low enough for the legs that are down to reach, no lower.
  const short = [0, 0];
  skeleton.legs.forEach((leg, i) => {
    const top = rest[leg.joints[0]];
    const reach = legReach(leg);
    const flatD = Math.hypot(top.x - local[i].x, top.z - local[i].z);
    const e = leg.front ? 0 : 1;
    const can = local[i].y + Math.sqrt(Math.max(0, reach * reach - Math.min(flatD, reach) ** 2));
    short[e] = Math.max(short[e], Math.min(0.4 * hs, top.y + slope[e] - lowered - can) * bearing[i]);
  });
  for (const e of [0, 1]) s.drop[e] = dt === 0 ? short[e] : damp(s.drop[e], short[e] * (1 - air01), 22, dt);

  const chestY = -lowered - s.drop[0] + slope[0] + bob;
  const pelvisY = -lowered - s.drop[1] + slope[1] + bob;
  const chest = rest[joint.chest].clone().add(new THREE.Vector3(sway * 0.5, chestY + Math.sin(pitch) * half - breath * 0.002 * H, 0));
  const pelvis = rest[joint.pelvis].clone().add(new THREE.Vector3(sway, pelvisY - Math.sin(pitch) * half, 0));
  // A short neck brings the shoulders down with it to reach the grass.
  const canReach = (skeleton.params.neck + skeleton.params.head * 0.75) * H;
  chest.y -= s.graze * clamp(rest[joint.neck].y - canReach, 0, 0.3 * hs);
  pelvis.y -= sit * (rest[joint.pelvis].y - 0.36 * S);
  pelvis.z += sit * 0.1 * S;
  chest.y -= lie * (rest[joint.chest].y - 0.42 * S);
  pelvis.y -= lie * (rest[joint.pelvis].y - 0.38 * S);
  // The back keeps its length: sitting, it is the haunches that come forward.
  const back = rest[joint.chest].distanceTo(rest[joint.pelvis]);
  const spineDir = chest.clone().sub(pelvis).normalize();
  if (sit > 0.001) pelvis.copy(chest).addScaledVector(spineDir, -back);
  else {
    const mid = chest.clone().add(pelvis).multiplyScalar(0.5);
    chest.copy(mid).addScaledVector(spineDir, back / 2);
    pelvis.copy(mid).addScaledVector(spineDir, -back / 2);
  }
  const restDir = rest[joint.chest].clone().sub(rest[joint.pelvis]).normalize();
  const trunkTurn = new THREE.Quaternion().setFromUnitVectors(restDir, spineDir);
  const bendBy = (angle: number) => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), angle);
  const roll = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), shift * 0.05 - clamp(f.yawRate * speed * 0.03, -0.25, 0.25));
  const chestTurn = trunkTurn.clone().multiply(roll).multiply(bendBy(-flex * 0.16));
  const pelvisTurn = trunkTurn.clone().multiply(roll).multiply(bendBy(flex * 0.24));
  const arch = (0.05 * flex + 0.035 * sit) * skeleton.trunk;

  const out = rest.map((r) => r.clone());
  out[joint.chest] = chest;
  out[joint.pelvis] = pelvis;
  joint.spine.forEach((j, k) => {
    out[j] = pelvis
      .clone()
      .lerp(chest, (k + 1) / 3)
      .add(rest[j].clone().sub(rest[joint.pelvis].clone().lerp(rest[joint.chest], (k + 1) / 3)).applyQuaternion(trunkTurn))
      .add(new THREE.Vector3(0, arch, 0));
  });
  const off = (child: number, parent: number, q: THREE.Quaternion) => out[parent].clone().add(rest[child].clone().sub(rest[parent]).applyQuaternion(q));

  // The neck carries the head level: it nods with the walk, stretches in a gallop, comes down to graze.
  out[joint.neck] = off(joint.neck, joint.chest, chestTurn);
  const nod = clamp(style.nod, 0, 5) * s.motion * (0.07 * (1 - s.runBlend) * Math.sin(2 * wave + 0.5) + 0.09 * s.rock * Math.sin(wave + 0.4));
  const neckRest = skeleton.params.neckAngle * (Math.PI / 180);
  const neckLength = skeleton.params.neck * H;
  const headLength = skeleton.params.head * H;
  let raise = neckRest + THREE.MathUtils.degToRad(clamp(style.head, -90, 60)) * (0.35 + 0.65 * s.motion) + nod + breath * 0.012 - 0.22 * s.rock * s.motion + 0.1 * air01 * (1 - 2 * air.fall) + 0.25 * sit;
  const ground = slope[0];
  const toGrass = Math.asin(clamp((ground + headLength * 0.86 + 0.02 * H - out[joint.neck].y) / neckLength, -0.985, 0.95));
  raise = lerp(clamp(raise, toGrass, 1.5), toGrass, s.graze);
  const glance = THREE.MathUtils.degToRad(idle.look) * still * (1 - s.graze) * Math.tanh(1.8 * Math.sin(t * 0.37 + 1)) * (0.75 + 0.25 * Math.sin(t * 0.9));
  const gaze = clamp((f.gaze ?? 0) * (1 - s.graze) + glance + clamp(f.yawRate * 0.12, -0.35, 0.35), -1.2, 1.2);
  const aim = (elevation: number, yaw: number) => new THREE.Vector3(Math.sin(yaw) * Math.cos(elevation), Math.sin(elevation), Math.cos(yaw) * Math.cos(elevation));
  out[joint.head] = out[joint.neck].clone().addScaledVector(aim(raise, gaze * 0.55), neckLength);
  const headRest = Math.atan2(rest[joint.muzzle].y - rest[joint.head].y, rest[joint.muzzle].z - rest[joint.head].z);
  const chew = s.graze * Math.sin(now * 6.5) * 0.05;
  const headPitch = lerp(headRest + (raise - neckRest) * 0.3 - nod * 0.5, -1.15, s.graze) + chew;
  out[joint.muzzle] = out[joint.head].clone().addScaledVector(aim(headPitch, gaze), headLength);

  const wag = lerp(idle.wag, style.wag, s.motion);
  const tailUp = THREE.MathUtils.degToRad(clamp(style.tail, -80, 90) * s.motion + airPose("tail") * air01) + 0.5 * s.runBlend * s.motion * (skeleton.params.tailAngle < -20 ? 1 : 0.4);
  out[joint.tail[0]] = off(joint.tail[0], joint.pelvis, pelvisTurn);
  const step = (skeleton.params.tail * H) / 4;
  const tailRest = skeleton.params.tailAngle * (Math.PI / 180);
  // Lying or sitting, it is laid out behind on the ground rather than through it.
  const rested = Math.max(sit, lie);
  for (let k = 1; k <= 4; k++) {
    const side = wag * 0.16 * k * Math.sin(now * 2.3 - k * 0.7) + (rested * k * 0.12);
    const lift = clamp(tailRest + tailUp * (1 - 0.12 * k) + 0.05 * k * Math.sin(now * 1.3 - k * 0.6) - bob * 2, -1.5, 1.3);
    const dir = new THREE.Vector3(Math.sin(side), Math.sin(lift), -Math.cos(lift)).normalize();
    const at = out[joint.tail[k - 1]].clone().addScaledVector(dir, step);
    const floor = slope[1] + 0.03 * H;
    if (air01 < 0.5 && at.y < floor) at.y = floor;
    out[joint.tail[k]] = out[joint.tail[k - 1]].clone().add(at.sub(out[joint.tail[k - 1]]).setLength(step));
  }

  skeleton.legs.forEach((leg, i) => {
    const parent = leg.front ? joint.chest : joint.pelvis;
    const turn = leg.front ? chestTurn : pelvisTurn;
    const [j0, j1, j2, j3, j4] = leg.joints;
    out[j0] = off(j0, parent, turn);
    const upAt = UP.clone();
    const forward = new THREE.Vector3(0, 0, 1);
    const [mid, low, paw] = solveQuadrupedLeg(leg, out[j0], local[i], folds[i] * (1 - 0.6 * Math.max(sit, lie)), forward, upAt);
    out[j1] = mid;
    out[j2] = low;
    out[j3] = paw;
    // Toes flat on the ground; hanging from a lifted paw.
    const droop = clamp(folds[i], 0, 1) * 1.1;
    const toe = rest[j4].clone().sub(rest[j3]).applyQuaternion(bendBy(droop));
    out[j4] = paw.clone().add(toe);
  });
  return { positions: out, paws: out.length ? skeleton.legs.map((leg) => out[leg.joints[3]].clone().applyMatrix4(body)) : paws, swing: s.paws.map((p) => p.inSwing && !p.skip), speed, froude, stride, cadence, duty: s.duty };
}
