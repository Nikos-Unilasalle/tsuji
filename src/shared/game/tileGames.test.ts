import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as THREE from "three";
import { evaluateGraph, type EvalResult } from "../graph/evaluate";
import { nodeIssues } from "../graph/nodeIssues";
import { DEFAULT_REGISTRY } from "../graph/nodes";
import { simulateKeyDown, simulateKeyUp } from "../graph/nodes/keyboard";
import { deserializeProject } from "../graph/storage";
import type { Graph } from "../graph/types";
import { findStory } from "./storyRuntime";
import { buildLevel, readHappenings, readLegend, readLevels, solveBoard } from "./tileBoard";

function player(graph: Graph) {
  let time = 0;
  let results: EvalResult = new Map() as EvalResult;
  const run = (seconds: number) => {
    for (let t = 0; t < seconds; t += 1 / 30) {
      time += 1 / 30;
      results = evaluateGraph(graph, DEFAULT_REGISTRY, { time, step: Math.round(time * 60), nodeId: "", fps: 60, currentFrame: 0, isPlaying: true, simulationRun: true, keyframes: graph.keyframes } as never);
    }
  };
  const press = (key: string, seconds = 0.45) => {
    simulateKeyDown(key);
    run(1 / 30);
    simulateKeyUp(key);
    run(seconds);
  };
  return { run, press, out: (id: string) => results.get(id)! as Record<string, any> };
}
const ARROWS = ["arrowup", "arrowright", "arrowdown", "arrowleft"];

describe("Snow at Noon", () => {
  const graph = deserializeProject(readFileSync("public/demos/demo_game_snow_at_noon.tsuji", "utf8"), DEFAULT_REGISTRY).canvases[0];
  const params = graph.nodes.find((n) => n.id === "board")!.params;
  const { level } = buildLevel(readLevels(String(params.levels)).drafts[0], readLegend(String(params.tiles)).kinds);
  const solution = solveBoard(level!, { stepIf: String(params.stepIf), wonIf: String(params.wonIf), lightTurns: 1, shadowLength: Number(params.shadowLength) });

  it("is won one way only, in sixteen steps", () => {
    expect(solution).toMatchObject({ ways: 1 });
    expect((solution as { steps: number[] }).steps).toHaveLength(16);
  });

  it("is played to the end: refused in the sun, undone, won, and night falls", () => {
    const { run, press, out } = player(graph);
    run(0.5);
    expect(graph.nodes.flatMap((n) => nodeIssues(n.id))).toEqual([]);
    const start = out("board").position.clone();
    const light = new THREE.Vector3().setFromMatrixPosition(out("board").light);
    // Shadows first fall away from the viewer, two and a half times as long as things are tall.
    expect(light.z).toBeGreaterThan(5);
    expect(light.y * 2.5).toBeCloseTo(light.z);

    const [first] = (solution as { steps: number[] }).steps;
    press(ARROWS[first]);
    expect(out("board").steps).toBe(1);
    press("backspace");
    expect(out("board").steps).toBe(0);
    expect(out("board").position.distanceTo(start)).toBeLessThan(1e-6);

    for (const way of (solution as { steps: number[] }).steps) {
      expect(out("board").won).toBe(0);
      press(ARROWS[way]);
      expect(out("board").shade).toBe(1);
    }
    expect(out("board")).toMatchObject({ steps: 16, won: 1 });
    run(6);
    expect(findStory("main")!.number("snowfall.amount")).toBeCloseTo(0.5);
    press("r");
    run(2);
    expect(out("board")).toMatchObject({ steps: 0, won: 0 });
    expect(findStory("main")!.number("snowfall.amount")).toBe(0);
  }, 30000);
});

describe("Gone Fishing", () => {
  const graph = deserializeProject(readFileSync("public/demos/demo_game_gone_fishing.tsuji", "utf8"), DEFAULT_REGISTRY).canvases[0];
  const params = graph.nodes.find((n) => n.id === "board")!.params;
  const { kinds } = readLegend(String(params.tiles));
  const { rows, ...draft } = readLevels(String(params.levels)).drafts[0];
  const rules = { stepIf: String(params.stepIf), wonIf: String(params.wonIf), lightTurns: 0, shadowLength: 1, happens: readHappenings(String(params.happens), kinds).happens };
  const without = (symbol: string) => solveBoard(buildLevel({ ...draft, rows: rows.map((r) => (symbol ? r.split(symbol).join(".") : r)) }, kinds).level!, rules);
  const solution = without("");

  it("is won one way only, and not without its key, its holes or its cube", () => {
    expect(solution).toMatchObject({ ways: 1 });
    expect((solution as { steps: number[] }).steps).toHaveLength(18);
    expect(["k", "0", "x"].map(without)).toEqual(["none", "none", "none"]);
  });

  it("is played to the end, the gate open once the key is taken", () => {
    const { run, press, out } = player(graph);
    run(0.5);
    expect(graph.nodes.flatMap((n) => nodeIssues(n.id))).toEqual([]);
    for (const way of (solution as { steps: number[] }).steps) {
      expect(out("board").won).toBe(0);
      press(ARROWS[way], 1.2);
    }
    expect(out("board")).toMatchObject({ steps: 18, won: 1 });
    expect(findStory("main")!.vars.get("board_keys")).toBe(1);
    expect(graph.nodes.flatMap((n) => nodeIssues(n.id))).toEqual([]);
  }, 30000);
});

describe("a Tile Board by itself", () => {
  const graph = (params: Record<string, unknown>): Graph => ({ nodes: [{ id: "b", type: "game/tile-board", params: { ...DEFAULT_REGISTRY.get("game/tile-board")!.defaultParams, ...params }, position: { x: 0, y: 0 } }], connections: [], keyframes: {}, markers: [] }) as unknown as Graph;

  it("plays the crates it comes with, then the next level", () => {
    const first = String(DEFAULT_REGISTRY.get("game/tile-board")!.defaultParams.levels);
    const rules = { stepIf: "", wonIf: "crate_on_target == crate", lightTurns: 0, shadowLength: 1 };
    const { kinds } = readLegend(String(DEFAULT_REGISTRY.get("game/tile-board")!.defaultParams.tiles));
    const solved = solveBoard(buildLevel(readLevels(first).drafts[0], kinds).level!, rules);
    expect(typeof solved).toBe("object");
    const { run, press, out } = player(graph({ levels: `${first}\n== Two\n@xo` }));
    run(0.3);
    for (const way of (solved as { steps: number[] }).steps) press(ARROWS[way]);
    expect(out("b")).toMatchObject({ won: 1, level: 1 });
    run(5);
    expect(out("b")).toMatchObject({ won: 0, level: 2, title: "Two" });
  });

  it("lays things out with nobody to play, and says what it cannot read", () => {
    const { run, out } = player(graph({ levels: "== Trees\n.x.\nx.x", pointsOf: "crate", fit: 6 }));
    run(0.1);
    expect(out("b").points.map((p: THREE.Vector3) => [p.x, p.z])).toEqual([[0, -1], [-2, 1], [2, 1]]);
    const wrong = player(graph({ levels: "== X\n@?", wonIf: "crates == 1" }));
    wrong.run(0.1);
    expect(nodeIssues("b")).toEqual(['Level 1: Nothing in Tiles is drawn "?"', 'Won If: nothing is called "crates"']);
  });
});
