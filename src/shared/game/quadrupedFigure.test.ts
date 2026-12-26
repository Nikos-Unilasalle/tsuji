import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { evaluateGraph } from "../graph/evaluate";
import { DEFAULT_REGISTRY } from "../graph/nodes";
import { Connection, Graph, NodeInstance, emptyGraph } from "../graph/types";

const node = (id: string, type: string, params: Record<string, unknown> = {}): NodeInstance => ({ id, type, params, position: { x: 0, y: 0 } });
const wire = (fromNode: string, fromSocket: string, toNode: string, toSocket: string): Connection => ({ id: `${fromNode}.${fromSocket}->${toNode}.${toSocket}`, fromNode, fromSocket, toNode, toSocket });
const last = <T>(list: T[]) => list[list.length - 1];
let run = 0;
function play(nodes: NodeInstance[], connections: Connection[], seconds: number, change?: (t: number, g: Graph) => void) {
  const graph: Graph = { ...emptyGraph(), nodes, connections };
  run++;
  const all = [];
  for (let f = 0; f <= seconds * 60; f++) {
    change?.(f / 60, graph);
    all.push(evaluateGraph({ ...graph }, DEFAULT_REGISTRY, { time: f / 60, step: f, nodeId: "", sessionId: "quad", simulationEpoch: run, isPlaying: true, simulationRun: true } as never));
  }
  return all;
}
/** What is seen of it: its meshes, or the bones, which are instances. */
const boxOf = (o: unknown) => {
  const box = new THREE.Box3();
  (o as THREE.Object3D).updateMatrixWorld(true);
  (o as THREE.Object3D).traverseVisible((m) => {
    if (!(m instanceof THREE.Mesh) || m.userData.isHelper) return;
    if (m instanceof THREE.InstancedMesh) {
      m.computeBoundingBox();
      if (m.count > 0) box.union(m.boundingBox!.clone().applyMatrix4(m.matrixWorld));
    } else if (!bones(o)) box.expandByObject(m, true);
  });
  return box;
};
const bones = (o: unknown) => {
  let found = false;
  (o as THREE.Object3D).traverse((m) => (found ||= m instanceof THREE.InstancedMesh && m.count > 0));
  return found;
};

describe("four legs in a game", () => {
  it.each(["fox", "sheep", "horse"])("stands the built-in %s on the ground, whole", (species) => {
    const end = last(play([node("a", "game/creature", { species, mode: "stay" })], [], 1));
    const box = boxOf(end.get("a")!.geometry);
    expect(Math.abs(box.min.y)).toBeLessThan(0.05);
    const size = box.getSize(new THREE.Vector3());
    expect(size.z).toBeGreaterThan(size.x);
    expect(Object.values(size).every(Number.isFinite)).toBe(true);
  });

  it("makes an animal jump when it is asked", () => {
    const herd = node("a", "game/creature", { species: "fox", mode: "stay", jump: 0 });
    const frames = play([herd], [], 2, (t, g) => (g.nodes = [{ ...herd, params: { ...herd.params, jump: t > 0.5 && t < 0.7 ? 1 : 0 } }]));
    const y = frames.map((r) => (r.get("a")!.position as THREE.Vector3).y);
    expect(Math.max(...y)).toBeGreaterThan(0.3);
    expect(last(y)).toBeCloseTo(0, 5);
  });

  it("gives Animals and the Player the quadruped that is wired in", () => {
    const rig = [node("bones", "rig/quadruped", { species: "wolf" }), node("motion", "rig/quadruped-motion")];
    const link = wire("bones", "geometry", "motion", "skeleton");
    const herd = last(play([...rig, node("a", "game/creature", { count: 2, range: 8 })], [link, wire("motion", "geometry", "a", "geometry")], 0.5)).get("a")!;
    const animals = (herd.geometry as THREE.Group).children;
    expect(animals).toHaveLength(2);
    const middle = (o: THREE.Object3D) => boxOf(o).getCenter(new THREE.Vector3());
    expect(middle(animals[0]).distanceTo(middle(animals[1]))).toBeGreaterThan(0.1);

    const player = last(play([...rig, node("p", "game/player")], [link, wire("motion", "geometry", "p", "character")], 0.5)).get("p")!;
    const box = boxOf(player.geometry);
    expect(Math.abs(box.min.y)).toBeLessThan(0.1);
    expect(box.max.y).toBeLessThan(1.4);
  });
});
