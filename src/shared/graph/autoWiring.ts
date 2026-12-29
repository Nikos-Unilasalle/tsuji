import type { SocketDef } from "./sockets";
import type { Connection, Graph, NodeRegistry } from "./types";

/**
 * Inputs that find their source by themselves (SocketDef.auto / provides).
 *
 * A game has one ground, one sky and one player, and nearly everything in it needs them: wired by hand, that is one
 * more cable to each of the same three nodes for every object placed. So an output may say what it *is* ("landscape"),
 * an input what it *needs*, and the evaluator joins them. It is a real connection in every way that matters — order,
 * memo, `connectedInputs` — it is only not drawn. A wire always wins.
 *
 * Found in the same graph, it is a connection. Otherwise — the ground sits in a folder — the last value
 * seen is read from a store kept per render loop.
 */

export interface AutoWiring {
  connections: Connection[];
  /** Nodes with an auto socket the store answers for: their inputs can change with nothing upstream saying so. */
  storeFed: Set<string>;
}

const EMPTY: AutoWiring = { connections: [], storeFed: new Set() };

export function autoConnections(graph: Graph, registry: NodeRegistry): AutoWiring {
  const providers = new Map<string, { node: string; socket: string }>();
  let any = false;
  for (const n of graph.nodes) {
    const def = registry.get(n.type);
    if (!def) continue;
    any ||= def.inputs.some((s) => s.auto);
    for (const o of def.outputs) {
      if (o.provides && !providers.has(o.provides)) providers.set(o.provides, { node: n.id, socket: o.id });
    }
  }
  if (!any) return EMPTY;
  const wired = new Set(graph.connections.map((c) => `${c.toNode}:${c.toSocket}`));
  const connections: Connection[] = [];
  const storeFed = new Set<string>();
  for (const n of graph.nodes) {
    const def = registry.get(n.type);
    if (!def) continue;
    for (const s of def.inputs) {
      if (!s.auto || wired.has(`${n.id}:${s.id}`)) continue;
      const from = providers.get(s.auto);
      if (from && from.node !== n.id) connections.push({ id: `auto:${n.id}.${s.id}`, fromNode: from.node, fromSocket: from.socket, toNode: n.id, toSocket: s.id });
      else storeFed.add(n.id);
    }
  }
  return { connections, storeFed };
}

/** Per render loop: what each kind was last seen to be, and which node said so. */
const sessions = new Map<string, Map<string, { node: string; value: unknown }>>();

export function forgetAutoSession(id: string): void {
  sessions.delete(id);
}

export function readAuto(session: string, socket: SocketDef): unknown {
  return socket.auto ? sessions.get(session)?.get(socket.auto)?.value : undefined;
}

/** Called as each node is evaluated: what it provides is there for whoever reads the store after it. */
export function recordProvided(session: string, nodeId: string, outputs: readonly SocketDef[], result: Record<string, unknown>): void {
  for (const o of outputs) {
    if (!o.provides) continue;
    let seen = sessions.get(session);
    if (!seen) sessions.set(session, (seen = new Map()));
    const holder = seen.get(o.provides);
    if (!holder || holder.node === nodeId) seen.set(o.provides, { node: nodeId, value: result[o.id] });
  }
}

/** Called once a frame, at the end: drops what a deleted node left behind. */
export function settleAuto(session: string, results: { has(id: string): boolean }): void {
  const seen = sessions.get(session);
  if (!seen) return;
  for (const [kind, holder] of seen) if (!results.has(holder.node)) seen.delete(kind);
}
