import type { SocketDef } from "./sockets";
import { resolveDefinition, walkNodes } from "./groups";
import type { Connection, Graph, NodeRegistry } from "./types";

/**
 * Inputs that find their source by themselves (SocketDef.auto / provides).
 *
 * A game has one ground, one sky and one player, and nearly everything in it needs them: wired by hand, that is one
 * more cable to each of the same three nodes for every object placed. So an output may say what it *is* ("landscape"),
 * an input what it *needs*, and the evaluator joins them. It is a real connection in every way that matters — order,
 * memo, `connectedInputs` — it is only not drawn. A wire always wins.
 *
 * Found in the same graph, it is a connection. Otherwise — the ground sits in a folder, or the socket is `autoLate`
 * because the two need each other — the last value seen is read from a store kept per render loop.
 */

export interface AutoWiring {
  connections: Connection[];
  /** Nodes with an auto socket the store answers for: their inputs can change with nothing upstream saying so. */
  storeFed: Set<string>;
}

const EMPTY: AutoWiring = { connections: [], storeFed: new Set() };

export function autoConnections(graph: Graph, registry: NodeRegistry): AutoWiring {
  const providers = new Map<string, { node: string; socket: string; last?: boolean }>();
  let any = false;
  for (const n of graph.nodes) {
    const def = registry.get(n.type);
    if (!def) continue;
    any ||= def.inputs.some((s) => s.auto);
    for (const o of def.outputs) {
      if (!o.provides) continue;
      const known = providers.get(o.provides);
      if (!known || (known.last && !o.providesLast)) providers.set(o.provides, { node: n.id, socket: o.id, last: o.providesLast });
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
      const from = s.autoLate || s.autoMany ? undefined : providers.get(s.auto);
      if (from && from.node !== n.id) connections.push({ id: `auto:${n.id}.${s.id}`, fromNode: from.node, fromSocket: from.socket, toNode: n.id, toSocket: s.id });
      else storeFed.add(n.id);
    }
  }
  return { connections, storeFed };
}

interface Session {
  one: Map<string, { node: string; value: unknown; last?: boolean }>;
  many: Map<string, unknown[]>;
}
const sessions = new Map<string, Session>();
const sessionOf = (id: string) => {
  let s = sessions.get(id);
  if (!s) sessions.set(id, (s = { one: new Map(), many: new Map() }));
  return s;
};

export function forgetAutoSession(id: string): void {
  sessions.delete(id);
}

export function readAuto(session: string, socket: SocketDef): unknown {
  const s = sessions.get(session);
  if (!s || !socket.auto) return undefined;
  return socket.autoMany ? s.many.get(socket.auto) : s.one.get(socket.auto)?.value;
}

/** Called as each node is evaluated: what it provides is there for whoever reads the store after it. */
export function recordProvided(session: string, nodeId: string, outputs: readonly SocketDef[], result: Record<string, unknown>): void {
  for (const o of outputs) {
    if (!o.provides || o.providesIf) continue;
    const one = sessionOf(session).one;
    const holder = one.get(o.provides);
    if (!holder || holder.node === nodeId || (holder.last && !o.providesLast)) one.set(o.provides, { node: nodeId, value: result[o.id], last: o.providesLast });
  }
}

const listCache = new WeakMap<Graph, { node: string; socket: string; kind: string; param?: string; params: Record<string, unknown>; defaults: Record<string, unknown> }[]>();

/** Called once a frame, at the end: gathers what many nodes provide together, and drops what a deleted node left behind. */
export function settleAuto(session: string, graph: Graph, registry: NodeRegistry, results: { get(id: string): Record<string, unknown> | undefined }): void {
  let list = listCache.get(graph);
  if (!list) {
    list = [];
    for (const n of walkNodes(graph)) {
      const def = resolveDefinition(n, registry);
      for (const o of def?.outputs ?? []) if (o.provides) list.push({ node: n.id, socket: o.id, kind: o.provides, param: o.providesIf, params: n.params, defaults: def!.defaultParams });
    }
    listCache.set(graph, list);
  }
  const s = sessions.get(session);
  if (list.length === 0) {
    if (s) sessions.delete(session);
    return;
  }
  const now = sessionOf(session);
  for (const [kind, holder] of now.one) if (!results.get(holder.node)) now.one.delete(kind);
  now.many.clear();
  for (const p of list) {
    if (p.param && !(p.params[p.param] ?? p.defaults[p.param])) continue;
    const value = results.get(p.node)?.[p.socket];
    if (value === undefined || value === null) continue;
    const all = now.many.get(p.kind);
    if (all) all.push(value);
    else now.many.set(p.kind, [value]);
  }
}
