import { createNodeCache } from "./nodeCaches";

/*
 * How a pure node (NodeDefinition.pure) whose output changes without a param
 * or input change gets evaluated again. The memo in evaluate.ts reuses a pure
 * node's previous outputs while nothing it can see has changed; something it
 * can't see — an off-thread job landing (offthread/jobs.ts), a timer the node
 * set itself — calls `invalidateNode`, and the next frame runs the node (and,
 * since it ran, everything downstream of it).
 *
 * `setNodeAwaiting` marks a node whose shown result is not yet the one its
 * current inputs ask for (a job in flight). An export capture never reuses
 * such a node: it must run so it can compute the current result inline.
 */

const revisions = createNodeCache<number>();
const awaiting = createNodeCache<true>();

/** Makes the memo run `nodeId` again on the next frame. */
export function invalidateNode(nodeId: string): void {
  revisions.set(nodeId, (revisions.get(nodeId) ?? 0) + 1);
}

/** Bumped by every `invalidateNode`: a memo entry from another revision is stale. */
export function nodeRevision(nodeId: string): number {
  return revisions.get(nodeId) ?? 0;
}

export function setNodeAwaiting(nodeId: string, value: boolean): void {
  if (value) awaiting.set(nodeId, true);
  else awaiting.delete(nodeId);
}

/** The node shows an older result than its inputs ask for (see setNodeAwaiting). */
export function isNodeAwaiting(nodeId: string): boolean {
  return awaiting.has(nodeId);
}
