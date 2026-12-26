import * as THREE from "three";
import { TOGGLE_POINTS_KEYFRAME_ACTION } from "./nodes/curve";
import type { Keyframe, KeyframeStore, NodeDefinition, NodeInstance } from "./types";

/**
 * Auto-key: a setting changed at a frame is keyed there, with no key to press.
 *
 * What it adds to the ordinary rule — a setting that has keys gets one where it is changed — is the first key. And a
 * first key alone animates nothing: the value it had is keyed at frame 0 along with it, so that moving something at
 * frame 20 makes it travel there.
 */

const POSE = ["location", "rotation", "rotationAngle", "scale"];
/** The controls of a skeleton, the points of a curve. */
const POINTS = ["pointsList", "pointOffsets"];

/** Nodes whose numbers are mostly the tool in one's hand, or the file being made: only where they stand is animated. */
const POSE_ONLY = /^(render$|structure\/|curve\/grease-pencil|curve\/paint-on-geometry|object\/terrain|object\/sculpt|texture\/paint|texture\/mix|mask\/)/;

export function isAutoKeyed(node: NodeInstance, def: NodeDefinition | undefined, param: string): boolean {
  if (!def) return false;
  if (POSE.includes(param)) return param in def.defaultParams;
  const fields = def.dynamicParamFields?.(node) ?? def.paramFields ?? [];
  if (POINTS.includes(param)) return fields.some((f) => f.kind === "button" && f.action === TOGGLE_POINTS_KEYFRAME_ACTION);
  // Moving the pivot moves nothing on screen; the location that makes up for it is not a gesture either.
  if (POSE_ONLY.test(node.type) || param === "pivot") return false;
  return fields.some((f) => f.id === param && (f.kind === "number" || f.kind === "vector"));
}

const plain = (v: unknown): unknown => (v === undefined ? 0 : JSON.parse(JSON.stringify(v)));
const isVector = (v: unknown): v is { x: number; y: number; z: number } => v instanceof THREE.Vector3 || (typeof v === "object" && v !== null && "x" in v && "y" in v && "z" in v);
const differs = (a: unknown, b: unknown) => Math.abs(Number(a) - Number(b)) > 1e-9;

/**
 * The store with the tracks this change calls for: only those the setting does not have yet, a vector's axes each on
 * its own as the K key does, and only the axes that moved. The same store when there is nothing to add.
 */
export function withFirstKeys(store: KeyframeStore | undefined, nodeId: string, param: string, before: unknown, after: unknown, frame: number): KeyframeStore | undefined {
  const tracks = store?.[nodeId] ?? {};
  if (tracks[param]?.length) return store;
  const added: Record<string, Keyframe[]> = {};
  const add = (key: string, from: unknown, to: unknown) => {
    if (tracks[key]?.length) return;
    const last = { frame, value: plain(to) };
    added[key] = frame > 0 && from !== undefined ? [{ frame: 0, value: plain(from) }, last] : [last];
  };
  if (Array.isArray(after)) {
    // A point more or less cannot be travelled to: it is a new drawing, not a move.
    const from = Array.isArray(before) && before.length === after.length ? before : undefined;
    if (JSON.stringify(before) !== JSON.stringify(after)) add(param, from, after);
  } else if (isVector(after)) {
    const from = isVector(before) ? before : undefined;
    for (const axis of ["x", "y", "z"] as const) if (!from || differs(from[axis], after[axis])) add(`${param}.${axis}`, from?.[axis], after[axis]);
  } else if (typeof after === "number" && Number.isFinite(after) && differs(before, after)) {
    add(param, typeof before === "number" ? before : undefined, after);
  }
  return Object.keys(added).length > 0 ? { ...store, [nodeId]: { ...tracks, ...added } } : store;
}
