import { CAMERA_FLY_TO_NODE, CAMERA_NODE } from "./nodes/camera";
import type { Graph } from "./types";

const isCameraLike = (type: string) => type === CAMERA_NODE.type || type === CAMERA_FLY_TO_NODE.type;

/** The graph with that camera the active one and every other inactive; the same graph when it already is so. */
export function withActiveCamera(graph: Graph, nodeId: string): Graph {
  const target = graph.nodes.find((n) => n.id === nodeId);
  if (!target || !isCameraLike(target.type)) return graph;
  // Returning the same graph keeps this off the render path entirely.
  if (target.params.active === true && graph.nodes.every((n) => n.id === nodeId || !isCameraLike(n.type) || n.params.active !== true)) return graph;
  return { ...graph, nodes: graph.nodes.map((n) => (isCameraLike(n.type) ? { ...n, params: { ...n.params, active: n.id === nodeId } } : n)) };
}
