import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import { evaluateGraph, disposeEvalSession, type EvalResult } from "../graph/evaluate";
import { nodeIssues } from "../graph/nodeIssues";
import { disposeNodeCaches } from "../graph/nodeCaches";
import { DEFAULT_REGISTRY } from "../graph/nodes";
import { simulateKeyDown, simulateKeyUp } from "../graph/nodes/keyboard";
import { pruneDanglingConnections } from "../graph/pruneConnections";
import { deserializeProject } from "../graph/storage";
import type { Graph, NodeInstance } from "../graph/types";
import { readStoryDoc, writeStoryDoc } from "./cards/storyCards";
import { StoryRuntime } from "./storyRuntime";
import { parseStory } from "./storyScript";

const SESSION = "wired-story";
afterEach(() => disposeEvalSession(SESSION));

const node = (id: string, type: string, params: Record<string, unknown> = {}): NodeInstance => ({ id, type, position: { x: 0, y: 0 }, params: { ...DEFAULT_REGISTRY.get(type)!.defaultParams, ...params } });
const link = (from: string, to: string) => {
  const [a, b] = [from, to].map((s) => [s.slice(0, s.indexOf(".")), s.slice(s.indexOf(".") + 1)]);
  return { id: `${from}->${to}`, fromNode: a[0], fromSocket: a[1], toNode: b[0], toSocket: b[1] };
};
const graphOf = (nodes: NodeInstance[], connections: Graph["connections"] = []): Graph => ({ nodes, connections, keyframes: {}, markers: [], exposedParams: [] });

function player(graph: Graph, session = SESSION) {
  let frame = 0;
  let results: EvalResult = new Map() as EvalResult;
  const step = (patch: Record<string, unknown> = {}) => {
    frame++;
    results = evaluateGraph(graph, DEFAULT_REGISTRY, { time: frame / 30, step: frame, nodeId: "", fps: 30, currentFrame: 0, sessionId: session, isPlaying: true, simulationRun: true, ...patch } as never);
  };
  return { step, run: (seconds: number) => { for (let i = 0; i < seconds * 30; i++) step(); }, out: (id: string) => results.get(id)! as Record<string, any> };
}

describe("Trigger Zone", () => {
  /** The target moves by hand from one frame to the next. */
  const zone = (params: Record<string, unknown>, points?: THREE.Vector3[]) => {
    const def = DEFAULT_REGISTRY.get("logic/trigger-zone")!;
    let frame = 0;
    const id = `zone${Math.random()}`;
    return (target: unknown, patch: Record<string, unknown> = {}) =>
      def.evaluate({ target, zone: points }, { ...def.defaultParams, ...params }, { nodeId: id, time: ++frame / 30, step: frame, sessionId: "z", isPlaying: true, simulationRun: true, connectedInputs: new Set(points ? ["zone", "target"] : ["target"]), ...patch } as never) as Record<string, any>;
  };
  const at = (x: number, y = 0, z = 0) => new THREE.Vector3(x, y, z);

  it("says once that someone came in, and once that they left", () => {
    const z = zone({ radius: 2 });
    expect(z(at(5))).toMatchObject({ inside: 0, enter: 0, leave: 0, distance: 5, index: -1 });
    expect(z(at(1))).toMatchObject({ inside: 1, enter: 1, leave: 0, index: 0 });
    expect(z(at(1))).toMatchObject({ inside: 1, enter: 0, leave: 0 });
    expect(z(at(5))).toMatchObject({ inside: 0, enter: 0, leave: 1 });
    expect(z(at(5))).toMatchObject({ enter: 0, leave: 0 });
  });

  it("gives each zone of a list its own pulse, even when two are entered together", () => {
    const z = zone({ radius: 1 }, [at(0), at(0.5), at(9)]);
    const seen = [];
    for (let i = 0; i < 5; i++) {
      const o = z(at(0.2));
      seen.push(o.enter ? o.index : null);
    }
    expect(seen).toEqual([0, null, 1, null, null]);
  });

  it("turns its box with what it is wired to", () => {
    const turned = new THREE.Matrix4().makeRotationY(Math.PI / 2).setPosition(10, 0, 0);
    const z = zone({ shape: "box", size: at(4, 2, 1) }, turned as never);
    expect(z(at(10, 0, 1.8)).inside).toBe(1);
    expect(z(at(11.8, 0, 0)).inside).toBe(0);
  });

  it("sees what is in front of a camera, not what is behind", () => {
    const camera = new THREE.Matrix4();
    const z = zone({ shape: "cone", radius: 10, angle: 60 }, camera as never);
    expect(z(at(0, 0, -5)).inside).toBe(1);
    expect(z(at(4, 0, -5)).inside).toBe(0);
    expect(z(at(0, 0, 5)).inside).toBe(0);
    expect(z(at(0, 0, -12)).inside).toBe(0);
  });

  it("is nowhere when what it is wired to is missing", () => {
    const def = DEFAULT_REGISTRY.get("logic/trigger-zone")!;
    const out = def.evaluate({ target: at(0), zone: undefined }, def.defaultParams, { nodeId: "z0", time: 0, connectedInputs: new Set(["zone"]) } as never);
    expect(out).toMatchObject({ inside: 0, index: -1 });
  });

  it("starts afresh with the run", () => {
    const z = zone({ radius: 2 });
    expect(z(at(0)).enter).toBe(1);
    expect(z(at(0), { simulationRun: false, isPlaying: false })).toMatchObject({ inside: 1, enter: 0 });
    expect(z(at(0)).enter).toBe(1);
    expect(z(at(0), { simulationEpoch: 3 }).enter).toBe(1);
  });
});

describe("Counter", () => {
  const counter = (params: Record<string, unknown>) => {
    const def = DEFAULT_REGISTRY.get("logic/counter")!;
    let frame = 0;
    const id = `counter${Math.random()}`;
    return (inputs: Record<string, unknown> = {}, patch: Record<string, unknown> = {}) => def.evaluate(inputs, { ...def.defaultParams, ...params }, { nodeId: id, time: ++frame / 30, sessionId: "c", isPlaying: true, simulationRun: true, ...patch } as never) as { value: number; changed: number };
  };

  it("counts rises, not frames", () => {
    const c = counter({ start: 5 });
    expect(c()).toEqual({ value: 5, changed: 0 });
    expect(c({ add: 1 })).toEqual({ value: 6, changed: 1 });
    expect(c({ add: 1 })).toEqual({ value: 6, changed: 0 });
    c();
    expect(c({ add: 1 }).value).toBe(7);
    expect(c({ subtract: 1 }).value).toBe(6);
    expect(c({ reset: 1 }).value).toBe(5);
    expect(c({ add: 1, step: 10 }).value).toBe(15);
    expect(c({}, { simulationEpoch: 1 }).value).toBe(5);
  });

  it("stops at its limits, or goes round", () => {
    const stop = counter({ limits: "stop", min: 0, max: 1 });
    stop({ add: 1 });
    stop();
    expect(stop({ add: 1 })).toEqual({ value: 1, changed: 0 });
    const loop = counter({ limits: "loop", min: 1, max: 3, start: 3 });
    expect(loop({ add: 1 }).value).toBe(1);
    loop();
    expect(loop({ subtract: 1 }).value).toBe(3);
  });
});

describe("a saved game", () => {
  it("gives a Counter back what it had, unless it is told not to", () => {
    const box = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => box.get(k) ?? null, setItem: (k: string, v: string) => void box.set(k, v) });
    try {
      const at = (id: string, formula: string) => node(id, "math/expression", { formula });
      // Three coins in the first second, and no more; the game is saved at two seconds.
      const graph = graphOf(
        [at("coin", "t < 1 && sin(20t) > 0 ? 1 : 0"), at("late", "t > 2 ? 1 : 0"), node("purse", "logic/counter"), node("visit", "logic/counter", { saved: false }), node("story", "game/story", { script: "in late\n\n== kept\nwhen late\nsave", titleScreen: true })],
        [link("coin.value", "purse.add"), link("coin.value", "visit.add"), link("late.value", "story.in:late")],
      );
      const game = player(graph);
      game.run(0.2);
      simulateKeyDown("enter");
      game.run(0.1);
      simulateKeyUp("enter");
      game.run(3);
      const had = game.out("purse").value as number;
      expect(had).toBeGreaterThan(1);
      expect(JSON.parse([...box.values()][0]).values).toEqual([["purse|", had]]);

      // Another day: nothing is picked up any more, and the title screen offers to go on.
      disposeEvalSession(SESSION);
      disposeNodeCaches(graph.nodes.map((n) => n.id));
      const quiet = { ...graph, nodes: graph.nodes.map((n) => (n.id === "coin" ? at("coin", "0") : n)) };
      const again = player(quiet);
      again.run(0.3);
      expect(again.out("purse").value).toBe(0);
      simulateKeyDown("c");
      again.run(0.2);
      simulateKeyUp("c");
      expect(again.out("purse").value).toBe(had);
      expect(again.out("visit").value).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("a Story with sockets of its own", () => {
  const SCRIPT = "in bell\nin who \"nobody\"\nout light 0.5\nout word \"dark\"\nvar secret 3\n\n== rung [repeat] [side]\nwhen bell\nadd secret 1\nset word \"lit\"\ntween light 1 1\n";
  const story = (script: string) => node("story", "game/story", { script, titleScreen: false, save: false });

  it("has the sockets its script declares, and keeps its variables to itself", () => {
    const def = DEFAULT_REGISTRY.get("game/story")!;
    const ins = def.dynamicInputs!([], [], { script: SCRIPT }).map((s) => s.id);
    const outs = def.dynamicOutputs!([], [], { script: SCRIPT });
    expect(ins).toEqual(expect.arrayContaining(["in:bell", "in:who", "player"]));
    expect(outs.filter((s) => s.id.startsWith("out:")).map((s) => [s.id, s.type])).toEqual([["out:light", "value"], ["out:word", "text"]]);
    expect(outs.map((s) => s.id)).toContain("locked");
  });

  it("hears a pulse of one frame, and answers on its outputs", () => {
    const key = node("key", "logic/compare", { op: "greater", a: 0, b: 0.5 });
    const graph = graphOf([key, story(SCRIPT)], [link("key.out", "story.in:bell")]);
    const game = player(graph);
    game.run(0.2);
    expect(game.out("story")).toMatchObject({ "out:light": 0.5, "out:word": "dark" });
    key.params = { ...key.params, a: 1 };
    game.step();
    key.params = { ...key.params, a: 0 };
    game.run(1.2);
    expect(game.out("story")).toMatchObject({ "out:light": 1, "out:word": "lit" });
    expect(nodeIssues("story")).toEqual([]);
  });

  it("does not miss what happened while it was not looking", () => {
    const rt = new StoryRuntime(parseStory(SCRIPT), { sound() {}, save() {}, ground: () => 0 }, [], false, false);
    const input = { advance: false, up: false, down: false, journal: false, start: false, resume: false, use: false };
    rt.step(0, 0.1, input, () => null);
    rt.receive("bell", 1);
    rt.receive("bell", 0);
    rt.step(0.1, 0.1, input, () => null);
    expect(rt.vars.get("secret")).toBe(4);
    rt.step(0.2, 0.1, input, () => null);
    expect(rt.vars.get("bell")).toBe(0);
    expect(rt.vars.get("secret")).toBe(4);
    expect(rt.snapshot().vars).not.toHaveProperty("bell");
    expect(rt.snapshot().vars).toHaveProperty("light");
  });

  it("keeps a wire whose line has gone, and says so", () => {
    const graph = graphOf([node("key", "logic/compare"), story("in chime\nout glow 0\n"), node("lamp", "light/point")], [link("key.out", "story.in:bell"), link("story.out:light", "lamp.intensity")]);
    expect(pruneDanglingConnections(graph, DEFAULT_REGISTRY).connections).toHaveLength(2);
    player(graph).step();
    expect(nodeIssues("story").join("\n")).toMatch(/"bell"[\s\S]*"light"/);
  });

  it("refuses to write what a wire brings, and names used twice", () => {
    expect(parseStory("in bell\n== a\nset bell 1").errors).toHaveLength(1);
    expect(parseStory("in bell\nvar bell 0").errors).toHaveLength(1);
    expect(parseStory("in be.ll").errors).toHaveLength(1);
    expect(parseStory(SCRIPT).errors).toEqual([]);
  });

  it("comes back whole from the story editor", () => {
    const again = writeStoryDoc(readStoryDoc(SCRIPT));
    const [a, b] = [parseStory(SCRIPT), parseStory(again)];
    expect([b.ins, b.outs, b.initial.length, b.errors]).toEqual([a.ins, a.outs, a.initial.length, []]);
  });
});

describe("The Garden Door", () => {
  const load = () => deserializeProject(readFileSync("src/shared/game/fixtures/garden_door.tsuji", "utf8"), DEFAULT_REGISTRY).canvases[0];
  const open = (game: ReturnType<typeof player>) => Number(game.out("story")["out:open"]);
  /** Puts the player somewhere else: the walk itself is not what is tested. */
  const start = (x: number, z: number) => {
    const graph = load();
    graph.nodes.find((n) => n.id === "start")!.params.location = new THREE.Vector3(x, 0, z);
    return player(graph);
  };
  const press = (game: ReturnType<typeof player>, key: string, seconds: number) => {
    simulateKeyDown(key);
    game.run(seconds);
    simulateKeyUp(key);
  };

  it("calls nothing by its name: every rule is a wire", () => {
    const graph = load();
    const script = String(graph.nodes.find((n) => n.id === "story")!.params.script);
    expect(script).not.toMatch(/\bevent\b|^link|^\s*(set|add|tween)\s+\S+\./m);
    expect(graph.connections.filter((c) => c.toSocket.startsWith("in:"))).toHaveLength(4);
    expect(graph.connections.filter((c) => c.fromSocket === "out:open").length).toBeGreaterThan(1);
  });

  it("stays shut without the key", () => {
    const game = start(0, 1.2);
    game.run(1);
    expect(game.out("at_door").inside).toBe(1);
    expect(game.out("letter_e").geometry.visible).toBe(true);
    const box = new THREE.Box3().setFromObject(game.out("door").geometry);
    expect([box.min.x, box.max.x]).toEqual([expect.closeTo(-0.85, 3), expect.closeTo(0.85, 3)]);
    press(game, "e", 0.1);
    game.run(2);
    expect(open(game)).toBe(0);
    expect(nodeIssues("story")).toEqual([]);
    // And it is solid.
    press(game, "arrowup", 1.5);
    expect(game.out("player").position.z).toBeGreaterThan(0.2);
  });

  it("opens with it, lights the lamps and lets the player through", () => {
    const game = start(4, 7.5);
    game.run(0.5);
    expect(game.out("key").geometry.visible).toBe(true);
    press(game, "arrowup", 1.7);
    game.run(0.3);
    expect(game.out("pocket").value).toBe(1);
    expect(game.out("key").geometry.visible).toBe(false);
    // Walking sideways turns the view: steer, as one does.
    const walkTo = (x: number, z: number) => {
      const held = (key: string, on: boolean) => (on ? simulateKeyDown(key) : simulateKeyUp(key));
      for (let i = 0; i < 400; i++) {
        const { position: p } = game.out("player");
        const { yaw } = game.out("player_look");
        if (Math.hypot(x - p.x, z - p.z) < 0.4) break;
        const off = Math.atan2(-(x - p.x), -(z - p.z)) - yaw;
        const turn = Math.atan2(Math.sin(off), Math.cos(off));
        held("arrowleft", turn > 0.1);
        held("arrowright", turn < -0.1);
        held("arrowup", Math.abs(turn) < 0.5);
        game.step();
      }
      for (const key of ["arrowleft", "arrowright", "arrowup"]) held(key, false);
      game.run(0.3);
    };
    walkTo(0, 6);
    walkTo(0, 1.4);
    const dim = game.out("light1").light.intensity;
    press(game, "e", 0.1);
    game.run(2.5);
    expect(open(game)).toBe(1);
    expect(game.out("light1").light.intensity).toBeGreaterThan(dim + 10);
    walkTo(0, -4);
    expect(game.out("in_garden").inside).toBe(1);
  });
});

describe("a place wired to an object", () => {
  const script = `place gate\nplace well 4 -5\n\n== go\nwhen start\nobjective Reach it @gate`;
  const post = (id: string, x: number) => node(id, "object/box", { location: new THREE.Vector3(x, 0.5, -6), scale: new THREE.Vector3(1, 1, 1) });
  const story = (text = script) => node("story", "game/story", { script: text, titleScreen: false, save: false });
  const issues = () => nodeIssues("story") ?? [];

  it("is a socket only when it has no coordinates, and survives the cards", () => {
    const def = DEFAULT_REGISTRY.get("game/story")!;
    const ids = (text: string) => def.dynamicInputs!([], undefined as never, { script: text }).filter((s) => s.id.startsWith("place:"));
    expect(ids(script)).toEqual([{ id: "place:gate", label: "@gate", type: "any" }]);
    expect(parseStory(script).errors).toEqual([]);
    expect(readStoryDoc(script).places).toEqual([{ name: "gate", x: 0, z: 0, up: 0, wired: true }, { name: "well", x: 4, z: -5, up: 0 }]);
    expect(writeStoryDoc(readStoryDoc(script))).toContain("place gate\nplace well 4 -5");
    expect(parseStory("place gate 3").errors).toHaveLength(1);
  });

  it("is between the posts of a merged gate, and follows it", () => {
    const left = post("left", 1);
    const right = post("right", 5);
    const graph = graphOf([left, right, node("gate", "structure/merge"), story()], [link("left.geometry", "gate.in0"), link("right.geometry", "gate.in1"), link("gate.geometry", "story.place:gate")]);
    const p = player(graph);
    p.run(0.2);
    expect(p.out("story").objective.x).toBeCloseTo(3);
    expect(p.out("story").objective.z).toBeCloseTo(-6);
    expect(p.out("story").objective.y).toBeCloseTo(1.6);
    left.params = { ...left.params, location: new THREE.Vector3(3, 0.5, -6) };
    right.params = { ...right.params, location: new THREE.Vector3(7, 0.5, -6) };
    p.run(0.1);
    expect(p.out("story").objective.x).toBeCloseTo(5);
  });

  it("takes an Empty or a position, at their own height", () => {
    const empty = node("gate", "object/empty", { location: new THREE.Vector3(2, 3, 1) });
    for (const socket of ["geometry", "location", "matrix"]) {
      const p = player(graphOf([empty, story()], [link(`gate.${socket}`, "story.place:gate")]), `${SESSION}-${socket}`);
      p.run(0.2);
      expect(p.out("story").objective.toArray().map((v: number) => Math.round(v * 100) / 100)).toEqual([2, 4.6, 1]);
      disposeEvalSession(`${SESSION}-${socket}`);
      disposeNodeCaches("story");
    }
  });

  it("sends the player there", () => {
    const text = `place gate\n\n== go\nwhen start\nteleport @gate yaw 90`;
    const p = player(graphOf([post("gate", 4), story(text)], [link("gate.geometry", "story.place:gate")]));
    p.run(0.2);
    expect(new THREE.Vector3().setFromMatrixPosition(p.out("story").teleport).x).toBeCloseTo(4);
  });

  it("says so when nothing is wired, and shows no marker", () => {
    const p = player(graphOf([story()]));
    p.run(0.2);
    expect(p.out("story").objective).toBeNull();
    expect(p.out("story").text).toBe("Reach it");
    expect(issues().join()).toContain('nothing says where "gate" is');
  });

  it("is still followed after a saved game", () => {
    const program = parseStory(script);
    const hooks = { sound: () => {}, save: () => {}, ground: () => 0, place: () => null };
    const first = new StoryRuntime(program, hooks, [], false, false, "en");
    first.objectiveText = "Reach it";
    first.objectivePlace = program.places.get("gate")!;
    const again = new StoryRuntime(program, hooks, [], false, false, "en");
    again.restore(JSON.parse(JSON.stringify(first.snapshot())));
    expect(again.objectivePlace?.wire).toBe("gate");
  });
});
