import type { Graph, NodeInstance, NodeRegistry } from "./types";

/**
 * What a node is called when something speaks of it: a Timeline to play, a pose to take. Its own name, or the last word
 * of its type when it has none.
 */

export function refSlug(text: string): string {
  return text.trim().toLowerCase().replace(/[\s.]+/g, "-").replace(/[^\p{L}\p{N}_-]/gu, "");
}

export function nodeRef(node: Pick<NodeInstance, "type" | "params">): string {
  const own = refSlug(String(node.params.name ?? ""));
  // A Story's name is its own business, not a label.
  return own && node.type !== "game/story" ? own : refSlug(node.type.split("/").pop() ?? "");
}

let live: { graph: Graph; registry: NodeRegistry } | null = null;

export function setLiveGraph(graph: Graph, registry: NodeRegistry): void {
  if (live?.graph !== graph) live = { graph, registry };
}

export function liveGraph(): { graph: Graph; registry: NodeRegistry } | null {
  return live;
}
