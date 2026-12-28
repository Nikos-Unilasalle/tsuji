import { isGroupInstance, groupInputPorts, groupOutputPorts } from "./groups";
import type { Connection, Graph, NodeInstance, NodeRegistry } from "./types";

/**
 * The wires a node brings with it when it is dropped.
 *
 * autoWiring.ts joins an input to its source without showing it. A group that opens wants the opposite: the same
 * convenience, once, as real connections — to see, to move, to cut. So a port may say what it `finds` or `provides`,
 * and whatever is dropped, on either side, gets those wires. Nothing here runs again afterwards: a wire cut stays cut.
 */
export function wiresOnDrop(graph: Graph, dropped: ReadonlySet<string>, registry: NodeRegistry): Connection[] {
  interface End { node: NodeInstance; socket: string; kind: string; group: boolean; last: boolean }
  const sources: End[] = [];
  const wants: End[] = [];
  for (const node of graph.nodes) {
    if (isGroupInstance(node)) {
      for (const p of groupOutputPorts(node.subgraph!)) if (p.provides) sources.push({ node, socket: p.id, kind: p.provides, group: true, last: false });
      for (const p of groupInputPorts(node.subgraph!)) if (p.finds) wants.push({ node, socket: p.id, kind: p.finds, group: true, last: false });
      continue;
    }
    const def = registry.get(node.type);
    for (const s of def?.outputs ?? []) for (const kind of [s.provides, s.offers]) if (kind) sources.push({ node, socket: s.id, kind, group: false, last: Boolean(s.providesLast) });
    for (const s of def?.inputs ?? []) if (s.auto && !s.autoMany) wants.push({ node, socket: s.id, kind: s.auto, group: false, last: false });
  }
  const taken = new Set(graph.connections.map((c) => `${c.toNode}:${c.toSocket}`));
  const wires: Connection[] = [];
  for (const want of wants) {
    if (taken.has(`${want.node.id}:${want.socket}`)) continue;
    const kin = sources.filter((s) => s.kind === want.kind && s.node.id !== want.node.id);
    const from = kin.find((s) => !s.last) ?? kin[0];
    // Between two ordinary nodes the evaluator already joins them.
    if (!from || !(from.group || want.group) || !(dropped.has(from.node.id) || dropped.has(want.node.id))) continue;
    wires.push({ id: `${from.node.id}.${from.socket}->${want.node.id}.${want.socket}`, fromNode: from.node.id, fromSocket: from.socket, toNode: want.node.id, toSocket: want.socket });
  }
  return wires;
}
