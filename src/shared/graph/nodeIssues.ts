import { createNodeCache } from "./nodeCaches";

/**
 * What a node wants its author to know: a line it cannot read, a place that does not exist. Shown as a badge on the
 * node itself and at the top of its panel — a console nobody opens is not a way to say something.
 */
const issues = createNodeCache<readonly string[]>();
const listeners = new Set<() => void>();
const NONE: readonly string[] = [];

export function setNodeIssues(nodeId: string, list: readonly string[]): void {
  const old = issues.get(nodeId) ?? NONE;
  if (old.length === list.length && old.every((v, i) => v === list[i])) return;
  if (list.length > 0) issues.set(nodeId, [...list]);
  else issues.delete(nodeId);
  listeners.forEach((l) => l());
}

export function nodeIssues(nodeId: string): readonly string[] {
  return issues.get(nodeId) ?? NONE;
}

export function subscribeIssues(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
