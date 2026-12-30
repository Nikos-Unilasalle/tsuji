import * as THREE from "three";
import { NodeDefinition, ParamFieldDef } from "../types";
import { SocketDef } from "../sockets";
import { growingSockets } from "../dynamicInputs";
import { landscapeInput, walkGround } from "./gameShared";
import type { HumanSkeleton } from "../ik/skeletons";
import { createNodeCache } from "../nodeCaches";
import { NATIVE_TRANSFORM_PARAM_FIELDS, numberInput } from "./object";
import { toBoolean } from "../sockets";
import { bodyTwist, footPivot, FootRoll, settleHead, solveHuman, turnHead } from "../ik/skeletons";
import { bindPoseOf, publishRig } from "../ik/skinning";
import { idleSwayOffset } from "../ik/bipedStyle";
import { boneMatrices, bonesOf, drawEmpty, HumanRigData, motionClock, parentsOf, placeGroup, TRANSFORM_DEFAULTS, viewFor } from "./rig";
import { armWave, BodyMetrics, bodyMetrics, GaitSolution, GaitStyle, GRAVITY, NATURAL_STYLE, pelvisMotion, preferredSpeed, solveGait, strideSink, wantsToRun } from "../ik/gaitModel";
import { GAIT_PRESET_KEYS, GAIT_PRESETS, GaitMode, GaitPresetKey, presetStyle } from "../ik/gaitPresets";
import { BipedGaitState, createBipedGait, stepBipedGait } from "../ik/bipedGait";
import { ClipGaits, clipId, clipShares, clipStride, paceByClips, readClipWire, strideByClips } from "../ik/clipGait";
import { setNodeIssues } from "../nodeIssues";
import { blendPose, HumanPose, PoseParts, readHumanPose, readPoseWire } from "../ik/humanPose";
import {
  MOTION_SHOWS, airBiped, BIPED_FALL, BIPED_IDLE, BIPED_IDLE_PLAIN, BIPED_JUMP, createAir, DEFAULT_LEAP, idleLook, layPose, leapPeriod, readShow, standBiped, stepAir,
  type AirState, type BipedAirPose, type BipedIdle, type BipedStates, type LeapStyle,
} from "../ik/motionStates";
import { estimateInput, lerpMatrix, measureMotion, runTimeline, takeMotion, type FrameInput, type MotionTrack } from "./motionReplay";
import { readRouteMarks } from "../ik/route";
import { marksWithWalkSpeeds, readSavedWalks, routeWalkSchedule } from "./bipedWalks";
import { holdRoutePose, readRoutePoints, routeBodyAt, RouteHandleContext, routeGuides, routeHandleContext, routeHandlePatch, routePlanFor } from "./bipedRoute";
import { armPose, buildGaitGuides, GAIT_HANDLE_AXES, HANDLE_COLORS, GaitHandleContext, gaitHandlePatch, handleContextFor } from "./bipedHandles";

/**
 * Biped Motion: walks (or runs) a Human Skeleton from equations — see
 * gaitModel.ts for the physics, bipedGait.ts for the feet, bipedHandles.ts
 * for the viewport handles that edit it.
 *
 * Every style parameter is relative to the natural gait of the wired
 * skeleton: its hip height sets the stride and cadence (Froude scaling), its
 * hip width the step width and sway, its arm length the hand's arc. So a
 * fresh node already walks right for whatever proportions it is given, and
 * the presets carry over to any body.
 *
 * Locomotion:
 * - **Follow** — the body goes where the node's pose puts it (its transform,
 *   a gizmo drag, a Follow Path upstream); the gait reads the speed, turn
 *   rate and acceleration off that motion.
 * - **Drive** — the node walks itself forward at Speed, turning at Turn Rate.
 * - **In Place** — the same, on a treadmill: the body stays put, the feet
 *   slide back under it (loops, game cycles).
 *
 * Clock: on the Timeline (the default) the walk is a function of the frame —
 * replayed in fixed steps from frame 0 and kept frame by frame, so scrubbing,
 * looping and exporting all give the same walk (see runTimeline). Live runs on
 * the wall clock instead, like Polypede Motion, and keeps walking while paused:
 * for dragging the body around by hand. Either resets with Reset Simulations.
 */

const STYLE_KEYS = Object.keys(NATURAL_STYLE) as (keyof GaitStyle)[];

const FIXED_INPUTS: SocketDef[] = [
  { id: "skeleton", label: "Skeleton", type: "geometry", owns: true },
  { id: "matrix", label: "Matrix", type: "matrix" },
  { id: "speed", label: "Speed (m/s)", type: "value" },
  { id: "turnRate", label: "Turn Rate (°/s)", type: "value" },
  { id: "influence", label: "Influence", type: "value" },
  { id: "jump", label: "Jump", type: "value" },
  { id: "grounded", label: "On the Ground", type: "value" },
  { id: "walkClip", label: "Walk Clip", type: "list" },
  { id: "runClip", label: "Run Clip", type: "list" },
  { id: "idlePose", label: "Idle Pose", type: "list" },
  { id: "jumpPose", label: "Jump Pose", type: "list" },
  { id: "fallPose", label: "Fall Pose", type: "list" },
  { id: "velocity", label: "Velocity (when it is known)", type: "vector" },
  { id: "ground", label: "Ground", type: "any" },
];
const poseSocket = (i: number): SocketDef => ({ id: `pose${i}`, label: `Pose ${i + 1}`, type: "list" });
const LOCOMOTION = ["follow", "drive", "inPlace", "route"] as const;

/** How a wired Biped Motion walks, on its geometry's userData: whoever moves the body itself (a game's Player) walks it the same way. */
export interface PublishedGait {
  style: GaitStyle;
  mode: GaitMode;
  transitionFroude: number;
  /** Its own way of running, where it has one. */
  run?: GaitStyle;
  states: BipedStates;
  /** Recorded ways of walking and running, over its own. */
  clips?: ClipGaits;
}

type Locomotion = (typeof LOCOMOTION)[number];

interface BipedState extends MotionTrack {
  key: string;
  epoch: number;
  gait: BipedGaitState;
  lastTime: number | null;
  clock: "wall" | "graph";
  running: boolean;
  runBlend: number;
  /** Whole strides so far: a clip may hold several. */
  strides: number;
  /** Eases 0 (standing) ↔ 1 (in stride): the gait's pelvis and arm motion fade in and out with it. */
  motion: number;
  drop: number;
  /** Drive / In Place: where the walk has taken the body, in the node's own space. */
  rootPos: THREE.Vector3;
  rootYaw: number;
  rootMatrix: THREE.Matrix4;
  /** Played: the body last frame. */
  lastBase?: THREE.Matrix4;
  air: AirState;
}

const bipedStates = createNodeCache<Map<string, BipedState>>();

/** What the viewport reads to place the handles and fill the HUD. */
const handleContexts = createNodeCache<GaitHandleContext>();
const routeContexts = createNodeCache<RouteHandleContext>();

/** Which handles the viewport shows: the route's, or the gait's. */
function handleSetOf(params: Record<string, unknown>): "gait" | "route" {
  if (params.handleSet === "gait" || params.handleSet === "route") return params.handleSet;
  return params.locomotion === "route" ? "route" : "gait";
}

export function readGaitStyle(params: Record<string, unknown>): GaitStyle {
  const style = { ...NATURAL_STYLE };
  for (const key of STYLE_KEYS) style[key] = numberInput(undefined, params[key], NATURAL_STYLE[key]);
  return style;
}

/** Where a run of its own keeps its style: `stride` → `runStride`. */
export const runKey = (key: string) => `run${key[0].toUpperCase()}${key.slice(1)}`;

/** The run's own style, or null while it runs the way it walks. */
export function readRunStyle(params: Record<string, unknown>): GaitStyle | null {
  if (!params.runStyle || params.runStyle === "same") return null;
  const style = { ...NATURAL_STYLE };
  for (const key of STYLE_KEYS) style[key] = numberInput(undefined, params[runKey(key)], NATURAL_STYLE[key]);
  return style;
}

const asRun = (style: GaitStyle) => Object.fromEntries(STYLE_KEYS.map((key) => [runKey(key), style[key]]));
const RUN_PRESETS = (Object.keys(GAIT_PRESETS) as GaitPresetKey[]).filter((k) => !["stroll", "tiptoe", "march", "catwalk"].includes(k));

/** What a preset of the idle, the jump or the fall writes: `{ breath: 1 }` → `{ idleBreath: 1 }`. */
const prefixed = (prefix: string, values: object) => Object.fromEntries(Object.entries(values).map(([k, v]) => [`${prefix}${k[0].toUpperCase()}${k.slice(1)}`, v]));

const IDLES: Record<string, { label: string; idle: BipedIdle }> = {
  relaxed: { label: "Relaxed", idle: BIPED_IDLE },
  still: { label: "Still", idle: BIPED_IDLE_PLAIN },
  alert: { label: "On the Alert", idle: { breath: 0.8, shift: 0.15, arms: 0.4, look: 38, pace: 1.7 } },
  bored: { label: "Bored", idle: { breath: 0.8, shift: 1.6, arms: 1.8, look: 26, pace: 0.7 } },
  winded: { label: "Out of Breath", idle: { breath: 4, shift: 0.4, arms: 0.8, look: 4, pace: 2.1 } },
};
const JUMPS: Record<string, { label: string; pose: BipedAirPose }> = {
  stride: { label: "Stride", pose: BIPED_JUMP },
  tuck: { label: "Tuck", pose: { arms: 0.45, knees: 2.1, split: 0.1, lean: 14, flail: 0 } },
  reach: { label: "Arms Up", pose: { arms: 1, knees: 0.3, split: 0.35, lean: -4, flail: 0 } },
  leap: { label: "Great Leap", pose: { arms: 0.62, knees: 1, split: 2, lean: 10, flail: 0 } },
};
const FALLS: Record<string, { label: string; pose: BipedAirPose }> = {
  balance: { label: "Balancing", pose: BIPED_FALL },
  panic: { label: "Panic", pose: { arms: 0.85, knees: 0.8, split: 1, lean: 12, flail: 1.2 } },
  dive: { label: "Skydive", pose: { arms: 0.6, knees: 0.5, split: 0, lean: 55, flail: 0 } },
  feet: { label: "Feet First", pose: { arms: 0.6, knees: 0.12, split: 0.1, lean: 0, flail: 0.1 } },
};

const readSet = <T extends object>(params: Record<string, unknown>, prefix: string, fallback: T): T =>
  Object.fromEntries(Object.entries(prefixed(prefix, fallback)).map(([id, v], i) => [Object.keys(fallback)[i], numberInput(undefined, params[id], v as number)])) as T;

export function readBipedStates(params: Record<string, unknown>): BipedStates {
  const leap: LeapStyle = {
    height: Math.max(0, numberInput(undefined, params.jumpHeight, DEFAULT_LEAP.height)),
    windup: Math.max(0, Math.min(2, numberInput(undefined, params.jumpWindup, DEFAULT_LEAP.windup))),
    landing: Math.max(0, numberInput(undefined, params.fallLanding, DEFAULT_LEAP.landing)),
  };
  return { idle: readSet(params, "idle", BIPED_IDLE_PLAIN), leap, jump: readSet(params, "jump", BIPED_JUMP), fall: readSet(params, "fall", BIPED_FALL) };
}

const presetParams = Object.fromEntries(
  GAIT_PRESET_KEYS.map((key) => [key, { ...presetStyle(key), gait: GAIT_PRESETS[key].gait, speed: GAIT_PRESETS[key].speed }]),
);

const WALK_SHOWN = { show: ["auto", "walk"] };
const RUN_SHOWN = { show: ["run"], runStyle: [...RUN_PRESETS, "custom"] };
const select = (id: string, label: string, group: string, prefix: string, sets: Record<string, { label: string; values: object }>): ParamFieldDef => ({
  id,
  label,
  kind: "select",
  options: [...Object.keys(sets), "custom"],
  optionLabels: [...Object.values(sets).map((v) => v.label), "Custom"],
  presets: Object.fromEntries(Object.entries(sets).map(([k, v]) => [k, prefixed(prefix, v.values)])),
  group,
  showIf: { show: [group.toLowerCase()] },
});
const airFields = (prefix: "jump" | "fall", group: string): ParamFieldDef[] =>
  ([
    ["Arms", "Arms (0 hanging · 0.5 out · 1 up)", 0.05],
    ["Knees", "Knees Up ×", 0.1],
    ["Split", "Legs Apart ×", 0.1],
    ["Lean", "Lean (°)", 1],
    ["Flail", "Arms Wheeling", 0.1],
  ] as const).map(([k, label, step]) => ({ id: `${prefix}${k}`, label, kind: "number", step, group, showIf: { show: [prefix] } }));

/** One group per state: which one is open follows what is shown, so the panel is about one thing at a time. */
const STATE_FIELDS: ParamFieldDef[] = [
  select("idle", "Stands", "Idle", "idle", Object.fromEntries(Object.entries(IDLES).map(([k, v]) => [k, { label: v.label, values: v.idle }]))),
  ...([
    ["idleBreath", "Breathing ×", 0.1],
    ["idleShift", "Weight from Leg to Leg ×", 0.1],
    ["idleArms", "Hands Drifting ×", 0.1],
    ["idleLook", "Looks Around (°)", 2],
    ["idlePace", "Pace ×", 0.1],
  ] as const).map(([id, label, step]): ParamFieldDef => ({ id, label, kind: "number", step, group: "Idle", showIf: { show: ["idle"] } })),
  {
    id: "runStyle",
    label: "Runs Like",
    kind: "select",
    options: ["same", ...RUN_PRESETS, "custom"],
    optionLabels: ["It Walks (same style)", ...RUN_PRESETS.map((k) => GAIT_PRESETS[k].label), "Custom"],
    presets: Object.fromEntries(RUN_PRESETS.map((k) => [k, asRun(presetStyle(k))])),
    group: "Run",
    showIf: { show: ["auto", "run"] },
  },
  select("jumpStyle", "Jumps", "Jump", "jump", Object.fromEntries(Object.entries(JUMPS).map(([k, v]) => [k, { label: v.label, values: v.pose }]))),
  { id: "jump", label: "Jump Now (key it, or wire Jump)", kind: "boolean", group: "Jump", showIf: { show: ["auto", "jump"] } },
  { id: "jumpHeight", label: "Height (m)", kind: "number", step: 0.05, group: "Jump", showIf: { show: ["jump"] } },
  { id: "jumpWindup", label: "Gathers For (s)", kind: "number", step: 0.02, group: "Jump", showIf: { show: ["jump"] } },
  ...airFields("jump", "Jump"),
  select("fallStyle", "Falls", "Fall", "fall", Object.fromEntries(Object.entries(FALLS).map(([k, v]) => [k, { label: v.label, values: v.pose }]))),
  ...airFields("fall", "Fall"),
  { id: "fallLanding", label: "Folds on Landing ×", kind: "number", step: 0.1, group: "Fall", showIf: { show: ["fall", "jump"] } },
];

const STYLE_FIELDS: ParamFieldDef[] = [
  { id: "stride", label: "Stride ×", kind: "number", step: 0.05, group: "Steps" },
  { id: "contact", label: "Ground Contact ± (duty factor)", kind: "number", step: 0.02, group: "Steps" },
  { id: "stepWidth", label: "Step Width × (0 = one line)", kind: "number", step: 0.05, group: "Steps" },
  { id: "clearance", label: "Foot Lift ×", kind: "number", step: 0.05, group: "Steps" },
  { id: "swingPeak", label: "Lift Timing (0 early · 1 late)", kind: "number", step: 0.05, group: "Steps" },
  { id: "kneeOut", label: "Knees Out (°)", kind: "number", step: 2, group: "Steps" },
  { id: "heelStrike", label: "Heel Strike × (toes up landing, − on the ball)", kind: "number", step: 0.1, group: "Feet" },
  { id: "heelLift", label: "Heel Lift × (push-off)", kind: "number", step: 0.1, group: "Feet" },
  { id: "heelTime", label: "Heel Up Time × (share of stance)", kind: "number", step: 0.1, group: "Feet" },
  { id: "toeBend", label: "Toe Bend Max (°)", kind: "number", step: 5, group: "Feet" },
  { id: "limp", label: "Limp (right leg)", kind: "number", step: 0.05, group: "Steps" },
  { id: "crouch", label: "Crouch (share of hip height)", kind: "number", step: 0.02, group: "Pelvis" },
  { id: "bob", label: "Vertical Bob ×", kind: "number", step: 0.05, group: "Pelvis" },
  { id: "sway", label: "Side Sway ×", kind: "number", step: 0.05, group: "Pelvis" },
  { id: "pelvisTurn", label: "Pelvis Rotation ×", kind: "number", step: 0.1, group: "Pelvis" },
  { id: "pelvisDrop", label: "Hip Drop ×", kind: "number", step: 0.1, group: "Pelvis" },
  { id: "lean", label: "Lean (°)", kind: "number", step: 1, group: "Torso & Arms" },
  { id: "leanResponse", label: "Lean into Speed & Turns ×", kind: "number", step: 0.1, group: "Torso & Arms" },
  { id: "headStabilize", label: "Head Stabilize (0..1)", kind: "number", step: 0.05, group: "Torso & Arms" },
  { id: "armSwing", label: "Arm Swing ×", kind: "number", step: 0.05, group: "Torso & Arms" },
  { id: "armBend", label: "Elbow Bend (0..1)", kind: "number", step: 0.05, group: "Torso & Arms" },
  { id: "armForward", label: "Arms Forward (°)", kind: "number", step: 5, group: "Torso & Arms" },
  { id: "armSpread", label: "Arms Out (°)", kind: "number", step: 2, group: "Torso & Arms" },
  { id: "forearmOut", label: "Forearms Out (°)", kind: "number", step: 5, group: "Torso & Arms" },
];

/** Params of the gait before it was modelled: the reactive circle walk's keys, with their old defaults. */
const LEGACY = { stepRadius: 0.26, stepDuration: 0.34, stepHeight: 0.12, overshoot: 0.8, stanceWidth: 1, pelvisBob: 0.03, maxPelvisDrop: 0.08, toeOff: 0.08, hipSway: 0.035 };

function upgradeParams(saved: Record<string, unknown>): Record<string, unknown> {
  // Made before the idle was something to set: it goes on standing as it did.
  const params = "idleBreath" in saved ? saved : { ...saved, idle: "still", ...prefixed("idle", BIPED_IDLE_PLAIN) };
  if (!Object.keys(LEGACY).some((k) => k in params)) return params;
  const old = (k: keyof typeof LEGACY) => numberInput(undefined, params[k], LEGACY[k]);
  const next: Record<string, unknown> = { ...params };
  for (const k of Object.keys(LEGACY)) delete next[k];
  next.stride = old("stepRadius") / LEGACY.stepRadius;
  next.clearance = old("stepHeight") / LEGACY.stepHeight;
  next.stepWidth = old("stanceWidth");
  next.bob = old("pelvisBob") / LEGACY.pelvisBob;
  next.sway = old("hipSway") / LEGACY.hipSway;
  next.heelLift = old("toeOff") / LEGACY.toeOff;
  // Arm Swing was hand travel per metre of stride (0.6), Lean metres per m/s (0.08), Speed a 0..1 style.
  next.armSwing = numberInput(undefined, params.armSwing, 0.6) / 0.6;
  next.leanResponse = numberInput(undefined, params.lean, 0.08) / 0.08;
  next.lean = 0;
  next.gait = numberInput(undefined, params.speed, 0.5) >= 0.85 ? "run" : "auto";
  next.speed = 1.3;
  return next;
}

export const RIG_BIPED_MOTION_NODE: NodeDefinition = {
  type: "rig/biped-motion",
  label: "Biped Motion",
  category: "rig",
  inputs: [...FIXED_INPUTS, poseSocket(0)],
  // As many poses as are wired: each a Biped Pose's Pose output, for a route stop to hold.
  dynamicInputs: (connections) => [...FIXED_INPUTS, ...growingSockets(connections, "pose", poseSocket)],
  outputs: [
    { id: "geometry", label: "Geometry", type: "geometry" },
    { id: "matrix", label: "Body Matrix", type: "matrix" },
    { id: "feet", label: "Feet", type: "list" },
    { id: "joints", label: "Joints", type: "list" },
    { id: "bones", label: "Bone Matrices", type: "list" },
    { id: "phase", label: "Stride Phase", type: "value" },
    { id: "gaitSpeed", label: "Speed (m/s)", type: "value" },
    { id: "airborne", label: "In the Air", type: "value" },
    { id: "footfall", label: "Footfall", type: "value" },
  ],
  defaultParams: {
    ...TRANSFORM_DEFAULTS,
    preset: "natural",
    influence: 1,
    clock: "timeline",
    locomotion: "follow",
    route: [],
    routeMarks: [],
    myWalks: [],
    runSpeed: 2.8,
    handleSet: "auto",
    speed: 1.3,
    turnRate: 0,
    gait: "auto",
    transitionFroude: 0.5,
    ...NATURAL_STYLE,
    show: "auto",
    runStyle: "same",
    ...asRun(presetStyle("jog")),
    idle: "relaxed",
    ...prefixed("idle", BIPED_IDLE),
    jump: 0,
    jumpStyle: "stride",
    jumpHeight: DEFAULT_LEAP.height,
    jumpWindup: DEFAULT_LEAP.windup,
    ...prefixed("jump", BIPED_JUMP),
    fallStyle: "balance",
    fallLanding: DEFAULT_LEAP.landing,
    ...prefixed("fall", BIPED_FALL),
    showGuides: true,
    showCircles: false,
    showControls: false,
  },
  paramFields: [
    ...NATIVE_TRANSFORM_PARAM_FIELDS,
    {
      id: "show",
      label: "Show and Set",
      kind: "select",
      options: [...MOTION_SHOWS],
      optionLabels: ["As It Moves", "Idle", "Walk", "Run", "Jump", "Fall"],
      group: "States",
    },
    {
      id: "preset",
      label: "Walks Like",
      kind: "select",
      options: [...GAIT_PRESET_KEYS, "custom"],
      optionLabels: [...GAIT_PRESET_KEYS.map((k) => GAIT_PRESETS[k].label), "Custom"],
      presets: presetParams,
      group: "Gait",
      showIf: WALK_SHOWN,
    },
    { id: "influence", label: "Influence (over the pose wired in)", kind: "number", step: 0.05, percent: true, group: "Gait" },
    {
      id: "locomotion",
      label: "Locomotion",
      kind: "select",
      options: [...LOCOMOTION],
      optionLabels: ["Follow the body's motion", "Drive: walk forward on its own", "In Place (treadmill)", "Route: walk the route drawn in the viewport"],
      group: "Gait",
    },
    {
      id: "clock",
      label: "Clock",
      kind: "select",
      options: ["timeline", "live", "scene"],
      optionLabels: ["Timeline: replayed from frame 0, scrub and export exactly", "Live: real time, walks while paused (drag the body around)", "Played: goes with the scene, for a body someone plays"],
      group: "Gait",
    },
    { id: "speed", label: "Speed (m/s, Drive · In Place)", kind: "number", step: 0.1, group: "Gait" },
    { id: "turnRate", label: "Turn Rate (°/s, Drive)", kind: "number", step: 5, group: "Gait" },
    { id: "runSpeed", label: "Run Speed (m/s, Route)", kind: "number", step: 0.1, group: "Gait" },
    {
      id: "handleSet",
      label: "Handles",
      kind: "select",
      options: ["auto", "gait", "route"],
      optionLabels: ["Auto (the route's in Route, else the gait's)", "Gait", "Route"],
      group: "Display",
    },
    { id: "gait", label: "Gait", kind: "select", options: ["auto", "walk", "run"], optionLabels: ["Auto (walk, run past the transition)", "Always walk", "Always run"], group: "Gait" },
    { id: "transitionFroude", label: "Walk → Run at Froude", kind: "number", step: 0.05, group: "Gait" },
    ...STATE_FIELDS,
    ...STYLE_FIELDS.map((f): ParamFieldDef => ({ ...f, showIf: WALK_SHOWN })),
    ...STYLE_FIELDS.map((f): ParamFieldDef => ({ ...f, id: runKey(f.id), showIf: RUN_SHOWN })),
    { id: "showGuides", label: "Show Gait Handles & Guides", kind: "boolean", group: "Display" },
    { id: "showCircles", label: "Show Footprints", kind: "boolean", group: "Display" },
    { id: "showControls", label: "Show IK Controls", kind: "boolean", group: "Display" },
  ],
  upgradeParams,
  paramHandleAxes: (index, params) => (handleSetOf(params) === "route" ? ["x", "z"] : (GAIT_HANDLE_AXES[index] ?? ["x", "y", "z"])),
  paramHandles: (index, position, params, nodeId) => {
    if (handleSetOf(params) === "route") {
      const route = routeContexts.get(nodeId);
      return route ? routeHandlePatch(route, index, position) : null;
    }
    const context = handleContexts.get(nodeId);
    const running = readShow(params.show) === "run";
    if (running) {
      const style = readRunStyle(params) ?? readGaitStyle(params);
      const change = context ? gaitHandlePatch(context, index, position, style) : null;
      if (!change) return null;
      const changed = Object.fromEntries(Object.entries(change).filter(([k]) => (STYLE_KEYS as string[]).includes(k)));
      // A handle pulled on the run gives it a style of its own, the walk's to begin with.
      return { runStyle: "custom", ...asRun({ ...style, ...changed }) };
    }
    const patch = context ? gaitHandlePatch(context, index, position, readGaitStyle(params)) : null;
    // Tweaking a saved walk keeps it selected, so ↻ can update it.
    if (patch && String(params.preset ?? "").startsWith("mine:")) delete patch.preset;
    return patch;
  },
  evaluate: (inputs, params, ctx) => {
    const view = viewFor(ctx.nodeId);
    const group = view.group;
    // Looking at one state plays it on the spot, whatever moves the body the rest of the time.
    const show = readShow(params.show);
    const locomotion: Locomotion = show !== "auto" ? "inPlace" : LOCOMOTION.includes(params.locomotion as Locomotion) ? (params.locomotion as Locomotion) : "follow";
    const driven = locomotion !== "follow";

    let sessions = bipedStates.get(ctx.nodeId);
    if (!sessions) {
      sessions = new Map();
      bipedStates.set(ctx.nodeId, sessions);
    }
    const sessionKey = `${ctx.sessionId ?? ""}|${ctx.evalScope ?? ""}`;
    const previous = sessions.get(sessionKey);
    // While the gizmo drags a driven body, the group carries base × root: take the root back off.
    const dragging = ctx.nodeId === ctx.liveEditNodeId;
    placeGroup(group, inputs, params, ctx.nodeId, ctx.liveEditNodeId);
    const base = dragging && previous && (locomotion === "drive" || locomotion === "route") ? group.matrix.clone().multiply(previous.rootMatrix.clone().invert()) : group.matrix.clone();

    const source = inputs.skeleton instanceof THREE.Object3D ? inputs.skeleton : null;
    const data = source?.userData.humanRig as HumanRigData | undefined;
    if (!data) {
      drawEmpty(view);
      handleContexts.delete(ctx.nodeId);
      return { geometry: group, matrix: base, feet: [], joints: [], bones: [], phase: 0, gaitSpeed: 0, airborne: 0, footfall: 0 };
    }
    const { skeleton } = data;
    const rc = skeleton.relaxedControls;
    const metrics = bodyMetrics(skeleton);
    const runStyle = readRunStyle(params);
    const style = readGaitStyle(params);
    const states = readBipedStates(params);
    // The walk does not depend on them, and they may move at every frame: they stay out of what it is replayed for.
    const { idle, leap, jump, fall } = states;
    const wiredPose = (id: string) => readPoseWire(inputs[id], skeleton.relaxedControls);
    const clips: ClipGaits = { walk: readClipWire(inputs.walkClip), run: readClipWire(inputs.runClip) };
    setNodeIssues(ctx.nodeId, clipIssues(inputs, clips));
    states.idlePose = wiredPose("idlePose");
    states.jumpPose = wiredPose("jumpPose");
    states.fallPose = wiredPose("fallPose");
    const ankleY = rc[4].y;

    const epoch = ctx.simulationEpoch ?? 0;
    const cfg: AdvanceConfig = {
      data,
      metrics,
      style,
      locomotion,
      mode: show !== "auto" ? (show === "run" ? "run" : "walk") : params.gait === "walk" || params.gait === "run" ? params.gait : "auto",
      transitionFroude: numberInput(undefined, params.transitionFroude, 0.5),
      run: runStyle ?? undefined,
      states,
      clips,
    };
    const shownSpeed = show === "walk" ? numberInput(undefined, params.speed, 1.3) || 1.3 : show === "run" ? numberInput(undefined, params.runSpeed, 2.8) || 2.8 : 0;
    const driveSpeed = show !== "auto" ? shownSpeed : numberInput(inputs.speed, params.speed, 1.3);
    const turnRate = show !== "auto" ? 0 : (numberInput(inputs.turnRate, params.turnRate, 0) * Math.PI) / 180;
    const frame = ctx.currentFrame ?? -1;
    const fps = Number(ctx.fps) > 0 ? Number(ctx.fps) : 0;
    const played = params.clock === "scene";
    const onTimeline = params.clock !== "live" && !played && frame >= 0 && fps > 0;

    // Route: the body is wherever the planned route has it at this time — a pure function of it.
    const baseScale = new THREE.Vector3().setFromMatrixScale(base);
    const baseUnit = Math.max(1e-6, (baseScale.x + baseScale.y + baseScale.z) / 3);
    const routePoints = readRoutePoints(params.route);
    const routeMarks = readRouteMarks(params.routeMarks);
    // Walk / Run marks may hand over to another walk — a preset or one saved on the node — whose speed they take unless they set one.
    const savedWalks = readSavedWalks(params.myWalks);
    const hipWorld = metrics.hipHeight * baseUnit;
    const plannedMarks = marksWithWalkSpeeds(routeMarks, savedWalks, hipWorld).map((m) => ({ ...m, speed: (Number(m.speed) || 0) / baseUnit }));
    const plan =
      locomotion === "route"
        ? routePlanFor(ctx.nodeId, routePoints, plannedMarks, Math.abs(driveSpeed) / baseUnit, Math.abs(numberInput(undefined, params.runSpeed, 2.8)) / baseUnit)
        : null;
    const walkAt = plan ? routeWalkSchedule(routeMarks, plan.markTimes, style, savedWalks, hipWorld) : null;
    const routeInput = (time: number): FrameInput => {
      const at = routeBodyAt(plan!, time);
      const walk = walkAt!(time);
      return { base, speed: at.sample.speed * baseUnit, turnRate: at.yawRate, root: at.matrix, style: walk.style, styleKey: walk.key };
    };
    const routeTime = onTimeline ? frame / fps : ctx.time;
    const period = leapPeriod(states.leap);
    const asShown = (at: FrameInput, time: number): FrameInput =>
      show === "auto"
        ? at
        : { base: at.base, speed: shownSpeed, turnRate: 0, jump: show === "jump" && time % period > 0.3 && time % period < 0.5, hang: show === "fall" };
    const asked = {
      jump: numberInput(inputs.jump, params.jump, 0) > 0.5,
      grounded: inputs.grounded === undefined ? undefined : Number(inputs.grounded) > 0.5,
    };
    const input: FrameInput = plan ? { ...routeInput(routeTime), ...asked } : asShown({ base, speed: driveSpeed, turnRate, ...asked }, routeTime);
    const routeNow = plan ? plan.sample(routeTime) : null;
    let out: AdvanceOut;
    let state: BipedState;
    let now: number;
    let footfall = 0;
    if (onTimeline) {
      const routeKey = plan ? JSON.stringify([routePoints.map((p) => [p.x, p.z]), routeMarks, driveSpeed, params.runSpeed, savedWalks]) : "";
      const simKey = `${data.key}|${locomotion}|${fps}|${JSON.stringify([style, runStyle, { idle, leap, jump, fall }, show])}|${cfg.mode}|${cfg.transitionFroude}|${clipId(clips.walk)},${clipId(clips.run)}|${epoch}|${routeKey}`;
      const guess = estimateInput(ctx, params, input);
      const estimate = plan
        ? (j: number, seen: Map<number, FrameInput>) => ({ ...guess(j, seen), ...routeInput(j / fps) })
        : (j: number, seen: Map<number, FrameInput>) => asShown(guess(j, seen), j / fps);
      const run = runTimeline(ctx.nodeId, `${ctx.sessionId ?? ""}|${ctx.evalScope ?? ""}`, simKey, frame, fps, input, {
        create: (at, time) => createState(simKey, 0, at.base, rc, ankleY, time, "graph", cfg.mode === "run"),
        clone: cloneState,
        advance: (st, at, dt, time) => advance(st, at, cfg, dt, time, 0),
      }, estimate);
      out = run.out;
      state = run.state;
      now = frame / fps;
    } else if (played) {
      // Whoever moves the body does it as it goes: nothing to replay, and a frame is stepped once.
      now = ctx.time ?? 0;
      const stateKey = `${data.key}|${locomotion}|scene`;
      const goesOn = previous && previous.key === stateKey && previous.epoch === epoch && previous.lastTime !== null && now >= previous.lastTime && ctx.simulationRun !== false;
      state = goesOn ? previous : createState(stateKey, epoch, base, rc, ankleY, now, "graph", params.gait === "run");
      sessions.set(sessionKey, state);
      const dt = state.lastTime === null ? 0 : Math.min(0.1, now - state.lastTime);
      const from = state.lastBase ?? base;
      const known = inputs.velocity instanceof THREE.Vector3 ? inputs.velocity : null;
      const ahead = (m: THREE.Matrix4) => Math.atan2(m.elements[8], m.elements[10]);
      const turned = ahead(base) - ahead(from);
      const motion = known ? { velocity: known, yawRate: dt > 0 ? Math.atan2(Math.sin(turned), Math.cos(turned)) / dt : 0 } : undefined;
      cfg.ground = walkGround(landscapeInput(inputs.ground), new THREE.Vector3().setFromMatrixPosition(base)) ?? undefined;
      // Put somewhere else: it stands there, it did not walk there.
      const jumped = new THREE.Vector3().setFromMatrixPosition(from).distanceTo(new THREE.Vector3().setFromMatrixPosition(base)) > Math.max(0.5, 20 * dt);
      if (jumped) state = Object.assign(state, createState(stateKey, epoch, base, rc, ankleY, now, "graph", state.running));
      const count = Math.max(1, Math.ceil(dt / WALK_STEP - 1e-6));
      for (let i = 1; ; i++) {
        const swinging = state.gait.feet.map((f) => f.inSwing && !f.skip);
        const at = i === count || jumped ? base : lerpMatrix(from, base, i / count);
        out = advance(state, { ...input, base: at, motion }, cfg, dt / count, now - dt * (1 - i / count), 0);
        if (!state.air.flying && state.gait.feet.some((f, s) => swinging[s] && !f.inSwing)) footfall = 1;
        if (i >= count) break;
      }
      state.lastTime = now;
      state.lastBase = base.clone();
    } else {
      const live = motionClock(ctx);
      now = live.now;
      const stateKey = `${data.key}|${locomotion}`;
      state = previous && previous.key === stateKey && previous.epoch === epoch ? previous : createState(stateKey, epoch, base, rc, ankleY, now, live.clock, params.gait === "run");
      sessions.set(sessionKey, state);
      if (state.clock !== live.clock) {
        state.clock = live.clock;
        state.lastTime = null;
      }
      // Clamped: a tab in the background or a stalled frame must not take a whole stride at once.
      const dt = state.lastTime === null ? 0 : Math.max(0, Math.min(0.1, now - state.lastTime));
      state.lastTime = now;
      out = advance(state, input, cfg, dt, now, 1 / 30);
    }
    const { body, display, sol, stepped, speedSk, unit } = out;
    const active = stepped.active;
    const phase = state.gait.phase;
    group.matrix.copy(display);
    group.matrixWorldNeedsUpdate = true;
    const toLocal = body.clone().invert();

    const gaitPose = out.gaitPose;
    // Influence: how much of the walk goes over the pose wired in (a Human Skeleton's, or a Biped Pose's).
    const influence = Math.max(0, Math.min(1, numberInput(inputs.influence, params.influence, 1)));
    const upstream = readHumanPose(source) ?? { controls: skeleton.relaxedControls, pelvisRotation: new THREE.Quaternion() };
    const walked = influence >= 1 ? gaitPose : blendPose(upstream, gaitPose, () => influence, influence);
    // A stop on the route holding a pose eases into it and out again.
    const pose =
      routeNow && routeNow.holding >= 0
        ? holdRoutePose(ctx.nodeId, skeleton, data.key, walked, readHumanPose(source), wiredPoses(inputs, skeleton), routeMarks[routeNow.holding], routeNow.poseWeight)
        : walked;
    const positions = solveHuman(skeleton, pose.controls, { armPull: data.armPull, ...data.solver, pelvisRotation: pose.pelvisRotation, feet: pose.feet, chestTurn: pose.turns?.chest });
    // A clip or a pose says where its own head goes.
    if (!pose.turns) settleHead(skeleton, positions, state.motion * (1 - state.air.air) * influence);
    const glance = states.idlePose ? 0 : idleLook(states.idle, now, (1 - state.motion) * (1 - state.air.air) * influence);
    const twist = pose.turns
      ? bodyTwist(skeleton, positions, { ...pose.turns, look: pose.turns.look + glance }, pose.pelvisRotation)
      : Math.abs(glance) > 1e-4
        ? turnHead(skeleton, positions, new THREE.Vector3(0, glance, 0)).twist
        : undefined;

    // Handles and guides at a reference speed: the walk as it is now, or the one it would be at its usual pace.
    const refSpeed = driven ? Math.abs(driveSpeed) / unit : Math.max(speedSk, preferredSpeed(metrics) / Math.sqrt(unit));
    const refStyle = show === "run" && runStyle ? runStyle : style;
    const refSol = solveGait(metrics, refStyle, refSpeed, state.runBlend, unit);
    const handleContext = handleContextFor(skeleton, metrics, refStyle, refSol, unit);
    handleContexts.set(ctx.nodeId, handleContext);
    // The handles draw a stride: there is none to draw standing or in the air.
    const strides = show === "auto" || show === "walk" || show === "run";
    const showGuides = strides && (params.showGuides === undefined ? true : toBoolean(params.showGuides));
    const routeHandles = handleSetOf(params) === "route";
    const routeContext = routeHandles ? routeHandleContext(routePoints, routeMarks, plan ?? routePlanFor(ctx.nodeId, routePoints, routeMarks, 1, 1), base, display) : null;
    if (routeContext) routeContexts.set(ctx.nodeId, routeContext);
    else routeContexts.delete(ctx.nodeId);
    const routeDrawn = routeContext && showGuides ? routeGuides(routeContext, routeNow?.s ?? 0) : null;

    const showControls = toBoolean(params.showControls);
    const { joint } = skeleton;
    view.update({
      positions,
      bones: bonesOf(skeleton.rig),
      thickness: data.thickness,
      color: data.color,
      jointRadius: data.thickness * 1.3,
      targets: showControls ? pose.controls.slice(0, 6) : [],
      poles: showControls
        ? [
            { at: pose.controls[6], joint: positions[joint.elbow[0]] },
            { at: pose.controls[7], joint: positions[joint.elbow[1]] },
            { at: pose.controls[8], joint: positions[joint.knee[0]] },
            { at: pose.controls[9], joint: positions[joint.knee[1]] },
          ]
        : [],
      markerSize: 0.03 * metrics.height,
      circles: toBoolean(params.showCircles)
        ? stepped.feet.map((f) => {
            const at = f.target.clone().applyMatrix4(toLocal);
            return { center: new THREE.Vector3(at.x, 0.002, at.z), radius: 0.045 * metrics.height };
          })
        : undefined,
      paths: routeDrawn ? routeDrawn.paths : showGuides ? buildGaitGuides(handleContext, positions[joint.pelvis], positions[joint.head]) : [],
      knobs: routeDrawn ? routeDrawn.knobs : showGuides ? handleContext.handles.map((at, i) => ({ at, color: HANDLE_COLORS[i] })) : [],
      // Route balls are seen across the whole route, not up close on the body: sized to it.
      knobRadius: routeDrawn && routeContext?.plan ? Math.max(0.022 * metrics.height, routeContext.plan.curve.length * 0.008) : 0.022 * metrics.height,
    });

    publishRig(group, parentsOf(skeleton.rig), skeleton.rig.rest, positions, display, skeleton.names, twist, bindPoseOf(source, skeleton.rig.rest));
    group.userData.humanRig = data;
    group.userData.gait = { style, mode: params.gait === "walk" || params.gait === "run" ? params.gait : "auto", transitionFroude: numberInput(undefined, params.transitionFroude, 0.5), run: runStyle ?? undefined, states, clips } satisfies PublishedGait;
    group.userData.humanPose = { controls: pose.controls, pelvisRotation: pose.pelvisRotation, feet: pose.feet, turns: pose.turns, matrix: display.clone() } satisfies HumanPose;
    group.updateMatrixWorld(true);
    const world = positions.map((p) => p.clone().applyMatrix4(display));
    return {
      geometry: group,
      matrix: display.clone(),
      feet: [pose.controls[4], pose.controls[5]].map((f) => f.clone().applyMatrix4(display)),
      joints: world,
      bones: boneMatrices(skeleton.rig, world),
      phase,
      gaitSpeed: speedSk * unit,
      airborne: state.air.flying ? 1 : 0,
      footfall,
      // Not sockets: the viewport's gait handles (positions in the body's space) and the HUD readout.
      __controlPoints: !showGuides ? [] : routeContext ? routeContext.handles : handleContext.handles,
      __gaitInfo: {
        ...gaitInfo(active, sol.froude, stepped.standing, state, metrics, unit, locomotion),
        show,
        poseInputs: wiredPoses(inputs, skeleton).map((p) => p !== null),
        route: plan
          ? {
              at: plan.curve.length > 0 ? (routeNow?.s ?? 0) / plan.curve.length : 0,
              length: plan.curve.length * baseUnit,
              duration: plan.duration,
              markTimes: plan.markTimes,
              holding: routeNow?.holding ?? -1,
              time: routeTime,
            }
          : null,
      },
    };
  },
};


// ---------------------------------------------------------------------------
// One step of the walk, and the timeline that replays it

interface AdvanceConfig {
  data: HumanRigData;
  metrics: BodyMetrics;
  style: GaitStyle;
  locomotion: Locomotion;
  mode: GaitMode;
  transitionFroude: number;
  run?: GaitStyle;
  /** Uneven ground, in the world; missing, the body's own plane. */
  ground?: WalkGround;
  /** What it does when it is not in stride. Missing, whoever moves the body sees to that. */
  states?: BipedStates;
  clips?: ClipGaits;
}

/** What is underfoot, in the world. */
export interface WalkGround {
  height(x: number, z: number): number;
  normal(x: number, z: number): THREE.Vector3;
}

interface AdvanceOut {
  body: THREE.Matrix4;
  display: THREE.Matrix4;
  sol: GaitSolution;
  stepped: ReturnType<typeof stepBipedGait>;
  feet: THREE.Vector3[];
  gaitPose: Omit<HumanPose, "matrix">;
  speedSk: number;
  unit: number;
}

function createState(key: string, epoch: number, base: THREE.Matrix4, rc: THREE.Vector3[], ankleY: number, now: number, clock: "wall" | "graph", running: boolean): BipedState {
  return {
    key,
    epoch,
    gait: createBipedGait(
      [0, 1].map((s) => new THREE.Vector3(rc[4 + s].x, ankleY, 0).applyMatrix4(base)),
      new THREE.Vector3(0, 0, 1).transformDirection(base),
    ),
    lastTime: null,
    clock,
    prevPos: null,
    prevForward: null,
    prevTime: now,
    velocity: new THREE.Vector3(),
    yawRate: 0,
    forwardSpeed: 0,
    accel: 0,
    running,
    runBlend: running ? 1 : 0,
    strides: 0,
    motion: 0,
    drop: -1,
    rootPos: new THREE.Vector3(),
    rootYaw: 0,
    rootMatrix: new THREE.Matrix4(),
    air: createAir(),
  };
}

function cloneState(s: BipedState): BipedState {
  return {
    ...s,
    gait: {
      phase: s.gait.phase,
      standing: s.gait.standing,
      feet: s.gait.feet.map((f) => ({ ...f, planted: f.planted.clone(), liftOff: f.liftOff.clone(), target: f.target.clone(), heading: f.heading.clone() })) as BipedGaitState["feet"],
    },
    prevPos: s.prevPos?.clone() ?? null,
    prevForward: s.prevForward?.clone() ?? null,
    velocity: s.velocity.clone(),
    rootPos: s.rootPos.clone(),
    rootMatrix: s.rootMatrix.clone(),
    air: { ...s.air },
  };
}

/**
 * Moves the walk on by `dt` seconds for this frame's input: the body (carried
 * by the walk itself in Drive / In Place), its measured motion, walk or run,
 * the feet, and the pose they give. `minSample` is the shortest gap motion is
 * measured over (live, the graph can run twice in one displayed frame).
 */
function advance(state: BipedState, input: FrameInput, cfg: AdvanceConfig, dt: number, now: number, minSample: number): AdvanceOut {
  const { data, metrics, locomotion } = cfg;
  const { skeleton } = data;
  const rc = skeleton.relaxedControls;
  const ankleY = rc[4].y;
  const driven = locomotion !== "follow";
  const base = input.base;
  const baseScale = new THREE.Vector3().setFromMatrixScale(base);
  const unit = Math.max(1e-6, (baseScale.x + baseScale.y + baseScale.z) / 3);

  // The body the gait walks: the node's pose, or that pose carried along by the walk itself.
  if (input.root) {
    state.rootMatrix.copy(input.root);
  } else if (driven && dt > 0) {
    state.rootYaw += input.turnRate * dt;
    state.rootPos.add(new THREE.Vector3(Math.sin(state.rootYaw), 0, Math.cos(state.rootYaw)).multiplyScalar((input.speed / unit) * dt));
  }
  if (!input.root) state.rootMatrix.makeRotationY(state.rootYaw).setPosition(state.rootPos);
  const body = driven ? base.clone().multiply(state.rootMatrix) : base.clone();
  const display = locomotion === "inPlace" ? base.clone() : body.clone();

  const up = new THREE.Vector3(0, 1, 0).transformDirection(body);
  const forward = new THREE.Vector3(0, 0, 1).transformDirection(body);
  const bodyPos = new THREE.Vector3().setFromMatrixPosition(body);
  if (input.motion) takeMotion(state, input.motion, bodyPos, forward, now, dt);
  else measureMotion(state, bodyPos, forward, up, now, unit, driven ? { speed: input.speed, yawRate: input.turnRate } : null, minSample);

  // Walk or run, eased over a few tenths of a second.
  const speedSk = state.velocity.length() / unit;
  const froude = (speedSk * speedSk * unit) / (GRAVITY * metrics.hipHeight);
  state.running = cfg.mode === "auto" ? wantsToRun(froude, cfg.transitionFroude, state.running) : cfg.mode === "run";
  state.runBlend += ((state.running ? 1 : 0) - state.runBlend) * Math.min(1, dt * 5);

  const walking = input.style ?? cfg.style;
  const style = cfg.run ? mixStyles(walking, cfg.run, state.runBlend) : walking;
  // A recorded walk goes ahead: turning on the spot, sideways or backwards, the feet find their own way.
  const ahead = THREE.MathUtils.smoothstep(state.velocity.dot(forward) / Math.max(1e-6, state.velocity.length()), 0.3, 0.8);
  const shares = clipShares(cfg.clips, skeleton, speedSk, state.runBlend, ahead);
  const sol = paceByClips(solveGait(metrics, style, speedSk, state.runBlend, unit), shares);
  const settle = solveGait(metrics, style, Math.sqrt((0.05 * GRAVITY * metrics.hipHeight) / unit), 0, unit);

  const landed =
    cfg.states !== undefined &&
    stepAir(state.air, { jump: input.jump === true, grounded: input.grounded, hang: input.hang, up: bodyPos.dot(up), hip: metrics.hipHeight * unit, leap: cfg.states.leap, dt });
  if (state.air.y > 0) display.premultiply(new THREE.Matrix4().makeTranslation(up.clone().multiplyScalar(state.air.y)));

  const homes = [0, 1].map((s) => new THREE.Vector3((s === 0 ? 1 : -1) * (sol.stepWidth / 2), ankleY, 0).applyMatrix4(body)) as [THREE.Vector3, THREE.Vector3];
  const { ground } = cfg;
  const ankleAt = ground && ((x: number, z: number) => ground.height(x, z) + (ankleY * unit) / Math.max(0.5, ground.normal(x, z).y));
  if (ankleAt) for (const home of homes) home.y = ankleAt(home.x, home.z);
  // Put down somewhere else than it left: both feet under the body again, the stride going on from there.
  if (landed && input.grounded !== undefined) state.gait = { ...createBipedGait(homes, forward), phase: state.gait.phase };
  const before = state.gait.phase;
  const stepped = stepBipedGait(state.gait, {
    homes,
    pivot: new THREE.Vector3(0, ankleY, 0).applyMatrix4(body),
    up,
    velocity: state.velocity,
    yawRate: state.yawRate,
    sol,
    settle,
    unit,
    legLength: metrics.legLength,
    limp: style.limp,
    dt,
    forward: forward.clone().addScaledVector(up, -forward.dot(up)).normalize(),
    ankleAt,
  });
  if (state.gait.phase < before) state.strides++;
  state.motion += ((stepped.standing ? 0 : 1) - state.motion) * Math.min(1, dt * (stepped.standing ? 2.5 : 4));

  const toLocal = body.clone().invert();
  const feet = stepped.feet.map((f) => f.position.clone().applyMatrix4(toLocal));
  const rolls = stepped.feet.map((f) => ({ pitch: f.pitch, heading: f.heading.clone().transformDirection(toLocal).setY(0) }));
  const under = ground && stepped.feet.map((f) => {
    const at = new THREE.Vector3(f.position.x, ground.height(f.position.x, f.position.z), f.position.z).applyMatrix4(toLocal);
    return { y: at.y, normal: ground.normal(f.position.x, f.position.z).clone().transformDirection(toLocal) };
  });
  const inStride = composePose({ skeleton: data, metrics, style, sol: stepped.active, state, feet, rolls, phase: state.gait.phase, now, dt, speedSk, unit, under, handDrift: cfg.states?.idle.arms });
  let gaitPose: Omit<HumanPose, "matrix"> = inStride;
  if (shares.length > 0) {
    const going = THREE.MathUtils.smoothstep(speedSk, sol.stopSpeed, 2.5 * sol.stopSpeed);
    const underfoot = ground && ((p: THREE.Vector3) => {
      const w = p.clone().applyMatrix4(body);
      return { y: w.setY(ground.height(w.x, w.z)).clone().applyMatrix4(toLocal).y, normal: ground.normal(w.x, w.z).clone().transformDirection(toLocal) };
    });
    gaitPose = strideByClips(skeleton, inStride, shares, state.strides, state.gait.phase, state.motion * going, { armPull: data.armPull, ...data.solver }, underfoot);
  }
  if (cfg.states) {
    const { idle, idlePose } = cfg.states;
    const still = 1 - state.motion;
    gaitPose = idlePose ? layPose(skeleton, gaitPose, idlePose, still) : standBiped(skeleton, gaitPose, idle, now, still);
    gaitPose = airBiped(skeleton, gaitPose, cfg.states, state.air, now);
  }
  return { body, display, sol, stepped, feet, gaitPose, speedSk, unit };
}

/** A wire that brings no walk says so, rather than walk as if it were not there. */
function clipIssues(inputs: Record<string, unknown>, clips: ClipGaits): string[] {
  return ([["walkClip", "Walk Clip", clips.walk], ["runClip", "Run Clip", clips.run]] as const).flatMap(([id, label, clip]) => {
    const wire = inputs[id];
    if (!Array.isArray(wire)) return [];
    if (!clip) return wire.length > 0 ? [`${label}: wire an Animation Clip's Clip output here, not its Pose.`] : [];
    return clipStride(clip) ? [] : [`${label}: its feet take no steps forward, so there is no stride to play.`];
  });
}

/** The poses wired into Pose 1, Pose 2…, by index (null where nothing usable is wired). */
function wiredPoses(inputs: Record<string, unknown>, skeleton: HumanSkeleton) {
  const out: (PoseParts | null)[] = [];
  for (const [key, value] of Object.entries(inputs)) {
    const m = /^pose(\d+)$/.exec(key);
    if (m) out[Number(m[1])] = readPoseWire(value, skeleton.relaxedControls) ?? null;
  }
  return Array.from(out, (p) => p ?? null);
}

/** A walk stepped by whoever moves the body: the very gait of Biped Motion, without a node around it. */
export interface BipedWalk {
  state: BipedState;
  steps: number;
  /** The body last frame. */
  body: THREE.Matrix4;
}

/** The longest a stride is stepped at once: a slow machine shows fewer frames of the walk, not another walk. */
const WALK_STEP = 1 / 40;

export interface BipedWalkFrame {
  data: HumanRigData;
  /** The body: its feet on the ground, facing +Z. */
  body: THREE.Matrix4;
  /** World units per second. */
  velocity: THREE.Vector3;
  /** Radians per second. */
  yawRate: number;
  style: GaitStyle;
  run?: GaitStyle;
  mode?: GaitMode;
  transitionFroude?: number;
  clips?: ClipGaits;
  ground?: WalkGround;
  time: number;
  dt: number;
}

export function createBipedWalk(data: HumanRigData, body: THREE.Matrix4, time: number): BipedWalk {
  const rc = data.skeleton.relaxedControls;
  return { state: createState(data.key, 0, body, rc, rc[4].y, time, "graph", false), steps: 0, body: body.clone() };
}

/** Slides the walk along with a body that is only creeping, its feet staying where they are under it. */
export function carryBipedWalk(walk: BipedWalk, body: THREE.Matrix4): void {
  const by = new THREE.Vector3().setFromMatrixPosition(body).sub(new THREE.Vector3().setFromMatrixPosition(walk.body)).setY(0);
  for (const f of walk.state.gait.feet) for (const p of [f.planted, f.liftOff, f.target]) p.add(by);
  walk.body.copyPosition(body);
}

export function stepBipedWalk(walk: BipedWalk, frame: BipedWalkFrame): Omit<HumanPose, "matrix"> {
  const { state } = walk;
  const cfg: AdvanceConfig = {
    data: frame.data,
    metrics: bodyMetrics(frame.data.skeleton),
    style: frame.style,
    run: frame.run,
    locomotion: "follow",
    mode: frame.mode ?? "auto",
    transitionFroude: frame.transitionFroude ?? 0.5,
    ground: frame.ground,
    clips: frame.clips,
  };
  const count = Math.max(1, Math.ceil(frame.dt / WALK_STEP - 1e-6));
  const motion = { velocity: frame.velocity, yawRate: frame.yawRate };
  let out!: AdvanceOut;
  for (let i = 1; i <= count; i++) {
    const swinging = state.gait.feet.map((f) => f.inSwing && !f.skip);
    const base = i === count ? frame.body : lerpMatrix(walk.body, frame.body, i / count);
    out = advance(state, { base, speed: 0, turnRate: 0, motion }, cfg, frame.dt / count, frame.time - frame.dt * (1 - i / count), 0);
    state.gait.feet.forEach((f, s) => swinging[s] && !f.inSwing && walk.steps++);
  }
  walk.body = frame.body.clone();
  return out.gaitPose;
}

interface PoseInput {
  skeleton: HumanRigData;
  metrics: BodyMetrics;
  style: GaitStyle;
  sol: GaitSolution;
  state: BipedState;
  feet: THREE.Vector3[];
  /** Each foot's roll from the gait, its heading in the body's space. */
  rolls: { pitch: number; heading: THREE.Vector3 }[];
  phase: number;
  now: number;
  dt: number;
  speedSk: number;
  unit: number;
  /** The ground under each foot, in the body's space, when it is uneven. */
  under?: { y: number; normal: THREE.Vector3 }[];
  /** How far the hanging hands drift while standing, × natural. */
  handDrift?: number;
}

function mixStyles(a: GaitStyle, b: GaitStyle, t: number): GaitStyle {
  const out = { ...a };
  for (const key of STYLE_KEYS) out[key] += (b[key] - a[key]) * t;
  return out;
}

/** The ten IK controls, the pelvis's turn and the feet's roll for this instant of the stride, in the body's space. */
function composePose({ skeleton: data, metrics, style, sol, state, feet, rolls, phase, now, dt, speedSk, unit, under, handDrift = 1 }: PoseInput) {
  const skeleton = data.skeleton;
  const { joint, rig } = skeleton;
  const rc = skeleton.relaxedControls;
  const h = metrics.hipHeight;
  const motion = state.motion;
  const g = GRAVITY / unit;

  // The feet roll: the ankle of each flat foot moved by its pitch about the heel or the ball, which stay down.
  // Turned out with the knees; the roll eases in and out with the stride, so a body standing stands flat.
  const pitches = rolls.map((r) => r.pitch * motion);
  const headings = rolls.map((r, s) => {
    const h = r.heading.lengthSq() > 1e-12 ? r.heading.clone().normalize() : new THREE.Vector3(0, 0, 1);
    return h.applyAxisAngle(new THREE.Vector3(0, 1, 0), ((s === 0 ? 1 : -1) * style.kneeOut * Math.PI) / 180);
  });
  const roll = (s: number, pitch: number, from: number) => {
    const a = footPivot(metrics.foot, from);
    const b = footPivot(metrics.foot, pitch);
    const shift = headings[s].clone().multiplyScalar(b.along - a.along);
    shift.y += b.up - a.up;
    if (under) shift.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), under[s].normal));
    feet[s].add(shift);
    pitches[s] = pitch;
  };
  for (const s of [0, 1]) roll(s, pitches[s], 0);

  const pm = pelvisMotion(sol, phase, style.limp);
  // Turning: lean into the bend, by the angle a cyclist would (atan v·ω / g).
  const bank = Math.max(-0.5, Math.min(0.5, Math.atan((speedSk * state.yawRate) / g))) * style.leanResponse;
  const accelLean = Math.atan(state.accel / unit / g) * style.leanResponse;
  const lean = Math.max(-0.6, Math.min(0.9, sol.lean + accelLean * 0.6));

  // Pelvis drop: the crouch, and just enough for both feet to stay within the hips' reach.
  const reach = metrics.legLength * 0.985;
  const hips = [0, 1].map((s) => skeleton.relaxedRest[joint.hip[s]]);
  const shortfall = (s: number, hipY: number) => {
    const flat = Math.hypot(hips[s].x - feet[s].x, hips[s].z - feet[s].z);
    const vertical = flat >= reach ? 0 : Math.sqrt(reach ** 2 - flat ** 2);
    return Math.max(0, hipY - (feet[s].y + vertical));
  };
  // The stride's own sink, eased in with the motion, then whatever a foot left somewhere odd still needs.
  const strideDrop = strideSink(sol, reach, hips[0].y - rc[4].y, Math.abs(hips[0].x - sol.stepWidth / 2)) * motion;
  // As far as the ground itself falls away under a foot, on a slope, the pelvis goes down with it.
  const fallsAway = under ? Math.min(0.3 * h, Math.max(0, -under[0].y, -under[1].y)) : 0;
  const targetDrop = strideDrop + Math.min(0.12 * h + fallsAway, Math.max(shortfall(0, hips[0].y - sol.crouch - strideDrop), shortfall(1, hips[1].y - sol.crouch - strideDrop)));
  state.drop = state.drop < 0 || dt === 0 ? targetDrop : state.drop + (targetDrop - state.drop) * Math.min(1, dt * 12);
  const sink = sol.crouch + state.drop;
  // A planted foot still out of reach lifts its heel, as a trailing foot does: further up onto its ball.
  for (const s of [0, 1]) {
    if (state.gait.feet[s].inSwing) continue;
    const need = Math.min(0.5 * metrics.footLength, shortfall(s, hips[s].y - sink));
    if (need > 1e-6) roll(s, pitchRaising(metrics, pitches[s], need), pitches[s]);
  }

  const pelvisDelta = new THREE.Vector3(pm.side * motion + Math.sin(bank) * 0.25 * h, pm.up * motion - sink, 0);
  // A foot in the air is kept within its leg's reach: better a slightly lower arc than a leg that cannot follow it.
  for (const s of [0, 1]) {
    if (!state.gait.feet[s].inSwing) continue;
    const hip = hips[s].clone().add(pelvisDelta);
    const away = feet[s].clone().sub(hip);
    if (away.length() > reach) feet[s].copy(hip.addScaledVector(away.normalize(), reach));
  }
  const pelvisRotation = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, pm.yaw * motion, pm.roll * motion, "YXZ"));

  const trunk = metrics.trunkLength;
  const leanOffset = new THREE.Vector3(Math.sin(bank) * trunk, -trunk * (1 - Math.cos(lean)), Math.sin(lean) * trunk);
  const headDelta = pelvisDelta.clone().setY(pelvisDelta.y + pm.up * motion * -style.headStabilize).add(leanOffset);

  // Arms: a two-bone arm swung from the shoulder, against the legs, elbows flexing as they come forward.
  const hands: THREE.Vector3[] = [];
  const elbowPoles: THREE.Vector3[] = [];
  for (const s of [0, 1] as const) {
    const side = s === 0 ? 1 : -1;
    const elbow = joint.elbow[s];
    const shoulderRest = skeleton.relaxedRest[rig.joints[elbow].parent];
    const lift = (shoulderRest.y - skeleton.relaxedRest[joint.pelvis].y) / trunk;
    const shoulder = shoulderRest
      .clone()
      .add(pelvisDelta)
      .addScaledVector(leanOffset, lift)
      // The chest turns against the pelvis.
      .add(new THREE.Vector3(0, 0, -side * pm.yaw * motion * Math.abs(shoulderRest.x) * 0.8));
    const swing = armWave(phase, s) * sol.armAngle * motion;
    const { hand, elbow: elbowAt, alpha } = armPose(metrics, style, sol, shoulder, side, swing, motion, Math.abs(Math.sin(bank)) * 0.2);
    // Standing, the hands hang and drift a little.
    hand.z += idleSwayOffset(now, s, 0.045 * handDrift * (metrics.height / 1.7) * (1 - motion));
    hands.push(hand);
    elbowPoles.push(elbowAt.clone().add(new THREE.Vector3(side * 0.05, -Math.sin(alpha), -Math.cos(alpha)).multiplyScalar(0.3 * metrics.height)));
  }

  const kneePoles = [0, 1].map((s) => {
    const side = s === 0 ? 1 : -1;
    const hip = skeleton.relaxedRest[joint.hip[s]].clone().add(pelvisDelta);
    const out = new THREE.Vector3(0, 0, 0.3 * metrics.height).applyAxisAngle(new THREE.Vector3(0, 1, 0), (side * style.kneeOut * Math.PI) / 180 + pm.yaw * motion);
    return hip.add(feet[s]).multiplyScalar(0.5).add(out);
  });

  const controls = [
    rc[0].clone().add(pelvisDelta),
    rc[1].clone().add(headDelta),
    hands[0],
    hands[1],
    feet[0],
    feet[1],
    elbowPoles[0],
    elbowPoles[1],
    kneePoles[0],
    kneePoles[1],
  ];
  const footRolls: FootRoll[] = [0, 1].map((s) => ({ pitch: pitches[s], forward: headings[s], maxToeBend: sol.toeBend, ...(under ? { ground: under[s] } : {}) }));
  return { controls, pelvisRotation, feet: footRolls };
}

/** The pitch above `from` (and at least flat) that raises the ankle `raise` higher on the ball. */
function pitchRaising(metrics: BodyMetrics, from: number, raise: number): number {
  const start = Math.max(0, from);
  const want = footPivot(metrics.foot, from).up + raise;
  let lo = start;
  let hi = (80 * Math.PI) / 180;
  if (footPivot(metrics.foot, hi).up <= want) return hi;
  for (let k = 0; k < 24; k++) {
    const mid = (lo + hi) / 2;
    if (footPivot(metrics.foot, mid).up < want) lo = mid;
    else hi = mid;
  }
  return Math.max(start, hi);
}

function gaitInfo(sol: GaitSolution, froude: number, standing: boolean, state: BipedState, metrics: BodyMetrics, unit: number, locomotion: Locomotion) {
  return {
    locomotion,
    state: state.air.flying ? (state.air.fall > 0.5 ? "Falling" : "Jumping") : standing ? "Standing" : state.runBlend > 0.5 ? "Running" : "Walking",
    speed: sol.speed * unit,
    measuredSpeed: state.velocity.length(),
    froude,
    cadence: standing ? 0 : sol.cadence,
    stride: sol.stride * unit,
    duty: sol.duty,
    flightTime: sol.flightTime,
    doubleSupport: sol.doubleSupport,
    /** Toes up as the heel lands, and the foot's pitch as it leaves the ground (degrees). */
    heelStrike: (sol.heelStrike * 180) / Math.PI,
    toeOff: (sol.toeOff * 180) / Math.PI,
    phase: state.gait.phase,
    /** Each foot in the air (a settling foot sitting its turn out counts as down). */
    swing: state.gait.feet.map((f) => f.inSwing && !f.skip),
    hipHeight: metrics.hipHeight * unit,
    preferredSpeed: preferredSpeed(metrics) * Math.sqrt(unit),
  };
}

/** The route's progress, for the HUD: where along it (0..1), its length (m) and duration, when each mark is reached (s). */
export interface BipedRouteInfo {
  at: number;
  length: number;
  duration: number;
  markTimes: number[];
  holding: number;
  time: number;
}

export type BipedGaitInfo = ReturnType<typeof gaitInfo> & { route?: BipedRouteInfo | null; poseInputs?: boolean[]; show?: string };

/** Params a preset writes, at the speed matching this body's hip height (m). */
export function bipedPresetParams(key: GaitPresetKey, hipHeight?: number): Record<string, unknown> {
  const params: Record<string, unknown> = { ...presetParams[key], preset: key };
  if (hipHeight && hipHeight > 0) params.speed = Math.round(GAIT_PRESETS[key].speed * Math.sqrt(hipHeight / 0.95) * 100) / 100;
  return params;
}
