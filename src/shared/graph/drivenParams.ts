import * as THREE from "three";
import { walkNodes } from "./groups";
import type { Graph, NodeInstance, NodeRegistry } from "./types";

/**
 * Settings moved from outside the graph's wires: a Story that turns the sky's hour, a lantern's glow, a door's height.
 *
 * Addressed the way one would say it — "sky.hour", "lantern-1.glow", "door.location.y" — by the node's own name, or
 * the last word of its type when it has none. Several nodes sharing a name move together. Applied where keyframes are:
 * the param and the unwired socket both follow, and a wire still wins.
 */

export function refSlug(text: string): string {
  return text.trim().toLowerCase().replace(/[\s.]+/g, "-").replace(/[^\p{L}\p{N}_-]/gu, "");
}

export function nodeRef(node: Pick<NodeInstance, "type" | "params">): string {
  const own = refSlug(String(node.params.name ?? ""));
  // A Story's name is its own business, not a label.
  return own && node.type !== "game/story" ? own : refSlug(node.type.split("/").pop() ?? "");
}

export type DrivenValue = number | string;

const owners = new Map<string, Map<string, Map<string, DrivenValue>>>();

/** `values` by full address, "sky.hour" → 21. */
export function publishDriven(owner: string, values: ReadonlyMap<string, DrivenValue>): void {
  if (values.size === 0) {
    owners.delete(owner);
    return;
  }
  const byNode = new Map<string, Map<string, DrivenValue>>();
  for (const [address, value] of values) {
    const dot = address.indexOf(".");
    if (dot <= 0) continue;
    const ref = address.slice(0, dot).toLowerCase();
    let params = byNode.get(ref);
    if (!params) byNode.set(ref, (params = new Map()));
    params.set(address.slice(dot + 1), value);
  }
  owners.set(owner, byNode);
}

export function withdrawDriven(owner: string): void {
  owners.delete(owner);
}

const refs = new WeakMap<NodeInstance, string>();

export function drivenOf(node: NodeInstance): Map<string, DrivenValue> | null {
  if (owners.size === 0) return null;
  let ref = refs.get(node);
  if (ref === undefined) refs.set(node, (ref = nodeRef(node)));
  let found: Map<string, DrivenValue> | null = null;
  for (const byNode of owners.values()) {
    const mine = byNode.get(ref) ?? byNode.get(node.id.toLowerCase());
    if (mine) found = found ? new Map([...found, ...mine]) : mine;
  }
  return found;
}

/** Writes driven values into a node's (already copied) params. */
export function applyDriven(params: Record<string, unknown>, driven: ReadonlyMap<string, DrivenValue>): void {
  for (const [path, value] of driven) {
    const [id, axis] = path.split(".");
    const base = params[id];
    if (base instanceof THREE.Vector3) {
      if (axis === "x" || axis === "y" || axis === "z") {
        const next = base.clone();
        next[axis] = Number(value) || 0;
        params[id] = next;
      }
    } else if (base instanceof THREE.Color) params[id] = new THREE.Color(value);
    else if (typeof base === "boolean") params[id] = Number(value) > 0.5;
    else if (typeof base === "string") params[id] = String(value);
    else params[id] = typeof value === "number" ? value : Number.isFinite(Number(value)) && value !== "" ? Number(value) : value;
  }
}

/* What there is to drive ------------------------------------------------------ */

let live: { graph: Graph; registry: NodeRegistry } | null = null;

export function setLiveGraph(graph: Graph, registry: NodeRegistry): void {
  if (live?.graph !== graph) live = { graph, registry };
}

export function liveGraph(): { graph: Graph; registry: NodeRegistry } | null {
  return live;
}

/** The value the author gave a setting — where a change of it starts from. */
export function authoredValue(address: string): DrivenValue | undefined {
  if (!live) return undefined;
  const [ref, id, axis] = address.split(".");
  for (const n of walkNodes(live.graph)) {
    if (nodeRef(n) !== ref.toLowerCase() && n.id.toLowerCase() !== ref.toLowerCase()) continue;
    const v = n.params[id] ?? live.registry.get(n.type)?.defaultParams[id];
    if (v instanceof THREE.Vector3) return axis === "x" || axis === "y" || axis === "z" ? v[axis] : undefined;
    if (typeof v === "number" || typeof v === "string") return v;
    if (typeof v === "boolean") return v ? 1 : 0;
  }
  return undefined;
}
