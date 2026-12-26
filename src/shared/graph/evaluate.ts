import { autoConnections, forgetAutoSession, readAuto, recordProvided, settleAuto } from "./autoWiring";
import { applyDriven, drivenOf, setLiveGraph } from "./drivenParams";
import * as THREE from "three";
import { getEvalProfiler } from "./evalProfiler";
import { resolveDefinition } from "./groups";
import { createNodeCache } from "./nodeCaches";
import { isNodeAwaiting, nodeRevision } from "./nodeInvalidation";
import { applyBakedTransform, applyPoseSockets } from "./poseSockets";
import { coerceInput } from "./socketCoercion";
import { isTeleport, teleportSource } from "./nodes/teleport";
import { ClipFade, Connection, EasingType, EvalContext, Graph, Keyframe, KeyframeStore, NodeDefinition, NodeInstance, NodeRegistry } from "./types";

export interface TopoResult {
  /** Node ids in dependency order — safe to evaluate front to back. */
  order: string[];
  /** Node ids in a connection cycle or downstream of one, ordered as well as the cycles allow (see topoSort). */
  cyclic: string[];
}

function bounceEaseOut(p: number): number {
  const n1 = 7.5625;
  const d1 = 2.75;
  let x = p;
  if (x < 1 / d1) {
    return n1 * x * x;
  }
  if (x < 2 / d1) {
    return n1 * (x -= 1.5 / d1) * x + 0.75;
  }
  if (x < 2.5 / d1) {
    return n1 * (x -= 2.25 / d1) * x + 0.9375;
  }
  return n1 * (x -= 2.625 / d1) * x + 0.984375;
}

function elasticEaseOut(p: number): number {
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  const c4 = (2 * Math.PI) / 3;
  return Math.pow(2, -10 * p) * Math.sin((p * 10 - 0.75) * c4) + 1;
}

function backEaseOut(p: number, s: number): number {
  const c3 = s + 1;
  return 1 + c3 * Math.pow(p - 1, 3) + s * Math.pow(p - 1, 2);
}

function expoEaseOut(p: number, k: number): number {
  return p >= 1 ? 1 : 1 - Math.pow(2, -k * p);
}

function sineEaseInOut(p: number): number {
  return (1 - Math.cos(Math.PI * p)) / 2;
}

/** Cubic bezier with P0=(0,0), P3=(1,1): solve x(t)=p by bisection, return y(t). */
function cubicBezierY(p: number, x1: number, y1: number, x2: number, y2: number): number {
  if (p <= 0) return 0;
  if (p >= 1) return 1;
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) / 2;
    const x = ((ax * mid + bx) * mid + cx) * mid;
    if (x < p) lo = mid;
    else hi = mid;
  }
  const t = (lo + hi) / 2;
  return ((ay * t + by) * t + cy) * t;
}

/** Named bezier presets — the classic motion-design palette. */
export const BEZIER_PRESETS: Record<string, [number, number, number, number]> = {
  "Ease (in-out)": [0.42, 0, 0.58, 1],
  "Ease Out (quart)": [0.25, 1, 0.5, 1],
  "Ease In (quart)": [0.5, 0, 0.75, 0],
  "Ease Out (back)": [0.34, 1.56, 0.64, 1],
  "Ease Out (expo)": [0.16, 1, 0.3, 1],
  "Snap": [0.68, -0.6, 0.32, 1.6],
};

/**
 * Softens an eased curve toward linear: s = 1 keeps the full curve, s = 0 is
 * purely linear. The "strength" knob for the easings whose natural parameter
 * isn't an exponent.
 */
function blendToLinear(eased: number, linear: number, s: number): number {
  return linear + (eased - linear) * s;
}

/**
 * The easing applied to the segment that ARRIVES at a keyframe. Each keyframe
 * carries exactly one easing (its arrival) — there is no departure easing: the
 * segment K1→K2 is shaped entirely by K2's arrival curve.
 *
 * "smooth" is a symmetric ease-in-out (velocity is continuous through every
 * keyframe, the classic motion-design default). The expressive ones all settle
 * ON the keyframe value (ease-out variants), which is what "arriving" means:
 * expo decelerates exponentially, back overshoots once, bounce bounces, elastic
 * springs.
 *
 * `strength` is interpreted per easing (the default matches the standard curve
 * whenever the keyframe doesn't set one):
 *   smooth / bounce / elastic — 0..1 blend toward linear (1 = full curve)
 *   expo                     — the exponent k (higher = more contrast)
 *   back                     — the overshoot amount s
 */
export function computeSegmentEasing(
  t: number,
  easing?: EasingType,
  strength?: number,
  bezier?: [number, number, number, number],
): number {
  const p = Math.max(0, Math.min(1, t));
  const s = strength !== undefined && Number.isFinite(strength) ? strength : undefined;
  switch (easing) {
    case "linear":
      return p;
    case "hold":
      return p >= 1 ? 1 : 0;
    case "smooth":
      return blendToLinear(sineEaseInOut(p), p, s ?? 1);
    case "expo": {
      const k = s !== undefined && s > 0 ? s : 10;
      return expoEaseOut(p, k);
    }
    case "back":
      return backEaseOut(p, s !== undefined && s >= 0 ? s : 1.70158);
    case "bounce":
      return blendToLinear(bounceEaseOut(p), p, s ?? 1);
    case "elastic":
      return blendToLinear(elasticEaseOut(p), p, s ?? 1);
    case "bezier": {
      const b = bezier ?? [0.42, 0, 0.58, 1];
      return cubicBezierY(p, b[0], b[1], b[2], b[3]);
    }
    default:
      // No easing recorded on the keyframe — the "smooth" default, and it
      // honours `strength` the same way an explicit "smooth" does.
      return blendToLinear(sineEaseInOut(p), p, s ?? 1);
  }
}

/**
 * Keyframe value interpolation applying the target keyframe's arrival easing.
 */
export function interpolateValue(
  v1: any,
  v2: any,
  t: number,
  easing?: EasingType,
  strength?: number,
  bezier?: [number, number, number, number],
): any {
  const ease = computeSegmentEasing(t, easing, strength, bezier);

  if (typeof v1 === "number" && typeof v2 === "number") {
    return v1 + (v2 - v1) * ease;
  }

  if (v1 instanceof THREE.Vector3 || (typeof v1 === "object" && v1 !== null && "x" in v1)) {
    const vec1 = v1 instanceof THREE.Vector3 ? v1 : new THREE.Vector3(v1.x ?? 0, v1.y ?? 0, v1.z ?? 0);
    const vec2 = v2 instanceof THREE.Vector3 ? v2 : new THREE.Vector3(v2.x ?? 0, v2.y ?? 0, v2.z ?? 0);
    return new THREE.Vector3().lerpVectors(vec1, vec2, ease);
  }

  if (v1 instanceof THREE.Color || (typeof v1 === "object" && v1 !== null && "r" in v1 && "g" in v1 && "b" in v1)) {
    const c1 = v1 instanceof THREE.Color ? v1 : new THREE.Color(v1.r ?? 1, v1.g ?? 1, v1.b ?? 1);
    const c2 = v2 instanceof THREE.Color ? v2 : new THREE.Color(v2.r ?? 1, v2.g ?? 1, v2.b ?? 1);
    return new THREE.Color().lerpColors(c1, c2, ease);
  }

  // Curve control points (a node's `pointsList` param) — element-wise lerp
  // when both keyframes have the same point count. A point added/removed
  // between the two keyframes can't be smoothly matched up, so that case
  // keeps the snap fallback below.
  if (Array.isArray(v1) && Array.isArray(v2) && v1.length === v2.length && v1.length > 0) {
    return v1.map((p1, i) => interpolateValue(p1, v2[i], t, easing, strength, bezier));
  }

  return ease >= 0.5 ? v2 : v1;
}

function parseVector3(value: unknown): THREE.Vector3 {
  if (value instanceof THREE.Vector3) return value;
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const x = Number(obj.x);
    const y = Number(obj.y);
    const z = Number(obj.z);
    return new THREE.Vector3(
      Number.isFinite(x) ? x : 0,
      Number.isFinite(y) ? y : 0,
      Number.isFinite(z) ? z : 0,
    );
  }
  if (Array.isArray(value)) {
    const x = Number(value[0]);
    const y = Number(value[1]);
    const z = Number(value[2]);
    return new THREE.Vector3(
      Number.isFinite(x) ? x : 0,
      Number.isFinite(y) ? y : 0,
      Number.isFinite(z) ? z : 0,
    );
  }
  return new THREE.Vector3(0, 0, 0);
}

/** Clone the mutable types the keyframe store can hold so a caller mutating the
 * value it received can't corrupt the live store (which owns these instances).
 * A plain scalar (number/string/boolean) is returned as-is. */
function cloneKeyframeValue(value: any): any {
  if (value instanceof THREE.Vector3) return value.clone();
  if (value instanceof THREE.Color) return value.clone();
  if (value instanceof THREE.Euler) return value.clone();
  if (value instanceof THREE.Quaternion) return value.clone();
  if (Array.isArray(value)) return value.map(cloneKeyframeValue);
  return value;
}

/**
 * Which easing shapes the segment from `list[index]` to `list[index + 1]`.
 *
 * Always the *arrival* easing — K2's. A keyframe's easing is how the value gets
 * TO it, so the first keyframe of a list, which nothing arrives at, carries none
 * that matters: its easing never shapes anything. (It used to shape the first
 * segment, which made a "hold" on the opening key freeze the whole first
 * segment. Files saved that way are migrated on load by `moveOpeningEasing`, so
 * they play exactly as before.) The easeOut fallback reads pre-simplification
 * .tsuji files that stored a departure easing only.
 *
 * Exported because the motion graph has to *draw* exactly what the evaluator
 * *plays*: the rule used to be written out twice, and the two copies had
 * already drifted apart once.
 */
export function resolveSegmentEasing(
  list: Keyframe[],
  index: number,
): { easing: EasingType; strength?: number; bezier?: [number, number, number, number] } {
  const k2 = list[index + 1];
  const easing = k2?.easeIn ?? (k2 as { easeOut?: EasingType } | undefined)?.easeOut ?? "smooth";
  return { easing, strength: k2?.easeStrength, bezier: k2?.easeBezier };
}

/**
 * Migration for projects saved while the opening keyframe's easing shaped the
 * first segment: hand that easing to the keyframe the segment arrives at and
 * clear it from the opening key, so the project plays exactly as it did.
 */
export function moveOpeningEasing(keyframes: KeyframeStore | undefined): KeyframeStore | undefined {
  if (!keyframes) return keyframes;
  let changed = false;
  const next: KeyframeStore = {};
  for (const [nodeId, params] of Object.entries(keyframes)) {
    const nodeNext: Record<string, Keyframe[]> = {};
    for (const [paramKey, list] of Object.entries(params)) {
      const [first, second] = list;
      if (!first || !second || first.easeIn === undefined) {
        nodeNext[paramKey] = list;
        continue;
      }
      changed = true;
      const { easeIn, easeStrength, easeBezier, ...opening } = first;
      const arrival: Keyframe = { ...second, easeIn };
      if (easeStrength !== undefined) arrival.easeStrength = easeStrength;
      else delete arrival.easeStrength;
      if (easeBezier !== undefined) arrival.easeBezier = easeBezier;
      else delete arrival.easeBezier;
      nodeNext[paramKey] = [opening, arrival, ...list.slice(2)];
    }
    next[nodeId] = nodeNext;
  }
  return changed ? next : keyframes;
}

function evaluateKeyframeList(list: Keyframe[], currentFrame: number, fallback: any): any {
  if (list.length === 0) return fallback;
  if (list.length === 1) return cloneKeyframeValue(list[0].value);
  if (currentFrame <= list[0].frame) return cloneKeyframeValue(list[0].value);
  if (currentFrame >= list[list.length - 1].frame) return cloneKeyframeValue(list[list.length - 1].value);

  for (let i = 0; i < list.length - 1; i++) {
    const k1 = list[i];
    const k2 = list[i + 1];
    if (currentFrame >= k1.frame && currentFrame <= k2.frame) {
      if (k1.frame === k2.frame) return cloneKeyframeValue(k1.value);
      const t = (currentFrame - k1.frame) / (k2.frame - k1.frame);
      const { easing, strength, bezier } = resolveSegmentEasing(list, i);
      return interpolateValue(k1.value, k2.value, t, easing, strength, bezier);
    }
  }

  return fallback;
}

export function evaluateKeyframeValue(
  keyframes: KeyframeStore | undefined,
  nodeId: string,
  paramKey: string,
  currentFrame: number,
  fallbackValue: any,
): any {
  if (!keyframes || currentFrame === undefined || currentFrame < 0) return fallbackValue;
  const nodeKeyframes = keyframes[nodeId];
  if (!nodeKeyframes) return fallbackValue;

  const directList = nodeKeyframes[paramKey];
  if (directList && directList.length > 0) {
    return evaluateKeyframeList(directList, currentFrame, fallbackValue);
  }

  const xList = nodeKeyframes[`${paramKey}.x`];
  const yList = nodeKeyframes[`${paramKey}.y`];
  const zList = nodeKeyframes[`${paramKey}.z`];

  if (xList || yList || zList) {
    const baseVec = parseVector3(fallbackValue);
    const resultVec = baseVec.clone();

    if (xList && xList.length > 0) {
      resultVec.x = evaluateKeyframeList(xList, currentFrame, baseVec.x);
    }
    if (yList && yList.length > 0) {
      resultVec.y = evaluateKeyframeList(yList, currentFrame, baseVec.y);
    }
    if (zList && zList.length > 0) {
      resultVec.z = evaluateKeyframeList(zList, currentFrame, baseVec.z);
    }

    return resultVec;
  }

  return fallbackValue;
}

const angleParams = new WeakMap<NodeDefinition, Set<string>>();

/** The settings of a type that are angles: half a turn too many is the same pose, and a fade must not travel it. */
function anglesOf(def: NodeDefinition): Set<string> {
  let ids = angleParams.get(def);
  if (!ids) {
    ids = new Set(["rotation", ...(def.paramFields ?? []).filter((f) => "degrees" in f && f.degrees).map((f) => f.id)]);
    angleParams.set(def, ids);
  }
  return ids;
}

const TURN = Math.PI * 2;
const nearestTurn = (from: number, to: number): number => from + Math.round((to - from) / TURN) * TURN;

/** Between two poses of a setting. What has no in-between — a word, a drawing of another shape — is the new one at once. */
function mixValues(from: any, to: any, weight: number, angle: boolean): any {
  if (typeof from === "number" && typeof to === "number") return interpolateValue(angle ? nearestTurn(from, to) : from, to, weight, "linear");
  if (from instanceof THREE.Vector3 && to instanceof THREE.Vector3) {
    const start = angle ? new THREE.Vector3(nearestTurn(from.x, to.x), nearestTurn(from.y, to.y), nearestTurn(from.z, to.z)) : from;
    return interpolateValue(start, to, weight, "linear");
  }
  if (Array.isArray(from) && Array.isArray(to)) return from.length === to.length ? to.map((v, i) => mixValues(from[i], v, weight, false)) : to;
  if (typeof from === "object" && typeof to === "object" && from !== null && to !== null && (("x" in from && "x" in to) || ("r" in from && "r" in to))) return interpolateValue(from, to, weight, "linear");
  return to;
}

/** evaluateKeyframeValue, for a node in a Timeline that may be fading from one sequence to another. */
function keyedValue(store: KeyframeStore | undefined, nodeId: string, param: string, frame: number, fallback: any, fade: ClipFade | undefined, def: NodeDefinition): any {
  const value = evaluateKeyframeValue(store, nodeId, param, frame, fallback);
  if (!fade || !store?.[nodeId] || frame < 0) return value;
  const from = keyedValue(store, nodeId, param, fade.from.frame, fallback, fade.from.fade, def);
  return mixValues(from, value, fade.weight, anglesOf(def).has(param));
}

/**
 * Kahn's algorithm. A node graph editor lets a user wire a cycle by mistake
 * sooner or later — this reports which nodes are caught in one rather than
 * hanging (a naive DFS-based sort would recurse forever on a cycle).
 * Dangling connections (referencing a node id no longer in the graph — the
 * editor deleted a node without cleaning up its wires) are silently ignored
 * rather than crashing the sort; the connection is just dead weight.
 */
export function topoSort(graph: Graph): TopoResult {
  const nodeIds = new Set(graph.nodes.map((n) => n.id));
  const inDegree = new Map<string, number>();
  const downstream = new Map<string, string[]>();
  for (const id of nodeIds) {
    inDegree.set(id, 0);
    downstream.set(id, []);
  }

  for (const conn of graph.connections) {
    if (!nodeIds.has(conn.fromNode) || !nodeIds.has(conn.toNode)) continue;
    downstream.get(conn.fromNode)!.push(conn.toNode);
    inDegree.set(conn.toNode, (inDegree.get(conn.toNode) ?? 0) + 1);
  }
  // A teleport runs after its source, as if wired to it (see nodes/teleport.ts).
  for (const node of graph.nodes) {
    const source = isTeleport(node) ? teleportSource(node) : "";
    if (!source || !nodeIds.has(source) || source === node.id) continue;
    downstream.get(source)!.push(node.id);
    inDegree.set(node.id, (inDegree.get(node.id) ?? 0) + 1);
  }

  const queue = [...inDegree.entries()].filter(([, degree]) => degree === 0).map(([id]) => id);
  const order: string[] = [];

  while (queue.length > 0) {
    const id = queue.shift()!;
    order.push(id);
    for (const next of downstream.get(id) ?? []) {
      const remaining = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, remaining);
      if (remaining === 0) queue.push(next);
    }
  }

  // What is left sits in a cycle or downstream of one. Evaluating it in file
  // order let a node read its upstream neighbour's previous frame just
  // because it was created first. Instead, break one connection at a time —
  // at the node waiting on the fewest others — and carry on sorting: only the
  // connection closing each loop reads a frame late, everything else in
  // order. That one-frame loop is what lets two nodes feed each other (things
  // drifting on a surface they also disturb).
  const ordered = new Set(order);
  const cyclic: string[] = [];
  const remaining = graph.nodes.map((n) => n.id).filter((id) => !ordered.has(id));
  const placed = new Set<string>();
  const upstream = new Map<string, string[]>();
  for (const [from, tos] of downstream) for (const to of tos) (upstream.get(to) ?? upstream.set(to, []).get(to)!).push(from);
  /** Whether `id` can reach itself through nodes not yet placed — it sits in a loop, not just after one. */
  const inLoop = (id: string): boolean => {
    const seen = new Set<string>();
    const stack = [...(downstream.get(id) ?? [])];
    while (stack.length > 0) {
      const next = stack.pop()!;
      if (next === id) return true;
      if (seen.has(next) || placed.has(next) || ordered.has(next)) continue;
      seen.add(next);
      stack.push(...(downstream.get(next) ?? []));
    }
    return false;
  };
  while (placed.size < remaining.length) {
    // The loop's way in: fewest inputs still waiting, then most inputs
    // already settled, then file order.
    let pick = "";
    let best = [Infinity, -Infinity];
    for (const id of remaining) {
      if (placed.has(id) || !inLoop(id)) continue;
      const waiting = inDegree.get(id) ?? 0;
      const settled = (upstream.get(id) ?? []).filter((u) => ordered.has(u) || placed.has(u)).length;
      if (waiting < best[0] || (waiting === best[0] && settled > best[1])) {
        best = [waiting, settled];
        pick = id;
      }
    }
    if (!pick) pick = remaining.find((id) => !placed.has(id))!;
    const pending = [pick];
    inDegree.set(pick, 0);
    while (pending.length > 0) {
      const id = pending.shift()!;
      if (placed.has(id)) continue;
      placed.add(id);
      cyclic.push(id);
      for (const next of downstream.get(id) ?? []) {
        if (placed.has(next) || ordered.has(next)) continue;
        const left = (inDegree.get(next) ?? 0) - 1;
        inDegree.set(next, left);
        if (left <= 0) pending.push(next);
      }
    }
  }
  return { order, cyclic };
}

/** Per-node outputs from the most recent evaluation, keyed by node id then socket id. */
export type EvalResult = Map<string, Record<string, unknown>>;

/**
 * A graph's results that also answer for nodes inside its groups.
 *
 * A group evaluates its interior in a nested pass with its own results map,
 * which it hands back under the hidden `__subResults` key. Ids are unique
 * across the whole tree, so `get` can fall through to those nested maps when
 * an id isn't one of this level's — letting the viewport and the app reach a
 * node inside a group (an Edit Mesh being edited there) exactly as if it
 * weren't. Iteration is unchanged: only this level's own entries.
 */
export class EvalResultMap extends Map<string, Record<string, unknown>> {
  private nested: Map<string, Record<string, unknown>>[] = [];

  set(key: string, value: Record<string, unknown>): this {
    const sub = value?.__subResults;
    if (sub instanceof Map) this.nested.push(sub as Map<string, Record<string, unknown>>);
    return super.set(key, value);
  }

  get(key: string): Record<string, unknown> | undefined {
    const own = super.get(key);
    if (own !== undefined || this.nested.length === 0) return own;
    for (const sub of this.nested) {
      const found = sub.get(key);
      if (found !== undefined) return found;
    }
    return undefined;
  }
}

/**
 * Every node's results, those inside groups included, at any depth.
 *
 * Iterating an EvalResultMap only visits its own level (see above); this is
 * for the passes that have to find something wherever it lives — a light or
 * an Environment dropped inside a group still lights the scene.
 */
export function* deepResultEntries(
  results: Map<string, Record<string, unknown>>,
): Generator<[string, Record<string, unknown>]> {
  for (const entry of results.entries()) {
    yield entry;
    const sub = entry[1]?.__subResults;
    if (sub instanceof Map) yield* deepResultEntries(sub as Map<string, Record<string, unknown>>);
  }
}

export function connectionInto(connections: Connection[], nodeId: string, socketId: string): Connection | undefined {
  return connections.find((c) => c.toNode === nodeId && c.toSocket === socketId);
}

/**
 * Evaluates every node once, in dependency order, eagerly — not the
 * lazy/memoized pull model Blender's node trees use. In a real-time context
 * the Time node changes every frame and most of the graph depends on it
 * transitively anyway, so "evaluate everything every frame" is both simpler
 * and rarely more expensive than the bookkeeping a dirty-tracking pull model
 * would need. Revisit only if profiling on a real graph says otherwise.
 *
 * Cyclic nodes are still evaluated — appended after the proper order, in
 * whatever order they appear in the graph — rather than silently skipped:
 * a node with no output is worse to debug than a node with a wrong one, and
 * "wrong" here usually still reads as "wrong in an obvious way" (e.g. reading
 * last frame's value from a node that isn't ready yet).
 */
/**
 * The one input socket the evaluator handles itself rather than leaving to
 * each node: hiding an object is the same operation for every node that has
 * one, and doing it here means a node only has to *declare* the socket to
 * get it — wireable from a Logic node, keyframable, and hierarchical (a
 * hidden Merge hides everything in it) because three.js already works that
 * way.
 *
 * Visibility is scene membership, not a look: unlike an opacity of 0 it
 * costs nothing to draw, applies to objects with no material of their own,
 * and takes the whole subtree with it.
 */
const VISIBILITY_SOCKET = "visible";

function applyVisibility(geometry: unknown, value: unknown): void {
  // undefined means the node never declared the socket — leave it alone.
  if (value === undefined || !(geometry instanceof THREE.Object3D)) return;
  const asNumber = Number(value);
  geometry.visible = Number.isFinite(asNumber) ? asNumber !== 0 : Boolean(value);
}

// The previous frame's per-node socket outputs, carried across calls so that a
// connected input whose source failed or hasn't resolved yet this frame (a
// cyclic node, a throwing node, an unknown type) still sees the last value it
// actually produced — instead of silently falling back to a static param. This
// is what the cyclic-node comment below has always promised but `results` is a
// fresh Map each pass, so it needed an explicit home to survive between frames.
//
// Keyed by session, not global: several viewports evaluate the same graph in
// their own render loops (the editor pane, the split preview, the offscreen
// export viewport), each on its own clock. Sharing one slot meant a real-time
// preview frame became "last frame" for the deterministic export frame that
// followed it.
// Keyed by session *and* scope: a group evaluates its subgraph through a
// nested evaluateGraph call on the same session, and a single slot per session
// meant the inner pass overwrote the outer graph's carried-over frame with the
// subgraph's — so every node in the parent lost its "last value" the moment a
// group existed anywhere in the document.
const previousFrameOutputsBySession = new Map<string, EvalResult>();

const DEFAULT_SESSION = "default";

function frameSlotKey(ctx: EvalContext): string {
  const sessionId = ctx.sessionId ?? DEFAULT_SESSION;
  return ctx.evalScope ? `${sessionId}::${ctx.evalScope}` : sessionId;
}

const sessionDisposedListeners = new Set<(sessionId: string) => void>();

/**
 * Lets a node that keeps state per session (a GPU simulation bound to that
 * viewport's WebGL context, say) release it when the viewport goes away.
 * Returns the unsubscribe function.
 */
export function onEvalSessionDisposed(listener: (sessionId: string) => void): () => void {
  sessionDisposedListeners.add(listener);
  return () => sessionDisposedListeners.delete(listener);
}

/**
 * Forgets a session's carried-over frames — call when its viewport unmounts.
 * Drops the nested scopes belonging to it too (one per group instance), which
 * would otherwise outlive the viewport that created them.
 */
export function disposeEvalSession(sessionId: string): void {
  for (const listener of sessionDisposedListeners) {
    try {
      listener(sessionId);
    } catch (err) {
      console.error("session dispose listener failed", err);
    }
  }
  previousFrameOutputsBySession.delete(sessionId);
  forgetAutoSession(sessionId);
  const prefix = `${sessionId}::`;
  for (const key of previousFrameOutputsBySession.keys()) {
    if (key.startsWith(prefix)) previousFrameOutputsBySession.delete(key);
  }
  for (const bySlot of memoByNode.values()) {
    bySlot.delete(sessionId);
    for (const key of bySlot.keys()) {
      if (key.startsWith(prefix)) bySlot.delete(key);
    }
  }
}

/**
 * Skipping unchanged pure nodes (NodeDefinition.pure). A pure node is not
 * evaluated again when, since its previous evaluation in this slot:
 *   - its definition and its params object are the same (edits replace the
 *     params object, they never mutate it),
 *   - its wiring is the same (which sockets are connected, from where, and
 *     which outputs are used — nodes read connectedInputs/connectedOutputs),
 *   - none of its upstream nodes was evaluated this frame — so a pure chain
 *     fed by anything that runs every frame (a clock, a simulation, any
 *     non-pure node) simply runs every frame, as before,
 *   - it has no keyframes, isn't in a cycle (it would read last frame's
 *     outputs) and isn't the one the gizmo is dragging,
 *   - nothing invalidated it (nodeInvalidation.ts: an off-thread result
 *     landed), and it isn't awaiting one during an export capture.
 * Only the outermost pass memoizes; a group's subgraph runs as before.
 *
 * Per node id (so deleting a node drops its entries, see nodeCaches.ts),
 * then per frame slot (each viewport pane has its own).
 */
interface MemoEntry {
  def: NodeDefinition;
  params: Record<string, unknown>;
  wiring: string;
  /** Evaluated while it had keyframes: its params were not the instance's own. Never reused. */
  keyed: boolean;
  /** nodeRevision when evaluated. */
  revision: number;
  result: Record<string, unknown>;
}

const memoByNode = createNodeCache<Map<string, MemoEntry>>();
let memoEnabled = true;

/** Turns the pure-node memo off (every node runs every frame, the old behaviour) or back on. */
export function setEvalMemoEnabled(enabled: boolean): void {
  memoEnabled = enabled;
  if (!enabled) memoByNode.clear();
}

/** See EvalContext.sdfOnlyOutputs. A reader whose sockets can't be resolved (a teleport, a dynamic socket) counts as reading the geometry. */
function collectSdfOnlyOutputs(outgoing: Connection[], nodesById: Map<string, NodeInstance>, registry: NodeRegistry, out: Set<string>): void {
  const geometryRead = new Set<string>();
  for (let i = 0; i < outgoing.length; i++) {
    const c = outgoing[i];
    const target = nodesById.get(c.toNode);
    const def = target && !isTeleport(target) ? resolveDefinition(target, registry) : undefined;
    const socket = def?.inputs?.find((s) => s.id === c.toSocket);
    if (socket?.readsSdf) out.add(c.fromSocket);
    else geometryRead.add(c.fromSocket);
  }
  for (const id of geometryRead) out.delete(id);
}

function wiringSignature(incoming: Connection[], outgoing: Connection[] | undefined): string {
  let sig = "";
  for (let i = 0; i < incoming.length; i++) {
    const c = incoming[i];
    sig += `${c.toSocket}<${c.fromNode}.${c.fromSocket};`;
  }
  sig += "|";
  if (outgoing) {
    // Where each wire goes, not only which output it leaves: an SDF node meshes or not by what reads it (sdfOnlyOutputs).
    for (let i = 0; i < outgoing.length; i++) sig += `${outgoing[i].fromSocket}>${outgoing[i].toNode}.${outgoing[i].toSocket};`;
  }
  return sig;
}

// Cache the topological order and structural lookups by graph reference: playback
// re-runs the graph every frame without mutating it, and recomputing the order,
// node lookups, and connection filtering every frame is pure waste.
interface GraphStructuralCache {
  topo: TopoResult;
  nodesById: Map<string, NodeInstance>;
  connectionsByToNode: Map<string, Connection[]>;
  connectionByToNodeSocket: Map<string, Connection>;
  connectionsByFromNode: Map<string, Connection[]>;
  storeFed: ReadonlySet<string>;
}

// One entry per live graph rather than a single "last graph" slot: a group
// evaluates its subgraph in the middle of the parent's pass, so with one slot
// the parent and every subgraph evicted each other and the order was
// recomputed from scratch on every graph, every frame. A WeakMap also lets a
// canvas that is no longer being evaluated drop its entry on its own.
const structuralCaches = new WeakMap<Graph, GraphStructuralCache>();

function getGraphStructuralCache(graph: Graph, registry: NodeRegistry): GraphStructuralCache {
  const cached = structuralCaches.get(graph);
  if (cached) return cached;
  const auto = autoConnections(graph, registry);
  const connections = auto.connections.length > 0 ? [...graph.connections, ...auto.connections] : graph.connections;
  const topo = topoSort(connections === graph.connections ? graph : { ...graph, connections });
  const nodesById = new Map<string, NodeInstance>();
  for (let i = 0; i < graph.nodes.length; i++) {
    const n = graph.nodes[i];
    nodesById.set(n.id, n);
  }

  const connectionsByToNode = new Map<string, Connection[]>();
  const connectionByToNodeSocket = new Map<string, Connection>();
  const connectionsByFromNode = new Map<string, Connection[]>();

  for (let i = 0; i < connections.length; i++) {
    const conn = connections[i];
    let list = connectionsByToNode.get(conn.toNode);
    if (!list) {
      list = [];
      connectionsByToNode.set(conn.toNode, list);
    }
    list.push(conn);
    connectionByToNodeSocket.set(`${conn.toNode}:${conn.toSocket}`, conn);

    let fromList = connectionsByFromNode.get(conn.fromNode);
    if (!fromList) {
      fromList = [];
      connectionsByFromNode.set(conn.fromNode, fromList);
    }
    fromList.push(conn);
  }

  const cache: GraphStructuralCache = {
    topo,
    nodesById,
    connectionsByToNode,
    connectionByToNodeSocket,
    connectionsByFromNode,
    storeFed: auto.storeFed,
  };
  structuralCaches.set(graph, cache);
  return cache;
}

const mutableKeysCache = new WeakMap<Record<string, unknown>, string[]>();

function getMutableDefaultKeys(defaultParams: Record<string, unknown>): string[] {
  let keys = mutableKeysCache.get(defaultParams);
  if (!keys) {
    keys = [];
    const allKeys = Object.keys(defaultParams);
    for (let i = 0; i < allKeys.length; i++) {
      const key = allKeys[i];
      const v = defaultParams[key];
      if (
        v instanceof THREE.Vector3 ||
        v instanceof THREE.Color ||
        v instanceof THREE.Euler ||
        v instanceof THREE.Quaternion
      ) {
        keys.push(key);
      }
    }
    mutableKeysCache.set(defaultParams, keys);
  }
  return keys;
}

// Object pooling for connectedInputs and inputSources to eliminate GC churn at 60 fps
const pooledConnectedInputs = new Set<string>();
const pooledInputSources = new Map<string, string>();
const pooledConnectedOutputs = new Set<string>();
const pooledSdfOnlyOutputs = new Set<string>();
const EMPTY_CONNECTIONS: Connection[] = [];

/** >0 while a group's subgraph is being evaluated — only the outermost pass counts as a profiled frame. */
let evalDepth = 0;

export function evaluateGraph(graph: Graph, registry: NodeRegistry, ctx: EvalContext): EvalResult {
  const { topo, nodesById, connectionsByToNode, connectionByToNodeSocket, connectionsByFromNode, storeFed } = getGraphStructuralCache(graph, registry);
  const { order, cyclic } = topo;
  const slotKey = frameSlotKey(ctx);
  const previousFrameOutputs = previousFrameOutputsBySession.get(slotKey) ?? null;
  const results: EvalResult = new EvalResultMap();
  const profiler = getEvalProfiler();
  const frameStart = profiler ? performance.now() : 0;
  const memo = memoEnabled && evalDepth === 0;
  const cyclicSet = memo && cyclic.length > 0 ? new Set(cyclic) : null;
  /** Every node whose evaluate ran this frame — what a downstream pure node checks before reusing its outputs. */
  const ran = new Set<string>();
  let skipped = 0;
  evalDepth++;
  const autoSession = ctx.sessionId ?? DEFAULT_SESSION;
  if (evalDepth === 1) setLiveGraph(graph, registry);
  try {
    for (const nodeId of [...order, ...cyclic]) {
      const instance = nodesById.get(nodeId);
      if (!instance) continue;

      // A teleport hands on exactly what its source produced this frame.
      if (isTeleport(instance)) {
        const source = teleportSource(instance);
        results.set(nodeId, results.get(source) ?? {});
        if (ran.has(source)) ran.add(nodeId);
        continue;
      }

      // Not registry.get: a group's sockets come from the subgraph it carries,
      // not from its type — see groups.ts.
      const def = resolveDefinition(instance, registry);
      if (!def) {
        console.error(`unknown node type "${instance.type}" on node ${nodeId} — skipped`);
        continue;
      }

      // Pure-node memo, see MemoEntry. Checked before anything is built for
      // the node: a reused node costs a few lookups, not a params copy.
      let wiring = "";
      let keyed = false;
      const memoizable = memo && def.pure === true && cyclicSet?.has(nodeId) !== true && nodeId !== ctx.liveEditNodeId && !storeFed.has(nodeId);
      // Read before evaluating: an invalidation during the node's own evaluate still means "run again".
      const revision = memoizable ? nodeRevision(nodeId) : 0;
      if (memoizable) {
        const incoming = connectionsByToNode.get(nodeId) ?? EMPTY_CONNECTIONS;
        wiring = wiringSignature(incoming, connectionsByFromNode.get(nodeId));
        const tracks = (ctx.keyframes || graph.keyframes)?.[nodeId];
        keyed = (tracks !== undefined && Object.keys(tracks).length > 0) || drivenOf(instance) !== null;
        const entry = memoByNode.get(nodeId)?.get(slotKey);
        if (
          entry &&
          !keyed &&
          !entry.keyed &&
          entry.def === def &&
          entry.params === instance.params &&
          entry.wiring === wiring &&
          entry.revision === revision &&
          !(ctx.capturing && isNodeAwaiting(nodeId)) &&
          incoming.every((c) => !ran.has(c.fromNode) && results.has(c.fromNode))
        ) {
          results.set(nodeId, entry.result);
          skipped++;
          continue;
        }
      }
      ran.add(nodeId);

      // Deep-clone the mutable values that live on the shared defaultParams (a
      // Vector3/Color instance is common to every node of this type). A plain
      // spread would hand each node the *same* object by reference, so any node
      // mutating params.location in place would corrupt every other instance
      // that didn't override it. Cloning here isolates them (keyframe
      // interpolation below already clones its own Vector3/Color).
      const params: Record<string, unknown> = { ...def.defaultParams, ...instance.params };

      // Clone the shared mutable defaults one level deep, but only for the keys
      // the instance did NOT override (using cached mutable keys list)
      const mutableKeys = getMutableDefaultKeys(def.defaultParams);
      for (let i = 0; i < mutableKeys.length; i++) {
        const key = mutableKeys[i];
        if (!(key in instance.params)) {
          const v = def.defaultParams[key] as THREE.Vector3 | THREE.Color | THREE.Euler | THREE.Quaternion;
          params[key] = v.clone();
        }
      }

      // Apply keyframe interpolation to params so that param-based properties
      // (location, rotation, scale, color, etc.) reflect their animated values
      // during evaluation — not just in the param panel.
      const kfStore = ctx.keyframes || graph.keyframes;
      const frame = ctx.currentFrame ?? -1;
      if (kfStore && frame >= 0 && kfStore[nodeId]) {
        for (const paramKey of Object.keys(params)) {
          if ((def.type === "curve/grease-pencil" || def.type === "curve/paint-on-geometry") && paramKey === "frames") continue;
          params[paramKey] = keyedValue(kfStore, nodeId, paramKey, frame, params[paramKey], ctx.clipFade, def);
        }
      }

      const driven = drivenOf(instance);
      if (driven) applyDriven(params, driven);

      const nodeConnections = connectionsByToNode.get(nodeId) ?? EMPTY_CONNECTIONS;
      const socketDefs = def.dynamicInputs ? def.dynamicInputs(nodeConnections, undefined, params) : def.inputs;
      const inputs: Record<string, unknown> = {};

      // The pooled Set/Map are reused across nodes to keep the 60 fps loop from
      // allocating — safe as long as a node's evaluate is done with them before
      // the next node starts. A group breaks that: it re-enters evaluateGraph
      // for its subgraph, whose own loop would clear the very objects the group
      // is still holding. Groups are rare and already paying for a whole nested
      // pass, so they get their own.
      const nested = instance.subgraph !== undefined;
      const connectedInputs = nested ? new Set<string>() : pooledConnectedInputs;
      const inputSources = nested ? new Map<string, string>() : pooledInputSources;
      const connectedOutputs = nested ? new Set<string>() : pooledConnectedOutputs;
      const sdfOnlyOutputs = def.sdfSource ? (nested ? new Set<string>() : pooledSdfOnlyOutputs) : undefined;

      connectedInputs.clear();
      inputSources.clear();
      connectedOutputs.clear();
      sdfOnlyOutputs?.clear();
      const outgoing = connectionsByFromNode.get(nodeId);
      if (outgoing) {
        for (let i = 0; i < outgoing.length; i++) connectedOutputs.add(outgoing[i].fromSocket);
        if (sdfOnlyOutputs) collectSdfOnlyOutputs(outgoing, nodesById, registry, sdfOnlyOutputs);
      }

      let autoValue: unknown;
      for (let i = 0; i < socketDefs.length; i++) {
        const socket = socketDefs[i];
        const conn = connectionByToNodeSocket.get(`${nodeId}:${socket.id}`);
        if (conn) {
          connectedInputs.add(socket.id);
          inputSources.set(socket.id, conn.fromNode);
          // Priority rule: Node connection l'emporte toujours sur les keyframes!
          const fresh = results.get(conn.fromNode)?.[conn.fromSocket];
          // Points travel as a mesh or a list, curves alone or in a list: a
          // wire between the two shapes converts here (socketCoercion.ts).
          inputs[socket.id] = coerceInput(
            fresh !== undefined ? fresh : previousFrameOutputs?.get(conn.fromNode)?.[conn.fromSocket],
            socket.type,
          );
          // What is wired joins the ones found by themselves: a wire says "this one too".
          if (socket.autoMany && (autoValue = readAuto(autoSession, socket)) !== undefined) inputs[socket.id] = [inputs[socket.id], ...(autoValue as unknown[])].flat();
        } else if (socket.auto && (autoValue = readAuto(autoSession, socket)) !== undefined) {
          connectedInputs.add(socket.id);
          inputs[socket.id] = autoValue;
        } else {
          // Unconnected socket: evaluate keyframe interpolation if keyframes exist
          const fallback = params[socket.id];
          inputs[socket.id] = keyedValue(ctx.keyframes || graph.keyframes, nodeId, socket.id, ctx.currentFrame ?? -1, fallback, ctx.clipFade, def);
        }
      }

      applyPoseSockets(def, inputs, params, connectedInputs);

      const allocStart = profiler?.counter ? profiler.counter() : 0;
      const outerType = profiler ? profiler.currentType : null;
      if (profiler) profiler.currentType = def.type;
      const nodeStart = profiler ? performance.now() : 0;
      try {
        const outputs =
          def.evaluate(inputs, params, {
            ...ctx,
            nodeId,
            instance,
            registry,
            connectedInputs,
            inputSources,
            connectedOutputs,
            sdfOnlyOutputs,
            markers: ctx.markers || graph.markers,
          }) || {};
        applyBakedTransform(def, params, outputs, nodeId === ctx.liveEditNodeId);
        applyVisibility(outputs.geometry, inputs[VISIBILITY_SOCKET]);
        const result = {
          ...outputs,
          __evaluatedInputs: inputs,
        };
        results.set(nodeId, result);
        recordProvided(autoSession, nodeId, def.outputs, result);
        if (memoizable) {
          let bySlot = memoByNode.get(nodeId);
          if (!bySlot) {
            bySlot = new Map();
            memoByNode.set(nodeId, bySlot);
          }
          bySlot.set(slotKey, { def, params: instance.params, wiring, keyed, revision, result });
        }
      } catch (err) {
        console.error(`node ${nodeId} (${instance.type}) failed to evaluate`, err);
        results.set(nodeId, {});
        // A failure is not reused: the next frame tries again.
        if (memoizable) memoByNode.get(nodeId)?.delete(slotKey);
      }
      if (profiler) {
        const ms = performance.now() - nodeStart;
        profiler.currentType = outerType;
        profiler.recordNode(nodeId, def.type, ms, profiler.counter ? profiler.counter() - allocStart : 0);
      }
    }
    if (evalDepth === 1) settleAuto(autoSession, graph, registry, results);
  } finally {
    evalDepth--;
  }
  if (profiler && evalDepth === 0) {
    profiler.recordFrame(performance.now() - frameStart);
    profiler.setGauge("nodes run", ran.size);
    profiler.setGauge("nodes reused", skipped);
  }

  previousFrameOutputsBySession.set(slotKey, results);
  return results;
}
