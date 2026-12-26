import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import { evaluateGraph, type EvalResult } from "../evaluate";
import { disposeNodeCaches } from "../nodeCaches";
import { emptyGraph, type Graph } from "../types";
import { simulateKeyDown, simulateKeyUp } from "./keyboard";

const look = { dx: 0, dy: 0, wheel: 0, idle: 99, double: false };
vi.mock("../../game/playerInput", async (original) => ({
  ...(await original<object>()),
  takeLook: () => {
    const now = { ...look };
    Object.assign(look, { dx: 0, dy: 0, wheel: 0, idle: 99, double: false });
    return now;
  },
}));
const { DEFAULT_REGISTRY } = await import("./index");

function scene(view: Record<string, unknown> = {}, wired: "yaw" | "matrix" | null = "yaw") {
  const graph: Graph = {
    ...emptyGraph(),
    nodes: [
      { id: "view", type: "camera/orbit", params: { distance: 10, pitch: 30, smoothing: 0.001, ...view }, position: { x: 0, y: 0 } },
      { id: "board", type: "game/tile-board", params: { levels: "== A\n...\n.@.\n...", pace: 0.1, wonIf: "" }, position: { x: 0, y: 0 } },
    ],
    connections: wired ? [{ id: "w", fromNode: "view", fromSocket: wired, toNode: "board", toSocket: "view" }] : [],
  };
  let time = 0;
  let results = new Map() as EvalResult;
  const run = (frames: number, over: object = {}) => {
    for (let i = 0; i < frames; i++) results = evaluateGraph(graph, DEFAULT_REGISTRY, { time: (time += 1 / 30), step: 0, nodeId: "", fps: 30, currentFrame: 0, isPlaying: true, simulationRun: true, ...over } as never);
  };
  const press = (key: string) => {
    simulateKeyDown(key);
    run(1);
    simulateKeyUp(key);
    run(10);
  };
  run(2);
  return { run, press, out: (id: string) => results.get(id)! as Record<string, any> };
}

beforeEach(() => disposeNodeCaches(["view", "board"]));
afterEach(() => Object.assign(look, { dx: 0, dy: 0, wheel: 0, idle: 99, double: false }));

describe("Orbit Camera", () => {
  it("starts from the view it is given, looking at its target", () => {
    const s = scene({ target: new THREE.Vector3(1, 2, 3) });
    const { position, matrix } = s.out("view");
    expect(position.toArray().map((v: number) => Math.round(v * 100) / 100)).toEqual([1, 7, 11.66]);
    const ahead = new THREE.Vector3(0, 0, -1).transformDirection(matrix);
    expect(ahead.angleTo(new THREE.Vector3(1, 2, 3).sub(position))).toBeLessThan(1e-6);
  });

  it("is turned and brought closer, within its limits, and goes back on a double click", () => {
    const s = scene({ turn: 40, maxPitch: 60, minPitch: 10, closest: 0.5 });
    Object.assign(look, { dx: -5000, dy: 5000, wheel: -50 });
    s.run(3);
    const { yaw, position } = s.out("view");
    expect(THREE.MathUtils.radToDeg(yaw)).toBeCloseTo(40);
    expect(position.length()).toBeCloseTo(5);
    expect(THREE.MathUtils.radToDeg(Math.asin(position.y / position.length()))).toBeCloseTo(60);
    look.double = true;
    s.run(3);
    expect(s.out("view").yaw).toBeCloseTo(0);
    expect(s.out("view").position.length()).toBeCloseTo(10);
  });

  it("cannot be turned when it is told so, nor in a scene that is not running", () => {
    const s = scene({ enabled: 0 });
    look.dx = 500;
    s.run(3);
    expect(s.out("view").yaw).toBe(0);
    disposeNodeCaches(["view", "board"]);
    const t = scene();
    look.dx = 300;
    t.run(3);
    expect(t.out("view").yaw).not.toBeCloseTo(0);
    t.run(1, { simulationRun: false });
    expect(t.out("view").yaw).toBe(0);
  });

  const walked = (view: Record<string, unknown>, wired: "yaw" | "matrix" | null, key: string) => {
    disposeNodeCaches(["view", "board"]);
    const s = scene(view, wired);
    s.press(key);
    const p = s.out("board").position;
    return [p.x, p.z].map((v) => Math.round(v) + 0);
  };
  it("up on a Tile Board is away from the viewer, from every side", () => {
    expect(walked({ yaw: 0 }, "yaw", "arrowup")).toEqual([0, -1]);
    for (const wired of ["yaw", "matrix"] as const) {
      // Seen from the right, away is to the left.
      expect(walked({ yaw: 90 }, wired, "arrowup")).toEqual([-1, 0]);
      expect(walked({ yaw: 90 }, wired, "arrowright")).toEqual([0, -1]);
      expect(walked({ yaw: 180 }, wired, "arrowup")).toEqual([0, 1]);
      expect(walked({ yaw: -90 }, wired, "arrowup")).toEqual([1, 0]);
      expect(walked({ yaw: 30 }, wired, "arrowup")).toEqual([0, -1]);
    }
    expect(walked({ yaw: 90 }, null, "arrowup")).toEqual([0, -1]);
  });
});
