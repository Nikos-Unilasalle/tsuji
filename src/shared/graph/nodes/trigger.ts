import * as THREE from "three";
import type { EvalContext, NodeDefinition } from "../types";
import { createNodeCache, disposeObject3D } from "../nodeCaches";
import { objectWorldPosition, worldMatrixOf } from "../objectPosition";
import { givenStamp, givenValue, keepValue, savedKey } from "../savedValues";
import { perSession, sessionKey } from "../sessionState";
import { fromBoolean, toBoolean } from "../sockets";
import { numberInput } from "./object";
import { asVector3 } from "./transform";

/**
 * What tells a graph that something happened. Neither node knows of a game: a zone compares positions, whoever they
 * belong to, and a counter counts whatever rises.
 */

interface Clock {
  time: number;
  epoch: number;
}

/** Whether the run started over since the last frame: the clock went back, or everything was reset. */
function startedOver(clock: Clock | null, ctx: EvalContext): boolean {
  return clock !== null && ((ctx.time ?? 0) < clock.time - 0.001 || (ctx.simulationEpoch ?? 0) !== clock.epoch);
}
const readClock = (ctx: EvalContext): Clock => ({ time: ctx.time ?? 0, epoch: ctx.simulationEpoch ?? 0 });

/* Trigger Zone ------------------------------------------------------------- */

/** Where something is, and which way it is turned. Its size is left out: a zone has its own. */
function poseOf(value: unknown): THREE.Matrix4 | null {
  if (value instanceof THREE.Vector3) return new THREE.Matrix4().setPosition(value);
  const source = value instanceof THREE.Matrix4 ? value : value instanceof THREE.Object3D ? worldMatrixOf(value) : null;
  if (!source) return null;
  const pose = new THREE.Matrix4().extractRotation(source);
  return pose.setPosition(value instanceof THREE.Object3D ? objectWorldPosition(value) : new THREE.Vector3().setFromMatrixPosition(source));
}

/** One pose per item of a list. An object is one thing, however many parts it has. An empty item keeps its rank. */
function posesOf(value: unknown, parts: boolean): (THREE.Matrix4 | null)[] {
  if (Array.isArray(value)) return value.map(poseOf);
  if (parts && value instanceof THREE.Object3D && value.children.length > 0) return value.children.map(poseOf);
  const one = poseOf(value);
  return one ? [one] : [];
}

const OUTLINE = 0x7dd3fc;
type Shape = "sphere" | "box" | "cone";

function outlineOf(shape: Shape): THREE.LineSegments {
  const points: number[] = [];
  const line = (a: number[], b: number[]) => points.push(...a, ...b);
  const ring = (at: (c: number, s: number) => number[]) => {
    for (let i = 0; i < 48; i++) {
      const [a, b] = [(i / 48) * Math.PI * 2, ((i + 1) / 48) * Math.PI * 2];
      line(at(Math.cos(a), Math.sin(a)), at(Math.cos(b), Math.sin(b)));
    }
  };
  if (shape === "sphere") {
    ring((c, s) => [c, 0, s]);
    ring((c, s) => [c, s, 0]);
    ring((c, s) => [0, c, s]);
  } else if (shape === "cone") {
    ring((c, s) => [c, s, -1]);
    for (const [x, y] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) line([0, 0, 0], [x, y, -1]);
  }
  const geometry = shape === "box" ? new THREE.EdgesGeometry(new THREE.BoxGeometry(1, 1, 1)) : new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(points, 3));
  const lines = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial({ color: OUTLINE, transparent: true, opacity: 0.85, depthTest: false }));
  lines.userData.isHelper = true;
  lines.renderOrder = 990;
  lines.raycast = () => {};
  lines.matrixAutoUpdate = false;
  return lines;
}

interface ZoneHistory {
  clock: Clock | null;
  /** Zones someone was in, by rank. */
  occupied: Set<number>;
  entered: boolean;
  left: boolean;
}
interface ZoneState {
  sessions: Map<string, ZoneHistory>;
  outlines: THREE.Group;
  shape: Shape | null;
}
const zoneCache = createNodeCache<ZoneState>((s) => disposeObject3D(s.outlines));

export const TRIGGER_ZONE_NODE: NodeDefinition = {
  type: "logic/trigger-zone",
  label: "Trigger Zone",
  category: "logic",
  description: "Says when something comes near something else: a visitor and a picture, a ball and a hole, a player and a door. A sphere, a box, or a cone for what a camera, a lamp or a guard has in front of it.",
  inputs: [
    { id: "zone", label: "Zone (Object, Matrix, Points)", type: "any" },
    { id: "target", label: "Who Enters (Object, Position)", type: "any" },
    { id: "radius", label: "Radius", type: "value" },
    { id: "enabled", label: "Enabled", type: "value" },
  ],
  outputs: [
    { id: "inside", label: "Inside", type: "value" },
    { id: "enter", label: "Enter", type: "value" },
    { id: "leave", label: "Leave", type: "value" },
    { id: "distance", label: "Distance", type: "value" },
    { id: "index", label: "Which Zone", type: "value" },
    { id: "geometry", label: "Outline (editor)", type: "geometry" },
  ],
  defaultParams: { shape: "sphere", location: new THREE.Vector3(0, 0, 0), radius: 2, size: new THREE.Vector3(2, 2, 2), angle: 60, parts: false, enabled: 1 },
  paramFields: [
    { id: "shape", label: "Shape", kind: "select", options: ["sphere", "box", "cone"], optionLabels: ["Sphere", "Box", "Cone (Field of View)"] },
    { id: "location", label: "Location (when nothing is wired)", kind: "vector" },
    { id: "radius", label: "Radius / Reach", kind: "number", step: 0.1, showIf: { shape: ["sphere", "cone"] } },
    { id: "size", label: "Size", kind: "vector", showIf: { shape: ["box"] } },
    { id: "angle", label: "Angle (°)", kind: "number", step: 1, showIf: { shape: ["cone"] } },
    { id: "parts", label: "One Zone per Part of the Object", kind: "boolean" },
    { id: "enabled", label: "Enabled", kind: "boolean" },
  ],
  evaluate: (inputs, params, ctx) => {
    let s = zoneCache.get(ctx.nodeId);
    if (!s) {
      s = { sessions: new Map(), outlines: new THREE.Group(), shape: null };
      s.outlines.userData.nodeId = ctx.nodeId;
      zoneCache.set(ctx.nodeId, s);
    }
    const past = perSession(s.sessions, sessionKey(ctx), (): ZoneHistory => ({ clock: null, occupied: new Set(), entered: false, left: false }));
    const running = ctx.simulationRun !== false;
    if (!running || startedOver(past.clock, ctx)) {
      past.occupied.clear();
      past.entered = past.left = false;
    }

    const shape: Shape = params.shape === "box" || params.shape === "cone" ? params.shape : "sphere";
    const radius = Math.max(0, numberInput(inputs.radius, params.radius, 2));
    const size = asVector3(params.size, new THREE.Vector3(2, 2, 2));
    const half = Math.min(179, Math.max(1, numberInput(undefined, params.angle, 60))) / 2;
    // Wired but empty (a model still loading) is no zone at all, rather than one at the origin.
    const zones = ctx.connectedInputs?.has("zone") ? posesOf(inputs.zone, params.parts === true) : [poseOf(asVector3(params.location, new THREE.Vector3()))];
    const enabled = toBoolean(inputs.enabled ?? params.enabled ?? 1);
    const targets = posesOf(inputs.target, false).flatMap((m) => (m ? [new THREE.Vector3().setFromMatrixPosition(m)] : []));

    const occupied = new Map<number, number>();
    let distance = Infinity;
    zones.forEach((pose, i) => {
      if (!pose) return;
      const toZone = pose.clone().invert();
      for (const target of targets) {
        const at = target.clone().applyMatrix4(toZone);
        const d = at.length();
        distance = Math.min(distance, d);
        const within =
          shape === "box" ? Math.abs(at.x) <= size.x / 2 && Math.abs(at.y) <= size.y / 2 && Math.abs(at.z) <= size.z / 2
          : shape === "cone" ? d <= radius && d > 1e-6 && Math.acos(THREE.MathUtils.clamp(-at.z / d, -1, 1)) <= THREE.MathUtils.degToRad(half)
          : d <= radius;
        if (enabled && within) occupied.set(i, Math.min(d, occupied.get(i) ?? Infinity));
      }
    });
    let index = -1;
    for (const [i, d] of occupied) if (index < 0 || d < occupied.get(index)!) index = i;

    let enter = false;
    let leave = false;
    if (running && ctx.isPlaying !== false) {
      // One zone at a time, with a frame of rest in between: two coins taken together are two pulses, not one.
      const arrived = [...occupied.keys()].find((i) => !past.occupied.has(i));
      if (arrived !== undefined && !past.entered) {
        past.occupied.add(arrived);
        index = arrived;
        enter = true;
      }
      const gone = [...past.occupied].find((i) => !occupied.has(i));
      if (gone !== undefined && !past.left) {
        past.occupied.delete(gone);
        leave = true;
        if (!enter && occupied.size === 0) index = gone;
      }
      past.entered = enter;
      past.left = leave;
      past.clock = readClock(ctx);
    }

    const group = s.outlines;
    group.visible = !running;
    if (group.visible) {
      if (s.shape !== shape) {
        disposeObject3D(group);
        group.clear();
        s.shape = shape;
      }
      while (group.children.length < zones.length) group.add(outlineOf(shape));
      const wide = shape === "cone" ? Math.tan(THREE.MathUtils.degToRad(Math.min(half, 80))) * radius : radius;
      const scale = shape === "box" ? size : new THREE.Vector3(wide, wide, radius);
      group.children.forEach((line, i) => {
        const pose = zones[i];
        line.visible = Boolean(pose);
        if (pose) line.matrix.copy(pose).scale(scale);
      });
    }
    return { inside: fromBoolean(occupied.size > 0), enter: fromBoolean(enter), leave: fromBoolean(leave), distance: Number.isFinite(distance) ? distance : 0, index, geometry: group };
  },
};

/* Counter ------------------------------------------------------------------ */

interface CounterHistory {
  clock: Clock | null;
  value: number;
  held: { add: boolean; subtract: boolean; reset: boolean };
  /** The last saved game it took its value from. */
  given: number;
}
const counterCache = createNodeCache<Map<string, CounterHistory>>();

export const COUNTER_NODE: NodeDefinition = {
  type: "logic/counter",
  label: "Counter",
  category: "logic",
  description: "Counts each time a trigger rises, up or down, between two limits: a score, keys in a pocket, visitors in a room, the step of a sequence. A Story that saves the game saves it too.",
  inputs: [
    { id: "add", label: "Add", type: "value" },
    { id: "subtract", label: "Subtract", type: "value" },
    { id: "reset", label: "Reset", type: "value" },
    { id: "step", label: "Step", type: "value" },
  ],
  outputs: [
    { id: "value", label: "Value", type: "value" },
    { id: "changed", label: "Changed", type: "value" },
  ],
  defaultParams: { start: 0, step: 1, limits: "none", min: 0, max: 10, saved: true },
  paramFields: [
    { id: "start", label: "Starts At", kind: "number", step: 1 },
    { id: "step", label: "Step", kind: "number", step: 1 },
    { id: "limits", label: "Limits", kind: "select", options: ["none", "stop", "loop"], optionLabels: ["None", "Stop There", "Go Round"] },
    { id: "min", label: "Lowest", kind: "number", step: 1, showIf: { limits: ["stop", "loop"] } },
    { id: "max", label: "Highest", kind: "number", step: 1, showIf: { limits: ["stop", "loop"] } },
    { id: "saved", label: "Kept in the Saved Game", kind: "boolean" },
  ],
  evaluate: (inputs, params, ctx) => {
    let sessions = counterCache.get(ctx.nodeId);
    if (!sessions) counterCache.set(ctx.nodeId, (sessions = new Map()));
    const start = numberInput(undefined, params.start, 0);
    const s = perSession(sessions, sessionKey(ctx), (): CounterHistory => ({ clock: null, value: start, held: { add: false, subtract: false, reset: false }, given: givenStamp() }));
    if (ctx.simulationRun === false || startedOver(s.clock, ctx)) {
      s.value = start;
      s.held = { add: false, subtract: false, reset: false };
      s.given = givenStamp();
    }
    const key = savedKey(ctx.nodeId, ctx.evalScope);
    const saved = toBoolean(params.saved ?? true);
    if (ctx.simulationRun === false || ctx.isPlaying === false) return { value: s.value, changed: 0 };
    s.clock = readClock(ctx);
    if (s.given !== givenStamp()) {
      s.given = givenStamp();
      if (saved) s.value = givenValue(key) ?? s.value;
    }

    const rises = (id: keyof CounterHistory["held"]) => {
      const now = toBoolean(inputs[id]);
      const up = now && !s.held[id];
      s.held[id] = now;
      return up;
    };
    const step = numberInput(inputs.step, params.step, 1);
    const [up, down, back] = [rises("add"), rises("subtract"), rises("reset")];
    let value = back ? start : s.value + (up ? step : 0) - (down ? step : 0);
    const min = numberInput(undefined, params.min, 0);
    const max = Math.max(min, numberInput(undefined, params.max, 10));
    if (params.limits === "stop") value = Math.min(max, Math.max(min, value));
    else if (params.limits === "loop" && (value < min || value > max)) {
      const span = max - min + 1;
      value = min + ((((value - min) % span) + span) % span);
    }
    const changed = value !== s.value;
    s.value = value;
    keepValue(ctx.sessionId ?? "", key, saved ? value : null);
    return { value, changed: fromBoolean(changed) };
  },
};
