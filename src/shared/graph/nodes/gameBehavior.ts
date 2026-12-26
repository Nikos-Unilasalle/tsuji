import * as THREE from "three";
import type { SocketDef } from "../sockets";
import type { NodeDefinition } from "../types";
import { createNodeCache, disposeNodeCaches } from "../nodeCaches";
import { growingSockets } from "../dynamicInputs";
import { refSlug } from "../drivenParams";
import { setNodeIssues } from "../nodeIssues";
import { clipStride } from "../ik/clipGait";
import { numberInput } from "./object";
import { gameDelta, type GameClock } from "./gameShared";
import { ACTION_SLOTS, actionNamed, readActionWire, type ActionSource, type CharacterBehavior, type CustomAction } from "../../game/behavior";
import { ACTION_CARDS } from "../../game/cards/actionCards";
import { readCards } from "../../game/cards/cards";
import { stepHumanFigure, type FigureFrame } from "../../game/humanFigure";
import { AVATAR_NODE } from "./gameActors";

interface BehaviorState {
  id: string;
  group: THREE.Group;
  clock: GameClock;
  shown: string;
  /** The example's own clock and place: it is walked on, and shown where it started. */
  time: number;
  z: number;
}
const behaviorCache = createNodeCache<BehaviorState>((s) => disposeNodeCaches([`${s.id}#example`]));

const actionSocket = (i: number): SocketDef => ({ id: `action${i}`, label: `My Action ${i + 1}`, type: "list" });
const FIXED: SocketDef[] = [
  { id: "body", label: "Body or Biped Motion", type: "geometry", owns: true },
  ...ACTION_SLOTS.map(({ id, label }): SocketDef => ({ id, label, type: "list" })),
];
/** Keys the Player already answers to. */
const TAKEN = new Set(["z", "q", "s", "d", "w", "a", "e", "space", "shift", "tab", "enter"]);
const keyOf = (value: unknown) => String(value ?? "").trim().toLowerCase();

export function readCustomActions(text: string, inputs: Record<string, unknown> = {}): CustomAction[] {
  return readCards(ACTION_CARDS, text)
    .filter((c) => c.kind)
    .map((c, i) => ({ name: String(c.values.name), key: keyOf(c.values.key), gesture: String(c.values.gesture || "none"), event: String(c.values.event ?? ""), seconds: Number(c.values.seconds) || 0, source: readActionWire(inputs[`action${i}`]) }));
}

/** One frame of the example for whatever is being looked at. */
function exampleFrame(b: CharacterBehavior, show: string, time: number): Pick<FigureFrame, "velocity" | "grounded" | "action" | "crouch" | "actionTime"> & { up: number } {
  const still = { velocity: new THREE.Vector3(), grounded: true, action: "none", up: 0 };
  const walking = (v: number) => ({ ...still, velocity: new THREE.Vector3(0, 0, v) });
  if (show === "walk") return walking(1.4);
  if (show === "run") return walking(3.6);
  if (show === "crouch") return { ...still, crouch: true };
  if (show === "crouchWalk") return { ...walking(1), crouch: true };
  if (show === "jump") {
    const t = time % 1.7;
    const [speed, gravity] = [4.2, 9.81];
    const up = speed * t - (gravity * t * t) / 2;
    return up > 0 ? { ...still, up, grounded: false, velocity: new THREE.Vector3(0, speed - gravity * t, 0) } : still;
  }
  if (show === "fall") return { ...still, up: 0.6, grounded: false, velocity: new THREE.Vector3(0, -6, 0) };
  const action = actionNamed(b, show);
  if (!action) return still;
  // Done, then a breath before it is done again.
  const t = time % (action.seconds + 0.8);
  return t < action.seconds ? { ...still, action: show, actionTime: t } : still;
}

export const BEHAVIOR_NODE: NodeDefinition = {
  type: "game/behavior",
  label: "Character Behavior",
  category: "game",
  description:
    "Everything a character does, in one place: wait, walk, run, jump, fall, crouch, take, put down, and actions of your own. Each has an animation already; wire an Animation Clip, a Biped Pose or a Biped Dance into one to change it. Wire the result into a Player's or a Person's Character.",
  inputs: [...FIXED, actionSocket(0)],
  dynamicInputs: (connections) => [...FIXED, ...growingSockets(connections, "action", actionSocket)],
  outputs: [{ id: "geometry", label: "Character", type: "geometry" }],
  defaultParams: { show: "idle", crouchKey: "c", crouchSpeed: 0.45, takeContact: 0.45, putContact: 0.5, actions: "wave | g | wave" },
  paramFields: [],
  dynamicParamFields: (instance) => {
    const mine = readCustomActions(String(instance.params.actions ?? ""));
    return [
      { id: "show", label: "Show (until it is wired into a character)", kind: "select", options: [...ACTION_SLOTS.map((s) => s.id), ...mine.map((a) => a.name)], optionLabels: [...ACTION_SLOTS.map((s) => s.label), ...mine.map((a) => a.name)] },
      { id: "actions", label: "My Actions (the first plays My Action 1…)", kind: "cards", schema: "actions" },
      { id: "crouchKey", label: "Crouch Key (held)", kind: "text", group: "Crouch" },
      { id: "crouchSpeed", label: "Crouched Speed (× walking)", kind: "number", step: 0.05, group: "Crouch" },
      { id: "takeContact", label: "Take: the hand touches at", kind: "number", step: 0.05, percent: true, group: "Hands" },
      { id: "putContact", label: "Put Down: the hand lets go at", kind: "number", step: 0.05, percent: true, group: "Hands" },
    ];
  },
  evaluate: (inputs, params, ctx) => {
    let s = behaviorCache.get(ctx.nodeId);
    if (!s) {
      s = { id: ctx.nodeId, group: new THREE.Group(), clock: {}, shown: "", time: 0, z: 0 };
      s.group.userData.nodeId = ctx.nodeId;
      behaviorCache.set(ctx.nodeId, s);
    }
    const n = (id: string, fallback: number) => numberInput(undefined, params[id], fallback);
    const share = (id: string, fallback: number) => THREE.MathUtils.clamp(n(id, fallback), 0, 1);
    const slots: CharacterBehavior["slots"] = {};
    const issues: string[] = [];
    const noStride = (label: string, source: ActionSource) =>
      !source.clip ? `${label}: a pose does not walk. Wire an Animation Clip here.` : clipStride(source.clip) ? null : `${label}: this clip takes no steps forward.`;
    for (const { id, label } of ACTION_SLOTS) {
      const source = readActionWire(inputs[id]);
      if (source) slots[id] = source;
      const issue = source && (id === "walk" || id === "run" || id === "crouchWalk") ? noStride(label, source) : null;
      if (issue) issues.push(issue);
    }
    const custom = readCustomActions(String(params.actions ?? ""), inputs);
    const crouchKey = keyOf(params.crouchKey);
    const keys = [["Crouch", crouchKey], ...custom.map((a) => [a.name, a.key])];
    keys.forEach(([name, key], i) => {
      if (!key) return;
      if (TAKEN.has(key)) issues.push(`${name}: the Player already uses the key ${key.toUpperCase()}.`);
      else if (keys.findIndex(([, k]) => k === key) < i) issues.push(`${name}: the key ${key.toUpperCase()} is already used here.`);
    });
    for (const a of custom) if (ACTION_SLOTS.some((slot) => refSlug(slot.id) === refSlug(a.name))) issues.push(`${a.name}: call it something else, that is one of the actions above.`);
    setNodeIssues(ctx.nodeId, issues);

    const behavior: CharacterBehavior = {
      body: inputs.body instanceof THREE.Object3D ? inputs.body : null,
      slots, custom, crouchKey, crouchSpeed: Math.max(0, n("crouchSpeed", 0.45)), takeContact: share("takeContact", 0.45), putContact: share("putContact", 0.5),
    };
    s.group.userData.behavior = behavior;

    // Worn by a character, it is there that it is seen.
    if (ctx.connectedOutputs?.has("geometry")) {
      s.group.clear();
      s.shown = "";
      return { geometry: s.group };
    }
    const show = String(params.show ?? "idle");
    const { dt, reset } = gameDelta(s.clock, ctx);
    const start = reset || s.shown !== show;
    if (start) Object.assign(s, { shown: show, time: 0, z: 0 });
    const wears = AVATAR_NODE.defaultParams;
    const colors = Object.fromEntries(["coat", "trim", "trousers", "boots", "hat", "skin", "hair", "pack"].map((k) => [k, wears[k]])) as unknown as FigureFrame["colors"];
    const step = (by: number, first: boolean) => {
      s!.time += by;
      const f = exampleFrame(behavior, show, s!.time);
      s!.z += f.velocity.z * by;
      const { up, ...rest } = f;
      return stepHumanFigure(`${ctx.nodeId}#example`, s!.group, { ...rest, feet: new THREE.Vector3(0, up, s!.z), yaw: 0, size: 1, resting: f.velocity.lengthSq() < 1e-6, ground: null, slump: 0, gait: "natural", colors, backpack: false, time: ctx.time ?? 0, dt: by, reset: first }, ctx);
    };
    let figure = step(start ? 0 : dt, start);
    // Already in the middle of it, even with the timeline stopped.
    if (start) for (let i = 0; i < 8; i++) figure = step(0.07, false);
    figure.object.position.set(0, 0, -s.z);
    figure.object.traverse((o) => void (o.userData.nodeId = ctx.nodeId));
    if (figure.object.parent !== s.group) s.group.add(figure.object);
    return { geometry: s.group };
  },
};
