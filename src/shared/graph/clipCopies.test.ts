import { beforeEach, describe, expect, it } from "vitest";
import * as THREE from "three";
import { evaluateGraph, type EvalResult } from "./evaluate";
import { GROUP_TYPE } from "./groups";
import { nodeIssues } from "./nodeIssues";
import { disposeNodeCaches } from "./nodeCaches";
import { DEFAULT_REGISTRY } from "./nodes";
import { simulateKeyDown, simulateKeyUp } from "./nodes/keyboard";
import { emptyGraph, type Graph, type Marker, type NodeInstance } from "./types";

const node = (id: string, type: string, params: Record<string, unknown> = {}): NodeInstance => ({ id, type, params, position: { x: 0, y: 0 } });
const linear = (...points: [number, number][]) => points.map(([frame, value]) => ({ frame, value, easeIn: "linear" as const }));

/** A Kitbash in a Timeline of its own. */
const timeline = (id: string, markers: Marker[], params: Record<string, unknown> = {}): NodeInstance => ({
  ...node(id, GROUP_TYPE, { name: id, timeline: true, clipLength: 60, ...params }),
  subgraph: { ...emptyGraph(), nodes: [node(`${id}_kit`, "modeling/kitbash", { shapes: "box 0 0.5 0  1 1 1  #ff0000 glow=1" })], markers },
});

function player(graph: Graph) {
  let time = 0;
  let results = new Map() as EvalResult;
  const run = (frames: number) => {
    for (let i = 0; i < frames; i++) {
      time += 1 / 30;
      results = evaluateGraph(graph, DEFAULT_REGISTRY, { time, step: Math.round(time * 60), nodeId: "", fps: 30, currentFrame: 0, isPlaying: true, simulationRun: true, keyframes: graph.keyframes } as never);
    }
  };
  const press = (key: string) => {
    simulateKeyDown(key);
    run(1);
    simulateKeyUp(key);
  };
  const kits = (id: string, of: string) => {
    const found: THREE.Mesh[] = [];
    (results.get(id)!.geometry as THREE.Object3D).traverse((o) => o.userData.nodeId === `${of}_kit` && found.push(o as THREE.Mesh));
    return found;
  };
  return { run, press, kits, out: (id: string) => results.get(id)! as Record<string, any> };
}
const height = (m: THREE.Object3D) => Math.round(new THREE.Vector3().setFromMatrixPosition(m.matrix).y * 100) / 100;

const board = (params: Record<string, unknown>, objects: NodeInstance[], keyframes: Graph["keyframes"]): Graph => ({
  ...emptyGraph(),
  nodes: [...objects, node("b", "game/tile-board", { ...params, pace: 0.2 })],
  connections: objects.map((o, i) => ({ id: `w${i}`, fromNode: o.id, fromSocket: "geometry", toNode: "b", toSocket: `object${i}` })),
  keyframes,
});

beforeEach(() => disposeNodeCaches(["b", "crate", "crate_kit", "key", "key_kit", "door", "door_kit", "s", "points"]));

describe("copies of a Timeline's object, each on its own frame", () => {
  it("only the crate that is pushed plays its push, then rests again, and the Timeline is left where it was", () => {
    const g = board(
      { levels: "== A\n@x.\n..x", tiles: ". | floor | floor\n@ | me | player\nx | crate | block | 1 | #ffffff | 1", wonIf: "" },
      [timeline("crate", [{ frame: 0, label: "idle", loop: true }, { frame: 10, label: "push", ownEnd: true }], { clipAutoplay: false })],
      { crate_kit: { "location.y": linear([0, 0], [10, 1], [30, 3]), glow: linear([0, 0], [10, 1], [30, 5]) } },
    );
    const p = player(g);
    p.run(3);
    expect(nodeIssues("b")).toEqual([]);
    const [a, b] = p.kits("b", "crate");
    expect(height(a)).toBe(height(b));
    p.press("arrowright");
    p.run(8);
    const [pushed, other] = p.kits("b", "crate");
    expect(height(pushed)).toBeGreaterThan(1.3);
    expect(height(other)).toBeLessThan(1);
    // Their glow is each their own, too.
    expect(pushed.material).not.toBe(other.material);
    expect(height(p.kits("crate", "crate")[0])).toBe(0);
    p.run(70);
    expect(height(p.kits("b", "crate")[0])).toBeLessThan(1);
  });

  it("a key plays its going away, a door shows itself open while its rule holds", () => {
    const g = board(
      {
        levels: "== A\nk@.D", tiles: ". | floor | floor\n@ | me | player\nk | key | mark | 0 | #ffffff | 1\nD | door | mark | 0 | #ffffff | 2", stepIf: "!on_door | keys > 0", wonIf: "", valueOf: "keys * 10",
        happens: "var keys 0\nwhen enter key set keys = keys + 1 becomes floor\nshow door shut if keys == 0\nshow door open if keys > 0",
      },
      [timeline("key", [{ frame: 0, label: "idle", loop: true }, { frame: 10, label: "gone", ownEnd: true }], { clipLength: 20 }), timeline("door", [{ frame: 0, label: "shut" }, { frame: 20, label: "open", ownEnd: true }, { frame: 40, label: "end" }])],
      { key_kit: { "location.y": linear([0, 0], [10, 0], [19, 9]) }, door_kit: { "location.y": linear([0, 0], [20, 0], [39, 19]) } },
    );
    const p = player(g);
    p.run(3);
    expect(nodeIssues("b")).toEqual([]);
    expect(height(p.kits("b", "door")[0])).toBe(0);
    p.press("arrowleft");
    p.run(9);
    expect(p.out("b").value).toBe(10);
    expect(height(p.kits("b", "key")[0])).toBeGreaterThan(0);
    p.run(40);
    expect(p.kits("b", "key")).toHaveLength(0);
    expect(height(p.kits("b", "door")[0])).toBe(19);
    p.press("backspace");
    p.run(2);
    expect(p.kits("b", "key")).toHaveLength(1);
    expect(p.out("b").value).toBe(0);
    p.press("r");
    p.run(2);
    expect(height(p.kits("b", "door")[0])).toBe(0);
  });

  it("goes round in its slide for as long as it slides, then rests", () => {
    const g = board(
      { levels: "== A\n@iiiii.", tiles: ". | floor | floor\n@ | me | player | 0 | #ffffff | 1\ni | ice | floor | | | | | slide", wonIf: "" },
      [timeline("crate", [{ frame: 0, label: "idle", loop: true }, { frame: 10, label: "slide", loop: true }], { clipAutoplay: false, clipLength: 14 })],
      { crate_kit: { "location.y": linear([0, 0], [9, 0], [10, 5], [13, 5]) } },
    );
    const p = player(g);
    p.run(3);
    p.press("arrowright");
    p.run(16);
    expect(height(p.kits("b", "crate")[0])).toBe(5);
    p.run(20);
    expect(p.out("b")).toMatchObject({ steps: 1 });
    expect(p.out("b").position.x).toBe(3);
    expect(height(p.kits("b", "crate")[0])).toBe(0);
  });

  it("an Instance Spawner's copies move, together or out of step", () => {
    const g = (clipSpread: number): Graph => ({
      ...emptyGraph(),
      nodes: [timeline("crate", []), node("points", "value/constant"), node("s", "structure/spawn", { count: 3, scaleMin: 1, scaleMax: 1, rotYVar: 0, placement: "base", clipSpread, xValues: [0, 2, 4], yValues: [0, 0, 0], zValues: [0, 0, 0] })],
      connections: [{ id: "1", fromNode: "crate", fromSocket: "geometry", toNode: "s", toSocket: "items" }],
      keyframes: { crate_kit: { "location.y": linear([0, 0], [60, 60]) } },
    });
    const heights = (graph: Graph) => {
      const p = player(graph);
      p.run(11);
      const group = p.out("s").geometry as THREE.Object3D;
      group.updateMatrixWorld(true);
      return p.kits("s", "crate").map((k) => Math.round(new THREE.Vector3().setFromMatrixPosition(k.matrixWorld).y));
    };
    expect(heights(g(0))).toEqual([10, 10, 10]);
    disposeNodeCaches(["crate", "s"]);
    const apart = heights(g(1));
    expect(apart[0]).toBe(10);
    expect(new Set(apart).size).toBe(3);
  });

  it("a shape that is rebuilt along the timeline is each copy's own", () => {
    const shapes = (frame: number, h: number) => ({ frame, value: `box 0 0 0  1 ${h} 1  #ffffff`, easeIn: "hold" as const });
    const g = board(
      { levels: "== A\n@x.\n..x", tiles: ". | floor | floor\n@ | me | player\nx | crate | block | 1 | #ffffff | 1", wonIf: "" },
      [timeline("crate", [{ frame: 0, label: "idle" }, { frame: 10, label: "push", ownEnd: true }], { clipAutoplay: false })],
      { crate_kit: { shapes: [shapes(0, 1), shapes(12, 4)] } } as never,
    );
    const p = player(g);
    p.run(3);
    p.press("arrowright");
    p.run(9);
    const tall = p.kits("b", "crate").map((m) => new THREE.Box3().setFromBufferAttribute(m.geometry.attributes.position as THREE.BufferAttribute).max.y);
    expect(tall[0]).toBeCloseTo(2);
    expect(tall[1]).toBeCloseTo(0.5);
  });
});
