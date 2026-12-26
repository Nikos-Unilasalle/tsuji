import { readFileSync } from "node:fs";
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { askClips } from "./clipPlayback";
import { evaluateGraph, type EvalResult } from "./evaluate";
import { walkNodes } from "./groups";
import { nodeIssues } from "./nodeIssues";
import { DEFAULT_REGISTRY } from "./nodes";
import { deserializeProject } from "./storage";

/** « Character in Sequences », without a screen or a keyboard. */
describe("the character demo", () => {
  const graph = deserializeProject(readFileSync("public/demos/demo_rig_character_timeline.tsuji", "utf8"), DEFAULT_REGISTRY).canvases[0];
  let time = 0;
  let results: EvalResult;
  const play = (seconds: number, each?: () => void) => {
    for (let t = 0; t < seconds - 1e-6; t += 1 / 60) {
      results = evaluateGraph(graph, DEFAULT_REGISTRY, { time, step: Math.round(time * 60), nodeId: "", fps: 60, currentFrame: 0, isPlaying: true, simulationRun: true, keyframes: graph.keyframes } as never);
      time += 1 / 60;
      each?.();
    }
  };
  const doing = () => results.get("heros")!.clipLabel;
  /** Joints: 11 the right hand, 14 and 17 the feet. */
  const joint = (i: number) => (results.get("squelette")!.joints as THREE.Vector3[])[i].clone();

  it("waits, walks with its feet on the floor, waves and goes back to waiting", () => {
    play(0.5);
    expect(doing()).toBe("repos");
    const low = joint(11).y;

    askClips("heros", { kind: "play", label: "marche" });
    play(0.5);
    let lowest = Infinity;
    let jump = 0;
    let last = joint(14);
    play(3, () => {
      lowest = Math.min(lowest, joint(14).y, joint(17).y);
      jump = Math.max(jump, joint(14).distanceTo(last));
      last = joint(14);
    });
    expect(doing()).toBe("marche");
    // Never through the floor, and nothing leaps where the cycle comes round.
    expect(lowest).toBeGreaterThan(0.05);
    expect(jump).toBeLessThan(0.09);

    askClips("heros", { kind: "play", label: "salut" });
    let leap = 0;
    let hand = joint(11);
    play(1, () => {
      leap = Math.max(leap, joint(11).distanceTo(hand));
      hand = joint(11);
    });
    expect(joint(11).y).toBeGreaterThan(low + 0.6);
    play(2.5, () => {
      leap = Math.max(leap, joint(11).distanceTo(hand));
      hand = joint(11);
    });
    expect(leap).toBeLessThan(0.09);
    expect(doing()).toBe("repos");
    expect(joint(11).y).toBeCloseTo(low, 1);
    expect(walkNodes(graph).flatMap((n) => nodeIssues(n.id))).toEqual([]);
  }, 60000);
});
