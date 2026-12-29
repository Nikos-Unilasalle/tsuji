import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

/**
 * A walker made of rounded parts on fourteen joints, moved by formulas rather than clips: the stride follows the
 * speed, the shoulders follow the mood. No file to load, and any colour is a parameter.
 */

export interface AvatarColors {
  coat: THREE.Color;
  trim: THREE.Color;
  trousers: THREE.Color;
  boots: THREE.Color;
  hat: THREE.Color;
  skin: THREE.Color;
  hair: THREE.Color;
  pack: THREE.Color;
}

export type AvatarAction = "none" | "reach" | "strike" | "sit" | "phone" | "wave" | "cold";

export interface AvatarPose {
  speed: number;
  grounded: boolean;
  verticalSpeed: number;
  /** 0 upright, 1 bowed under a weight. */
  slump: number;
  action: AvatarAction;
}

type JointName = "hips" | "chest" | "head" | "armL" | "armR" | "foreL" | "foreR" | "thighL" | "thighR" | "shinL" | "shinR" | "footL" | "footR" | "scarf";

export interface AvatarRig {
  root: THREE.Group;
  joints: Record<JointName, THREE.Object3D>;
  material: THREE.MeshLambertMaterial;
  colorKey: string;
  phase: number;
  blend: { walk: number; air: number; land: number; action: Record<AvatarAction, number> };
  /** Counts footfalls, so sound can land with them. */
  steps: number;
  wasGrounded: boolean;
  actionTime: number;
}

function tint(g: THREE.BufferGeometry, color: THREE.Color): THREE.BufferGeometry {
  const flat = g.index ? g.toNonIndexed() : g;
  if (flat !== g) g.dispose();
  for (const name of Object.keys(flat.attributes)) if (name !== "position" && name !== "normal") flat.deleteAttribute(name);
  const n = flat.attributes.position.count;
  const c = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) c.set([color.r, color.g, color.b], i * 3);
  flat.setAttribute("color", new THREE.BufferAttribute(c, 3));
  return flat;
}

const lathe = (profile: [number, number][], sx = 1, sz = 1, segments = 18) =>
  new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), segments).scale(sx, 1, sz) as THREE.BufferGeometry;
const ball = (r: number, x = 0, y = 0, z = 0, sx = 1, sy = 1, sz = 1) => new THREE.SphereGeometry(r, 16, 12).scale(sx, sy, sz).translate(x, y, z) as THREE.BufferGeometry;
const limb = (r0: number, r1: number, length: number) =>
  lathe([[0, r0 * 0.9], [r0 * 0.7, r0 * 0.7], [r0, 0], [(r0 + r1) / 2, -length * 0.5], [r1, -length], [r1 * 0.6, -length - r1 * 0.7], [0, -length - r1 * 0.85]], 1, 1, 12);
const box = (x: number, y: number, z: number, sx: number, sy: number, sz: number) => new THREE.BoxGeometry(sx, sy, sz, 1, 1, 1).translate(x, y, z) as THREE.BufferGeometry;

const THIGH = 0.42;
const SHIN = 0.42;
const HIP_Y = 0.92;

export function createAvatar(): AvatarRig {
  const material = new THREE.MeshLambertMaterial({ vertexColors: true });
  const root = new THREE.Group();
  const joint = (parent: THREE.Object3D, x: number, y: number, z: number) => {
    const o = new THREE.Group();
    o.position.set(x, y, z);
    parent.add(o);
    return o;
  };
  const hips = joint(root, 0, HIP_Y, 0);
  const chest = joint(hips, 0, 0.12, 0);
  const head = joint(chest, 0, 0.5, 0.01);
  const armL = joint(chest, 0.205, 0.39, 0);
  const armR = joint(chest, -0.205, 0.39, 0);
  const foreL = joint(armL, 0, -0.27, 0);
  const foreR = joint(armR, 0, -0.27, 0);
  const thighL = joint(hips, 0.095, 0, 0);
  const thighR = joint(hips, -0.095, 0, 0);
  const shinL = joint(thighL, 0, -THIGH, 0);
  const shinR = joint(thighR, 0, -THIGH, 0);
  const footL = joint(shinL, 0, -SHIN, 0);
  const footR = joint(shinR, 0, -SHIN, 0);
  const scarf = joint(chest, -0.05, 0.47, -0.1);
  return {
    root,
    joints: { hips, chest, head, armL, armR, foreL, foreR, thighL, thighR, shinL, shinR, footL, footR, scarf },
    material,
    colorKey: "",
    phase: 0,
    blend: { walk: 0, air: 0, land: 0, action: { none: 1, reach: 0, strike: 0, sit: 0, phone: 0, wave: 0, cold: 0 } },
    steps: 0,
    wasGrounded: true,
    actionTime: 0,
  };
}

/** (Re)builds the clothes. Only when a colour changes. */
export function dressAvatar(rig: AvatarRig, c: AvatarColors, backpack: boolean, nodeId: string): void {
  const key = [...Object.values(c).map((v) => v.getHexString()), backpack].join("|");
  if (key === rig.colorKey) return;
  rig.colorKey = key;
  const put = (jointName: JointName, parts: THREE.BufferGeometry[]) => {
    const j = rig.joints[jointName];
    for (const child of [...j.children]) {
      if (child instanceof THREE.Mesh) {
        child.geometry.dispose();
        j.remove(child);
      }
    }
    const mesh = new THREE.Mesh(mergeGeometries(parts)!, rig.material);
    parts.forEach((p) => p.dispose());
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData.nodeId = nodeId;
    j.add(mesh);
  };
  const dark = c.trousers.clone().multiplyScalar(0.55);
  const metal = new THREE.Color("#8d949c");
  const wood = new THREE.Color("#8a5a33");
  const white = new THREE.Color("#f4f1ea");

  put("hips", [
    tint(ball(0.165, 0, 0.0, 0, 1.0, 0.78, 0.8), c.trousers),
    // Hammer on the belt.
    tint(box(-0.2, -0.13, 0.02, 0.026, 0.27, 0.026), wood),
    tint(box(-0.2, 0.01, 0.03, 0.036, 0.04, 0.15), metal),
  ]);
  const chest = [
    // The parka: long enough to cover the hips, so no seam ever shows.
    tint(lathe([[0.0, -0.27], [0.235, -0.27], [0.24, -0.2], [0.215, -0.02], [0.215, 0.16], [0.232, 0.3], [0.2, 0.4], [0.11, 0.465], [0.0, 0.48]], 1, 0.78, 22), c.coat),
    tint(lathe([[0.236, -0.285], [0.247, -0.27], [0.245, -0.235], [0.232, -0.235]], 1, 0.79, 22), c.trim),
    tint(box(0, 0.07, 0.172, 0.024, 0.62, 0.036), c.trim),
    tint(box(0.11, -0.1, 0.166, 0.1, 0.012, 0.02), c.trim),
    tint(box(-0.11, -0.1, 0.166, 0.1, 0.012, 0.02), c.trim),
    // Hood, resting on the shoulders.
    tint(ball(0.135, 0, 0.44, -0.1, 1.15, 0.62, 0.9), c.coat),
    // Scarf.
    tint(new THREE.TorusGeometry(0.098, 0.042, 8, 18).rotateX(Math.PI / 2 - 0.12).translate(0, 0.485, 0.0) as THREE.BufferGeometry, c.hat),
  ];
  if (backpack) {
    chest.push(
      tint(ball(0.2, 0, 0.14, -0.245, 0.86, 1.16, 0.62), c.pack),
      tint(ball(0.12, 0, 0.02, -0.355, 0.95, 0.72, 0.5), c.pack.clone().multiplyScalar(0.82)),
      tint(new THREE.CylinderGeometry(0.066, 0.066, 0.38, 14).rotateZ(Math.PI / 2).translate(0, 0.385, -0.25) as THREE.BufferGeometry, c.trim),
      tint(box(0.115, 0.22, 0.146, 0.035, 0.36, 0.03), c.pack.clone().multiplyScalar(0.7)),
      tint(box(-0.115, 0.22, 0.146, 0.035, 0.36, 0.03), c.pack.clone().multiplyScalar(0.7)),
    );
  }
  put("chest", chest);
  put("head", [
    tint(ball(0.118, 0, 0.13, 0.008, 0.94, 1.08, 0.98), c.skin),
    tint(ball(0.02, 0, 0.115, 0.125, 0.9, 1, 1), c.skin.clone().multiplyScalar(0.93)),
    tint(ball(0.0135, 0.041, 0.142, 0.113, 1, 1.25, 0.6), new THREE.Color("#1d1a1a")),
    tint(ball(0.0135, -0.041, 0.142, 0.113, 1, 1.25, 0.6), new THREE.Color("#1d1a1a")),
    tint(box(0.041, 0.168, 0.111, 0.036, 0.007, 0.01), c.hair),
    tint(box(-0.041, 0.168, 0.111, 0.036, 0.007, 0.01), c.hair),
    tint(ball(0.018, 0.066, 0.105, 0.096, 1, 0.7, 0.5), c.skin.clone().lerp(new THREE.Color("#d9655a"), 0.4)),
    tint(ball(0.018, -0.066, 0.105, 0.096, 1, 0.7, 0.5), c.skin.clone().lerp(new THREE.Color("#d9655a"), 0.4)),
    // Hair falling out from under the hat, down to the collar.
    tint(ball(0.128, 0, 0.1, -0.026, 1, 1.12, 0.92), c.hair),
    tint(ball(0.05, 0.095, 0.075, 0.03, 0.55, 1.5, 0.9), c.hair),
    tint(ball(0.05, -0.095, 0.075, 0.03, 0.55, 1.5, 0.9), c.hair),
    // Knitted hat, with its band and its bobble.
    tint(lathe([[0.135, 0.17], [0.139, 0.2], [0.13, 0.25], [0.095, 0.3], [0.04, 0.33], [0, 0.335]], 1, 1.02, 18), c.hat),
    tint(lathe([[0.133, 0.158], [0.146, 0.165], [0.147, 0.205], [0.133, 0.212]], 1, 1.02, 18), white),
    tint(ball(0.046, 0, 0.36, 0), white),
  ]);
  for (const s of ["L", "R"] as const) {
    put(`arm${s}`, [tint(limb(0.072, 0.056, 0.27), c.coat)]);
    put(`fore${s}`, [
      tint(limb(0.058, 0.05, 0.2), c.coat),
      tint(new THREE.CylinderGeometry(0.056, 0.058, 0.035, 12).translate(0, -0.205, 0) as THREE.BufferGeometry, c.trim),
      tint(ball(0.046, 0, -0.262, 0.004, 0.8, 1.2, 1), c.hat),
      tint(ball(0.02, s === "L" ? -0.034 : 0.034, -0.243, 0.022, 0.9, 1.5, 1), c.hat),
    ]);
    put(`thigh${s}`, [tint(limb(0.094, 0.07, THIGH), c.trousers)]);
    put(`shin${s}`, [tint(limb(0.071, 0.056, SHIN * 0.72), c.trousers), tint(lathe([[0.0, -0.44], [0.066, -0.44], [0.073, -0.32], [0.078, -0.25], [0.066, -0.235]], 1, 1, 12), c.boots)]);
    put(`foot${s}`, [tint(ball(0.07, 0, -0.012, 0.048, 0.86, 0.72, 1.75), c.boots), tint(box(0, -0.055, 0.045, 0.116, 0.026, 0.25), dark)]);
  }
  put("scarf", [tint(box(0, -0.13, -0.015, 0.075, 0.3, 0.026), c.hat), tint(box(0, -0.272, -0.015, 0.077, 0.028, 0.028), white)]);
}

const damp = (a: number, b: number, rate: number, dt: number) => a + (b - a) * (1 - Math.exp(-rate * dt));

export function animateAvatar(rig: AvatarRig, pose: AvatarPose, time: number, dt: number): void {
  const b = rig.blend;
  const moving = Math.min(1, pose.speed / 1.4);
  const run = Math.max(0, Math.min(1, (pose.speed - 3.4) / 3.6));
  b.walk = damp(b.walk, pose.grounded ? moving : 0, 11, dt);
  b.air = damp(b.air, pose.grounded ? 0 : 1, pose.grounded ? 16 : 9, dt);
  if (pose.grounded && !rig.wasGrounded) b.land = 1;
  rig.wasGrounded = pose.grounded;
  b.land = damp(b.land, 0, 7, dt);
  for (const k of Object.keys(b.action) as AvatarAction[]) b.action[k] = damp(b.action[k], pose.action === k ? 1 : 0, 7, dt);
  rig.actionTime = pose.action === "none" ? 0 : rig.actionTime + dt;

  // One stride is about 1.5 m walking and 2.6 m running; the phase follows the distance, so feet do not skate.
  const stride = 1.45 + run * 1.3;
  const before = rig.phase;
  if (pose.grounded) rig.phase += (pose.speed * dt * Math.PI * 2) / stride;
  if (pose.grounded && pose.speed > 0.4 && Math.floor(before / Math.PI + 0.5) !== Math.floor(rig.phase / Math.PI + 0.5)) rig.steps++;

  const p = rig.phase;
  const w = b.walk;
  const slump = pose.slump;
  const A = b.action;
  const breathe = Math.sin(time * (1.5 - slump * 0.4)) * 0.5 + 0.5;
  const j = rig.joints;
  const swing = (0.5 + run * 0.42) * (1 - slump * 0.22);

  const leg = (thigh: THREE.Object3D, shin: THREE.Object3D, foot: THREE.Object3D, ph: number, front: number) => {
    const s = Math.sin(ph);
    let hip = -s * swing * w;
    let knee = (Math.max(0, Math.sin(ph + 1.25 + Math.PI * 0.5 - 1.1)) * (0.75 + run * 0.95) + 0.08) * w;
    // In the air: one leg forward, one trailing; both folding as the fall gathers.
    hip += b.air * (front * -0.75 - 0.15);
    knee += b.air * (front > 0 ? 1.0 : 0.6);
    hip += -b.land * 0.5 - A.reach * 0.95 - A.sit * 1.5;
    knee += b.land * 0.95 + A.reach * 1.75 + A.sit * 1.25;
    thigh.rotation.set(hip, 0, -front * 0.02 - front * A.sit * 0.1);
    shin.rotation.set(knee, 0, 0);
    foot.rotation.set(-(hip + knee) * 0.75 * (1 - b.air) + b.air * 0.5 + Math.max(0, -s) * 0.35 * w, 0, 0);
  };
  leg(j.thighL, j.shinL, j.footL, p, 1);
  leg(j.thighR, j.shinR, j.footR, p + Math.PI, -1);

  const bob = Math.abs(Math.cos(p)) * (0.028 + run * 0.045) * w;
  const drop = b.land * 0.11 + A.reach * 0.33 + A.sit * 0.62 + slump * 0.02;
  j.hips.position.y = HIP_Y - drop - 0.022 * w + bob;
  j.hips.position.z = -A.sit * 0.05;
  j.hips.rotation.set(0.05 * w + run * 0.13, Math.sin(p) * 0.09 * w, Math.sin(p) * 0.03 * w);

  j.chest.rotation.set(
    slump * 0.24 + run * 0.14 + A.reach * 0.55 + A.sit * 0.12 + A.cold * 0.2 + breathe * 0.012 - b.air * 0.05 + A.strike * 0.18,
    -Math.sin(p) * 0.13 * w - A.strike * Math.sin(Math.min(1, rig.actionTime * 3) * Math.PI) * 0.45,
    0,
  );
  j.chest.scale.setScalar(1 + breathe * 0.012);
  j.head.rotation.set(slump * 0.36 - run * 0.2 - A.reach * 0.2 + A.cold * 0.16 + Math.sin(time * 0.43) * 0.03 + A.phone * 0.1, Math.sin(time * 0.31) * 0.2 * (1 - w) * (1 - slump * 0.7) + A.phone * 0.1, A.phone * -0.12);

  const armSwing = (0.42 + run * 0.6) * (1 - slump * 0.55);
  const arm = (upper: THREE.Object3D, fore: THREE.Object3D, ph: number, side: number) => {
    const s = Math.sin(ph);
    upper.rotation.set(s * armSwing * w + slump * -0.12 - b.air * 0.5, 0, side * (0.1 + b.air * 0.75 + A.cold * -0.05 + 0.03 * breathe));
    fore.rotation.set(-(0.16 + run * 1.15 * w + Math.max(0, -s) * 0.3 * w + b.air * 0.4), 0, 0);
  };
  arm(j.armL, j.foreL, p, 1);
  arm(j.armR, j.foreR, p + Math.PI, -1);

  const to = (o: THREE.Object3D, x: number, y: number, z: number, k: number) => {
    o.rotation.x += (x - o.rotation.x) * k;
    o.rotation.y += (y - o.rotation.y) * k;
    o.rotation.z += (z - o.rotation.z) * k;
  };
  if (A.reach > 0.01) { to(j.armR, -0.95, 0, -0.1, A.reach); to(j.foreR, -0.35, 0, 0, A.reach); to(j.armL, 0.1, 0, 0.2, A.reach); }
  if (A.strike > 0.01) {
    const k = Math.min(1, rig.actionTime * 3.2);
    const hit = k < 0.45 ? -2.3 * (k / 0.45) : -2.3 + 1.5 * Math.min(1, (k - 0.45) / 0.2);
    to(j.armR, hit, 0, -0.15, A.strike); to(j.foreR, -0.7 + k * 0.5, 0, 0, A.strike);
  }
  if (A.sit > 0.01) { to(j.armL, -0.55, 0, 0.12, A.sit); to(j.armR, -0.55, 0, -0.12, A.sit); to(j.foreL, -0.7, 0, 0, A.sit); to(j.foreR, -0.7, 0, 0, A.sit); }
  if (A.phone > 0.01) { to(j.armR, -0.75, 0.25, -0.5, A.phone); to(j.foreR, -2.15, 0, 0.25, A.phone); }
  if (A.wave > 0.01) { to(j.armR, -0.15, 0, -2.5, A.wave); to(j.foreR, 0, 0, -0.35 + Math.sin(time * 8) * 0.4, A.wave); }
  if (A.cold > 0.01) {
    const shake = Math.sin(time * 38) * 0.015;
    to(j.armL, -0.6 + shake, -0.55, 0.15, A.cold); to(j.armR, -0.6 - shake, 0.55, -0.15, A.cold);
    to(j.foreL, -1.55, 0, 0, A.cold); to(j.foreR, -1.55, 0, 0, A.cold);
  }
  j.scarf.rotation.set(0.12 + Math.min(1.1, pose.speed * 0.13) + b.air * 0.9 + Math.sin(time * 5.2) * 0.07 * (0.4 + w), 0, Math.sin(time * 3.1) * 0.08);
}
