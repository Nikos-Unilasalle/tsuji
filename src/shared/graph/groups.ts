import { clipSequences, sequenceSocket } from "./clipSequences";
import { SocketDef, SocketType } from "./sockets";
import { Connection, Graph, NodeDefinition, NodeInstance, NodeRegistry } from "./types";

/**
 * Node groups — a selection collapsed into one node holding a subgraph.
 *
 * This file is the part of that feature every *other* file has to know
 * about: how a group instance's sockets are worked out, and how to walk a
 * graph that now has graphs inside it. The group node type itself, and the
 * recursive evaluation, live in nodes/group.ts.
 *
 * The one rule that ripples everywhere: a group's sockets belong to the
 * *instance*, not to its type. `registry.get(instance.type)` was enough to
 * describe any node until now; for a group it returns a definition with no
 * ports at all. Every caller that needs a node's real sockets goes through
 * `resolveDefinition` instead.
 */

export const GROUP_TYPE = "structure/group";
/** The palette's name for a group with its own timeline; what is placed is a GROUP_TYPE. */
export const TIMELINE_TYPE = "structure/timeline";
/** The palette's name for a Player that opens; what is placed is a GROUP_TYPE (playerGroup.ts). */
export const PLAYER_GROUP_TYPE = "game/player-group";
export const GROUP_INPUT_TYPE = "structure/group-input";
export const GROUP_OUTPUT_TYPE = "structure/group-output";

/**
 * One port on a group's boundary, as stored in the `ports` param of the
 * `structure/group-input` / `structure/group-output` node that declares it.
 *
 * Deliberately not a second list kept on the group node itself: the ports the
 * subgraph wires into and the ports the parent graph wires into are the same
 * ports, and two copies of that list would be two things to keep in step.
 */
export interface GroupPort {
  id: string;
  label: string;
  type: SocketType;
  /**
   * An output port whose object the outside only looks at (a camera's target): the object stays the group's own to
   * draw. Without it, the port takes the object out of the group's scene.
   */
  readOnly?: boolean;
  /** What an input port wants, or an output port is ("player"): dropped in a graph that has it, a real wire is drawn (dropWires.ts). */
  finds?: string;
  /** An input port whose object the group takes for itself (a body to wear): it stops being drawn where it came from. */
  owns?: boolean;
  provides?: string;
}

/**
 * The group node's implicit output: everything built inside it that nothing
 * downstream took ownership of, parented into one container.
 *
 * Without it, dropping a Box inside a group would make it vanish — the
 * viewport draws what the *outer* graph's scene roots resolve to, reading
 * each one's `geometry` output, and the outer graph sees a single node. Hence
 * the id: `geometry` is the socket the viewport looks for, not a name chosen
 * for display. Suppressed when the author has already declared a port with
 * this id, so an explicit output always wins.
 */
export const GROUP_SCENE_OUTPUT: SocketDef = { id: "geometry", label: "Scene", type: "geometry" };

/**
 * The empty socket every boundary carries at the end of its list: wire
 * anything into it and it becomes a real port, typed by whatever was wired.
 *
 * This is how a group grows ports after it exists — the alternative being a
 * dialog asking for a name and a type before you are allowed to make the
 * connection you were already making. `any` so no drag is rejected on its way
 * in; the port that materialises takes the *concrete* type of the socket at
 * the other end, not `any`.
 */
export const NEW_PORT_SOCKET = "__new";

export const CLIP_DESCRIPTION =
  "An object with a timeline of its own: double-click to go inside, put the object there with its skeleton and modifiers, and key them. It loops, plays once, or waits for a Play input or a Story to say \"play door\".";

/** What a group with a timeline of its own is told, and tells (clipPlayback.ts). Prefixed, so an author's port called "play" is theirs. */
export const CLIP_INPUTS: SocketDef[] = [
  { id: "clipPlay", label: "Play", type: "value" },
  { id: "clipStop", label: "Stop", type: "value" },
  { id: "clipGoTo", label: "Go to Frame", type: "value" },
];
/** Those, and one Play for each sequence of this clip. */
function clipInputs(subgraph: Graph): SocketDef[] {
  const sequences = clipSequences(subgraph.markers ?? [], Infinity).map((s): SocketDef => ({ id: sequenceSocket(s.key), label: `Play ${s.label}`, type: "value" }));
  return [CLIP_INPUTS[0], ...sequences, ...CLIP_INPUTS.slice(1)];
}

export const CLIP_OUTPUTS: SocketDef[] = [
  { id: "clipPlaying", label: "Playing", type: "value" },
  { id: "clipFrame", label: "Frame", type: "value" },
  { id: "clipLabel", label: "Marker", type: "text" },
  { id: "clipFinished", label: "Finished", type: "value" },
];
export const NEW_PORT_SOCKET_DEF: SocketDef = { id: NEW_PORT_SOCKET, label: "+", type: "any" };

function isPort(value: unknown): value is GroupPort {
  if (!value || typeof value !== "object") return false;
  const port = value as Partial<GroupPort>;
  return typeof port.id === "string" && port.id.length > 0 && typeof port.type === "string";
}

/** The ports declared by one group-input/group-output instance, ignoring malformed entries. */
export function portsOf(instance: NodeInstance | undefined): GroupPort[] {
  const raw = instance?.params?.ports;
  if (!Array.isArray(raw)) return [];
  return raw.filter(isPort).map((port) => ({
    id: port.id,
    label: port.label || port.id,
    type: port.type,
    ...(port.readOnly ? { readOnly: true } : {}),
    ...(port.owns ? { owns: true } : {}),
    ...(port.finds ? { finds: port.finds } : {}),
    ...(port.provides ? { provides: port.provides } : {}),
  }));
}

function toSockets(ports: GroupPort[]): SocketDef[] {
  return ports.map((port) => ({ id: port.id, label: port.label, type: port.type }));
}

/**
 * The same ports, as sockets that take ownership of the geometry wired into
 * them — what a `structure/group-output` declares.
 *
 * Exposing geometry on the boundary is the author saying "this is what leaves
 * the group", so the node feeding it stops being one of the subgraph's own
 * scene roots and does not also land in the group's container (which would
 * put the same object in two places and let three.js's single-parent rule
 * decide which one wins, differently on different frames).
 */
function toOwningSockets(ports: GroupPort[]): SocketDef[] {
  const readOnly = new Set(ports.filter((port) => port.readOnly).map((port) => port.id));
  return toSockets(ports).map((socket) =>
    (socket.type === "geometry" || socket.type === "any") && !readOnly.has(socket.id) ? { ...socket, owns: true } : socket,
  );
}

/**
 * The boundary nodes of a subgraph. A group has at most one of each — the
 * editor never creates a second — but a hand-edited file could, so the first
 * one found wins rather than the whole group failing to resolve.
 */
export function boundaryNodes(subgraph: Graph): { input?: NodeInstance; output?: NodeInstance } {
  return {
    input: subgraph.nodes.find((n) => n.type === GROUP_INPUT_TYPE),
    output: subgraph.nodes.find((n) => n.type === GROUP_OUTPUT_TYPE),
  };
}

export function groupInputPorts(subgraph: Graph): GroupPort[] {
  return portsOf(boundaryNodes(subgraph).input);
}

export function groupOutputPorts(subgraph: Graph): GroupPort[] {
  return portsOf(boundaryNodes(subgraph).output);
}

/**
 * Whether the group draws through a container of its own, rather than handing
 * out an interior node's object through a declared `geometry` port.
 *
 * This is what decides whether the group has a pose to drag. A container it
 * built is its to place; an object it merely forwards belongs to the node
 * inside that made it — and that node rewrites the object's matrix from its
 * own params every frame, so a second writer would just fight it.
 */
export function groupRendersOwnContainer(subgraph: Graph): boolean {
  return !groupOutputPorts(subgraph).some((port) => port.id === GROUP_SCENE_OUTPUT.id);
}

/**
 * Derived definitions are memoized on the subgraph object itself.
 *
 * Graph state is replaced immutably on every edit (App.tsx), so a new
 * subgraph object *is* the signal that something inside changed — including a
 * renamed or retyped port. An in-place mutation of a subgraph would not
 * invalidate this, which is the same contract `evaluate.ts` already relies on
 * for its structural cache.
 */
const derivedDefinitions = new WeakMap<Graph, { clip: boolean; definition: NodeDefinition }>();

function deriveGroupDefinition(instance: NodeInstance, base: NodeDefinition): NodeDefinition {
  const subgraph = instance.subgraph!;
  const cached = derivedDefinitions.get(subgraph);
  // The one thing the sockets depend on that is not inside the subgraph.
  const clip = Number(instance.params?.timeline ?? 0) > 0;
  if (cached?.clip === clip) return cached.definition;

  const outputs = toSockets(groupOutputPorts(subgraph));
  if (!outputs.some((socket) => socket.id === GROUP_SCENE_OUTPUT.id)) outputs.push(GROUP_SCENE_OUTPUT);

  // The two sockets every object-like node has, in front of the author's own
  // ports: `visible` is the evaluator's generic hide (evaluate.ts), `matrix`
  // is what lets a Transform node drive the container the group renders. A
  // port declared with either id wins — the author asked for that name.
  const ports = groupInputPorts(subgraph);
  const inputs = toSockets(ports).map((socket, i) => (ports[i].owns ? { ...socket, owns: true } : socket));
  const own: SocketDef[] = ([
    { id: "visible", label: "Visible", type: "value" },
    // Only when the group renders its own container: a group that forwards an
    // interior object owns no matrix to compose one into, so offering the
    // socket would be offering something that quietly does nothing.
    ...(groupRendersOwnContainer(subgraph) ? [{ id: "matrix", label: "Matrix", type: "matrix" }] : []),
  ] as SocketDef[]).filter((socket) => !inputs.some((port) => port.id === socket.id));

  const derived: NodeDefinition = {
    ...base,
    ...(clip ? { label: "Timeline", description: CLIP_DESCRIPTION } : {}),
    // Both sides end in the empty socket: a group gains an input from the
    // outside (it shows up on Group Input inside) and an output by dragging
    // out of it (it shows up on Group Output inside).
    inputs: [...own, ...(clip ? clipInputs(subgraph) : []), ...inputs, NEW_PORT_SOCKET_DEF],
    outputs: [...outputs, ...(clip ? CLIP_OUTPUTS : []), NEW_PORT_SOCKET_DEF],
  };
  derivedDefinitions.set(subgraph, { clip, definition: derived });
  return derived;
}

/**
 * The boundary nodes' own sockets are per-instance too, and for the same
 * reason: they *are* the port list. Memoized on the ports array, which the
 * editor replaces rather than mutates whenever a port is added, renamed or
 * retyped.
 */
const derivedBoundaryDefinitions = new WeakMap<object, NodeDefinition>();

function deriveBoundaryDefinition(instance: NodeInstance, base: NodeDefinition): NodeDefinition {
  const key = Array.isArray(instance.params?.ports) ? (instance.params.ports as object) : undefined;
  const cached = key && derivedBoundaryDefinitions.get(key);
  if (cached) return cached;

  const ports = portsOf(instance);
  const derived: NodeDefinition =
    instance.type === GROUP_INPUT_TYPE
      ? { ...base, inputs: [], outputs: [...toSockets(ports), NEW_PORT_SOCKET_DEF] }
      : { ...base, inputs: [...toOwningSockets(ports), NEW_PORT_SOCKET_DEF], outputs: [] };

  if (key) derivedBoundaryDefinitions.set(key, derived);
  return derived;
}

/**
 * A node instance's real definition — its type's, except for a group, whose
 * sockets come from the subgraph it carries.
 *
 * Returns undefined for an unknown type, exactly as `registry.get` did, so
 * every existing "no definition, skip it" branch keeps behaving the same.
 */
export function resolveDefinition(
  instance: NodeInstance | undefined,
  registry: NodeRegistry,
): NodeDefinition | undefined {
  if (!instance) return undefined;
  const base = registry.get(instance.type);
  if (!base) return base;
  if (instance.subgraph) return deriveGroupDefinition(instance, base);
  if (instance.type === GROUP_INPUT_TYPE || instance.type === GROUP_OUTPUT_TYPE) {
    return deriveBoundaryDefinition(instance, base);
  }
  return base;
}

/** True for a node that carries a subgraph — the only kind whose ports vary per instance. */
export function isGroupInstance(instance: NodeInstance | undefined): boolean {
  return Boolean(instance?.subgraph);
}

/**
 * Every graph in a tree, outermost first: the graph itself, then each group's
 * subgraph, depth first.
 *
 * What anything that used to iterate `graph.nodes` once — serialization,
 * pruning, file rehydration, cache disposal — walks instead, so a nested
 * graph is never quietly left out of a pass that was meant to cover the
 * document.
 */
export function walkGraphs(graph: Graph): Graph[] {
  const out: Graph[] = [graph];
  for (const node of graph.nodes) {
    if (node.subgraph) out.push(...walkGraphs(node.subgraph));
  }
  return out;
}

/** Every node instance in a tree, groups themselves included, depth first. */
export function walkNodes(graph: Graph): NodeInstance[] {
  const out: NodeInstance[] = [];
  for (const g of walkGraphs(graph)) out.push(...g.nodes);
  return out;
}

/**
 * Every node id in a tree, groups themselves included.
 *
 * Ids stay globally unique across nesting levels (see NodeInstance.subgraph),
 * so this really is a flat set and the per-node-id caches can be addressed
 * with it directly — deleting a group has to drop what its whole interior
 * owned, not just the group node's own entry.
 */
export function collectAllNodeIds(graph: Graph): string[] {
  return walkNodes(graph).map((n) => n.id);
}

/**
 * A node anywhere in the tree, by id — ids are globally unique, so there is
 * exactly one answer and no path needed to ask the question.
 */
export function findNodeDeep(graph: Graph, nodeId: string): NodeInstance | undefined {
  for (const node of graph.nodes) {
    if (node.id === nodeId) return node;
    if (node.subgraph) {
      const found = findNodeDeep(node.subgraph, nodeId);
      if (found) return found;
    }
  }
  return undefined;
}

/**
 * A node plus the graph that actually holds it — for a caller that needs the
 * node's *context* as well (its connections, its level's keyframes) rather
 * than just the instance.
 */
export function findNodeWithGraph(
  graph: Graph,
  nodeId: string,
): { instance: NodeInstance; graph: Graph } | undefined {
  for (const node of graph.nodes) {
    if (node.id === nodeId) return { instance: node, graph };
    if (node.subgraph) {
      const found = findNodeWithGraph(node.subgraph, nodeId);
      if (found) return found;
    }
  }
  return undefined;
}

/** A node's own wires, in and out, at whatever depth it sits — what a param panel needs to size per-socket fields. */
export function nodeConnections(graph: Graph, nodeId: string): Connection[] {
  const found = findNodeWithGraph(graph, nodeId);
  if (!found) return [];
  return found.graph.connections.filter((c) => c.toNode === nodeId || c.fromNode === nodeId);
}

/**
 * The same graph with one node — at whatever depth it sits — replaced by
 * `update(node)`. Untouched branches keep their object identity, so an edit
 * inside a group doesn't invalidate the caches keyed on every *other*
 * subgraph.
 *
 * Returns the graph itself when the node isn't there, matching the "nothing
 * to update, nothing changes" shape App.tsx's setGraph updaters already use.
 */
export function updateNodeDeep(
  graph: Graph,
  nodeId: string,
  update: (node: NodeInstance) => NodeInstance,
): Graph {
  let changed = false;
  const nodes = graph.nodes.map((node) => {
    if (node.id === nodeId) {
      changed = true;
      return update(node);
    }
    if (!node.subgraph) return node;
    const subgraph = updateNodeDeep(node.subgraph, nodeId, update);
    if (subgraph === node.subgraph) return node;
    changed = true;
    return { ...node, subgraph };
  });
  return changed ? { ...graph, nodes } : graph;
}

/**
 * The same graph with the (sub)graph that directly holds `nodeId` replaced by
 * `update(thatGraph)` — for an edit that touches a node's own level (adding a
 * sibling next to it, wiring it) rather than just the node, wherever it is.
 * Returns the graph itself when the node isn't there.
 */
export function updateGraphHolding(graph: Graph, nodeId: string, update: (holder: Graph) => Graph): Graph {
  if (graph.nodes.some((n) => n.id === nodeId)) return update(graph);
  let changed = false;
  const nodes = graph.nodes.map((node) => {
    if (!node.subgraph) return node;
    const subgraph = updateGraphHolding(node.subgraph, nodeId, update);
    if (subgraph === node.subgraph) return node;
    changed = true;
    return { ...node, subgraph };
  });
  return changed ? { ...graph, nodes } : graph;
}

/**
 * The subgraph a path of group node ids leads to — how the editor addresses
 * "the level currently being edited" after a dive-in.
 *
 * Returns undefined when the path no longer resolves (the group was deleted
 * or undone away), which the caller reads as "pop back to the root".
 */
export function graphAtPath(root: Graph, path: readonly string[]): Graph | undefined {
  let current: Graph = root;
  for (const nodeId of path) {
    const node = current.nodes.find((n) => n.id === nodeId);
    if (!node?.subgraph) return undefined;
    current = node.subgraph;
  }
  return current;
}

/**
 * `root` with the graph at `path` replaced — the write side of graphAtPath,
 * rebuilding only the spine down to it so every untouched branch keeps its
 * object identity (and with it, the evaluator's structural cache and this
 * file's derived definitions).
 */
export function replaceGraphAtPath(root: Graph, path: readonly string[], next: Graph): Graph {
  if (path.length === 0) return next;
  const [head, ...rest] = path;
  return {
    ...root,
    nodes: root.nodes.map((node) => {
      if (node.id !== head || !node.subgraph) return node;
      return { ...node, subgraph: replaceGraphAtPath(node.subgraph, rest, next) };
    }),
  };
}
