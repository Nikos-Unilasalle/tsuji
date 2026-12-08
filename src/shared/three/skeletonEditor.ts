import {
  addJoint,
  childrenOf,
  mirrorJoints,
  readSkeleton,
  removeJoints,
  skeletonParams,
  subdivideBone,
} from "../graph/ik/skeletonEdit";
import { SKELETON_NODE_TYPE } from "../graph/nodes/skeleton";
import { SKIN_GRAPH_NODE_TYPE } from "../graph/nodes/skinGraph";

/** Nodes whose joints the viewport edits with the Skeleton palette (E extrudes, D deletes, the HUD). */
export function isJointEditorNodeType(type: string | undefined): boolean {
  return type === SKELETON_NODE_TYPE || type === SKIN_GRAPH_NODE_TYPE;
}

/**
 * What the Skeleton node's viewport palette and keys do, as plain functions:
 * the node's params and the picked joints in, the params to write and the new
 * selection out (null when the operation does not apply). The viewport only
 * carries the result to the graph, as one undo step.
 *
 * The last picked joint is the active one: a new joint hangs from it.
 */
export type SkeletonOp =
  | "add"
  | "subdivide"
  | "delete"
  | "mirror"
  | "selectChildren"
  | "selectParent"
  | "selectAll"
  | "mode";

export interface SkeletonOpResult {
  params?: Record<string, unknown>;
  selection: number[];
}

/**
 * Per-joint number lists a node may keep alongside its joints (Skin Graph's
 * radii). They are not part of the skeleton itself, so every edit that adds,
 * removes or reorders joints carries them along here: `sources[i]` lists the
 * old joints new joint i takes its value from (their mean), empty for none.
 */
export const JOINT_LISTS = ["radii"] as const;

function carryJointLists(params: Record<string, unknown>, oldCount: number, sources: number[][]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of JOINT_LISTS) {
    const raw = params[key];
    if (!Array.isArray(raw)) continue;
    const old = Array.from({ length: oldCount }, (_, i) => Number(raw[i]));
    const known = old.filter((v) => Number.isFinite(v));
    const fallback = known.length ? known[known.length - 1] : 0;
    out[key] = sources.map((from) => {
      const vals = from.map((i) => old[i]).filter((v) => Number.isFinite(v));
      return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : fallback;
    });
  }
  return out;
}

/** Identity sources for the first `n` joints, then `extra` appended. */
function keepAll(n: number, extra: number[][]): number[][] {
  return [...Array.from({ length: n }, (_, i) => [i]), ...extra];
}

export function skeletonOp(op: SkeletonOp, params: Record<string, unknown>, picked: number[]): SkeletonOpResult | null {
  const data = readSkeleton(params);
  const n = data.points.length;
  const selection = picked.filter((i) => i >= 0 && i < n);
  const active = selection.length ? selection[selection.length - 1] : -1;

  // Selecting never changes the rig.
  if (op === "selectAll") return { selection: data.points.map((_, i) => i) };
  if (op === "selectChildren") {
    const kids = selection.flatMap((i) => childrenOf(data, i));
    return kids.length ? { selection: [...new Set(kids)] } : null;
  }
  if (op === "selectParent") {
    const parents = [...new Set(selection.map((i) => data.parents[i]).filter((p) => p >= 0))];
    return parents.length ? { selection: parents } : null;
  }

  if (op === "mode") {
    const editing = String(params.mode ?? "Edit") !== "Pose";
    if (editing) return { params: { mode: "Pose", restPoints: data.points.map((p) => p.clone()) }, selection };
    // Back to the rest pose: the joints return to where Edit mode left them.
    const stored = Array.isArray(params.restPoints) ? params.restPoints : [];
    return {
      params: { mode: "Edit", ...(stored.length === n ? { pointsList: readSkeleton({ pointsList: stored }).points } : {}), restPoints: [] },
      selection,
    };
  }

  // Changing the joints themselves is for Edit mode: in Pose mode the rest is fixed.
  if (String(params.mode ?? "Edit") === "Pose") return null;

  if (op === "add") {
    const parent = active >= 0 ? active : n - 1;
    const added = addJoint(data, parent);
    return { params: { ...skeletonParams(added.data), ...carryJointLists(params, n, keepAll(n, [[parent]])) }, selection: [added.index] };
  }
  if (op === "subdivide") {
    const split = subdivideBone(data, active);
    if (!split) return null;
    return { params: { ...skeletonParams(split.data), ...carryJointLists(params, n, keepAll(n, [[active, data.parents[active]]])) }, selection: [split.index] };
  }
  if (op === "delete") {
    const removed = removeJoints(data, selection);
    if (!removed) return null;
    const sources: number[][] = Array.from({ length: removed.data.points.length }, () => []);
    removed.remap.forEach((to, from) => to >= 0 && sources[to].push(from));
    // Keep something picked: the joint that took the first deleted one's place, or the last.
    const next = Math.min(removed.data.points.length - 1, Math.max(0, Math.min(...selection)));
    return { params: { ...skeletonParams(removed.data), ...carryJointLists(params, n, sources) }, selection: [next] };
  }
  if (op === "mirror") {
    const mirrored = mirrorJoints(data, selection, 0, 0);
    if (!mirrored) return null;
    const copied = [...new Set(selection)].sort((a, b) => a - b).map((j) => [j]);
    return { params: { ...skeletonParams(mirrored.data), ...carryJointLists(params, n, keepAll(n, copied)) }, selection: mirrored.added };
  }
  return null;
}
