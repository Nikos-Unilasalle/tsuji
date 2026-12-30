import * as THREE from "three";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_REGISTRY } from "../graph/nodes";
import { autoConnections } from "../graph/autoWiring";
import { wiresOnDrop } from "../graph/dropWires";
import { nodeIssues } from "../graph/nodeIssues";
import { nodeRef } from "../graph/nodeNames";
import { disposeEvalSession, evaluateGraph } from "../graph/evaluate";
import { simulateKeyDown, simulateKeyUp } from "../graph/nodes/keyboard";
import { createGameStarterGraph } from "../graph/gameStarter";
import { playerNodes } from "../graph/playerGroup";
import { emptyGraph, type Graph, type NodeInstance } from "../graph/types";
import { insertLine, moveCard, readCards, readPath, replaceLine, writePath, type CardSchema } from "./cards/cards";
import { STORY_CARDS, readStoryDoc, writeStoryDoc } from "./cards/storyCards";
import { landscapeInput } from "../graph/nodes/gameShared";
import { musicDescriptionOf } from "../graph/nodes/music";
import { EngineCore } from "../music/engine/core";
import { sampleHeight } from "./landscapeField";
import { StoryRuntime, findStory } from "./storyRuntime";
import { parseStory } from "./storyScript";
import { DEFAULT_CAPSULE_PARAMS, collectColliders, createCapsuleState, stepCapsule } from "../three/controls/capsuleController";

const node = (id: string, type: string, params: Record<string, unknown> = {}): NodeInstance => ({ id, type, position: { x: 0, y: 0 }, params: { ...DEFAULT_REGISTRY.get(type)!.defaultParams, ...params } });
const graphOf = (nodes: NodeInstance[], connections: Graph["connections"] = []): Graph => ({ nodes, connections, keyframes: {}, markers: [], exposedParams: [] });

const wire = (from: string, fromSocket: string, to: string, toSocket: string) => ({ id: `${from}-${to}.${toSocket}`, fromNode: from, fromSocket, toNode: to, toSocket });
/** A Terrain with a bump, on the vertices around its middle. */
const terrain = (id = "hill", params: Record<string, unknown> = {}) => {
  const sculptOffsets: Record<number, number> = {};
  for (let z = 0; z <= 32; z++) for (let x = 0; x <= 32; x++) sculptOffsets[z * 33 + x] = 4 * Math.exp(-((x - 16) ** 2 + (z - 16) ** 2) / 60);
  return node(id, "object/terrain", { resolution: "32x32", width: 32, depth: 32, sculptOffsets, ...params });
};

const release = () => ["e", "arrowup", "shift"].forEach(simulateKeyUp);

const SESSION = "engine-test";
afterEach(() => disposeEvalSession(SESSION));

/** Plays a graph for a while; `each` sees every frame. */
function play(graph: Graph, seconds: number, each?: (results: ReturnType<typeof evaluateGraph>, frame: number) => void, running = true) {
  let results!: ReturnType<typeof evaluateGraph>;
  for (let frame = 0; frame <= seconds * 30; frame++) {
    results = evaluateGraph(graph, DEFAULT_REGISTRY, { time: frame / 30, step: frame, nodeId: "", renderSize: { width: 1280, height: 720 }, fps: 30, currentFrame: frame, sessionId: SESSION, isPlaying: running, simulationRun: running } as never);
    each?.(results, frame);
  }
  return results;
}

describe("a world without wires", () => {
  const land = terrain("land");

  it("joins an input to what provides it, and lets a wire win", () => {
    const nodes = [land, node("sea", "game/water"), node("sky", "game/sky")];
    const found = autoConnections(graphOf(nodes), DEFAULT_REGISTRY).connections.map((c) => `${c.fromNode}.${c.fromSocket}->${c.toNode}.${c.toSocket}`);
    expect(found).toContain("land.geometry->sea.landscape");
    expect(found).toContain("sky.atmosphere->sea.atmosphere");
    const wired = graphOf([...nodes, terrain("land2")], [{ id: "w", fromNode: "land2", fromSocket: "geometry", toNode: "sea", toSocket: "landscape" }]);
    expect(autoConnections(wired, DEFAULT_REGISTRY).connections.some((c) => c.toNode === "sea" && c.toSocket === "landscape")).toBe(false);
  });

  it("leaves a graph that asks for nothing alone", () => {
    expect(autoConnections(graphOf([node("cube", "object/box")]), DEFAULT_REGISTRY).connections).toEqual([]);
  });
});

describe("what a story may touch", () => {
  it("knows a node by its name, else by what it is", () => {
    expect(nodeRef({ type: "game/sky", params: {} })).toBe("sky");
    expect(nodeRef({ type: "game/sky", params: { name: "Le Ciel" } })).toBe("le-ciel");
  });

  it("changes nothing but its own outs and variables, and says how to go about it", () => {
    const { errors } = parseStory("link lamp.glow 2\nout light 0\n\n== a\nwhen start\nset light 1\ntween sky.hour 21 8\nset lamp.glow 2");
    expect(errors).toHaveLength(3);
    expect(errors.join("\n")).toMatch(/line 1: "link" is gone[\s\S]*line 7: "sky.hour" is a setting of another node: declare an "out"[\s\S]*line 8/);
  });

  it("says which events nobody sends, and hears those it sends itself or a marker does", () => {
    const door: NodeInstance = { id: "door", type: "structure/group", position: { x: 0, y: 0 }, params: { name: "door", timeline: true }, subgraph: { ...emptyGraph(), markers: [{ frame: 1, then: "emit creak" }] } };
    play(graphOf([door, node("story", "game/story", { script: "== a\nwhen start\nemit bell\n\n== b\nwhen event bell | event creak\n\n== c\nwhen event board_won", titleScreen: false, save: false })]), 0.2);
    expect(nodeIssues("story")).toEqual([expect.stringContaining('"board_won"')]);
  });

  it("asks for a gesture by an output", () => {
    const out = play(graphOf([node("story", "game/story", { script: "== a\nwhen start\naction wave", titleScreen: false, save: false })]), 0.2);
    expect(out.get("story")!.action).toBe("wave");
  });
});

describe("cards", () => {
  const told = String((JSON.parse(readFileSync("public/demos/demo_game_island.tsuji", "utf8")).canvases[0].nodes as NodeInstance[]).find((n) => n.id === "story")!.params.script);
  const normal = (t: string) => t.replace(/\s+/g, " ").replace(/\s*\|\s*/g, "|").replace(/\|+$/, "").trim();

  // A card opened and closed without a change must leave the line saying the same thing.
  const roundTrip = (schema: CardSchema, text: string) =>
    readCards(schema, text).filter((c) => !c.comment).flatMap((c) => {
      if (!c.kind) return [`not a card: ${c.text}`];
      const again = readCards(schema, c.kind.write(c.values))[0];
      return JSON.stringify(again?.values) === JSON.stringify(c.values) && again?.kind === c.kind ? [] : [`${c.text}  =>  ${c.kind.write(c.values)}`];
    });

  it("reads and writes back every line of The Island, and one of each kind", () => {
    expect(roundTrip(STORY_CARDS, readStoryDoc(told).scenes.map((s) => s.body).join("\n"))).toEqual([]);
    expect(roundTrip(STORY_CARDS, STORY_CARDS.kinds.map((k) => k.sample(3, -4)).join("\n"))).toEqual([]);
  });

  it("tells the same story once through the editor", () => {
    const [a, b] = [parseStory(told), parseStory(writeStoryDoc(readStoryDoc(told)))];
    // The editor lists a story's variables after its outputs.
    const byName = (x: { name: string }, y: { name: string }) => x.name.localeCompare(y.name);
    const plain = (p: typeof a) => ({ beats: p.order.map((x) => [x.name, x.when, x.repeat, x.side, x.commands.map((c) => normal(`${c.name} ${c.text}`))]), places: [...p.places], initial: [...p.initial].sort(byName) });
    expect(b.errors).toEqual([]);
    expect(plain(b)).toEqual(plain(a));
  });

  it("adds and moves a line without touching the others", () => {
    const text = "wait 1\n\nsound chime 1 1";
    expect(insertLine(text, -1, "wait 9")).toEqual({ text: `${text}\nwait 9`, line: 3 });
    expect(moveCard(STORY_CARDS, text, 0, 1).text).toBe("sound chime 1 1\n\nwait 1");
    expect(replaceLine(text, 0, "a")).toBe("a\n\nsound chime 1 1");
    expect(writePath(readPath("1 2 3, 4 5 6"))).toBe("1 2 3, 4 5 6");
  });
});

describe("the game that New Game starts", () => {
  const graph = createGameStarterGraph();
  const from = (x: number, z: number): Graph => ({ ...graph, nodes: graph.nodes.map((n) => (n.id === "start" ? { ...n, params: { ...n.params, location: new THREE.Vector3(x, 12, z) } } : n)) });
  const position = (results: ReturnType<typeof evaluateGraph>) => results.get("player")!.position as THREE.Vector3;

  it("plays: ground underfoot, a camera, a story", () => {
    const results = play(graph, 1.5);
    const ground = landscapeInput(results.get("island")!.geometry)!;
    const at = position(results);
    expect(at.y - 0.9).toBeCloseTo(sampleHeight(ground, at.x, at.z), 0);
    expect(at.y).toBeGreaterThan(0.9);
    expect(results.get("player")!.grounded).toBe(1);
    expect(findStory("main")!.hud.screen).toBe("play");
  });

  it("is played to its end: the stranger first, then the lantern", () => {
    const said: string[] = [];
    const story = () => findStory("main")!;
    const tap = (frame: number) => (frame % 20 === 10 ? simulateKeyDown("e") : simulateKeyUp("e"));
    // The lantern alone: nobody has said what it is for.
    let out = play(from(0, -18.6), 6, (_r, frame) => frame > 90 && tap(frame));
    release();
    expect(out.get("near_lantern")!.inside).toBe(1);
    expect(out.get("story")!["out:lit"]).toBe(0);
    disposeEvalSession(SESSION);

    out = play(from(3, 10), 14, (_r, frame) => {
      if (frame > 90) tap(frame);
      const line = story()?.hud.dialog;
      if (line) said.push(line.speaker);
    });
    release();
    expect(out.get("near_penguin")!.inside).toBe(1);
    expect(said).toContain("Penguin");
    expect(story().number("met")).toBe(1);
    const save = JSON.parse(JSON.stringify(story().snapshot()));
    disposeEvalSession(SESSION);

    out = play(from(0, -18.6), 10, (_r, frame) => {
      if (frame === 0) story().restore({ ...save, position: null });
      if (frame > 60) tap(frame);
    });
    release();
    expect(out.get("story")!["out:lit"]).toBe(1);
    expect(Number(out.get("lantern_light")!.intensity ?? out.get("lantern_level")!.value)).toBeGreaterThan(0);
  }, 60000);

  it("has a jetty to walk to its end, over water nobody wades into", () => {
    const north = () => simulateKeyDown("arrowup");
    // No model is read here: the segment is a plank of its size, the house and the palms are left out.
    const planked = (x: number, z: number): Graph => {
      const scene = from(x, z);
      const plank = node("plank", "object/box", { location: new THREE.Vector3(0, -0.05, 0), scale: new THREE.Vector3(2.5, 0.1, 2.4), pivot: new THREE.Vector3() });
      return { ...scene, nodes: scene.nodes.filter((n) => n.id !== "palm" && n.id !== "bungalow").map((n) => (n.id === "plank" ? plank : n)), connections: scene.connections.filter((c) => c.fromNode !== "palm" && c.fromNode !== "bungalow") };
    };
    let deepest = 0;
    let out = play(planked(0, 6), 24, (results) => {
      const at = position(results);
      if (at.z > -18.5) north();
      else release();
      const deck = at.y - 0.9;
      if (at.z < 3) expect(deck).toBeGreaterThan(0.6);
      deepest = Math.min(deepest, sampleHeight(landscapeInput(results.get("island")!.geometry)!, at.x, at.z));
    });
    release();
    expect(position(out).z).toBeLessThan(-18);
    expect(deepest).toBeLessThan(-1);
    disposeEvalSession(SESSION);

    // Off its side into the lagoon: the way back to the beach is open.
    out = play({ ...planked(4, -12), nodes: planked(4, -12).nodes.map((n) => (n.id === "start" ? { ...n, params: { ...n.params, rotation: new THREE.Vector3(0, 180, 0) } } : n)) }, 20, north);
    release();
    expect(position(out).y - 0.9).toBeGreaterThan(0);
    disposeEvalSession(SESSION);

    out = play(planked(9, 6), 8, north);
    release();
    const at = position(out);
    expect(sampleHeight(landscapeInput(out.get("island")!.geometry)!, at.x, at.z)).toBeGreaterThan(-0.7);
  }, 60000);

  it("has a tune that sounds, and does not clip", () => {
    const out = play(graph, 0.2, undefined, false);
    const params = graph.nodes.find((n) => n.id === "music")!.params;
    const inputs = Object.fromEntries(graph.connections.filter((c) => c.toNode === "music").map((c) => [c.toSocket, out.get(c.fromNode)![c.fromSocket]]));
    const song = musicDescriptionOf(inputs, params, "music");
    expect(song.tracks).toHaveLength(8);
    const engine = new EngineCore(24_000);
    engine.describe(song);
    engine.play(0);
    const [left, right] = [new Float32Array(24_000 * 8), new Float32Array(24_000 * 8)];
    for (let s = 0; s < left.length; s += 128) engine.render(left, right, s, Math.min(128, left.length - s));
    const peak = left.reduce((most, v, i) => Math.max(most, Math.abs(v), Math.abs(right[i])), 0);
    expect(peak).toBeGreaterThan(0.1);
    expect(peak).toBeLessThan(0.95);
    // With no timeline the song goes by the scene's own time, and does not come round with a count of frames.
    const later = evaluateGraph(graph, DEFAULT_REGISTRY, { time: 100, step: 6000, nodeId: "", currentFrame: -1, fps: 60, sessionId: SESSION, isPlaying: true } as never);
    expect(later.get("music")!.time).toBeCloseTo(100);
  }, 60000);

  it("leaves the settings as authored until it is played", () => {
    play(graph, 0.2, undefined, false);
    expect(findStory("main")!.scope.seen("hello")).toBe(false);
  });

  it("starts from any scene as if the ones before had happened", () => {
    play(graph, 0.2);
    const story = findStory("main")!;
    expect(story.startFrom("arrived")).toBe(true);
    expect(story.number("met")).toBe(1);
    expect(story.scope.seen("hello")).toBe(true);
    expect(story.startFrom("nowhere")).toBe(false);
  });
});

describe("play from here", () => {
  it("frees whoever the scene it cuts short was holding", () => {
    const told = parseStory("== a\nwhen start\nlock on\nfade out 0 #000\nwait 99\nlock off\n\n== b\nwhen event never\nset here 1");
    const story = new StoryRuntime(told, { sound: () => {}, save: () => {}, ground: () => 0 }, [], false, false);
    const idle = { advance: false, up: false, down: false, journal: false, start: false, resume: false };
    for (let i = 1; i < 10; i++) story.step(i * 0.1, 0.1, idle, () => null);
    expect(story.hud.locked).toBe(true);
    story.startFrom("b");
    for (let i = 10; i < 20; i++) story.step(i * 0.1, 0.1, idle, () => null);
    expect(story.hud.locked).toBe(false);
    expect(story.hud.fade.alpha).toBe(0);
    expect(story.number("here")).toBe(1);
  });
});

describe("standing on a slope", () => {
  const slope = 0.45;
  const n = new THREE.Vector3(-slope, 1, 0).normalize();
  const hill = { height: (x: number) => x * slope, normal: () => n.clone() };
  const params = { ...DEFAULT_CAPSULE_PARAMS, walkSpeed: 3.4, radius: 0.32, height: 1.8, gravity: 22, friction: 11, acceleration: 30 };
  it.each([0.1, 1 / 60])("stays where it stopped (%s s a frame)", (dt) => {
    const state = createCapsuleState(new THREE.Vector3(0, 1, 0));
    const go = (seconds: number, x: number) => {
      for (let t = 0; t < seconds; t += dt) stepCapsule(state, { move: new THREE.Vector3(x, 0, 0), jump: false }, [], params, dt, hill);
    };
    go(1, 1);
    expect(state.position.x).toBeGreaterThan(1);
    go(2, 0);
    const stopped = state.position.x;
    go(4, 0);
    expect(Math.abs(state.position.x - stopped)).toBeLessThan(0.01);
    expect(state.grounded).toBe(true);
  });
});

describe("a slow machine", () => {
  it.each([0.1, 0.05, 1 / 60])("does not let a runner into a rock (%s s a frame)", (dt) => {
    const rock = new THREE.Mesh(new THREE.IcosahedronGeometry(1.2, 2));
    rock.updateMatrixWorld(true);
    const colliders = collectColliders(rock);
    for (let from = 3; from < 3.8; from += 0.05) {
      const state = createCapsuleState(new THREE.Vector3(-from, 0.2, 0));
      const flat = { height: () => -0.7, normal: () => new THREE.Vector3(0, 1, 0) };
      for (let t = 0; t < 2; t += dt) {
        stepCapsule(state, { move: new THREE.Vector3(1, 0, 0), jump: false }, colliders, { ...DEFAULT_CAPSULE_PARAMS, walkSpeed: 7.3, radius: 0.32, height: 1.8 }, dt, flat);
        expect(Math.hypot(state.position.x, state.position.z)).toBeGreaterThan(0.9);
        if (state.position.x > 0) break;
      }
    }
  });
});

describe("what Tsuji already has, in a game", () => {
  const topOf = (results: ReturnType<typeof evaluateGraph>, id: string) => {
    const mesh = results.get(id)!.geometry as THREE.Mesh;
    mesh.geometry.computeBoundingBox();
    return mesh.geometry.boundingBox!.max.y;
  };
  /** The Player group as the palette drops it, joined to what is there. */
  const withPlayer = (nodes: NodeInstance[], start: THREE.Vector3): { graph: Graph; id: string } => {
    let count = 0;
    const made = playerNodes({ x: 0, y: 0 }, DEFAULT_REGISTRY, () => `made${count++}`);
    made.start.params.location = start;
    const placed: Graph = { ...emptyGraph(), nodes: [...nodes, made.start, made.body, made.player], connections: made.wires };
    return { graph: { ...placed, connections: [...made.wires, ...wiresOnDrop(placed, new Set([made.player.id]), DEFAULT_REGISTRY)] }, id: made.player.id };
  };

  it("walks on a Terrain", () => {
    const { graph, id } = withPlayer([terrain()], new THREE.Vector3(0, 6, 0));
    const results = play(graph, 2);
    const top = topOf(results, "hill");
    expect(top).toBeGreaterThan(3);
    expect((results.get(id)!.position as THREE.Vector3).y).toBeCloseTo(top + 0.9, 0);
    expect(results.get(id)!.grounded).toBe(1);
  });

  it("stands on ground below zero, and stops at its edge", () => {
    simulateKeyDown("arrowup");
    simulateKeyDown("shift");
    const { graph, id } = withPlayer([terrain("hill", { location: new THREE.Vector3(0, -20, 0) })], new THREE.Vector3(0, -14, 0));
    const end = play(graph, 14).get(id)!.position as THREE.Vector3;
    release();
    expect(Math.hypot(end.x, end.z)).toBeGreaterThan(10);
    expect(Math.max(Math.abs(end.x), Math.abs(end.z))).toBeLessThan(17);
    // On the grass of the edge, not sunk beside it.
    expect(end.y).toBeCloseTo(-19.1, 0);
  });

  it("reads any object as ground", () => {
    const g = graphOf([node("table", "object/box", { size: new THREE.Vector3(4, 2, 4), location: new THREE.Vector3(0, 5, 0) })]);
    const table = play(g, 0.1).get("table")!.geometry as THREE.Object3D;
    expect(sampleHeight(landscapeInput(table)!, 0, 0)).toBeCloseTo(new THREE.Box3().setFromObject(table).max.y, 2);
  });

  it("lays a river and a tunnel along a curve", () => {
    const curve = new THREE.CatmullRomCurve3([new THREE.Vector3(-10, 0, 0), new THREE.Vector3(0, 0, 6), new THREE.Vector3(10, 0, 0)]);
    for (const type of ["game/flow", "modeling/cave-tunnel"]) {
      const def = DEFAULT_REGISTRY.get(type)!;
      const mesh = def.evaluate({ curve }, { ...def.defaultParams }, { nodeId: `c-${type}`, time: 0 } as never).geometry as THREE.Mesh;
      const box = new THREE.Box3().setFromBufferAttribute(mesh.geometry.getAttribute("position") as THREE.BufferAttribute);
      expect(box.min.x).toBeLessThan(-9);
      expect(box.max.x).toBeGreaterThan(9);
      expect(box.max.z).toBeGreaterThan(6);
    }
  });

  it("gives an animal the body that is wired in", () => {
    const animal = play(graphOf([node("cube", "object/box"), node("pet", "game/creature", { count: 2 })], [wire("cube", "geometry", "pet", "geometry")]), 0.5);
    const root = (animal.get("pet")!.geometry as THREE.Group).children[0];
    const seen: THREE.Object3D[] = [];
    root.traverseVisible((o) => o instanceof THREE.Mesh && seen.push(o));
    expect(seen).toHaveLength(1);
  });
});
