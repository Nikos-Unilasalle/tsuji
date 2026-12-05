import * as THREE from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { evaluateGraph } from "../evaluate";
import { DeferredExecutor, setJobExecutor } from "../offthread/jobs";
import { invalidateNode, nodeRevision } from "../nodeInvalidation";
import type { Connection, Graph, NodeInstance } from "../types";
import { DEFAULT_REGISTRY } from "./index";
import { SDF_SHAPE_NODE, SETTLE_MS, sdfTreeNodeStatus } from "./sdfTreeNodes";

/*
 * What an SDF scene costs once it stands still: a pure chain is not evaluated
 * again, its inner nodes mesh nothing, and a raymarched result gives way to
 * its mesh once settled.
 */

let graphs = 0;
const node = (id: string, type: string, params: Record<string, unknown> = {}): NodeInstance => ({ id, type, params, position: { x: 0, y: 0 } });
const edge = (from: string, to: string, toSocket: string): Connection => ({ id: `${from}-${to}-${toSocket}`, fromNode: from, fromSocket: "geometry", toNode: to, toSocket });

/** Two shapes into an SDF Combine; ids unique per graph so node caches never mix. */
function chain(display: "mesh" | "raymarch" | "raymarchAlways", extra: { nodes?: NodeInstance[]; connections?: Connection[] } = {}) {
  const p = `idle${graphs++}-`;
  const ids = { a: `${p}a`, b: `${p}b`, combine: `${p}combine` };
  const graph: Graph = {
    nodes: [
      node(ids.a, "volume/sdf-shape", { radius: 0.5, display }),
      node(ids.b, "volume/sdf-shape", { radius: 0.3, location: new THREE.Vector3(0.6, 0, 0), display }),
      node(ids.combine, "volume/sdf-csg", { display }),
      ...(extra.nodes ?? []),
    ],
    connections: [edge(ids.a, ids.combine, "geometry"), edge(ids.b, ids.combine, "b"), ...(extra.connections ?? [])],
  } as Graph;
  return { graph, ids, p };
}

const frame = (graph: Graph, time = 0) => evaluateGraph(graph, DEFAULT_REGISTRY, { time, step: 0, nodeId: "" });
const meshOf = (results: ReturnType<typeof frame>, id: string) => results.get(id)?.geometry as THREE.Mesh;
const vertices = (mesh: THREE.Mesh) => mesh.geometry.getAttribute("position")?.count ?? 0;
/** An edit replaces the graph and the node's params, as the editor does. */
const edited = (graph: Graph, index: number, patch: Record<string, unknown>): Graph => ({
  ...graph,
  nodes: graph.nodes.map((n, i) => (i === index ? { ...n, params: { ...n.params, ...patch } } : n)),
});

afterEach(() => {
  setJobExecutor(null);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("an SDF chain at rest", () => {
  it("is not evaluated again while nothing changes", () => {
    const { graph } = chain("mesh");
    const spy = vi.spyOn(SDF_SHAPE_NODE, "evaluate");
    frame(graph);
    expect(spy).toHaveBeenCalledTimes(2);
    frame(graph, 1);
    frame(graph, 2);
    expect(spy).toHaveBeenCalledTimes(2);
  });

  it("runs a node again when invalidated", () => {
    const { graph, ids } = chain("mesh");
    const spy = vi.spyOn(SDF_SHAPE_NODE, "evaluate");
    frame(graph);
    const before = nodeRevision(ids.a);
    invalidateNode(ids.a);
    expect(nodeRevision(ids.a)).toBe(before + 1);
    frame(graph, 1);
    expect(spy).toHaveBeenCalledTimes(3);
  });

  it("meshes only the end of the chain: inner nodes hand on the tree", () => {
    const { graph, ids } = chain("mesh");
    const out = frame(graph);
    expect(vertices(meshOf(out, ids.a))).toBe(0);
    expect(vertices(meshOf(out, ids.b))).toBe(0);
    expect(sdfTreeNodeStatus(ids.a)?.[0].text).toContain("not meshed");
    expect(vertices(meshOf(out, ids.combine))).toBeGreaterThan(100);
  });

  it("keeps the painted colours although A, inner, meshes nothing", () => {
    const { graph, ids } = chain("mesh");
    const painted = { ...graph, nodes: graph.nodes.map((n) => (n.id === ids.b ? { ...n, params: { ...n.params, color: "#ff0000", paint: true } } : n)) };
    const mesh = meshOf(frame(painted), ids.combine);
    expect(mesh.geometry.getAttribute("color")).toBeDefined();
    expect((mesh.material as THREE.Material).vertexColors).toBe(true);
  });

  it("still meshes a node whose output something else reads as a mesh", () => {
    const p = `idle${graphs}-`;
    const { graph, ids } = chain("mesh", {
      nodes: [node(`${p}remesh`, "volume/sdf-to-mesh")],
      connections: [edge(`${p}a`, `${p}remesh`, "geometry")],
    });
    const out = frame(graph);
    expect(vertices(meshOf(out, ids.a))).toBeGreaterThan(100);
    expect(vertices(meshOf(out, ids.b))).toBe(0);
  });

  it("picks up an off-thread mesh when it lands", async () => {
    const executor = new DeferredExecutor();
    setJobExecutor(executor);
    const { graph: start, ids } = chain("mesh");
    frame(start);
    const first = vertices(meshOf(frame(start, 1), ids.combine));
    // A bigger B: the worker meshes it, the old mesh stays meanwhile.
    const graph = edited(start, 1, { radius: 0.45 });
    expect(vertices(meshOf(frame(graph, 2), ids.combine))).toBe(first);
    const revision = nodeRevision(ids.combine);
    await executor.flush();
    expect(nodeRevision(ids.combine)).toBe(revision + 1);
    expect(vertices(meshOf(frame(graph, 3), ids.combine))).not.toBe(first);
  });
});

describe("raymarch while editing, mesh once settled", () => {
  it("raymarches a fresh edit, then shows the mesh once the tree held still", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const executor = new DeferredExecutor();
    setJobExecutor(executor);
    const { graph, ids } = chain("raymarch");
    const editing = meshOf(frame(graph), ids.combine);
    expect(vertices(editing)).toBe(24); // the proxy box
    expect(executor.jobs).toBe(0);

    // Settled: the node is invalidated, asks the worker for its mesh and keeps raymarching meanwhile.
    vi.advanceTimersByTime(SETTLE_MS + 1);
    expect(vertices(meshOf(frame(graph, 1), ids.combine))).toBe(24);
    expect(sdfTreeNodeStatus(ids.combine)?.some((l) => l.text === "Meshing…")).toBe(true);
    vi.useRealTimers();
    await executor.flush();
    expect(executor.jobs).toBe(1);
    const settled = meshOf(frame(graph, 2), ids.combine);
    expect(vertices(settled)).toBeGreaterThan(100);
    expect(settled.material).not.toHaveProperty("side", THREE.BackSide);

    // An edit goes straight back to raymarching.
    expect(vertices(meshOf(frame(edited(graph, 1, { radius: 0.4 }), 3), ids.combine))).toBe(24);
  });

  it("keeps showing meshes while Mesh Resolution is dragged, not the raymarch", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const executor = new DeferredExecutor();
    setJobExecutor(executor);
    const { graph, ids } = chain("raymarch");
    frame(graph);
    vi.advanceTimersByTime(SETTLE_MS + 1);
    frame(graph, 1);
    vi.useRealTimers();
    await executor.flush();
    const coarse = vertices(meshOf(frame(graph, 2), ids.combine));
    expect(coarse).toBeGreaterThan(100);

    // A finer resolution: the coarse mesh stays until the fine one lands.
    const finer = edited(graph, 2, { resolution: 160 });
    expect(vertices(meshOf(frame(finer, 3), ids.combine))).toBe(coarse);
    await executor.flush();
    expect(vertices(meshOf(frame(finer, 4), ids.combine))).toBeGreaterThan(coarse);
  });
});

describe("raymarched (always)", () => {
  it("never hands over to the mesh while nothing downstream reads one", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const executor = new DeferredExecutor();
    setJobExecutor(executor);
    const { graph, ids } = chain("raymarchAlways");
    expect(vertices(meshOf(frame(graph), ids.combine))).toBe(24);
    vi.advanceTimersByTime(SETTLE_MS * 10);
    expect(vertices(meshOf(frame(graph, 1), ids.combine))).toBe(24);
    vi.useRealTimers();
    await executor.flush();
    expect(executor.jobs).toBe(0);
    expect(vertices(meshOf(frame(graph, 2), ids.combine))).toBe(24);
  });
});
