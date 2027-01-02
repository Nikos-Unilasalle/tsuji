import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import * as THREE from "three";
import { evaluateGraph, type EvalResult } from "../graph/evaluate";
import { nodeIssues } from "../graph/nodeIssues";
import { DEFAULT_REGISTRY } from "../graph/nodes";
import { simulateKeyDown, simulateKeyUp } from "../graph/nodes/keyboard";
import { musicDescriptionOf } from "../graph/nodes/music";
import { deserializeProject } from "../graph/storage";
import { EngineCore } from "../music/engine/core";
import type { Graph } from "../graph/types";
import { initRapier } from "../three/physics/rapierRuntime";
import { findStory } from "./storyRuntime";

/** The game without its garden: what the story and the ball are wired to, however far back. */
function bones(): Graph {
  const whole = deserializeProject(readFileSync("public/demos/demo_game_minigolf.tsuji", "utf8"), DEFAULT_REGISTRY).canvases[0];
  const kept = new Set<string>(["story", "ball_body", "putter_place"]);
  for (let before = -1; before !== kept.size; ) {
    before = kept.size;
    for (const c of whole.connections) if (kept.has(c.toNode)) kept.add(c.fromNode);
  }
  // Nothing in the scene tells the world of these two: they join it.
  for (const id of ["felt", "felt_body", "rails", "rails_body", "boards", "sails_body", "axle"]) kept.add(id);
  return { ...whole, nodes: whole.nodes.filter((n) => kept.has(n.id)), connections: whole.connections.filter((c) => kept.has(c.fromNode) && kept.has(c.toNode)) };
}

describe("Three Holes Before Tea", () => {
  const graph = bones();
  beforeAll(async () => {
    await initRapier();
    // The pictures of a model need a window; its shape, which is all the ball meets, does not.
    (globalThis as { self?: unknown }).self ??= globalThis;
    for (const n of graph.nodes) {
      if (n.type !== "object/gltf") continue;
      const field = DEFAULT_REGISTRY.get(n.type)!.dynamicParamFields!(n).find((f) => f.id === "filePath") as unknown as { onLoaded: (id: string, path: string, bytes: Uint8Array) => void };
      field.onLoaded(n.id, String(n.params.filePath), new Uint8Array(readFileSync(`public/${n.params.filePath}`)));
    }
    await new Promise((done) => setTimeout(done, 400));
  });

  function game() {
    let time = 0;
    let results: EvalResult = new Map() as EvalResult;
    const frame = (fps = 60) => {
      time += 1 / fps;
      results = evaluateGraph(graph, DEFAULT_REGISTRY, { time, step: Math.round(time * 60), nodeId: "", fps: 60, currentFrame: -1, isPlaying: true, simulationRun: true, keyframes: {} } as never);
    };
    const run = (seconds: number) => {
      for (let i = 0; i < seconds * 60; i++) frame();
    };
    const story = () => findStory("main")!;
    const v = (name: string) => Number(story().vars.get(name));
    const until = (what: () => boolean, seconds: number) => {
      for (let i = 0; i < seconds * 60 && !what(); i++) frame();
      return what();
    };
    const ready = (hole: number, seconds = 12) => until(() => v("hole") === hole && v("busy") === 0, seconds);
    /** Turned `aim` degrees to the left of the way the hole starts, with that much of one's strength. */
    const putt = (aim: number, strength: number) => {
      const first = [0, Math.PI / 2, Math.PI / 2][v("hole") - 1];
      story().vars.set("base", first + THREE.MathUtils.degToRad(aim));
      run(0.1);
      simulateKeyDown("space");
      until(() => v("power") >= strength, 3);
      simulateKeyUp("space");
      until(() => v("busy") === 1, 1);
      until(() => v("busy") === 0 || v("phase") === 3, 25);
      return ball();
    };
    const ball = () => results.get("ball_body")!.position as THREE.Vector3;
    return { run, until, ready, putt, v, ball, story, out: (id: string) => results.get(id)! as Record<string, any> };
  }
  /** As one would play: towards a place, as hard as it is far. */
  const towards = (g: ReturnType<typeof game>, x: number, z: number, more = 0) => {
    const at = g.ball();
    const far = Math.hypot(x - at.x, z - at.z);
    const first = [0, 90, 90][g.v("hole") - 1];
    return g.putt(THREE.MathUtils.radToDeg(Math.atan2(at.x - x, at.z - z)) - first, Math.min(1, (Math.max(0, far * 0.36 + more - 0.35) / 13.45) ** (1 / 1.35)));
  };

  it("is played from the first tee to the tea, and keeps the score", () => {
    const g = game();
    g.run(2.5);
    expect(graph.nodes.flatMap((n) => nodeIssues(n.id))).toEqual([]);
    simulateKeyDown("space");
    g.run(0.2);
    simulateKeyUp("space");

    expect(g.ready(1)).toBe(true);
    // The first stroke goes round the bend by the rails alone.
    g.putt(0, 0.9);
    expect(g.ball().z).toBeLessThan(6.5);
    expect(g.ball().x).toBeLessThan(2.2);
    for (let i = 0; i < 6 && g.v("phase") !== 3; i++) towards(g, 0.8, 1.9, 0.5);
    expect(g.v("phase"), "in the first cup").toBe(3);
    const first = g.v("strokes");

    expect(g.ready(2)).toBe(true);
    expect(g.v("score1")).toBe(first);
    expect(g.ball().y).toBeCloseTo(1.85, 1);
    for (let i = 0; i < 12 && g.ball().x > 5; i++) {
      // Not before a sail has just gone by.
      const turned = () => ((g.out("axle").position % (Math.PI / 2)) + Math.PI / 2) % (Math.PI / 2);
      g.until(() => turned() > 0.62 && turned() < 0.7, 4);
      towards(g, -3, -5, 2);
    }
    for (let i = 0; i < 8 && g.v("phase") !== 3; i++) towards(g, -5.5, -5.75, 0.5);
    expect(g.v("phase"), "in the second cup").toBe(3);

    expect(g.ready(3)).toBe(true);
    // Not hard enough, and it rolls back out of the looping.
    g.putt(0, 0.6);
    expect(g.ball().x).toBeGreaterThan(-9);
    for (let i = 0; i < 6 && g.ball().x > -9.3; i++) g.ball().x > -3.5 ? g.putt(0, 1) : towards(g, -2.2, 11);
    expect(g.ball().x, "through the looping").toBeLessThan(-9.3);
    for (let i = 0; i < 10 && g.v("phase") !== 3; i++) g.ball().x > -19 ? towards(g, -20.6, 9.7) : towards(g, -21.7, 9, 0.5);
    expect(g.v("phase"), "in the last cup").toBe(3);

    const scores = [1, 2, 3].map((n) => g.v(`score${n}`));
    expect(g.v("total")).toBe(scores[0] + scores[1] + scores[2]);
    expect(g.until(() => g.story().hud.letter !== null, 12)).toBe(true);
    expect(g.story().hud.letter!.paragraphs.join(" ")).toContain(`for a par of 8: ${scores[0] + scores[1] + scores[2]}`);
    // Once read, it all begins again.
    simulateKeyDown("e");
    g.run(0.1);
    simulateKeyUp("e");
    expect(g.ready(1)).toBe(true);
    expect([g.v("total"), g.v("strokes")]).toEqual([0, 0]);
  }, 120000);

  it("can be tapped ever so gently, the putter staying behind the ball", () => {
    const g = game();
    g.run(2.5);
    simulateKeyDown("space");
    g.run(0.2);
    simulateKeyUp("space");
    g.ready(1);
    g.run(0.5);
    const from = g.ball().clone();
    const head = () => new THREE.Vector3(0, 0.05, 0).applyMatrix4(g.out("putter_place").matrix);
    simulateKeyDown("space");
    g.run(0.05);
    simulateKeyUp("space");
    g.until(() => g.v("busy") === 1, 1);
    while (g.v("club") === 1) {
      g.run(1 / 60);
      // The hole lies towards -z: behind is the greater z.
      expect(head().z - g.ball().z).toBeGreaterThan(0.1);
    }
    expect(g.until(() => g.v("busy") === 0, 15)).toBe(true);
    const gone = from.z - g.ball().z;
    expect(gone).toBeGreaterThan(0.2);
    expect(gone).toBeLessThan(1.4);
    expect(Math.abs(g.ball().x - from.x)).toBeLessThan(0.05);
  }, 60000);

  it("brings back a ball that left the course, twice from the same place, for a stroke each time", () => {
    const g = game();
    g.run(2.5);
    simulateKeyDown("space");
    g.run(0.2);
    simulateKeyUp("space");
    g.ready(1);
    g.putt(0, 0.35);
    const from = g.ball().clone();
    for (const strokes of [3, 5]) {
      // As if it had jumped the rail: the world takes the floor away from under it.
      g.story().vars.set("tx", 30);
      g.story().vars.set("restart", 1);
      g.run(0.05);
      g.story().vars.set("restart", 0);
      for (const k of ["x", "y", "z"] as const) g.story().vars.set(`t${k}`, from[k]);
      g.story().vars.set("strokes", strokes - 1);
      expect(g.until(() => g.v("phase") === 2, 3)).toBe(true);
      expect(g.ready(1)).toBe(true);
      expect(g.v("strokes")).toBe(strokes);
      g.run(0.5);
      expect(g.ball().distanceTo(from)).toBeLessThan(0.4);
    }
  }, 60000);

  it("has a tune that sounds from the start and does not clip", () => {
    const whole = deserializeProject(readFileSync("public/demos/demo_game_minigolf.tsuji", "utf8"), DEFAULT_REGISTRY).canvases[0];
    const band = { ...whole, nodes: whole.nodes.filter((n) => n.type.startsWith("music/")), connections: whole.connections.filter((c) => /^(tempo|music|\w+_(notes|voice))$/.test(c.fromNode)) };
    const results = evaluateGraph(band, DEFAULT_REGISTRY, { time: 0, step: 0, nodeId: "", fps: 60, isPlaying: true } as never);
    const inputs = Object.fromEntries(band.connections.filter((c) => c.toNode === "music").map((c) => [c.toSocket, results.get(c.fromNode)![c.fromSocket]]));
    const song = musicDescriptionOf(inputs, band.nodes.find((n) => n.id === "music")!.params, "music");
    expect(song.tracks).toHaveLength(6);
    const engine = new EngineCore(24_000);
    engine.describe(song);
    // The fullest place: the fourth time round.
    const from = 24_000 * 234;
    engine.play(from);
    const [left, right] = [new Float32Array(24_000 * 20), new Float32Array(24_000 * 20)];
    for (let i = 0; i < left.length; i += 128) engine.render(left, right, i, Math.min(128, left.length - i));
    const peak = left.reduce((most, x, i) => Math.max(most, Math.abs(x), Math.abs(right[i])), 0);
    expect(peak).toBeGreaterThan(0.12);
    expect(peak).toBeLessThan(0.9);
  }, 60000);
});
