import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { evaluateGraph } from "./evaluate";
import { groupSelection } from "./groupSelection";
import { boundaryNodes, groupInputPorts, groupOutputPorts } from "./groups";
import { moveIntoGroup, whyNotIntoGroup } from "./moveIntoGroup";
import { DEFAULT_REGISTRY } from "./nodes";
import { resolveSceneRoots } from "./sceneRoots";
import { Connection, Graph, NodeInstance, emptyGraph } from "./types";

const node = (id: string, type: string, params: Record<string, unknown> = {}, x = 0, y = 0): NodeInstance => ({ id, type, params, position: { x, y } });
const edge = (fromNode: string, fromSocket: string, toNode: string, toSocket: string): Connection => ({
  id: `${fromNode}.${fromSocket}->${toNode}.${toSocket}`,
  fromNode,
  fromSocket,
  toNode,
  toSocket,
});
const graphOf = (nodes: NodeInstance[], connections: Connection[] = []): Graph => ({ ...emptyGraph(), nodes, connections });
const box = (id: string, x: number) => node(id, "object/box", { location: new THREE.Vector3(x, 0, 0) });

/** A type that doesn't exist is skipped by the evaluator, and a test built on it proves nothing. */
const known = (graph: Graph) => {
  for (const n of graph.nodes) if (!DEFAULT_REGISTRY.has(n.type)) throw new Error(`no such node: ${n.type}`);
  return graph;
};

let session = 0;
const run = (graph: Graph) => evaluateGraph(graph, DEFAULT_REGISTRY, { time: 0, step: 0, nodeId: "", sessionId: `move-${session++}` } as never);

/** Where each drawn mesh stands, by x — what "the scene did not change" means here. */
function drawn(graph: Graph): number[] {
  const results = run(graph);
  const scene = new THREE.Scene();
  for (const id of resolveSceneRoots(graph, DEFAULT_REGISTRY)) {
    const g = results.get(id)?.geometry;
    if (g instanceof THREE.Object3D) scene.add(g);
  }
  scene.updateMatrixWorld(true);
  const xs: number[] = [];
  scene.traverse((o) => {
    if (o instanceof THREE.Mesh) xs.push(Math.round(new THREE.Vector3().setFromMatrixPosition(o.matrixWorld).x * 100) / 100);
  });
  return xs.sort((a, b) => a - b);
}

function fold(graph: Graph, ids: string[]): Graph {
  const names = ["G", "gi", "go"];
  return groupSelection(known(graph), ids, DEFAULT_REGISTRY, () => names.shift()!)!.graph;
}
const drop = (graph: Graph, ids: string[]) => moveIntoGroup(graph, ids, "G", DEFAULT_REGISTRY, () => "new")!;
const inside = (graph: Graph) => graph.nodes.find((n) => n.id === "G")!.subgraph!;

/** Every wire ends on a node of its own level, and on a port that exists. */
function expectSound(graph: Graph) {
  const sub = inside(graph);
  for (const level of [graph, sub]) {
    const ids = new Set(level.nodes.map((n) => n.id));
    for (const c of level.connections) expect(ids.has(c.fromNode) && ids.has(c.toNode), c.id).toBe(true);
    expect(new Set(level.connections.map((c) => `${c.toNode}:${c.toSocket}`)).size).toBe(level.connections.length);
  }
  const { input, output } = boundaryNodes(sub);
  const ins = groupInputPorts(sub).map((p) => p.id);
  const outs = groupOutputPorts(sub).map((p) => p.id);
  for (const c of sub.connections) {
    if (c.fromNode === input?.id) expect(ins).toContain(c.fromSocket);
    if (c.toNode === output?.id) expect(outs).toContain(c.toSocket);
  }
  for (const c of graph.connections) {
    if (c.toNode === "G") expect([...ins, "visible", "matrix"]).toContain(c.toSocket);
    if (c.fromNode === "G") expect([...outs, "geometry"]).toContain(c.fromSocket);
  }
}

/** src → a → b → c → sink: 4, then ×3, +1, ×2, +5. */
const chain = () =>
  graphOf(
    [
      node("src", "value/constant", { value: 4 }),
      node("a", "value/math", { op: "multiply", b: 3 }),
      node("b", "value/math", { op: "add", b: 1 }),
      node("c", "value/math", { op: "multiply", b: 2 }),
      node("sink", "value/math", { op: "add", b: 5 }),
    ],
    [edge("src", "out", "a", "a"), edge("a", "out", "b", "a"), edge("b", "out", "c", "a"), edge("c", "out", "sink", "a")],
  );
const sinkOf = (graph: Graph) => run(graph).get("sink")?.out;

describe("dropping nodes into a group: values", () => {
  it.each([["a"], ["c"], ["a,c"], ["src,a"], ["src,a,c"]])("keeps the result with %s dropped in", (list) => {
    const before = fold(chain(), ["b"]);
    expect(sinkOf(before)).toBe(31);
    const after = drop(before, list.split(","));
    expectSound(after);
    expect(sinkOf(after)).toBe(31);
    for (const id of list.split(",")) expect(inside(after).nodes.some((n) => n.id === id)).toBe(true);
  });

  it("does not leave behind the port that served the node now inside", () => {
    const after = drop(fold(chain(), ["b"]), ["src", "a"]);
    expect(groupInputPorts(inside(after))).toEqual([]);
    expect(groupOutputPorts(inside(after))).toHaveLength(1);
  });

  it("shares the port of a source the group already reads", () => {
    const g = graphOf(
      [node("src", "value/constant", { value: 4 }), node("a", "value/math", { op: "multiply", b: 3 }), node("b", "value/math", { op: "add", b: 1 })],
      [edge("src", "out", "a", "a"), edge("src", "out", "b", "a")],
    );
    const after = drop(fold(g, ["a"]), ["b"]);
    expectSound(after);
    expect(groupInputPorts(inside(after))).toHaveLength(1);
    expect(run(after).get("G")).toBeDefined();
  });

  it("refuses what would leave a loop, and takes it with the node in between", () => {
    const before = fold(chain(), ["c"]);
    expect(whyNotIntoGroup(before, ["a"], "G")).toMatch(/loop/);
    expect(moveIntoGroup(before, ["a"], "G", DEFAULT_REGISTRY, () => "new")).toBeNull();
    const after = drop(before, ["a", "b"]);
    expectSound(after);
    expect(sinkOf(after)).toBe(31);
  });

  it("keeps teleports reading their source from either side", () => {
    const tele = (id: string, source: string) => node(id, "utility/teleport", { source, ports: [{ id: "out", label: "Out", type: "value" }] });
    const g = graphOf(
      [node("src", "value/constant", { value: 4 }), tele("t", "src"), node("sink", "value/math", { op: "add", b: 5 }), node("other", "value/constant", { value: 1 })],
      [edge("t", "out", "sink", "a")],
    );
    const before = fold(g, ["other"]);
    expect(sinkOf(before)).toBe(9);
    for (const list of [["src"], ["t"], ["src", "t"]]) {
      const after = drop(before, list);
      expectSound(after);
      expect(sinkOf(after), list.join()).toBe(9);
    }
  });

  it("puts the nodes below what was already there, in the same arrangement", () => {
    const g = graphOf([node("in", "value/constant", {}, 0, 0), node("a", "value/constant", {}, 900, 500), node("b", "value/constant", {}, 1100, 560)]);
    const sub = inside(drop(fold(g, ["in"]), ["a", "b"]));
    const at = (id: string) => sub.nodes.find((n) => n.id === id)!.position;
    expect(at("b").x - at("a").x).toBe(200);
    expect(at("b").y - at("a").y).toBe(60);
    expect(at("a").y).toBeGreaterThan(at("in").y);
  });

  it("puts a group into a group", () => {
    const names = ["H", "hi", "ho"];
    const nested = groupSelection(fold(chain(), ["b"]), ["a"], DEFAULT_REGISTRY, () => names.shift()!)!.graph;
    const after = drop(nested, ["H"]);
    expectSound(after);
    expect(sinkOf(after)).toBe(31);
  });
});

describe("dropping nodes into a group: the scene", () => {
  const merged = () => graphOf([box("a", 1), box("b", 2), box("loose", 3), node("m", "structure/merge")], [edge("a", "geometry", "m", "in0"), edge("b", "geometry", "m", "in1")]);

  it("draws a box dropped into a group of loose boxes", () => {
    const before = fold(graphOf([box("a", 1), box("b", 2)]), ["a"]);
    expect(drawn(drop(before, ["b"]))).toEqual([1, 2]);
  });

  it("draws a loose box dropped into a group whose object a Merge holds", () => {
    const before = fold(merged(), ["a"]);
    expect(drawn(before)).toEqual([1, 2, 3]);
    const after = drop(before, ["loose"]);
    expectSound(after);
    expect(drawn(after)).toEqual([1, 2, 3]);
  });

  it("keeps the group's own boxes when what is dropped in feeds a Merge outside", () => {
    const after = drop(fold(merged(), ["loose"]), ["a"]);
    expectSound(after);
    expect(drawn(after)).toEqual([1, 2, 3]);
  });

  it("takes in the Merge that was reading the group", () => {
    const after = drop(fold(merged(), ["a"]), ["m", "b"]);
    expectSound(after);
    expect(drawn(after)).toEqual([1, 2, 3]);
  });

  it("goes on drawing an object the outside only aims at", () => {
    const g = graphOf([box("target", 4), box("x", 1), node("aim", "transform/look-at")], [edge("target", "geometry", "aim", "target")]);
    const socket = DEFAULT_REGISTRY.get("transform/look-at")?.inputs.find((s) => s.id === "target");
    expect(socket && !socket.owns).toBe(true);
    for (const [first, second] of [["x", "target"], ["target", "x"]]) {
      const before = fold(g, [first]);
      expect(drawn(before)).toEqual([1, 4]);
      const after = drop(before, [second]);
      expectSound(after);
      expect(drawn(after), `${second} into ${first}'s group`).toEqual([1, 4]);
    }
  });

  it("refuses a node that uses the group's whole scene, or drives it", () => {
    const before = fold(graphOf([box("a", 1), node("m", "structure/merge")]), ["a"]);
    expect(whyNotIntoGroup({ ...before, connections: [edge("G", "geometry", "m", "in0")] }, ["m"], "G")).toMatch(/whole scene/);
    expect(whyNotIntoGroup({ ...before, connections: [edge("m", "x", "G", "matrix")] }, ["m"], "G")).toMatch(/drives/);
    expect(whyNotIntoGroup(before, ["G"], "G")).not.toBeNull();
  });
});
