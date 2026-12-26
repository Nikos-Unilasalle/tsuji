import { BOUNDARY_GAP, boundsOf, connect, uniquePortId, withBoundary } from "./groupSelection";
import {
  GROUP_INPUT_TYPE,
  GROUP_OUTPUT_TYPE,
  GROUP_SCENE_OUTPUT,
  GroupPort,
  NEW_PORT_SOCKET,
  groupInputPorts,
  groupOutputPorts,
  portsOf,
  resolveDefinition,
} from "./groups";
import { isTeleport, teleportSource } from "./nodes/teleport";
import { isOwnedDownstream, outputSocketsOf, resolveSceneRoots } from "./sceneRoots";
import { SocketType } from "./sockets";
import { Connection, Graph, NodeInstance, NodeRegistry } from "./types";

/**
 * Nodes dropped into a group that already exists.
 *
 * The rule is that nothing changes but where they live: every wire keeps carrying the same value, through a port when
 * it now crosses the boundary, and everything that was drawn still is. When that can't be kept, the move is refused
 * with the reason (`whyNotIntoGroup`) rather than done with a wire missing.
 */

/** Clear of the tallest node usually found above it. */
const ROW_GAP = 380;

function movableIds(graph: Graph, ids: readonly string[], groupId: string): Set<string> {
  const wanted = new Set(ids);
  return new Set(
    graph.nodes
      .filter((n) => wanted.has(n.id) && n.id !== groupId && n.type !== GROUP_INPUT_TYPE && n.type !== GROUP_OUTPUT_TYPE)
      .map((n) => n.id),
  );
}

/** Does something outside sit between these nodes? Folded together, it would then feed the very group it reads. */
function wouldLoop(graph: Graph, together: ReadonlySet<string>): boolean {
  const next = new Map<string, string[]>();
  const link = (from: string, to: string) => {
    const list = next.get(from);
    if (list) list.push(to);
    else next.set(from, [to]);
  };
  for (const c of graph.connections) link(c.fromNode, c.toNode);
  for (const n of graph.nodes) if (isTeleport(n)) link(teleportSource(n), n.id);

  const seen = new Set<string>();
  const stack = [...together].flatMap((id) => (next.get(id) ?? []).filter((to) => !together.has(to)));
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (together.has(id)) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    stack.push(...(next.get(id) ?? []));
  }
  return false;
}

/** Why these nodes can't go into this group, in words for the canvas — null when they can. */
export function whyNotIntoGroup(graph: Graph, ids: readonly string[], groupId: string): string | null {
  const group = graph.nodes.find((n) => n.id === groupId);
  const moved = movableIds(graph, ids, groupId);
  if (!group?.subgraph || moved.size === 0) return "Nothing to put in this group";

  const inputs = new Set(groupInputPorts(group.subgraph).map((p) => p.id));
  const outputs = new Set(groupOutputPorts(group.subgraph).map((p) => p.id));
  for (const c of graph.connections) {
    if (moved.has(c.toNode) && c.fromNode === groupId && !outputs.has(c.fromSocket)) return "Stays outside: it uses this group's whole scene";
    if (moved.has(c.fromNode) && c.toNode === groupId && !inputs.has(c.toSocket)) return "Stays outside: it drives this group";
  }
  if (graph.nodes.some((n) => moved.has(n.id) && isTeleport(n) && teleportSource(n) === groupId)) return "Stays outside: it is a teleport of this group";
  if (wouldLoop(graph, new Set([...moved, groupId]))) return "Stays outside: a node between them would be left in a loop — drop it in too";
  return null;
}

/** `graph` with these nodes inside the group, or null when `whyNotIntoGroup` has a reason. */
export function moveIntoGroup(
  graph: Graph,
  ids: readonly string[],
  groupId: string,
  registry: NodeRegistry,
  newId: () => string,
): Graph | null {
  if (whyNotIntoGroup(graph, ids, groupId) !== null) return null;
  const group = graph.nodes.find((n) => n.id === groupId)!;
  const moved = movableIds(graph, ids, groupId);
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));

  const withInput = withBoundary(group.subgraph!, GROUP_INPUT_TYPE, newId);
  const withOutput = withBoundary(withInput.subgraph, GROUP_OUTPUT_TYPE, newId);
  const base = withOutput.subgraph;
  const inputId = withInput.node.id;
  const outputId = withOutput.node.id;
  let inputPorts = portsOf(withInput.node);
  let outputPorts = portsOf(withOutput.node);
  // A new port must not take the name of a socket the group has of its own: it would replace it.
  const takenInputs = new Set([...inputPorts.map((p) => p.id), "visible", "matrix", NEW_PORT_SOCKET]);
  const takenOutputs = new Set([...outputPorts.map((p) => p.id), GROUP_SCENE_OUTPUT.id, NEW_PORT_SOCKET]);

  const typeOf = (nodeId: string, socketId: string): SocketType => {
    const instance = byId.get(nodeId);
    const def = resolveDefinition(instance, registry);
    return (def && outputSocketsOf(def, graph, instance).find((s) => s.id === socketId)?.type) ?? "any";
  };

  const teleportsOfGroup = new Set(graph.nodes.filter((n) => isTeleport(n) && teleportSource(n) === groupId).map((n) => n.id));
  const leavesGroup = (c: Connection) => c.fromNode === groupId || teleportsOfGroup.has(c.fromNode);

  let inner = base.connections;
  let outer: Connection[] = [];
  const crossing: Connection[] = [];
  const fedPorts = new Set<string>();
  const usedPorts = new Set<string>();

  // What the moved nodes fed the group, they now feed directly.
  for (const c of graph.connections) {
    if (!moved.has(c.fromNode) || c.toNode !== groupId) continue;
    fedPorts.add(c.toSocket);
    inner = inner.map((s) => (s.fromNode === inputId && s.fromSocket === c.toSocket ? connect(c.fromNode, c.fromSocket, s.toNode, s.toSocket) : s));
  }
  inputPorts = inputPorts.filter((p) => !fedPorts.has(p.id));

  for (const c of graph.connections) {
    const from = moved.has(c.fromNode);
    const to = moved.has(c.toNode);
    if (from && c.toNode === groupId) continue;
    if (from && to) inner = [...inner, c];
    else if (to && leavesGroup(c)) {
      // What they took from the group, they now take from whatever made it.
      usedPorts.add(c.fromSocket);
      const producer = inner.find((s) => s.toNode === outputId && s.toSocket === c.fromSocket);
      if (producer) inner = [...inner, connect(producer.fromNode, producer.fromSocket, c.toNode, c.toSocket)];
    } else if (from || to) crossing.push(c);
    else outer.push(c);
  }

  const inputPortFor = (fromNode: string, fromSocket: string, label: string): string => {
    const known = outer.find((c) => c.fromNode === fromNode && c.fromSocket === fromSocket && c.toNode === groupId && inputPorts.some((p) => p.id === c.toSocket));
    if (known) return known.toSocket;
    const port: GroupPort = { id: uniquePortId(label, takenInputs), label, type: typeOf(fromNode, fromSocket) };
    inputPorts = [...inputPorts, port];
    outer = [...outer, connect(fromNode, fromSocket, groupId, port.id)];
    return port.id;
  };
  const outputPortFor = (fromNode: string, fromSocket: string, type: SocketType): string => {
    const known = inner.find((c) => c.fromNode === fromNode && c.fromSocket === fromSocket && c.toNode === outputId);
    if (known) return known.toSocket;
    const port: GroupPort = { id: uniquePortId(fromSocket, takenOutputs), label: fromSocket, type };
    outputPorts = [...outputPorts, port];
    inner = [...inner, connect(fromNode, fromSocket, outputId, port.id)];
    return port.id;
  };

  // A teleport reads its source by id, on its own level. Parted from it, the one inside reads the group's input and
  // the one outside reads the group — with the sockets it hands on renamed to the ports they became.
  const teleportPorts = new Map<string, Map<string, string>>();
  const portsOfTeleport = (t: NodeInstance): string[] => {
    const wired = [...new Set(graph.connections.filter((c) => c.fromNode === t.id).map((c) => c.fromSocket))];
    return wired.length > 0 ? wired : portsOf(t).map((p) => p.id);
  };
  const partedInside = new Set<string>();
  const partedOutside = new Set<string>();
  for (const t of graph.nodes) {
    const source = isTeleport(t) ? teleportSource(t) : "";
    if (!byId.has(source) || moved.has(t.id) === moved.has(source)) continue;
    const names = new Map<string, string>();
    for (const socket of portsOfTeleport(t)) {
      names.set(socket, moved.has(t.id) ? inputPortFor(source, socket, socket) : outputPortFor(source, socket, typeOf(source, socket)));
    }
    teleportPorts.set(t.id, names);
    (moved.has(t.id) ? partedInside : partedOutside).add(t.id);
  }
  const renamed = (c: Connection): Connection => {
    const socket = teleportPorts.get(c.fromNode)?.get(c.fromSocket);
    return socket ? connect(c.fromNode, socket, c.toNode, c.toSocket) : c;
  };
  inner = inner.map(renamed);
  outer = outer.map(renamed);

  for (const c of crossing) {
    if (moved.has(c.toNode)) {
      // From a teleport of a node that moved too: the two are one level apart now, so straight from the node.
      const at = partedOutside.has(c.fromNode) ? teleportSource(byId.get(c.fromNode)) : null;
      inner = [...inner, at ? connect(at, c.fromSocket, c.toNode, c.toSocket) : connect(inputId, inputPortFor(c.fromNode, c.fromSocket, c.toSocket), c.toNode, c.toSocket)];
    } else {
      const type = typeOf(c.fromNode, c.fromSocket);
      const socket = teleportPorts.get(c.fromNode)?.get(c.fromSocket) ?? c.fromSocket;
      outer = [...outer, connect(groupId, outputPortFor(c.fromNode, socket, type), c.toNode, c.toSocket)];
    }
  }

  // A port that only served nodes now inside has no one left to serve, and would go on holding their object.
  const idle = new Set([...usedPorts].filter((id) => !outer.some((c) => leavesGroup(c) && c.fromSocket === id)));
  outputPorts = outputPorts.filter((p) => !idle.has(p.id));
  inner = inner.filter((c) => !(c.toNode === outputId && idle.has(c.toSocket)));

  const staying = base.nodes.filter((n) => n.id !== inputId && n.id !== outputId);
  const from = boundsOf(graph.nodes.filter((n) => moved.has(n.id)));
  const top = Math.min(...graph.nodes.filter((n) => moved.has(n.id)).map((n) => n.position.y));
  const room = boundsOf(staying.length > 0 ? staying : [withInput.node]);
  const dx = (staying.length > 0 ? room.minX : room.minX + BOUNDARY_GAP) - from.minX;
  const dy = (staying.length > 0 ? Math.max(...staying.map((n) => n.position.y)) + ROW_GAP : room.midY) - top;
  const arriving = graph.nodes
    .filter((n) => moved.has(n.id))
    .map((n) => ({
      ...n,
      position: { x: n.position.x + dx, y: n.position.y + dy },
      ...(partedInside.has(n.id)
        ? { params: { ...n.params, source: inputId, ports: inputPorts.filter((p) => [...teleportPorts.get(n.id)!.values()].includes(p.id)) } }
        : {}),
    }));

  const build = (): Graph => {
    const subgraph: Graph = {
      ...base,
      nodes: [
        ...base.nodes.map((n) => {
          if (n.id === inputId) return { ...n, params: { ...n.params, ports: inputPorts } };
          if (n.id !== outputId) return n;
          return { ...n, params: { ...n.params, ports: outputPorts }, position: { ...n.position, x: Math.max(n.position.x, from.maxX + dx + BOUNDARY_GAP) } };
        }),
        ...arriving,
      ],
      connections: inner,
    };
    const handedOut = outputPorts.map((p) => ({ id: p.id, label: p.label, type: p.type }));
    return {
      ...graph,
      nodes: graph.nodes
        .filter((n) => !moved.has(n.id))
        .map((n) => {
          if (n.id === groupId) return { ...n, subgraph };
          if (!partedOutside.has(n.id) && !teleportsOfGroup.has(n.id)) return n;
          const keepsScene = teleportsOfGroup.has(n.id) && !handedOut.some((p) => p.id === GROUP_SCENE_OUTPUT.id);
          return { ...n, params: { ...n.params, source: groupId, ports: keepsScene ? [...handedOut, GROUP_SCENE_OUTPUT] : handedOut } };
        }),
      connections: outer,
    };
  };

  // Objects the outside only looks at stay the group's own to draw.
  const before = new Set(portsOf(withOutput.node).map((p) => p.id));
  const markReadOnly = (port: GroupPort): GroupPort => {
    if (port.type !== "geometry" && port.type !== "any") return port;
    return isOwnedDownstream(build(), registry, groupId, undefined, port.id) ? port : { ...port, readOnly: true };
  };
  outputPorts = outputPorts.map((p) => (before.has(p.id) ? p : markReadOnly(p)));

  // A port named `geometry` stands in for the group's whole scene, so anything loose dropped beside it would not be
  // drawn. Under another name it hands out the same object and leaves the scene to the group.
  if (outputPorts.some((p) => p.id === GROUP_SCENE_OUTPUT.id)) {
    const inside = build().nodes.find((n) => n.id === groupId)!.subgraph!;
    if (resolveSceneRoots(inside, registry).some((id) => moved.has(id))) {
      const id = uniquePortId(GROUP_SCENE_OUTPUT.id, takenOutputs);
      const old = GROUP_SCENE_OUTPUT.id;
      outputPorts = outputPorts.map((p) => (p.id === old ? { ...p, id } : p));
      inner = inner.map((c) => (c.toNode === outputId && c.toSocket === old ? connect(c.fromNode, c.fromSocket, outputId, id) : c));
      outer = outer.map((c) => (leavesGroup(c) && c.fromSocket === old ? connect(c.fromNode, id, c.toNode, c.toSocket) : c));
      outputPorts = outputPorts.map((p) => (p.id === id ? markReadOnly(p) : p));
    }
  }

  return build();
}
