import { readFileSync } from "node:fs";
import * as THREE from "three";
import { afterEach, describe, expect, it } from "vitest";
import { collectColliders, createCapsuleState, DEFAULT_CAPSULE_PARAMS, stepCapsule } from "../three/controls/capsuleController";
import { copiesNear, SOFT } from "../three/solidCopies";
import { evaluateGraph } from "./evaluate";
import { DEFAULT_REGISTRY } from "./nodes";
import { simulateKeyDown, simulateKeyUp } from "./nodes/keyboard";
import { deserializeProject } from "./storage";
import type { Graph } from "./types";

/** Posts of 1 × 2 × 1 m, drawn as copies of one mesh. */
function posts(places: [number, number][], scale = 1): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 2, 1), new THREE.MeshBasicMaterial(), places.length);
  places.forEach(([x, z], i) => mesh.setMatrixAt(i, new THREE.Matrix4().makeScale(scale, scale, scale).setPosition(x, 1, z)));
  return mesh;
}
const flat = { height: () => 0, normal: () => new THREE.Vector3(0, 1, 0) };
function walkEast(solid: THREE.Object3D, z: number): THREE.Vector3 {
  const state = createCapsuleState(new THREE.Vector3(0, 0.9, z));
  for (let i = 0; i < 180; i++) {
    const near = new THREE.Sphere(state.position.clone(), 3);
    stepCapsule(state, { move: new THREE.Vector3(1, 0, 0), jump: false }, collectColliders(solid, near), DEFAULT_CAPSULE_PARAMS, 1 / 60, flat);
  }
  return state.position;
}

describe("copies of one mesh, as solid things", () => {
  it("each stop a body where it stands, and leave the rest open", () => {
    const row = posts([[5, 0], [5, 10]]);
    expect(walkEast(row, 0).x).toBeCloseTo(4.5 - DEFAULT_CAPSULE_PARAMS.radius, 1);
    expect(walkEast(row, 10).x).toBeCloseTo(4.5 - DEFAULT_CAPSULE_PARAMS.radius, 1);
    expect(walkEast(row, 5).x).toBeGreaterThan(12);
  });

  it("follow their parent, and their own moves", () => {
    const row = posts([[5, 0]]);
    const group = new THREE.Group().add(row);
    group.position.z = 5;
    expect(walkEast(group, 0).x).toBeGreaterThan(12);
    expect(walkEast(group, 5).x).toBeLessThan(4.5);
    row.setMatrixAt(0, new THREE.Matrix4().setPosition(8, 1, 0));
    row.instanceMatrix.needsUpdate = true;
    expect(walkEast(group, 5).x).toBeCloseTo(7.5 - DEFAULT_CAPSULE_PARAMS.radius, 1);
  });

  it("hand out only those near, and none of the slots scaled away", () => {
    const many = posts(Array.from({ length: 5000 }, (_, i) => [(i % 100) * 4, Math.floor(i / 100) * 4]));
    many.setMatrixAt(0, new THREE.Matrix4().makeScale(0, 0, 0));
    many.updateMatrixWorld(true);
    expect(copiesNear(many)).toHaveLength(4999);
    expect(copiesNear(many, new THREE.Sphere(new THREE.Vector3(40, 1, 40), 2))).toHaveLength(1);
    expect(copiesNear(many, new THREE.Sphere(new THREE.Vector3(0, 0, 0), 1))).toHaveLength(0);
  });

  it("let a body through what is soft", () => {
    const leaves = posts([[5, 0]]);
    leaves.userData[SOFT] = true;
    expect(walkEast(leaves, 0).x).toBeGreaterThan(12);
  });

  it("stop the camera too", () => {
    const camera = DEFAULT_REGISTRY.get("game/follow-camera")!;
    const distance = (obstacles?: THREE.Object3D, id = "cam") => {
      const out = camera.evaluate({ target: new THREE.Vector3(0, 1, 0), yaw: 0, pitch: 0, obstacles }, { ...camera.defaultParams, height: 0, shoulder: 0 }, { nodeId: id, time: 0, step: 0 } as never) as { position: THREE.Vector3 };
      return out.position.z;
    };
    expect(distance()).toBeCloseTo(5.2, 1);
    expect(distance(posts([[0, 3], [20, 3]]), "cam_post")).toBeCloseTo(2.2, 1);
    expect(distance(posts([[4, 3], [20, 3]]), "cam_free")).toBeCloseTo(5.2, 1);
  });
});

describe("The Painted Valley, sown with solid trees and stones", { timeout: 120_000 }, () => {
  /** The valley without its leaves and its grass, which stop nobody. */
  const load = () => {
    const graph = deserializeProject(readFileSync("src/shared/game/fixtures/painted_valley.tsuji", "utf8"), DEFAULT_REGISTRY).canvases[0];
    const gone = new Set(graph.nodes.filter((n) => n.type === "game/ground-cover" || n.type === "game/flow" || n.id === "bushs").map((n) => n.id));
    graph.nodes = graph.nodes.filter((n) => !gone.has(n.id));
    graph.connections = graph.connections.filter((c) => !gone.has(c.fromNode) && !gone.has(c.toNode));
    for (const n of graph.nodes) if (n.type === "object/tree") n.params = { ...n.params, leavesPerBranch: 0 };
    return graph;
  };
  afterEach(() => simulateKeyUp("arrowup"));

  /** Walks Simon north for `seconds` from `back` metres south of a place. */
  function walk(session: string, at: THREE.Vector3, seconds: number, change?: (g: Graph) => void) {
    const graph = load();
    Object.assign(graph.nodes.find((n) => n.id === "start")!.params, { location: new THREE.Vector3(at.x, 0, at.z), rotation: new THREE.Vector3() });
    change?.(graph);
    const path: THREE.Vector3[] = [];
    let out: ReturnType<typeof evaluateGraph> = new Map();
    let spent = 0;
    for (let i = 0; i < seconds * 60; i++) {
      if (i === 5) simulateKeyDown("arrowup");
      const before = performance.now();
      out = evaluateGraph(graph, DEFAULT_REGISTRY, { time: i / 60, step: i, nodeId: "", fps: 60, currentFrame: -1, sessionId: session, isPlaying: true, simulationRun: true } as never);
      if (i > 30) spent += performance.now() - before;
      path.push((out.get("player")!.position as THREE.Vector3).clone());
    }
    simulateKeyUp("arrowup");
    return { path, out, ms: spent / (seconds * 60 - 31) };
  }
  /** Sown places far enough from the others for a straight walk to meet just one. */
  function alone(points: THREE.Vector3[], others: THREE.Vector3[], gap: number) {
    return points.filter((p) => [...points, ...others].every((q) => q === p || Math.hypot(q.x - p.x, q.z - p.z) > gap));
  }

  const nearest = (path: THREE.Vector3[], to: THREE.Vector3) => Math.min(...path.map((p) => Math.hypot(p.x - to.x, p.z - to.z)));
  const unplugged = (g: Graph) => void (g.connections = g.connections.filter((c) => c.toSocket !== "solids"));

  it("stops Simon at trees he would have walked through, without lifting or shaking him", () => {
    const { out } = walk("valley_look", new THREE.Vector3(0, 0, 0), 0.2);
    const trees = out.get("sow_trees")!.points as THREE.Vector3[];
    const stones = out.get("sow_stones")!.points as THREE.Vector3[];
    let met = 0;
    for (const [i, tree] of alone(trees, stones, 3.6).entries()) {
      const from = tree.clone().setZ(tree.z + 3.4);
      if ([...trees, ...stones].some((p) => p !== tree && Math.hypot(p.x - from.x, p.z - from.z) < 3)) continue;
      const open = walk(`valley_open${i}`, from, 4, unplugged);
      // The slope may have turned him away by itself: that says nothing of the tree.
      if (nearest(open.path, tree) > 0.3) continue;
      const { path } = walk(`valley_solid${i}`, from, 4);
      expect(Math.hypot(path[0].x - from.x, path[0].z - from.z)).toBeLessThan(0.1);
      // The thinnest trunk is 14 cm across, and he is 32 cm from his middle to his sides.
      expect(nearest(path, tree)).toBeGreaterThan(0.38);
      const ground = (p: THREE.Vector3[]) => Math.max(...p.map((q) => q.y));
      expect(ground(path)).toBeLessThan(ground(open.path) + 0.5);
      for (let f = 1; f < path.length; f++) expect(path[f].distanceTo(path[f - 1])).toBeLessThan(0.08);
      if (++met === 3) break;
    }
    expect(met).toBe(3);
  });

  it("stays sown the same once something has bumped into the ground", () => {
    const scatter = DEFAULT_REGISTRY.get("physics/sample")!;
    const sown = (id: string, bumped: boolean) => {
      const ground = new THREE.Mesh(new THREE.PlaneGeometry(20, 20, 30, 30).rotateX(-Math.PI / 2));
      if (bumped) collectColliders(ground);
      return scatter.evaluate({ geometry: ground }, { ...scatter.defaultParams, spacing: 1 }, { nodeId: id, time: 0, step: 0 } as never).points as THREE.Vector3[];
    };
    expect(sown("bumped", true)).toEqual(sown("untouched", false));
  });
});
