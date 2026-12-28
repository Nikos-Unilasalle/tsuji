import * as THREE from "three";
import type { EvalContext } from "../graph/types";
import { createNodeCache, disposeNodeCaches } from "../graph/nodeCaches";
import { collectMeshes } from "../graph/meshRequired";
import { liveGraph, nodeRef, refSlug } from "../graph/drivenParams";
import { walkNodes } from "../graph/groups";
import { bonesOf, parentsOf, RIG_HUMAN_NODE, viewFor, type HumanRigData } from "../graph/nodes/rig";
import { carryBipedWalk, createBipedWalk, stepBipedWalk, type BipedWalk, type PublishedGait, type WalkGround } from "../graph/nodes/bipedMotion";
import { SKIN_NODE, skinRecipe } from "../graph/nodes/skin";
import { GAIT_PRESETS, presetStyle, type GaitPresetKey } from "../graph/ik/gaitPresets";
import type { GaitStyle } from "../graph/ik/gaitModel";
import { blendPose, CONTROL, readHumanPose, type HumanPose } from "../graph/ik/humanPose";
import { fitHumanParams, readImportedSkeleton } from "../graph/ik/importedSkin";
import { solveHuman, turnHead, turnSpine, type HumanSkeleton } from "../graph/ik/skeletons";
import { bindPoseOf, publishRig } from "../graph/ik/skinning";
import { createAvatar, dressAvatar, type AvatarColors, type AvatarRig } from "./avatar";
import { actionNamed, actionPose, airPose, behaviorOf, clipsFor, CROUCH_STYLE, holdArm, TAKING_HAND } from "./behavior";
import { builtInGesture, gestureOf, type Gesture } from "./gestures";
import { airBiped, BIPED_IDLE, BIPED_STATES, createAir, easeAir, idleLook, standBiped, type AirState } from "../graph/ik/motionStates";

/**
 * A game's figure on Tsuji's own Human Skeleton, walked by Biped Motion's gait, its feet on the ground as it lies.
 *
 * What it wears is what is wired in: a Skin (or several, merged) keeps its weights and is worn by the moving body; a
 * Human Skeleton gives its proportions, a Biped Motion its way of walking, a Biped Pose or a Biped Dance its way of
 * standing; a plain mesh is skinned as it is, a rigged file by its own bones. Nothing wired: the hiker's clothes.
 */

export interface FigureFrame {
  /** Under the feet, in the world. */
  feet: THREE.Vector3;
  yaw: number;
  size: number;
  velocity: THREE.Vector3;
  grounded: boolean;
  /** Nobody is asking it to move: what little it does is the slope's doing. */
  resting: boolean;
  ground: WalkGround | null;
  /** 0 upright, 1 bowed under a weight. */
  slump: number;
  action: string;
  gait: string;
  colors: AvatarColors;
  backpack: boolean;
  time: number;
  dt: number;
  reset: boolean;
  /** Bent low (Character Behavior). */
  crouch?: boolean;
  /** Seconds into `action`, when whoever asks for it keeps the time. */
  actionTime?: number;
  /** Drawn to a point of the world, by so much. */
  reach?: { at: THREE.Vector3; weight: number };
  /** Something is in the right hand. */
  holding?: boolean;
}

/** The hiker's own proportions, so that its clothes fit. */
const HIKER_BODY = { height: 1.8, legs: 0.952, arms: 0.9, hipWidth: 0.59, shoulderWidth: 1.035, bindArmAngle: 22 };

interface Body {
  data: HumanRigData;
  bind: THREE.Vector3[];
  gait?: PublishedGait;
  /** Wired in and posed by a Biped Pose or a Biped Dance: how it stands. */
  stance?: HumanPose;
  /** The wired rig, hidden while this figure is it. */
  rig?: THREE.Object3D;
  skins: NonNullable<ReturnType<typeof skinRecipe>>[];
  /** A mesh to skin here, standing at its own origin. */
  mesh?: { object: THREE.Object3D; rigged: boolean; offset: THREE.Vector3 };
}

interface FigureState {
  id: string;
  holder: THREE.Group;
  rig: THREE.Object3D;
  stand: THREE.Group;
  bodyKey: string;
  own?: { data: HumanRigData; bind: THREE.Vector3[]; offset: THREE.Vector3 };
  walk?: BipedWalk;
  walkKey: string;
  yaw?: number;
  walking?: Omit<HumanPose, "matrix">;
  offGround: number;
  air: AirState;
  moving: number;
  gestures: Map<string, number>;
  /** How far into each action it was when it was let go. */
  stopped: Map<string, number>;
  held: number;
  action: string;
  crouch: number;
  hold: number;
  /** How fast it left the ground. */
  launch: number;
  clothes?: AvatarRig;
  hidden?: THREE.Object3D;
}

const figures = createNodeCache<FigureState>((s) => {
  if (s.hidden) s.hidden.visible = true;
  for (const mesh of clothesOf(s.clothes)) mesh.geometry.dispose();
  s.clothes?.material.dispose();
  disposeNodeCaches([`${s.id}#human`, `${s.id}#bones`, ...Array.from({ length: 8 }, (_, i) => `${s.id}#skin${i}`)]);
});

/** Where the hand closes, from the wrist to the fingertips. */
const PALM = 0.6;
const UP = new THREE.Vector3(0, 1, 0);
const damp = (a: number, b: number, rate: number, dt: number) => a + (b - a) * (1 - Math.exp(-rate * dt));

function clothesOf(clothes: AvatarRig | undefined): THREE.Mesh[] {
  return clothes ? Object.values(clothes.joints).flatMap((j) => j.children.filter((c): c is THREE.Mesh => c instanceof THREE.Mesh)) : [];
}

const humanData = (o: unknown): HumanRigData | undefined => (o instanceof THREE.Object3D ? (o.userData.humanRig as HumanRigData | undefined) : undefined);

const humanBones = new WeakMap<THREE.Skeleton, boolean>();
/** A file's own bones, named as Mixamo, Tripo and most riggers do: known at once, asked every frame. */
function hasHumanBones(mesh: THREE.SkinnedMesh): boolean {
  if (!mesh.skeleton) return false;
  let known = humanBones.get(mesh.skeleton);
  if (known === undefined) humanBones.set(mesh.skeleton, (known = fitHumanParams(readImportedSkeleton(mesh), mesh.matrixWorld) !== null));
  return known;
}

/** Something wired in that already has a human inside it: it moves as one, whatever the figure chosen. */
export function carriesHuman(wired: unknown): boolean {
  if (!(wired instanceof THREE.Object3D)) return false;
  if (behaviorOf(wired)) return true;
  let found = false;
  wired.traverse((o) => (found ||= Boolean(humanData(o) ?? humanData(skinRecipe(o)?.rig)) || (o instanceof THREE.SkinnedMesh && hasHumanBones(o))));
  return found;
}

function readBody(s: FigureState, wired: THREE.Object3D | null, ctx: EvalContext): Body {
  const skins: Body["skins"] = [];
  let rig = humanData(wired) ? wired! : undefined;
  wired?.traverse((o) => {
    const recipe = skinRecipe(o);
    if (!recipe || !humanData(recipe.rig)) return;
    rig ??= recipe.rig as THREE.Object3D;
    // One body: a skin made for another skeleton cannot be worn on this one.
    if (humanData(recipe.rig)!.key === humanData(rig)!.key) skins.push(recipe);
  });
  if (rig) {
    const data = humanData(rig)!;
    const stance = rig.userData.stance ? readHumanPose(rig) : null;
    return { data, bind: bindPoseOf(rig, data.skeleton.rig.rest), gait: rig.userData.gait as PublishedGait | undefined, stance: stance ?? undefined, rig, skins };
  }

  const meshes = wired ? collectMeshes(wired) : [];
  const key = meshes.map((m) => `${m.geometry.uuid}:${m.geometry.attributes.position?.count ?? 0}`).join("|");
  if (!s.own || s.bodyKey !== key) {
    s.bodyKey = key;
    const { offset, ...proportions } = meshes.length > 0 ? fitTo(wired!, meshes) : { offset: new THREE.Vector3(), ...HIKER_BODY };
    const human = RIG_HUMAN_NODE.evaluate({}, { ...RIG_HUMAN_NODE.defaultParams, ...proportions, showControls: false }, { ...ctx, nodeId: `${s.id}#human`, connectedInputs: undefined }).geometry as THREE.Object3D;
    const data = humanData(human)!;
    s.own = { data, bind: bindPoseOf(human, data.skeleton.rig.rest), offset };
  }
  const rigged = meshes.some((m) => m instanceof THREE.SkinnedMesh);
  return { data: s.own.data, bind: s.own.bind, skins, mesh: meshes.length > 0 ? { object: wired!, rigged, offset: s.own.offset } : undefined };
}

/** Human Skeleton params for a mesh standing in the world: from its own bones when it has some, else from its size. */
function fitTo(object: THREE.Object3D, meshes: THREE.Mesh[]): Record<string, unknown> & { offset: THREE.Vector3 } {
  object.updateMatrixWorld(true);
  const skinned = meshes.find((m) => m instanceof THREE.SkinnedMesh) as THREE.SkinnedMesh | undefined;
  const fit = skinned?.skeleton ? fitHumanParams(readImportedSkeleton(skinned), skinned.matrixWorld) : null;
  if (fit) {
    const { location, ...proportions } = fit;
    return { ...proportions, offset: location instanceof THREE.Vector3 ? location.clone() : new THREE.Vector3() };
  }
  const box = new THREE.Box3();
  for (const m of meshes) {
    m.geometry.computeBoundingBox();
    if (m.geometry.boundingBox) box.union(m.geometry.boundingBox.clone().applyMatrix4(m.matrixWorld));
  }
  const height = Math.max(0.05, box.max.y - box.min.y);
  // How far the arms are held out, from how wide it is: 90 a T-pose, 22 hanging.
  const out = ((box.max.x - box.min.x) / 2 / height - 0.11) / 0.425;
  const bindArmAngle = Math.round(THREE.MathUtils.clamp(THREE.MathUtils.radToDeg(Math.asin(THREE.MathUtils.clamp(out, 0, 1))), 15, 90));
  return { height, bindArmAngle, offset: new THREE.Vector3((box.min.x + box.max.x) / 2, box.min.y, (box.min.z + box.max.z) / 2) };
}

const isGait = (key: string): key is GaitPresetKey => Object.prototype.hasOwnProperty.call(GAIT_PRESETS, key);

/**
 * A game runs faster than people do, on legs that would have to fold to follow: more of the run is spent in the air, and
 * a turn taken on the spot does not throw the body over. A Biped Motion wired in is left as it was set.
 */
function forGame(style: GaitStyle, speed: number): GaitStyle {
  const run = Math.max(0, Math.min(1, (speed - 2.4) / 2.5));
  return { ...style, contact: style.contact - 0.08 * run, stride: style.stride * (1 - 0.1 * run), leanResponse: style.leanResponse * 0.5 };
}

/** A way of walking on its way to being another. */
function toward(style: GaitStyle, other: Partial<GaitStyle>, by: number): GaitStyle {
  if (by <= 0) return style;
  const out = { ...style };
  for (const k of Object.keys(other) as (keyof GaitStyle)[]) out[k] += (other[k]! - out[k]) * by;
  return out;
}

let named: { graph: unknown; poses: Map<string, string[]> } | null = null;
/** The Biped Poses and Biped Dances that were given a name: gestures a scene can ask for. */
function namedPoses(): Map<string, string[]> {
  const live = liveGraph();
  if (!live) return new Map();
  if (named?.graph !== live.graph) {
    const poses = new Map<string, string[]>();
    for (const n of walkNodes(live.graph)) {
      if ((n.type !== "rig/biped-pose" && n.type !== "rig/biped-dance") || !String(n.params.name ?? "").trim()) continue;
      poses.set(nodeRef(n), [...(poses.get(nodeRef(n)) ?? []), n.id]);
    }
    named = { graph: live.graph, poses };
  }
  return named.poses;
}

function namedGesture(skeleton: HumanSkeleton, action: string): Gesture | null {
  const id = namedPoses().get(refSlug(action))?.[0];
  if (!id) return null;
  const group = viewFor(id).group;
  const pose = readHumanPose(group);
  const from = humanData(group)?.skeleton;
  if (!pose || !from) return null;
  const scale = skeleton.relaxedControls[CONTROL.head].y / Math.max(0.05, from.relaxedControls[CONTROL.head].y);
  // What the pose changes, not where its joints were: the two bodies may have different proportions.
  const controls = skeleton.relaxedControls.map((c, i) => c.clone().addScaledVector(pose.controls[i].clone().sub(from.relaxedControls[i]), scale));
  return gestureOf(skeleton, controls, pose.pelvisRotation);
}

const asideInGame = new Set<string>();
/** While the game is played a named pose is a gesture, not one more body standing about. */
export function hideNamedPoses(hidden: boolean): void {
  if (hidden) for (const ids of namedPoses().values()) for (const id of ids) asideInGame.add(id);
  for (const id of asideInGame) viewFor(id).group.visible = !hidden;
  if (!hidden) asideInGame.clear();
}

export function stepHumanFigure(nodeId: string, wired: THREE.Object3D | null, frame: FigureFrame, ctx: EvalContext): { object: THREE.Object3D; steps: number; head: THREE.Vector3; hand: THREE.Vector3 } {
  let s = figures.get(nodeId);
  if (!s) {
    const holder = new THREE.Group();
    s = { id: nodeId, holder, rig: new THREE.Object3D(), stand: new THREE.Group(), bodyKey: "", walkKey: "", offGround: 0, air: createAir(), moving: 0, gestures: new Map(), stopped: new Map(), held: 0, action: "none", crouch: 0, hold: 0, launch: 0 };
    s.rig.matrixAutoUpdate = false;
    s.stand.matrixAutoUpdate = false;
    figures.set(nodeId, s);
  }
  const behavior = behaviorOf(wired);
  const body = readBody(s, behavior ? behavior.body : wired, ctx);
  if (s.hidden !== body.rig) {
    if (s.hidden) s.hidden.visible = true;
    s.hidden = body.rig;
  }
  if (s.hidden) s.hidden.visible = false;

  const { data } = body;
  const { skeleton } = data;
  const { dt, time } = frame;
  const matrix = new THREE.Matrix4().compose(frame.feet, new THREE.Quaternion().setFromAxisAngle(UP, frame.yaw), new THREE.Vector3(frame.size, frame.size, frame.size));
  if (!s.walk || s.walkKey !== data.key || frame.reset) {
    s.walk = createBipedWalk(data, matrix, time);
    s.walkKey = data.key;
    s.walking = undefined;
    s.yaw = frame.yaw;
    s.air = createAir();
    s.offGround = s.moving = s.held = s.crouch = s.hold = s.launch = 0;
    s.gestures.clear();
  }

  // Running down a slope leaves the ground for a frame or two; that is not a jump.
  s.offGround = frame.grounded ? 0 : s.offGround + dt;
  const flying = !frame.grounded && (s.offGround > 0.1 || frame.velocity.y > 2.5);
  const speed = Math.hypot(frame.velocity.x, frame.velocity.z);
  const states = { ...(body.gait?.states ?? { ...BIPED_STATES, idle: BIPED_IDLE }) };
  const slots = behavior?.slots ?? {};
  s.crouch = damp(s.crouch, frame.crouch && frame.grounded ? 1 : 0, 9, dt);
  s.hold = damp(s.hold, frame.holding ? 1 : 0, 8, dt);
  // Up and down again in step with the body's own arc, however high it goes.
  s.launch = flying ? Math.max(s.launch, frame.velocity.y, 0.5) : 0;
  if (flying && (slots.jump || slots.fall)) {
    const launch = s.launch > 1 ? s.launch : 5;
    if (slots.jump) states.jumpPose = airPose(slots.jump, skeleton, frame.velocity.y, launch, false, s.offGround);
    const down = slots.fall ?? slots.jump;
    if (down) states.fallPose = airPose(down, skeleton, frame.velocity.y, launch, true, s.offGround);
  }
  // Both feet under the body again; the pace is kept, so that landing at a run runs on.
  if (easeAir(s.air, flying, frame.velocity.y, skeleton.relaxedRest[skeleton.joint.hip[0]].y * frame.size, states.leap.landing, dt)) {
    s.walk.state.gait = createBipedWalk(data, matrix, time).state.gait;
    s.walk.body = matrix.clone();
  }
  if (!flying) {
    // On a slope the body slips a little by itself: standing still, not shuffling after it.
    const creeping = speed < 0.12 || (frame.resting && speed < 0.6);
    if (creeping) carryBipedWalk(s.walk, matrix);
    // Set down a little higher or lower than it was, before its first step: the feet go with it.
    if (creeping && !frame.ground) for (const f of s.walk.state.gait.feet) for (const p of [f.planted, f.liftOff, f.target]) if (!f.inSwing) p.y = frame.feet.y + skeleton.foot.ankleY * frame.size;
    const turned = frame.yaw - (s.yaw ?? frame.yaw);
    const gait = body.gait;
    const chosen = isGait(frame.gait) ? frame.gait : "natural";
    s.walking = stepBipedWalk(s.walk, {
      data,
      body: matrix,
      velocity: creeping ? new THREE.Vector3() : frame.velocity,
      yawRate: dt > 0 ? Math.atan2(Math.sin(turned), Math.cos(turned)) / dt : 0,
      // Bowed under a weight is Biped Motion's Tired walk, by degrees.
      style: toward(toward(gait?.style ?? forGame(presetStyle(chosen), speed / frame.size), presetStyle("tired"), frame.slump), CROUCH_STYLE, s.crouch),
      run: gait?.run,
      mode: gait?.mode,
      transitionFroude: gait?.transitionFroude,
      clips: clipsFor(behavior, gait?.clips, s.crouch),
      ground: frame.ground ?? undefined,
      time,
      dt,
    });
  }
  s.yaw = frame.yaw;
  s.moving = damp(s.moving, speed > (frame.resting ? 0.6 : 0.4) ? 1 : 0, 8, dt);

  let pose: Omit<HumanPose, "matrix"> = s.walking ?? { controls: skeleton.relaxedControls, pelvisRotation: new THREE.Quaternion() };
  const under = pose.feet?.map((f) => f?.ground);
  // A pose is made for flat ground: its feet and knees go up and down with the ground they stand on.
  const lay = (g: Gesture, weight: number) => {
    if (weight < 0.005) return;
    const controls = g.controls.map((c) => c.clone());
    for (const i of [0, 1] as const) controls[CONTROL.foot[i]].y += under?.[i]?.y ?? 0;
    // Legs that are walking go on walking: only the arms and the head can do something else meanwhile.
    const legs = weight * (1 - s.moving);
    const byLegs = new Set<number>([CONTROL.pelvis, ...CONTROL.foot, ...CONTROL.kneePole]);
    pose = blendPose(pose, { controls, pelvisRotation: g.pelvisRotation, turns: g.turns, feet: g.feet }, (i) => (byLegs.has(i) ? legs : i === CONTROL.head ? weight * (1 - 0.7 * s.moving) : weight) * g.mask.controls[i], legs * g.mask.pelvisTurn);
  };
  const stance = (slots.idle && actionPose(slots.idle, skeleton, time)) ?? body.stance ?? states.idlePose;
  if (!stance) pose = standBiped(skeleton, pose, states.idle, time, (1 - s.moving) * (1 - s.crouch));
  const layWhole = (p: Omit<HumanPose, "matrix">, weight: number) => lay({ ...gestureOf(skeleton, p.controls, p.pelvisRotation, p.whole), ...(p.whole ? { turns: p.turns, feet: p.feet } : {}) }, weight);
  // A recorded wait, or one given as such, is over once it walks; a hand-made pose may keep its arms (hands in pockets).
  if (stance) layWhole(stance, (1 - s.crouch) * (stance.whole || slots.idle ? 1 - s.moving : 1));
  const low = slots.crouch && s.crouch > 0.005 ? actionPose(slots.crouch, skeleton, time) : undefined;
  if (low) layWhole(low, s.crouch * (1 - s.moving));

  if (frame.action !== s.action) s.held = 0;
  s.action = frame.action;
  s.held = frame.actionTime ?? s.held + dt;
  if (frame.action !== "none" && !s.gestures.has(frame.action)) s.gestures.set(frame.action, 0);
  for (const [action, weight] of s.gestures) {
    const w = damp(weight, action === frame.action ? 1 : 0, 7, dt);
    if (w < 0.005 && action !== frame.action) {
      s.gestures.delete(action);
      s.stopped.delete(action);
      continue;
    }
    s.gestures.set(action, w);
    const own = behavior && actionNamed(behavior, action);
    if (own?.source) {
      // On its way out it stays where it had got to.
      const since = action === frame.action ? s.held : (s.stopped.get(action) ?? own.seconds);
      s.stopped.set(action, since);
      const played = actionPose(own.source, skeleton, since, action === frame.action && frame.actionTime === undefined);
      if (played) layWhole(played, w);
      continue;
    }
    // Something on a table is taken standing: bent only as far down as it lies.
    const deep = own?.gesture === "reach" && frame.reach ? THREE.MathUtils.clamp((0.95 * frame.size - (frame.reach.at.y - frame.feet.y)) / (0.75 * frame.size), 0, 1) : 1;
    const looks = own ? own.gesture : action;
    const gesture = builtInGesture(skeleton, looks, action === frame.action ? s.held : 9, time) ?? namedGesture(skeleton, looks);
    if (gesture) lay(gesture, w * deep);
  }

  if (s.hold > 0.005 || (frame.reach && frame.reach.weight > 0.005)) {
    const controls = pose.controls.map((c) => c.clone());
    const { hand, pole } = holdArm(skeleton);
    // At the waist wherever that has got to.
    const waist = controls[CONTROL.pelvis].clone().sub(skeleton.relaxedControls[CONTROL.pelvis]);
    controls[TAKING_HAND.hand].lerp(hand.add(waist), s.hold);
    controls[TAKING_HAND.pole].lerp(pole.add(waist), s.hold);
    pose = { ...pose, controls };
    if (frame.reach && frame.reach.weight > 0.005) {
      const { at, weight } = frame.reach;
      const target = at.clone().applyMatrix4(matrix.clone().invert());
      const [wrist, elbow, tip] = [skeleton.joint.hand[1], skeleton.joint.elbow[1], skeleton.joint.fingers[1]];
      const upper = skeleton.rig.joints[elbow].parent;
      const rest = skeleton.rig.rest;
      const arm = 0.97 * (rest[upper].distanceTo(rest[elbow]) + rest[elbow].distanceTo(rest[wrist]));
      const drawn = pose.controls;
      // Bent further down for what the arm cannot get to from here; the palm closes on it, not the wrist.
      for (let k = 0; k < 3; k++) {
        const now = solveHuman(skeleton, drawn, { armPull: data.armPull, ...data.solver, pelvisRotation: pose.pelvisRotation, chestTurn: pose.turns?.chest });
        const to = target.clone().sub(now[tip].clone().sub(now[wrist]).multiplyScalar(PALM));
        const flat = Math.hypot(to.x - now[upper].x, to.z - now[upper].z);
        const short = now[upper].y - to.y - Math.sqrt(Math.max(0, arm * arm - Math.min(flat, arm) ** 2));
        const down = THREE.MathUtils.clamp(short, 0, 0.2 * skeleton.relaxedControls[CONTROL.head].y) * weight;
        drawn[CONTROL.head].y -= down;
        drawn[CONTROL.pelvis].y -= down * 0.6;
        drawn[TAKING_HAND.hand].lerp(to, weight);
      }
    }
  }

  pose = airBiped(skeleton, pose, states, s.air, time);
  const feet = [0, 1].map((i) => {
    const roll = pose.feet?.[i];
    const ground = under?.[i];
    return ground && s.air.air < 0.5 ? { pitch: 0, weight: 0, ...roll, ground } : roll && { ...roll, ground: undefined };
  });

  const positions = solveHuman(skeleton, pose.controls, { armPull: data.armPull, ...data.solver, pelvisRotation: pose.pelvisRotation, feet, chestTurn: pose.turns?.chest });
  const nod = frame.slump * 0.4 + (s.gestures.get("cold") ?? 0) * 0.2;
  // A recorded way of standing says itself where it looks.
  const glance = stance?.whole ? 0 : (body.gait ? idleLook(states.idle, time, 1) : Math.sin(time * 0.31) * 0.2) * (1 - s.moving) * (1 - frame.slump * 0.7);
  const { twist, face } = turnHead(skeleton, positions, new THREE.Vector3(nod, glance + (pose.turns?.look ?? 0), 0));
  if (pose.turns) turnSpine(skeleton, twist, pose.turns.chest, pose.pelvisRotation);

  s.rig.matrix.copy(matrix);
  publishRig(s.rig, parentsOf(skeleton.rig), skeleton.rig.rest, positions, matrix, skeleton.names, twist, body.bind);
  const shown: THREE.Object3D[] = [];
  const worn = (i: number): EvalContext => ({ ...ctx, nodeId: `${nodeId}#skin${i}` });
  body.skins.slice(0, 8).forEach((skin, i) => shown.push(skin.wear(s.rig, worn(i))));
  if (body.mesh) {
    // Stood on its own origin, where the skeleton was fitted to it.
    if (body.mesh.object.parent !== s.stand) s.stand.add(body.mesh.object);
    s.stand.matrix.makeTranslation(-body.mesh.offset.x, -body.mesh.offset.y, -body.mesh.offset.z);
    s.stand.updateMatrixWorld(true);
    shown.push(SKIN_NODE.evaluate({ geometry: body.mesh.object, rig: s.rig }, { ...SKIN_NODE.defaultParams, weightsFrom: body.mesh.rigged ? "file" : "automatic" }, { ...worn(0), capturing: true }).geometry as THREE.Object3D);
  }
  if (shown.length === 0 && body.rig) {
    const view = viewFor(`${nodeId}#bones`);
    view.group.matrix.copy(matrix);
    view.update({ positions, bones: bonesOf(skeleton.rig), thickness: data.thickness, color: data.color, jointRadius: data.thickness * 1.3 });
    shown.push(view.group);
  } else if (shown.length === 0) shown.push(dress(s, skeleton, positions, face, matrix, frame));
  if (shown.length !== s.holder.children.length || shown.some((o, i) => s.holder.children[i] !== o)) {
    s.holder.clear();
    s.holder.add(...shown);
  }
  return { object: s.holder, steps: s.walk.steps, head: positions[skeleton.joint.head].clone().applyMatrix4(matrix), hand: positions[skeleton.joint.hand[1]].clone().lerp(positions[skeleton.joint.fingers[1]], PALM).applyMatrix4(matrix) };
}

/** The hiker's clothes on the skeleton's bones: each piece hangs from its joint, carried by the one above it. */
function dress(s: FigureState, skeleton: HumanSkeleton, p: THREE.Vector3[], face: THREE.Vector3, matrix: THREE.Matrix4, frame: FigureFrame): THREE.Object3D {
  if (!s.clothes) {
    s.clothes = createAvatar();
    s.clothes.root.matrixAutoUpdate = false;
    for (const j of Object.values(s.clothes.joints)) {
      j.matrixAutoUpdate = false;
      s.clothes.root.add(j);
    }
  }
  const clothes = s.clothes;
  dressAvatar(clothes, frame.colors, frame.backpack, s.id);
  clothes.root.matrix.copy(matrix);
  clothes.root.matrixWorldNeedsUpdate = true;
  const { joint, rig } = skeleton;
  const put = (name: keyof AvatarRig["joints"], at: THREE.Vector3, q: THREE.Quaternion) => {
    clothes.joints[name].matrix.compose(at, q, new THREE.Vector3(1, 1, 1));
    clothes.joints[name].matrixWorldNeedsUpdate = true;
  };
  const upright = (left: THREE.Vector3, right: THREE.Vector3, up: THREE.Vector3) => {
    const y = up.clone().normalize();
    const x = left.clone().sub(right);
    x.addScaledVector(y, -x.dot(y)).normalize();
    return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, x.clone().cross(y)));
  };
  const shoulder = [0, 1].map((i) => p[rig.joints[joint.elbow[i]].parent]);
  const shoulders = shoulder[0].clone().add(shoulder[1]).multiplyScalar(0.5);
  const hips = p[joint.hip[0]].clone().add(p[joint.hip[1]]).multiplyScalar(0.5);
  const spine = shoulders.clone().sub(hips);
  const hipsTurn = upright(p[joint.hip[0]], p[joint.hip[1]], spine.clone().normalize().lerp(UP, 0.5));
  const chestTurn = upright(shoulder[0], shoulder[1], spine);
  put("hips", hips, hipsTurn);
  put("chest", shoulders.clone().addScaledVector(spine.clone().normalize(), -0.39), chestTurn);
  const neck = p[rig.joints[joint.head].parent];
  const nape = p[joint.head].clone().sub(neck).normalize();
  const ahead = face.clone().addScaledVector(nape, -face.dot(nape)).normalize();
  put("head", neck, new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(nape.clone().cross(ahead), nape, ahead)));
  const t = frame.time;
  const speed = Math.min(8, Math.hypot(frame.velocity.x, frame.velocity.z));
  const flap = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.12 + Math.min(1.1, speed * 0.13) + s.air.air * 0.9 + Math.sin(t * 5.2) * 0.07 * (0.4 + s.moving), 0, Math.sin(t * 3.1) * 0.08));
  put("scarf", new THREE.Vector3(-0.05, 0.47, -0.1).applyMatrix4(clothes.joints.chest.matrix), chestTurn.clone().multiply(flap));

  const carried = (from: THREE.Quaternion, along: THREE.Vector3) => {
    const down = new THREE.Vector3(0, -1, 0).applyQuaternion(from);
    return new THREE.Quaternion().setFromUnitVectors(down, along.normalize()).multiply(from);
  };
  const restBall = skeleton.foot.ball;
  for (const i of [0, 1] as const) {
    const S = i === 0 ? "L" : "R";
    const arm = carried(chestTurn, p[joint.elbow[i]].clone().sub(shoulder[i]));
    put(`arm${S}`, shoulder[i], arm);
    put(`fore${S}`, p[joint.elbow[i]], carried(arm, p[joint.hand[i]].clone().sub(p[joint.elbow[i]])));
    const thigh = carried(hipsTurn, p[joint.knee[i]].clone().sub(p[joint.hip[i]]));
    put(`thigh${S}`, p[joint.hip[i]], thigh);
    put(`shin${S}`, p[joint.knee[i]], carried(thigh, p[joint.foot[i]].clone().sub(p[joint.knee[i]])));
    const toBall = p[joint.ball[i]].clone().sub(p[joint.foot[i]]);
    const pitch = Math.atan2(restBall.up, restBall.along) - Math.atan2(toBall.y, Math.hypot(toBall.x, toBall.z));
    put(`foot${S}`, p[joint.foot[i]], new THREE.Quaternion().setFromEuler(new THREE.Euler(pitch, Math.atan2(toBall.x, toBall.z), 0, "YXZ")));
  }
  return clothes.root;
}
