import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { LandscapeField, sampleHeight } from "./landscapeField";
import { buildQuadrupedSkeleton, type QuadrupedParams, type QuadrupedSkeleton } from "../graph/ik/quadruped";
import { QUADRUPED_IDLE, QUADRUPED_NATURAL, QUADRUPED_STATES, QUADRUPED_WAY, type QuadrupedResult, type QuadrupedWay } from "../graph/ik/quadrupedGait";
import { createGameQuadruped, stepGameQuadruped, type Quadruped, type QuadrupedStep } from "./quadrupedFigure";
import { mulberry } from "./noise";

/** Four-legged company: where it goes is decided here, how it goes there is Quadruped Motion's own walk, trot and gallop. */

export type Species = "fox" | "sheep" | "horse";
export const SPECIES: Species[] = ["fox", "sheep", "horse"];
export type CreatureMode = "wander" | "follow" | "lead" | "stay";

interface SpeciesSpec {
  body: QuadrupedParams;
  walk: number;
  run: number;
  way: QuadrupedWay;
  /** Leg radii from shoulder to paw. */
  legs: [number, number, number, number];
  /** Where the parts below were modelled: neck and tail roots. */
  neck: [number, number, number];
  tailAlong: [number, number, number];
}

const way = (style: Partial<QuadrupedWay["style"]>, run: Partial<QuadrupedWay["style"]>, idle: Partial<typeof QUADRUPED_IDLE>): QuadrupedWay => ({
  ...QUADRUPED_WAY,
  style: { ...QUADRUPED_NATURAL, ...style },
  run: { ...QUADRUPED_NATURAL, ...style, ...run },
  states: { ...QUADRUPED_STATES, idle: { ...QUADRUPED_IDLE, ...idle } },
});

const SPECS: Record<Species, SpeciesSpec> = {
  fox: {
    body: { height: 0.42, length: 0.81, legs: 0.62, rump: 1, width: 0.29, neck: 0.2, neckAngle: 45, head: 0.44, tail: 1.15, tailAngle: -14 },
    walk: 1.1, run: 8.5, way: way({ stepWidth: 0.35 }, { spine: 1.3, tail: 18 }, { look: 40, wag: 1.3 }), legs: [0.036, 0.026, 0.02, 0.018], neck: [0, 0.33, 0.22], tailAlong: [0, 0, -1],
  },
  sheep: {
    body: { height: 0.84, length: 0.54, legs: 0.46, rump: 1, width: 0.31, neck: 0.18, neckAngle: 42, head: 0.24, tail: 0.14, tailAngle: -72 },
    walk: 0.7, run: 4, way: way({ bob: 1.2 }, { spine: 0.6 }, { look: 18 }), legs: [0.055, 0.04, 0.03, 0.027], neck: [0, 0.62, 0.36], tailAlong: [0, -1, 0],
  },
  horse: {
    body: { height: 1.32, length: 0.68, legs: 0.58, rump: 1, width: 0.25, neck: 0.5, neckAngle: 56, head: 0.28, tail: 0.46, tailAngle: -76 },
    walk: 1.4, run: 8, way: way({}, { spine: 0.7, tail: 20 }, { look: 20 }), legs: [0.105, 0.066, 0.042, 0.044], neck: [0, 1.12, 0.52], tailAlong: [0, -1, 0],
  },
};
const skeletonOf = new Map<Species, QuadrupedSkeleton>();
function speciesSkeleton(species: Species): QuadrupedSkeleton {
  let known = skeletonOf.get(species);
  if (!known) skeletonOf.set(species, (known = buildQuadrupedSkeleton(SPECS[species].body)));
  return known;
}

/** A piece of the body and the bone it hangs from. */
interface Piece {
  mesh: THREE.Object3D;
  place: (p: THREE.Vector3[], into: THREE.Matrix4) => void;
}

export interface CreatureRig {
  root: THREE.Group;
  pieces: Piece[];
  quad: Quadruped;
  /** An object worn in place of the parts it was made with. */
  worn?: THREE.Group;
  ownParts?: THREE.Object3D[];
  position: THREE.Vector3;
  home: THREE.Vector3;
  goal: THREE.Vector3 | null;
  yaw: number;
  speed: number;
  /** Radians of stride, for a worn object that can only hop. */
  phase: number;
  wait: number;
  graze: number;
  vertical: number;
  flying: boolean;
  jumped: boolean;
  random: () => number;
  /** Where the friend was, and which way it has been going lately. */
  friendWas: THREE.Vector3 | null;
  friendWay: THREE.Vector3;
}

function paint(g: THREE.BufferGeometry, color: THREE.Color, under?: THREE.Color): THREE.BufferGeometry {
  const flat = g.index ? g.toNonIndexed() : g;
  if (flat !== g) g.dispose();
  for (const name of Object.keys(flat.attributes)) if (name !== "position" && name !== "normal") flat.deleteAttribute(name);
  const n = flat.attributes.position.count;
  const c = new Float32Array(n * 3);
  const mix = new THREE.Color();
  for (let i = 0; i < n; i++) {
    mix.copy(color);
    if (under) mix.lerp(under, Math.max(0, Math.min(1, -flat.attributes.normal.getY(i) * 1.6)));
    c.set([mix.r, mix.g, mix.b], i * 3);
  }
  flat.setAttribute("color", new THREE.BufferAttribute(c, 3));
  return flat;
}

const ball = (r: number, x: number, y: number, z: number, sx = 1, sy = 1, sz = 1) => new THREE.SphereGeometry(r, 14, 10).scale(sx, sy, sz).translate(x, y, z) as THREE.BufferGeometry;
const cone = (r: number, h: number, x: number, y: number, z: number, rx = 0, rz = 0) => new THREE.ConeGeometry(r, h, 10).rotateX(rx).rotateZ(rz).translate(x, y, z) as THREE.BufferGeometry;
/** Along +Y from its bone's start, rounded at the joint so that a bent leg has no gap. */
const limb = (r0: number, r1: number, h: number) => mergeGeometries([new THREE.CylinderGeometry(r1, r0, h, 9).translate(0, h / 2, 0), new THREE.SphereGeometry(r0, 9, 6)].map((g) => g.toNonIndexed()))! as THREE.BufferGeometry;

function legParts(species: Species, a: THREE.Color, b: THREE.Color, dark: THREE.Color): Record<string, THREE.BufferGeometry> {
  const [r0, r1, r2, r3] = SPECS[species].legs;
  const parts: Record<string, THREE.BufferGeometry> = {};
  const { legs, rig } = speciesSkeleton(species);
  for (const [name, leg] of [["front", legs[0]], ["hind", legs[2]]] as const) {
    const [l0, l1, l2] = leg.lengths;
    const thick = leg.front ? 1 : 1.3;
    const toe = rig.rest[leg.joints[4]].distanceTo(rig.rest[leg.joints[3]]);
    parts[`${name}0`] = paint(limb(r0 * thick, r1 * (leg.front ? 1.05 : 1.2), l0), species === "sheep" ? dark : a);
    parts[`${name}1`] = paint(limb(r1 * (leg.front ? 1 : 1.15), r2, l1), species === "horse" ? a : dark);
    parts[`${name}2`] = mergeGeometries([
      paint(limb(r2, r3 * 0.9, l2), species === "horse" ? a : dark),
      ...(species === "horse" ? [paint(ball(r3 * 1.65, 0, l2 * 0.92, 0, 1, 1.1, 1), b)] : []),
    ])!;
    parts[`${name}3`] = paint(species === "horse" ? (new THREE.CylinderGeometry(r3 * 1.45, r3 * 1.05, toe * 1.05, 10).rotateX(Math.PI / 2.6).translate(0, toe * 0.45, 0) as THREE.BufferGeometry) : ball(r3 * 1.35, 0, toe * 0.45, 0, 1, 1.5, 0.75), dark);
  }
  return parts;
}

const geometryCache = new Map<string, Record<string, THREE.BufferGeometry>>();

function partsFor(species: Species, colorA: THREE.Color, colorB: THREE.Color): Record<string, THREE.BufferGeometry> {
  const key = `${species}|${colorA.getHexString()}|${colorB.getHexString()}`;
  const known = geometryCache.get(key);
  if (known) return known;
  const dark = new THREE.Color("#1c1816");
  const merge = (list: THREE.BufferGeometry[]) => mergeGeometries(list)!;
  let parts: Record<string, THREE.BufferGeometry>;
  if (species === "fox") {
    parts = {
      body: merge([paint(ball(0.13, 0, 0.32, 0.06, 0.86, 0.95, 1.55), colorA, colorB), paint(ball(0.115, 0, 0.315, -0.13, 0.9, 0.95, 1.25), colorA, colorB), paint(ball(0.1, 0, 0.3, 0.2, 0.85, 1.05, 0.8), colorB)]),
      head: merge([
        paint(ball(0.095, 0, 0.12, 0.08, 1.05, 0.92, 1.02), colorA, colorB),
        paint(cone(0.05, 0.14, 0, 0.1, 0.2, Math.PI / 2), colorB),
        paint(ball(0.0155, 0, 0.105, 0.27), dark),
        paint(ball(0.014, 0.043, 0.143, 0.158), dark),
        paint(ball(0.014, -0.043, 0.143, 0.158), dark),
        paint(cone(0.04, 0.105, 0.056, 0.232, 0.05, 0, -0.16), colorA),
        paint(cone(0.04, 0.105, -0.056, 0.232, 0.05, 0, 0.16), colorA),
      ]),
      neck: paint(ball(0.07, 0, 0.05, 0.02, 0.9, 1.5, 1.1), colorA, colorB),
      tail0: paint(ball(0.058, 0, 0, -0.1, 1, 1, 1.9), colorA),
      tail1: paint(ball(0.075, 0, 0, -0.1, 1, 1, 1.75), colorA),
      tail2: paint(ball(0.06, 0, 0, -0.07, 1, 1, 1.7), colorB),
    };
  } else if (species === "sheep") {
    const wool: THREE.BufferGeometry[] = [];
    const random = mulberry(11);
    for (let i = 0; i < 26; i++) {
      const a = random() * Math.PI * 2;
      const u = random() * 2 - 1;
      const s = Math.sqrt(1 - u * u);
      wool.push(paint(ball(0.15 + random() * 0.05, Math.cos(a) * s * 0.17, 0.62 + Math.sin(a) * s * 0.15, u * 0.33), colorA, colorB));
    }
    parts = {
      body: merge([paint(ball(0.27, 0, 0.62, 0, 0.95, 0.9, 1.5), colorA, colorB), ...wool]),
      head: merge([
        paint(ball(0.1, 0, 0.1, 0.14, 0.82, 0.92, 1.45), dark),
        paint(ball(0.1, 0, 0.17, 0.05), colorA),
        paint(ball(0.05, 0.12, 0.13, 0.08, 1.6, 0.5, 0.8), dark),
        paint(ball(0.05, -0.12, 0.13, 0.08, 1.6, 0.5, 0.8), dark),
        paint(new THREE.TorusGeometry(0.065, 0.02, 6, 14, 4.2).rotateY(Math.PI / 2).translate(0.1, 0.2, 0.04) as THREE.BufferGeometry, new THREE.Color("#a08c6a")),
        paint(new THREE.TorusGeometry(0.065, 0.02, 6, 14, 4.2).rotateY(Math.PI / 2).translate(-0.1, 0.2, 0.04) as THREE.BufferGeometry, new THREE.Color("#a08c6a")),
      ]),
      neck: paint(ball(0.13, 0, 0.06, 0, 0.9, 1.15, 1.1), colorA, colorB),
      tail0: paint(ball(0.06, 0, -0.05, -0.03, 1, 1.4, 1), colorA),
    };
  } else {
    parts = {
      body: merge([paint(ball(0.29, 0, 1.0, 0.02, 0.86, 0.95, 1.95), colorA), paint(ball(0.28, 0, 1.03, -0.42, 0.95, 1, 0.95), colorA), paint(ball(0.25, 0, 1.0, 0.42, 0.9, 1.05, 0.9), colorA)]),
      head: merge([
        paint(ball(0.125, 0, 0.55, 0.42, 0.82, 0.98, 1.15), colorA),
        paint(ball(0.09, 0, 0.44, 0.6, 0.86, 0.95, 1.4), colorA, dark),
        paint(ball(0.018, 0.09, 0.57, 0.47), dark),
        paint(ball(0.018, -0.09, 0.57, 0.47), dark),
        paint(cone(0.034, 0.12, 0.06, 0.7, 0.36), colorA),
        paint(cone(0.034, 0.12, -0.06, 0.7, 0.36), colorA),
        paint(ball(0.075, 0, 0.63, 0.47, 0.8, 1.25, 0.65), colorB),
      ]),
      neck: merge([
        paint(new THREE.CylinderGeometry(0.115, 0.19, 0.66, 12).rotateX(0.62).translate(0, 0.27, 0.18) as THREE.BufferGeometry, colorA),
        // The Icelandic mane: twice as much of it as seems reasonable.
        ...[0, 1, 2, 3, 4, 5].map((i) => paint(ball(0.1, i % 2 ? 0.035 : -0.035, 0.16 + i * 0.1, 0.0 + i * 0.062, 0.7, 1.5, 0.95), colorB)),
      ]),
      tail0: paint(ball(0.095, 0, -0.16, -0.05, 0.85, 2.4, 0.9), colorB),
      tail1: paint(ball(0.085, 0, -0.22, -0.02, 0.8, 2.5, 0.8), colorB),
    };
  }
  Object.assign(parts, legParts(species, colorA, colorB, dark));
  geometryCache.set(key, parts);
  return parts;
}

export const creatureMaterial = new THREE.MeshLambertMaterial({ vertexColors: true });

const Y = new THREE.Vector3(0, 1, 0);
const ONE = new THREE.Vector3(1, 1, 1);
const FRONT = new THREE.Vector3(0, 0, 1);

/** At `from`, its `axis` toward `to`. Along Y (the legs) it keeps facing forward, so that no twist creeps in. */
function along(into: THREE.Matrix4, from: THREE.Vector3, to: THREE.Vector3, axis: THREE.Vector3): void {
  const y = to.clone().sub(from).normalize();
  if (axis === Y) {
    const x = y.clone().cross(FRONT);
    if (x.lengthSq() < 1e-6) x.set(1, 0, 0);
    x.normalize();
    into.makeBasis(x.negate(), y, x.clone().cross(y)).setPosition(from);
  } else into.compose(from, new THREE.Quaternion().setFromUnitVectors(axis, y), ONE);
}

export function createCreature(species: Species, colorA: THREE.Color, colorB: THREE.Color, seed: number, nodeId: string): CreatureRig {
  const spec = SPECS[species];
  const parts = partsFor(species, colorA, colorB);
  const skeleton = speciesSkeleton(species);
  const { joint, rig: { rest } } = skeleton;
  const root = new THREE.Group();
  const pieces: Piece[] = [];
  const piece = (g: THREE.BufferGeometry | undefined, place: Piece["place"]) => {
    if (!g) return;
    const m = new THREE.Mesh(g, creatureMaterial);
    m.castShadow = true;
    m.receiveShadow = true;
    m.userData.nodeId = nodeId;
    m.matrixAutoUpdate = false;
    root.add(m);
    pieces.push({ mesh: m, place });
  };
  /** Modelled where it stands at rest, carried by the bone a→b from there. */
  const carried = (a: number, b: number, at: [number, number, number]): Piece["place"] => {
    const was = rest[b].clone().sub(rest[a]).normalize();
    const from = new THREE.Matrix4().makeTranslation(at[0] - rest[a].x, at[1] - rest[a].y, at[2] - rest[a].z);
    return (p, into) => into.compose(p[a], new THREE.Quaternion().setFromUnitVectors(was, p[b].clone().sub(p[a]).normalize()), ONE).multiply(from);
  };
  const midRest = rest[joint.pelvis].clone().add(rest[joint.chest]).multiplyScalar(0.5);
  const backRest = rest[joint.chest].clone().sub(rest[joint.pelvis]).normalize();
  piece(parts.body, (p, into) => {
    const mid = p[joint.pelvis].clone().add(p[joint.chest]).multiplyScalar(0.5);
    into.compose(mid, new THREE.Quaternion().setFromUnitVectors(backRest, p[joint.chest].clone().sub(p[joint.pelvis]).normalize()), ONE).multiply(new THREE.Matrix4().makeTranslation(midRest.clone().negate()));
  });
  piece(parts.neck, carried(joint.neck, joint.head, spec.neck));
  piece(parts.head, carried(joint.head, joint.muzzle, spec.neck));
  const axis = new THREE.Vector3(...spec.tailAlong);
  [[0, 1], [1, 2], [3, 4]].forEach(([a, b], i) => piece(parts[`tail${i}`], (p, into) => along(into, p[joint.tail[a]], p[joint.tail[b]], axis)));
  for (const leg of skeleton.legs) for (let k = 0; k < 4; k++) piece(parts[`${leg.front ? "front" : "hind"}${k}`], (p, into) => along(into, p[leg.joints[k]], p[leg.joints[k + 1]], Y));
  return {
    root, pieces, quad: createGameQuadruped(skeleton, new THREE.Matrix4()), position: new THREE.Vector3(), home: new THREE.Vector3(), goal: null, yaw: 0, speed: 0, phase: seed, wait: 0, graze: 0,
    vertical: 0, flying: false, jumped: false, random: mulberry(seed * 131 + 7), friendWas: null, friendWay: new THREE.Vector3(0, 0, 1),
  };
}

export interface CreatureInput {
  species: Species;
  mode: CreatureMode;
  field: LandscapeField | null;
  /** Who it keeps company with. */
  friend: THREE.Vector3 | null;
  /** Where it leads to. */
  goal: THREE.Vector3 | null;
  range: number;
  distance: number;
  shy: number;
  seaLevel: number;
  size: number;
  /** Asked to jump: it does as this goes up. */
  jump: boolean;
  /** A body of its own wired in: how that one moves, and what moves it. */
  way?: QuadrupedWay;
  hip?: number;
}

/** What is left to do once it has decided: how it stands and goes there. */
export type CreatureMove = Omit<QuadrupedStep, "way">;

const damp = (a: number, b: number, rate: number, dt: number) => a + (b - a) * (1 - Math.exp(-rate * dt));

export function steerCreature(rig: CreatureRig, input: CreatureInput, time: number, dt: number): CreatureMove {
  const spec = SPECS[input.species];
  const ground = (x: number, z: number) => (input.field ? sampleHeight(input.field, x, z) : rig.home.y);
  const pos = rig.position;
  const friendD = input.friend ? Math.hypot(input.friend.x - pos.x, input.friend.z - pos.z) : Infinity;

  let target: THREE.Vector3 | null = null;
  let wanted = 0;
  let face: THREE.Vector3 | null = null;
  if (input.mode === "follow" && input.friend) {
    // A little ahead and to one side, where it can be seen: company, not a shadow.
    if (rig.friendWas && dt > 0) {
      const step = input.friend.clone().sub(rig.friendWas).setY(0);
      if (step.length() > 0.4 * dt) rig.friendWay.lerp(step.normalize(), 1 - Math.exp(-2.5 * dt)).normalize();
    }
    rig.friendWas = input.friend.clone();
    const way = rig.friendWay;
    const spot = input.friend.clone().addScaledVector(way, input.distance * 0.8);
    spot.x += way.z * input.distance * 0.42;
    spot.z -= way.x * input.distance * 0.42;
    const spotD = Math.hypot(spot.x - pos.x, spot.z - pos.z);
    if (spotD > (rig.speed > 0.3 ? 0.8 : 2.6)) {
      target = spot;
      wanted = Math.max(spec.walk, Math.min(spec.run * 1.15, spotD * 1.9));
    } else face = input.friend;
    // Lost on the wrong side of a cliff: it always finds another way round.
    if (friendD > 55) {
      const a = Math.atan2(pos.x - input.friend.x, pos.z - input.friend.z);
      pos.set(input.friend.x + Math.sin(a) * 22, 0, input.friend.z + Math.cos(a) * 22);
    }
  } else if (input.mode === "lead" && input.goal && input.friend) {
    const goalD = Math.hypot(input.goal.x - pos.x, input.goal.z - pos.z);
    const friendToGoal = Math.hypot(input.goal.x - input.friend.x, input.goal.z - input.friend.z);
    if (friendD > 60) {
      const a = Math.atan2(input.goal.x - input.friend.x, input.goal.z - input.friend.z);
      pos.set(input.friend.x + Math.sin(a) * 20, 0, input.friend.z + Math.cos(a) * 20);
    } else if (goalD < 3) face = input.friend;
    else if (friendD < input.distance || goalD > friendToGoal) {
      target = input.goal;
      wanted = friendD < input.distance * 0.6 ? spec.run : spec.run * 0.5;
    } else face = input.friend;
  } else if (input.mode === "wander") {
    if (input.shy > 0 && friendD < input.shy && input.friend) {
      rig.goal = new THREE.Vector3(pos.x + (pos.x - input.friend.x) * 3, 0, pos.z + (pos.z - input.friend.z) * 3);
      rig.wait = 0;
      wanted = spec.run * 0.55;
    }
    if (rig.wait > 0) {
      rig.wait -= dt;
      rig.graze = damp(rig.graze, input.species === "fox" ? 0 : 1, 2, dt);
    } else {
      if (!rig.goal) {
        const a = rig.random() * Math.PI * 2;
        const d = Math.sqrt(rig.random()) * input.range;
        rig.goal = new THREE.Vector3(rig.home.x + Math.cos(a) * d, 0, rig.home.z + Math.sin(a) * d);
      }
      target = rig.goal;
      wanted = Math.max(wanted, spec.walk);
      if (Math.hypot(rig.goal.x - pos.x, rig.goal.z - pos.z) < 0.6) {
        rig.goal = null;
        rig.wait = 3 + rig.random() * 9;
        target = null;
        wanted = 0;
      }
    }
  } else if (input.friend && friendD < 25) face = input.friend;
  if (target || input.mode !== "wander") rig.graze = damp(rig.graze, 0, 4, dt);

  const aim = target ?? face;
  const yawWas = rig.yaw;
  if (aim) {
    let turn = Math.atan2(aim.x - pos.x, aim.z - pos.z) - rig.yaw;
    turn = Math.atan2(Math.sin(turn), Math.cos(turn));
    rig.yaw += turn * (1 - Math.exp(-(target ? 6 : 2.5) * dt));
  }
  rig.speed = damp(rig.speed, target ? wanted : 0, 5, dt);
  if (rig.speed > 0.02 && dt > 0) {
    const nx = pos.x + Math.sin(rig.yaw) * rig.speed * dt;
    const nz = pos.z + Math.cos(rig.yaw) * rig.speed * dt;
    // Animals do not swim here; a wanderer that meets water thinks of somewhere else.
    if (ground(nx, nz) > (input.field?.floor !== undefined ? input.field.floor - 0.3 : input.seaLevel + 0.15) || input.mode !== "wander") {
      pos.x = nx;
      pos.z = nz;
    } else rig.goal = null;
  }
  // On the ground it follows it; where the ground falls away from under it, it falls; what stands in its way it clears.
  const hip = (input.hip ?? rig.quad.skeleton.hipHeight) * input.size;
  const leap = (input.way ?? spec.way).states.leap;
  const y = ground(pos.x, pos.z);
  const asked = input.jump && !rig.jumped;
  rig.jumped = input.jump;
  if (Math.abs(y - pos.y) > 6 || dt === 0) {
    pos.y = y;
    rig.vertical = 0;
    rig.flying = false;
  } else if (rig.flying) {
    rig.vertical -= 9.81 * dt;
    pos.y += rig.vertical * dt;
    if (pos.y <= y) {
      pos.y = y;
      rig.flying = false;
    }
  } else {
    const reach = Math.max(0.6 * hip, rig.speed * 0.28);
    const step = rig.speed > spec.walk * 1.3 ? ground(pos.x + Math.sin(rig.yaw) * reach, pos.z + Math.cos(rig.yaw) * reach) - y : 0;
    if (asked || step > 0.75 * hip) {
      rig.flying = true;
      rig.vertical = Math.sqrt(2 * 9.81 * Math.min(2.5 * hip + leap.height, asked ? leap.height * input.size : step + 0.35 * hip));
      pos.y += rig.vertical * dt;
    } else if (y < pos.y - 0.5 * hip - rig.speed * dt * 1.2) {
      rig.flying = true;
      rig.vertical = 0;
    } else {
      pos.y = damp(pos.y, y, 22, dt);
      rig.vertical = 0;
    }
  }
  rig.phase += (rig.speed * dt * Math.PI * 2) / (3 * hip * (1 + Math.min(1, rig.speed / spec.run)));

  // Someone it knows is near: it looks at them, unless it is busy going somewhere.
  let gaze = 0;
  if (input.friend && friendD < 14 && rig.graze < 0.3) {
    const turn = Math.atan2(input.friend.x - pos.x, input.friend.z - pos.z) - rig.yaw;
    const seen = Math.atan2(Math.sin(turn), Math.cos(turn));
    if (Math.abs(seen) < 2) gaze = Math.max(-1.1, Math.min(1.1, seen)) * (input.mode === "wander" ? 0.6 : 0.9) * Math.max(0, 1 - rig.speed / spec.walk);
  }
  const turned = rig.yaw - yawWas;
  return {
    body: new THREE.Matrix4().compose(pos, new THREE.Quaternion().setFromAxisAngle(Y, rig.yaw), new THREE.Vector3(input.size, input.size, input.size)),
    velocity: new THREE.Vector3(Math.sin(rig.yaw) * rig.speed, rig.flying ? rig.vertical : 0, Math.cos(rig.yaw) * rig.speed),
    yawRate: dt > 0 ? turned / dt : 0,
    grounded: !rig.flying,
    ground: input.field ? { height: ground } : undefined,
    doing: { graze: rig.graze, sit: input.species === "fox" && input.mode !== "wander" && rig.speed < 0.1 ? 1 : 0 },
    gaze,
    now: time + rig.home.x,
    dt,
  };
}

/** Its own body, moved. */
export function poseCreature(rig: CreatureRig, species: Species, move: CreatureMove): QuadrupedResult {
  const result = stepGameQuadruped(rig.quad, { ...move, way: SPECS[species].way });
  rig.root.matrixAutoUpdate = false;
  rig.root.matrix.copy(move.body);
  rig.root.matrixWorldNeedsUpdate = true;
  for (const piece of rig.pieces) {
    piece.place(result.positions, piece.mesh.matrix);
    piece.mesh.matrixWorldNeedsUpdate = true;
  }
  return result;
}

/* Birds --------------------------------------------------------------------- */

const BIRD_VERT = /* glsl */ `
attribute vec4 aSeed; attribute float aWing; varying float vShade; varying float vDepth;
uniform float uTime; uniform float uRadius; uniform float uHeight; uniform float uSpeed; uniform float uScale; uniform float uFlap;
void main(){
  float dirn = aSeed.x > 0.5 ? 1.0 : -1.0;
  float r = uRadius * (0.3 + 0.7 * aSeed.y);
  float a = aSeed.z * 6.2831 + dirn * uTime * uSpeed * (0.7 + 0.6 * aSeed.w) / r;
  vec3 c = vec3(cos(a) * r, uHeight * (0.5 + 0.8 * aSeed.w) + sin(uTime * 0.35 + aSeed.y * 20.0) * uHeight * 0.16, sin(a) * r * (0.7 + 0.3 * aSeed.x));
  vec3 f = normalize(vec3(-sin(a) * dirn, 0.0, cos(a) * dirn)); vec3 s = vec3(f.z, 0.0, -f.x);
  // They flap for a while, then glide.
  float glide = smoothstep(0.1, 0.5, sin(uTime * 0.5 + aSeed.z * 40.0));
  float flap = sin(uTime * uFlap * (0.8 + 0.4 * aSeed.w) + aSeed.y * 30.0) * mix(0.85, 0.12, glide) + 0.15;
  vec3 p = position * uScale;
  vec3 local = s * p.x * cos(flap * aWing) + f * p.z + vec3(0.0, 1.0, 0.0) * (p.y + abs(p.x) * sin(flap * aWing));
  vec4 mv = modelViewMatrix * vec4(c + local, 1.0);
  vShade = 0.75 + 0.25 * step(0.5, aWing); vDepth = -mv.z;
  gl_Position = projectionMatrix * mv;
}`;

export function birdVertexShader(): string {
  return BIRD_VERT;
}

export function createBirdGeometry(count: number, seed: number): THREE.InstancedBufferGeometry {
  // Body and two wings of two panels: seen at thirty metres, that is a bird.
  const P: number[] = [];
  const W: number[] = [];
  const tri = (pts: number[][], wing: number[]) => pts.forEach((p, i) => { P.push(...p); W.push(wing[i]); });
  tri([[0, 0.03, 0.24], [-0.05, 0, -0.05], [0.05, 0, -0.05]], [0, 0, 0]);
  tri([[-0.05, 0, -0.05], [0, 0, -0.27], [0.05, 0, -0.05]], [0, 0, 0]);
  for (const s of [1, -1]) {
    tri([[0.03 * s, 0.01, 0.1], [0.03 * s, 0.01, -0.07], [0.3 * s, 0, 0.05]], [0, 0, 1]);
    tri([[0.03 * s, 0.01, -0.07], [0.3 * s, 0, -0.06], [0.3 * s, 0, 0.05]], [0, 1, 1]);
    tri([[0.3 * s, 0, 0.05], [0.3 * s, 0, -0.06], [0.64 * s, 0, -0.1]], [1, 1, 1.35]);
  }
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute("aWing", new THREE.Float32BufferAttribute(W, 1));
  const random = mulberry(seed * 31 + 5);
  const a = new Float32Array(count * 4);
  for (let i = 0; i < a.length; i++) a[i] = random();
  g.setAttribute("aSeed", new THREE.InstancedBufferAttribute(a, 4));
  g.instanceCount = count;
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);
  return g;
}
