import * as THREE from "three";
import type { SocketDef } from "../sockets";
import { toBoolean } from "../sockets";
import type { NodeDefinition, ParamFieldDef } from "../types";
import { createNodeCache } from "../nodeCaches";
import { NATIVE_TRANSFORM_PARAM_FIELDS, numberInput } from "./object";
import { bindPoseOf, publishRig } from "../ik/skinning";
import { buildQuadrupedSkeleton, QUADRUPED_DEFAULTS, QUADRUPED_SPECIES, type QuadrupedParams, type QuadrupedSkeleton } from "../ik/quadruped";
import {
  cloneQuadruped, createQuadruped, QUADRUPED_FALL, QUADRUPED_GAITS, QUADRUPED_IDLE, QUADRUPED_JUMP, QUADRUPED_NATURAL, QUADRUPED_STATES, QUADRUPED_STYLES,
  quadrupedPace, replantQuadruped, RUN_GAITS, stepQuadruped, WALK_GAITS,
  type QuadrupedAirPose, type QuadrupedGaitKey, type QuadrupedIdle, type QuadrupedResult, type QuadrupedState, type QuadrupedStyle, type QuadrupedWay,
} from "../ik/quadrupedGait";
import { createAir, leapPeriod, MOTION_SHOWS, readShow, stepAir, type AirState } from "../ik/motionStates";
import { estimateInput, measureMotion, runTimeline, type FrameInput, type MotionTrack } from "./motionReplay";
import { boneMatrices, bonesOf, DISPLAY_FIELDS, drawEmpty, motionClock, parentsOf, placeGroup, TRANSFORM_DEFAULTS, viewFor } from "./rig";

/** What a Quadruped Skeleton hands on, on its geometry's userData. */
export interface QuadrupedRigData {
  skeleton: QuadrupedSkeleton;
  key: string;
  thickness: number;
  color: THREE.Color;
}
export const quadrupedData = (o: unknown): QuadrupedRigData | undefined => (o instanceof THREE.Object3D ? (o.userData.quadrupedRig as QuadrupedRigData | undefined) : undefined);
export const quadrupedWay = (o: unknown): QuadrupedWay | undefined => (o instanceof THREE.Object3D ? (o.userData.quadrupedWay as QuadrupedWay | undefined) : undefined);

const skeletons = createNodeCache<{ key: string; skeleton: QuadrupedSkeleton }>();
const BODY_KEYS = Object.keys(QUADRUPED_DEFAULTS) as (keyof QuadrupedParams)[];

export const RIG_QUADRUPED_NODE: NodeDefinition = {
  type: "rig/quadruped",
  label: "Quadruped Skeleton",
  category: "rig",
  keywords: ["animal", "dog", "cat", "horse", "four legs", "fox", "wolf", "creature"],
  description: "The skeleton of a four-legged animal: pick a species, then change its proportions. Wire it into Quadruped Motion to make it live, and into Skin to dress it with a mesh.",
  inputs: [{ id: "matrix", label: "Matrix", type: "matrix" }],
  outputs: [
    { id: "geometry", label: "Skeleton", type: "geometry" },
    { id: "matrix", label: "Matrix", type: "matrix" },
  ],
  defaultParams: { ...TRANSFORM_DEFAULTS, species: "dog", ...QUADRUPED_DEFAULTS, boneThickness: 0.025, boneColor: new THREE.Color(0xd9a066) },
  paramFields: [
    ...NATIVE_TRANSFORM_PARAM_FIELDS,
    {
      id: "species",
      label: "Species",
      kind: "select",
      options: [...Object.keys(QUADRUPED_SPECIES), "custom"],
      optionLabels: [...Object.values(QUADRUPED_SPECIES).map((s) => s.label), "Custom"],
      presets: Object.fromEntries(Object.entries(QUADRUPED_SPECIES).map(([k, s]) => [k, { ...s.body }])),
      group: "Body",
    },
    { id: "height", label: "Height at the Withers (m)", kind: "number", step: 0.05, group: "Body" },
    { id: "length", label: "Body Length ×", kind: "number", step: 0.02, group: "Body" },
    { id: "legs", label: "Leg Length ×", kind: "number", step: 0.02, group: "Body" },
    { id: "rump", label: "Rump Height ×", kind: "number", step: 0.02, group: "Body" },
    { id: "width", label: "Width ×", kind: "number", step: 0.02, group: "Body" },
    { id: "neck", label: "Neck Length ×", kind: "number", step: 0.02, group: "Head & Tail" },
    { id: "neckAngle", label: "Neck Angle (°)", kind: "number", step: 2, group: "Head & Tail" },
    { id: "head", label: "Head Length ×", kind: "number", step: 0.02, group: "Head & Tail" },
    { id: "tail", label: "Tail Length ×", kind: "number", step: 0.05, group: "Head & Tail" },
    { id: "tailAngle", label: "Tail Angle (°)", kind: "number", step: 5, group: "Head & Tail" },
    ...DISPLAY_FIELDS,
  ],
  evaluate: (inputs, params, ctx) => {
    const body = Object.fromEntries(BODY_KEYS.map((k) => [k, numberInput(undefined, params[k], QUADRUPED_DEFAULTS[k])])) as unknown as QuadrupedParams;
    const key = JSON.stringify(body);
    let cached = skeletons.get(ctx.nodeId);
    if (!cached || cached.key !== key) skeletons.set(ctx.nodeId, (cached = { key, skeleton: buildQuadrupedSkeleton(body) }));
    const { skeleton } = cached;
    const thickness = Math.max(0, numberInput(undefined, params.boneThickness, 0.025));
    const color = params.boneColor instanceof THREE.Color ? params.boneColor : new THREE.Color(String(params.boneColor ?? "#d9a066"));
    const view = viewFor(ctx.nodeId);
    placeGroup(view.group, inputs, params, ctx.nodeId, ctx.liveEditNodeId);
    drawQuadruped(ctx.nodeId, { skeleton, key, thickness, color }, skeleton.rig.rest);
    view.group.userData.quadrupedRig = { skeleton, key, thickness, color } satisfies QuadrupedRigData;
    publishRig(view.group, parentsOf(skeleton.rig), skeleton.rig.rest, skeleton.rig.rest, view.group.matrix, skeleton.names);
    return { geometry: view.group, matrix: view.group.matrix.clone() };
  },
};

export function drawQuadruped(nodeId: string, data: QuadrupedRigData, positions: THREE.Vector3[]): THREE.Group {
  const view = viewFor(nodeId);
  view.update({ positions, bones: bonesOf(data.skeleton.rig), thickness: data.thickness, color: data.color, jointRadius: data.thickness * 1.3 });
  return view.group;
}

// ---------------------------------------------------------------------------
// Quadruped Motion

const cap = (k: string) => `${k[0].toUpperCase()}${k.slice(1)}`;
const prefixed = (prefix: string, values: object) => Object.fromEntries(Object.entries(values).map(([k, v]) => [`${prefix}${cap(k)}`, v]));
const readSet = <T extends object>(params: Record<string, unknown>, prefix: string, fallback: T): T =>
  Object.fromEntries(Object.entries(fallback).map(([k, v]) => [k, numberInput(undefined, params[prefix ? `${prefix}${cap(k)}` : k], v as number)])) as T;
const styleOf = (key: string): QuadrupedStyle => ({ ...QUADRUPED_NATURAL, ...QUADRUPED_STYLES[key].style });
const STYLE_KEYS = Object.keys(QUADRUPED_STYLES);

const IDLES: Record<string, { label: string; values: QuadrupedIdle }> = {
  standing: { label: "Standing", values: QUADRUPED_IDLE },
  alert: { label: "On the Alert", values: { ...QUADRUPED_IDLE, breath: 0.6, shift: 0.2, look: 55, wag: 0.3, pace: 1.8 } },
  grazing: { label: "Grazing", values: { ...QUADRUPED_IDLE, graze: 0.75, look: 14, wag: 0.7 } },
  sitting: { label: "Sitting", values: { ...QUADRUPED_IDLE, sit: 1, look: 30, wag: 1.4 } },
  lying: { label: "Lying Down", values: { ...QUADRUPED_IDLE, lie: 1, look: 12, breath: 1.6, wag: 0.2, pace: 0.7 } },
};
const JUMPS: Record<string, { label: string; values: QuadrupedAirPose }> = {
  leap: { label: "Leap", values: QUADRUPED_JUMP },
  hop: { label: "Hop", values: { tuck: 0.35, stretch: 0.15, pitch: 2, flail: 0, tail: 8 } },
  pounce: { label: "Pounce", values: { tuck: 1.5, stretch: 1.25, pitch: 30, flail: 0, tail: 35 } },
};
const FALLS: Record<string, { label: string; values: QuadrupedAirPose }> = {
  ready: { label: "Ready to Land", values: QUADRUPED_FALL },
  panic: { label: "Panic", values: { tuck: 0.8, stretch: 0.6, pitch: -4, flail: 1.4, tail: 60 } },
  spread: { label: "Legs Spread", values: { tuck: 0.2, stretch: 1.7, pitch: 0, flail: 0.1, tail: 20 } },
};

const only = (...show: string[]) => ({ show });
const pick = (id: string, label: string, group: string, prefix: string, sets: Record<string, { label: string; values: object }>, showIf: ParamFieldDef["showIf"]): ParamFieldDef => ({
  id, label, kind: "select", group, showIf,
  options: [...Object.keys(sets), "custom"],
  optionLabels: [...Object.values(sets).map((s) => s.label), "Custom"],
  presets: Object.fromEntries(Object.entries(sets).map(([k, s]) => [k, prefix ? prefixed(prefix, s.values) : { ...s.values }])),
});
const numbers = (group: string, prefix: string, showIf: ParamFieldDef["showIf"], list: readonly (readonly [string, string, number])[]): ParamFieldDef[] =>
  list.map(([k, label, step]) => ({ id: prefix ? `${prefix}${cap(k)}` : k, label, kind: "number", step, group, showIf }));

const STYLE_LIST = [
  ["stride", "Stride ×", 0.05], ["clearance", "Paws Lifted ×", 0.1], ["stepWidth", "Step Width ×", 0.05], ["bob", "Bounce ×", 0.1], ["sway", "Hips Swaying ×", 0.1], ["spine", "Back Bending ×", 0.1],
  ["nod", "Head Nodding ×", 0.1], ["crouch", "Crouch (share of leg height)", 0.02], ["head", "Head Carried (° up)", 2], ["tail", "Tail Carried (° up)", 5], ["wag", "Tail Swinging ×", 0.1],
] as const;
const AIR_LIST = [["tuck", "Legs Folded ×", 0.1], ["stretch", "Legs Stretched ×", 0.1], ["pitch", "Nose Up (°)", 2], ["flail", "Legs Paddling", 0.1], ["tail", "Tail Up (°)", 5]] as const;
const styles = Object.fromEntries(STYLE_KEYS.map((k) => [k, { label: QUADRUPED_STYLES[k].label, values: styleOf(k) }]));

export function readQuadrupedWay(params: Record<string, unknown>): QuadrupedWay {
  const d = QUADRUPED_STATES.leap;
  return {
    style: readSet(params, "", QUADRUPED_NATURAL),
    run: !params.runStyle || params.runStyle === "same" ? undefined : readSet(params, "run", QUADRUPED_NATURAL),
    walkGait: WALK_GAITS.includes(params.walkGait as QuadrupedGaitKey) ? (params.walkGait as QuadrupedGaitKey) : "walk",
    runGait: (RUN_GAITS as readonly unknown[]).includes(params.runGait) ? (params.runGait as QuadrupedWay["runGait"]) : "auto",
    mode: params.gait === "walk" || params.gait === "run" ? params.gait : "auto",
    states: {
      idle: readSet(params, "idle", QUADRUPED_IDLE),
      leap: {
        height: Math.max(0, numberInput(undefined, params.jumpHeight, d.height)),
        windup: Math.max(0, Math.min(2, numberInput(undefined, params.jumpWindup, d.windup))),
        landing: Math.max(0, numberInput(undefined, params.fallLanding, d.landing)),
      },
      jump: readSet(params, "jump", QUADRUPED_JUMP),
      fall: readSet(params, "fall", QUADRUPED_FALL),
    },
  };
}

const LOCOMOTION = ["follow", "drive", "inPlace"] as const;

interface MotionState extends MotionTrack {
  key: string;
  epoch: number;
  gait: QuadrupedState;
  air: AirState;
  lastTime: number | null;
  clock: "wall" | "graph";
  rootPos: THREE.Vector3;
  rootYaw: number;
  root: THREE.Matrix4;
}

const createState = (key: string, epoch: number, skeleton: QuadrupedSkeleton, base: THREE.Matrix4, now: number, clock: "wall" | "graph"): MotionState => ({
  key, epoch, gait: createQuadruped(skeleton, base), air: createAir(), lastTime: null, clock,
  prevPos: null, prevForward: null, prevTime: now, velocity: new THREE.Vector3(), yawRate: 0, forwardSpeed: 0, accel: 0,
  rootPos: new THREE.Vector3(), rootYaw: 0, root: new THREE.Matrix4(),
});
const cloneState = (s: MotionState): MotionState => ({
  ...s, gait: cloneQuadruped(s.gait), air: { ...s.air }, prevPos: s.prevPos?.clone() ?? null, prevForward: s.prevForward?.clone() ?? null,
  velocity: s.velocity.clone(), rootPos: s.rootPos.clone(), root: s.root.clone(),
});

interface MotionOut {
  display: THREE.Matrix4;
  result: QuadrupedResult;
}

function advance(s: MotionState, input: FrameInput, skeleton: QuadrupedSkeleton, way: QuadrupedWay, locomotion: (typeof LOCOMOTION)[number], dt: number, now: number, minSample: number): MotionOut {
  const { base } = input;
  const scale = new THREE.Vector3().setFromMatrixScale(base);
  const unit = Math.max(1e-6, (scale.x + scale.y + scale.z) / 3);
  const driven = locomotion !== "follow";
  if (driven && dt > 0) {
    s.rootYaw += input.turnRate * dt;
    s.rootPos.add(new THREE.Vector3(Math.sin(s.rootYaw), 0, Math.cos(s.rootYaw)).multiplyScalar((input.speed / unit) * dt));
  }
  s.root.makeRotationY(s.rootYaw).setPosition(s.rootPos);
  const body = driven ? base.clone().multiply(s.root) : base.clone();
  const display = locomotion === "inPlace" ? base.clone() : body.clone();
  const up = new THREE.Vector3(0, 1, 0).transformDirection(body);
  const forward = new THREE.Vector3(0, 0, 1).transformDirection(body);
  const at = new THREE.Vector3().setFromMatrixPosition(body);
  measureMotion(s, at, forward, up, now, unit, driven ? { speed: input.speed, yawRate: input.turnRate } : null, minSample);
  const landed = stepAir(s.air, { jump: input.jump === true, grounded: input.grounded, hang: input.hang, up: at.dot(up), hip: skeleton.hipHeight * unit, leap: way.states.leap, dt });
  if (landed && input.grounded !== undefined) replantQuadruped(s.gait, skeleton, body);
  if (s.air.y > 0) display.premultiply(new THREE.Matrix4().makeTranslation(up.multiplyScalar(s.air.y)));
  return { display, result: stepQuadruped(s.gait, { skeleton, way, body, velocity: s.velocity, yawRate: s.yawRate, air: s.air, now, dt }) };
}

const sessionsOf = createNodeCache<Map<string, MotionState>>();

const INPUTS: SocketDef[] = [
  { id: "skeleton", label: "Skeleton", type: "geometry", owns: true },
  { id: "matrix", label: "Matrix", type: "matrix" },
  { id: "speed", label: "Speed (m/s)", type: "value" },
  { id: "turnRate", label: "Turn Rate (°/s)", type: "value" },
  { id: "jump", label: "Jump", type: "value" },
  { id: "grounded", label: "On the Ground", type: "value" },
];

export interface QuadrupedInfo {
  show: string;
  state: string;
  gait: string;
  speed: number;
  cadence: number;
  stride: number;
  duty: number;
  froude: number;
  swing: boolean[];
  hipHeight: number;
  pace: { walk: number; run: number };
}

export const RIG_QUADRUPED_MOTION_NODE: NodeDefinition = {
  type: "rig/quadruped-motion",
  label: "Quadruped Motion",
  category: "rig",
  keywords: ["animal", "walk cycle", "trot", "gallop", "canter", "horse", "dog", "cat", "gait"],
  description:
    "Makes a Quadruped Skeleton live: it stands, walks, trots or gallops, jumps and falls, by its own weight and size. Choose a state under Show and Set to look at it on the spot and tune it. A game's Animals and Player take it as it is.",
  inputs: INPUTS,
  outputs: [
    { id: "geometry", label: "Geometry", type: "geometry" },
    { id: "matrix", label: "Body Matrix", type: "matrix" },
    { id: "feet", label: "Paws", type: "list" },
    { id: "joints", label: "Joints", type: "list" },
    { id: "bones", label: "Bone Matrices", type: "list" },
    { id: "phase", label: "Stride Phase", type: "value" },
    { id: "gaitSpeed", label: "Speed (m/s)", type: "value" },
    { id: "airborne", label: "In the Air", type: "value" },
  ],
  defaultParams: {
    ...TRANSFORM_DEFAULTS,
    show: "auto", locomotion: "follow", clock: "timeline", speed: 1.2, turnRate: 0, gait: "auto",
    walkGait: "walk", walkStyle: "natural", ...QUADRUPED_NATURAL,
    runSpeed: 5, runGait: "auto", runStyle: "same", ...prefixed("run", QUADRUPED_NATURAL),
    idle: "standing", ...prefixed("idle", QUADRUPED_IDLE),
    jump: 0, jumpStyle: "leap", jumpHeight: QUADRUPED_STATES.leap.height, jumpWindup: QUADRUPED_STATES.leap.windup, ...prefixed("jump", QUADRUPED_JUMP),
    fallStyle: "ready", fallLanding: 1, ...prefixed("fall", QUADRUPED_FALL),
    showFootprints: false,
  },
  paramFields: [
    ...NATIVE_TRANSFORM_PARAM_FIELDS,
    { id: "show", label: "Show and Set", kind: "select", options: [...MOTION_SHOWS], optionLabels: ["As It Moves", "Idle", "Walk", "Run", "Jump", "Fall"], group: "States" },
    { id: "locomotion", label: "Locomotion", kind: "select", options: [...LOCOMOTION], optionLabels: ["Follow the body's motion", "Drive: goes forward on its own", "In Place (treadmill)"], group: "Moves" },
    { id: "clock", label: "Clock", kind: "select", options: ["timeline", "live"], optionLabels: ["Timeline: replayed from frame 0, scrub and export exactly", "Live: real time, moves while paused"], group: "Moves" },
    { id: "speed", label: "Speed (m/s, Drive · In Place · Walk)", kind: "number", step: 0.1, group: "Moves" },
    { id: "turnRate", label: "Turn Rate (°/s, Drive)", kind: "number", step: 5, group: "Moves" },
    { id: "gait", label: "Walk or Run", kind: "select", options: ["auto", "walk", "run"], optionLabels: ["Auto, by speed", "Always walk", "Always run"], group: "Moves" },
    { id: "walkGait", label: "Walks At a", kind: "select", options: WALK_GAITS, optionLabels: WALK_GAITS.map((k) => QUADRUPED_GAITS[k].label), group: "Walk", showIf: only("auto", "walk") },
    pick("walkStyle", "Walks", "Walk", "", styles, only("auto", "walk")),
    ...numbers("Walk", "", only("auto", "walk"), STYLE_LIST),
    { id: "runGait", label: "Runs At a", kind: "select", options: [...RUN_GAITS], optionLabels: ["Trot, then Gallop (auto)", ...RUN_GAITS.slice(1).map((k) => QUADRUPED_GAITS[k as QuadrupedGaitKey].label)], group: "Run", showIf: only("auto", "run") },
    { id: "runSpeed", label: "Speed Shown (m/s)", kind: "number", step: 0.5, group: "Run", showIf: only("run") },
    {
      id: "runStyle", label: "Runs", kind: "select", options: ["same", ...STYLE_KEYS, "custom"], optionLabels: ["As It Walks (same style)", ...STYLE_KEYS.map((k) => QUADRUPED_STYLES[k].label), "Custom"],
      presets: Object.fromEntries(STYLE_KEYS.map((k) => [k, prefixed("run", styleOf(k))])), group: "Run", showIf: only("auto", "run"),
    },
    ...numbers("Run", "run", { show: ["run"], runStyle: [...STYLE_KEYS, "custom"] }, STYLE_LIST),
    pick("idle", "Rests", "Idle", "idle", IDLES, only("auto", "idle")),
    ...numbers("Idle", "idle", only("idle"), [
      ["graze", "Nose in the Grass (0 never · 1 always)", 0.05], ["sit", "Sitting (0–1)", 0.1], ["lie", "Lying (0–1)", 0.1], ["look", "Looks Around (°)", 5],
      ["shift", "Weight Shifting ×", 0.1], ["breath", "Breathing ×", 0.1], ["wag", "Tail Swinging ×", 0.1], ["pace", "Pace ×", 0.1],
    ]),
    { id: "jump", label: "Jump Now (key it, or wire Jump)", kind: "boolean", group: "Jump", showIf: only("auto", "jump") },
    pick("jumpStyle", "Jumps", "Jump", "jump", JUMPS, only("jump")),
    { id: "jumpHeight", label: "Height (m)", kind: "number", step: 0.05, group: "Jump", showIf: only("jump") },
    { id: "jumpWindup", label: "Gathers For (s)", kind: "number", step: 0.02, group: "Jump", showIf: only("jump") },
    ...numbers("Jump", "jump", only("jump"), AIR_LIST),
    pick("fallStyle", "Falls", "Fall", "fall", FALLS, only("fall")),
    ...numbers("Fall", "fall", only("fall"), AIR_LIST),
    { id: "fallLanding", label: "Folds on Landing ×", kind: "number", step: 0.1, group: "Fall", showIf: only("fall", "jump") },
    { id: "showFootprints", label: "Show Footprints", kind: "boolean", group: "Display" },
  ],
  evaluate: (inputs, params, ctx) => {
    const view = viewFor(ctx.nodeId);
    const { group } = view;
    const show = readShow(params.show);
    const locomotion = show !== "auto" ? "inPlace" : LOCOMOTION.includes(params.locomotion as "follow") ? (params.locomotion as (typeof LOCOMOTION)[number]) : "follow";
    let sessions = sessionsOf.get(ctx.nodeId);
    if (!sessions) sessionsOf.set(ctx.nodeId, (sessions = new Map()));
    const session = `${ctx.sessionId ?? ""}|${ctx.evalScope ?? ""}`;
    const previous = sessions.get(session);
    placeGroup(group, inputs, params, ctx.nodeId, ctx.liveEditNodeId);
    // While the gizmo drags a body that walks by itself, the group carries where the walk has taken it as well.
    const base = ctx.nodeId === ctx.liveEditNodeId && previous && locomotion === "drive" ? group.matrix.clone().multiply(previous.root.clone().invert()) : group.matrix.clone();

    const source = inputs.skeleton instanceof THREE.Object3D ? inputs.skeleton : null;
    const data = quadrupedData(source);
    if (!data) {
      drawEmpty(view);
      return { geometry: group, matrix: base, feet: [], joints: [], bones: [], phase: 0, gaitSpeed: 0, airborne: 0 };
    }
    const { skeleton } = data;
    const own = readQuadrupedWay(params);
    const way: QuadrupedWay = show === "auto" ? own : { ...own, mode: show === "run" ? "run" : "walk" };
    const pace = quadrupedPace(skeleton.hipHeight);
    const shownSpeed = show === "walk" ? Math.abs(numberInput(undefined, params.speed, 1.2)) || pace.walk : show === "run" ? Math.abs(numberInput(undefined, params.runSpeed, 5)) || pace.run : 0;
    const period = leapPeriod(own.states.leap);
    const asShown = (at: FrameInput, time: number): FrameInput =>
      show === "auto" ? at : { base: at.base, speed: shownSpeed, turnRate: 0, jump: show === "jump" && time % period > 0.3 && time % period < 0.5, hang: show === "fall" };

    const frame = ctx.currentFrame ?? -1;
    const fps = Number(ctx.fps) > 0 ? Number(ctx.fps) : 0;
    const onTimeline = params.clock !== "live" && frame >= 0 && fps > 0;
    const epoch = ctx.simulationEpoch ?? 0;
    const input = asShown(
      {
        base,
        speed: numberInput(inputs.speed, params.speed, 1.2),
        turnRate: (numberInput(inputs.turnRate, params.turnRate, 0) * Math.PI) / 180,
        jump: numberInput(inputs.jump, params.jump, 0) > 0.5,
        grounded: inputs.grounded === undefined ? undefined : Number(inputs.grounded) > 0.5,
      },
      onTimeline ? frame / fps : ctx.time,
    );
    let state: MotionState;
    let out: MotionOut;
    if (onTimeline) {
      const key = `${data.key}|${locomotion}|${show}|${fps}|${epoch}|${JSON.stringify(way)}`;
      const guess = estimateInput(ctx, params, input);
      ({ state, out } = runTimeline(ctx.nodeId, session, key, frame, fps, input, {
        create: (at, now) => createState(key, 0, skeleton, at.base, now, "graph"),
        clone: cloneState,
        advance: (s, at, dt, now) => advance(s, at, skeleton, way, locomotion, dt, now, 0),
      }, (j, seen) => asShown(guess(j, seen), j / fps)));
    } else {
      const live = motionClock(ctx);
      const key = `${data.key}|${locomotion}`;
      state = previous && previous.key === key && previous.epoch === epoch ? previous : createState(key, epoch, skeleton, base, live.now, live.clock);
      if (state.clock !== live.clock) Object.assign(state, { clock: live.clock, lastTime: null });
      const dt = state.lastTime === null ? 0 : Math.max(0, Math.min(0.1, live.now - state.lastTime));
      state.lastTime = live.now;
      if (show !== "auto") Object.assign(input, asShown(input, live.now));
      out = advance(state, input, skeleton, way, locomotion, dt, live.now, 1 / 30);
    }
    sessions.set(session, state);

    const { result, display } = out;
    group.matrix.copy(display);
    group.matrixWorldNeedsUpdate = true;
    view.update({
      positions: result.positions, bones: bonesOf(skeleton.rig), thickness: data.thickness, color: data.color, jointRadius: data.thickness * 1.3,
      circles: toBoolean(params.showFootprints) ? skeleton.legs.map((leg) => ({ center: result.positions[leg.joints[3]].clone().setY(0.002), radius: 0.06 * skeleton.params.height })) : undefined,
    });
    publishRig(group, parentsOf(skeleton.rig), skeleton.rig.rest, result.positions, display, skeleton.names, undefined, bindPoseOf(source, skeleton.rig.rest));
    group.userData.quadrupedRig = data;
    group.userData.quadrupedWay = own;
    group.updateMatrixWorld(true);
    const world = result.positions.map((p) => p.clone().applyMatrix4(display));
    const { gait, air } = state;
    return {
      geometry: group,
      matrix: display.clone(),
      feet: skeleton.legs.map((leg) => world[leg.joints[3]].clone()),
      joints: world,
      bones: boneMatrices(skeleton.rig, world),
      phase: gait.phase,
      gaitSpeed: result.speed,
      airborne: air.flying ? 1 : 0,
      __quadrupedInfo: {
        show,
        state: air.flying ? (air.fall > 0.5 ? "Falling" : "Jumping") : gait.standing ? "Standing" : QUADRUPED_GAITS[gait.gait].label,
        gait: gait.gait, speed: result.speed, cadence: result.cadence, stride: result.stride, duty: result.duty, froude: result.froude, swing: result.swing,
        hipHeight: skeleton.hipHeight, pace,
      } satisfies QuadrupedInfo,
    };
  },
};
