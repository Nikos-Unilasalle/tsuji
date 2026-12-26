import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { evaluateGraph, type EvalResult } from "../graph/evaluate";
import { nodeIssues } from "../graph/nodeIssues";
import { DEFAULT_REGISTRY } from "../graph/nodes";
import { walkNodes } from "../graph/groups";
import { deserializeProject } from "../graph/storage";
import { initBvhRaycast } from "../three/bvh";
import { findStory } from "./storyRuntime";
import { parseInline } from "./storyScript";

/** « Le moulin », played without a screen: what each timeline does when it is asked. */
describe("the mill", () => {
  initBvhRaycast();
  const graph = deserializeProject(readFileSync("public/demos/demo_game_timelines.tsuji", "utf8"), DEFAULT_REGISTRY).canvases[0];
  let time = 0;
  let results: EvalResult;
  const play = (seconds: number) => {
    for (let t = 0; t < seconds; t += 1 / 30) {
      results = evaluateGraph(graph, DEFAULT_REGISTRY, { time, step: Math.round(time * 60), nodeId: "", fps: 60, currentFrame: 0, isPlaying: true, simulationRun: true, keyframes: graph.keyframes } as never);
      time += 1 / 30;
    }
  };
  const clip = (id: string) => results.get(id)! as { clipPlaying: number; clipFrame: number };
  const tell = (text: string) => findStory("main")!.aside(parseInline(text).beat);

  it("waits, opens and shuts the door, and the miller starts the wheel", () => {
    play(1);
    expect(clip("porte")).toMatchObject({ clipPlaying: 0, clipFrame: 0 });
    expect(clip("meunier")).toMatchObject({ clipPlaying: 0, clipFrame: 0 });
    const still = clip("roue").clipFrame;
    expect(still).toBeLessThan(2);

    tell("play porte");
    play(2);
    expect(clip("porte")).toMatchObject({ clipPlaying: 0, clipFrame: 50 });
    tell("play porte");
    play(2);
    expect(clip("porte")).toMatchObject({ clipPlaying: 0, clipFrame: 0 });

    tell("set en_route 1\nplay meunier");
    play(5);
    expect(findStory("main")!.number("tourne")).toBe(0);
    play(3);
    expect(findStory("main")!.number("tourne")).toBe(1);
    const turning = clip("roue").clipFrame;
    play(1);
    expect(clip("roue").clipFrame).not.toBe(turning);
    play(7);
    expect(clip("meunier")).toMatchObject({ clipPlaying: 0, clipFrame: 0 });
    expect(findStory("main")!.number("en_route")).toBe(0);
    expect(walkNodes(graph).flatMap((n) => nodeIssues(n.id))).toEqual([]);
  }, 60000);
});
