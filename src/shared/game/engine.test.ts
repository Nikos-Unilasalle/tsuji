import * as THREE from "three";
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_REGISTRY } from "../graph/nodes";
import { autoConnections } from "../graph/autoWiring";
import { applyDriven, drivenOf, nodeRef, publishDriven, withdrawDriven } from "../graph/drivenParams";
import { disposeEvalSession, evaluateGraph } from "../graph/evaluate";
import { createGameStarterGraph } from "../graph/gameStarter";
import type { Graph, NodeInstance } from "../graph/types";
import { dragHandle, insertLine, moveCard, readCards, readPath, replaceLine, scriptHandles, writePath, type CardSchema } from "./cards/cards";
import { KITBASH_CARDS, LANDSCAPE_CARDS, PICKUP_CARDS, ZONE_CARDS } from "./cards/worldCards";
import { STORY_CARDS, readStoryDoc, writeStoryDoc } from "./cards/storyCards";
import { buildLandscape, sampleHeight, type LandscapeField } from "./landscapeField";
import { nodeIssues } from "../graph/nodeIssues";
import { LANDSCAPE_PRESETS } from "./landscapePresets";
import { StoryRuntime, findStory } from "./storyRuntime";
import { parseStory } from "./storyScript";
import { DEFAULT_CAPSULE_PARAMS, collectColliders, createCapsuleState, stepCapsule } from "../three/controls/capsuleController";

const node = (id: string, type: string, params: Record<string, unknown> = {}): NodeInstance => ({ id, type, position: { x: 0, y: 0 }, params: { ...DEFAULT_REGISTRY.get(type)!.defaultParams, ...params } });
const graphOf = (nodes: NodeInstance[], connections: Graph["connections"] = []): Graph => ({ nodes, connections, keyframes: {}, markers: [], exposedParams: [] });

const pressed = vi.hoisted(() => new Set<string>());
vi.mock("../graph/nodes/keyboard", async (original) => ({ ...(await original<typeof import("../graph/nodes/keyboard")>()), isKeyPressed: (key: string) => pressed.has(key) }));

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
  const land = node("land", "game/landscape", { features: "sea -3", size: 60, resolution: 32 });

  it("joins an input to what provides it, and lets a wire win", () => {
    const nodes = [land, node("sea", "game/water"), node("sky", "game/sky")];
    const found = autoConnections(graphOf(nodes), DEFAULT_REGISTRY).connections.map((c) => `${c.fromNode}.${c.fromSocket}->${c.toNode}.${c.toSocket}`);
    expect(found).toContain("land.landscape->sea.landscape");
    expect(found).toContain("sky.atmosphere->sea.atmosphere");
    const wired = graphOf([...nodes, node("land2", "game/landscape")], [{ id: "w", fromNode: "land2", fromSocket: "landscape", toNode: "sea", toSocket: "landscape" }]);
    expect(autoConnections(wired, DEFAULT_REGISTRY).connections.some((c) => c.toNode === "sea" && c.toSocket === "landscape")).toBe(false);
  });

  it("leaves a graph that asks for nothing alone", () => {
    expect(autoConnections(graphOf([node("cube", "object/box")]), DEFAULT_REGISTRY).connections).toEqual([]);
  });
});

describe("settings turned by name", () => {
  afterEach(() => withdrawDriven("me"));

  it("finds a node by its name, else by what it is", () => {
    expect(nodeRef({ type: "game/sky", params: {} })).toBe("sky");
    expect(nodeRef({ type: "game/sky", params: { name: "Le Ciel" } })).toBe("le-ciel");
  });

  it("keeps the kind of value the setting had", () => {
    const params: Record<string, unknown> = { on: false, at: new THREE.Vector3(1, 2, 3), size: 1, mode: "stay" };
    applyDriven(params, new Map<string, number | string>([["on", 1], ["at.y", 9], ["size", 4], ["mode", "follow"]]));
    expect(params.on).toBe(true);
    expect((params.at as THREE.Vector3).toArray()).toEqual([1, 9, 3]);
    expect(params.size).toBe(4);
    expect(params.mode).toBe("follow");
  });

  it("moves every node of that name, and lets go", () => {
    publishDriven("me", new Map([["lamp.glow", 2]]));
    const lamp = node("a", "modeling/kitbash", { name: "lamp" });
    expect(drivenOf(lamp)?.get("glow")).toBe(2);
    withdrawDriven("me");
    expect(drivenOf(lamp)).toBeNull();
  });

  it("does not outlive the view that told the story", () => {
    const sky = node("sky", "game/sky");
    play(graphOf([sky, node("story", "game/story", { script: "var sky.hour 21\n\n== a\nwhen start\nwait 1", titleScreen: false, save: false })]), 0.2);
    expect(drivenOf(sky)?.get("hour")).toBe(21);
    disposeEvalSession(SESSION);
    expect(drivenOf(sky)).toBeNull();
  });
});

describe("cards", () => {
  const read = (f: string) => readFileSync(`tools/iceland/${f}`, "utf8");
  const shapes = (JSON.parse(readFileSync("public/demos/demo_game_iceland.tsuji", "utf8")).canvases[0].nodes as NodeInstance[]).filter((n) => n.type === "modeling/kitbash").map((n) => String(n.params.shapes)).join("\n");
  const zones = String((JSON.parse(readFileSync("public/demos/demo_game_iceland.tsuji", "utf8")).canvases[0].nodes as NodeInstance[]).find((n) => n.type === "game/zones")!.params.zones);
  const normal = (t: string) => t.replace(/\s+/g, " ").replace(/\s*\|\s*/g, "|").replace(/\|+$/, "").trim();

  // A card opened and closed without a change must leave the line saying the same thing.
  const roundTrip = (schema: CardSchema, text: string) =>
    readCards(schema, text).filter((c) => !c.comment).flatMap((c) => {
      if (!c.kind) return [`not a card: ${c.text}`];
      const again = readCards(schema, c.kind.write(c.values))[0];
      return JSON.stringify(again?.values) === JSON.stringify(c.values) && again?.kind === c.kind ? [] : [`${c.text}  =>  ${c.kind.write(c.values)}`];
    });

  it("reads and writes back every line of the Iceland game", () => {
    expect(roundTrip(LANDSCAPE_CARDS, read("landscape.txt"))).toEqual([]);
    expect(roundTrip(ZONE_CARDS, zones)).toEqual([]);
    expect(roundTrip(KITBASH_CARDS, shapes)).toEqual([]);
    expect(roundTrip(STORY_CARDS, readStoryDoc(read("story.txt")).scenes.map((s) => s.body).join("\n"))).toEqual([]);
  });

  it("builds the same land from rewritten cards", () => {
    const text = read("landscape.txt");
    const rewritten = readCards(LANDSCAPE_CARDS, text).filter((c) => c.kind).map((c) => c.kind!.write(c.values)).join("\n");
    const [a, b] = [buildLandscape(text, 640, 128, 3), buildLandscape(rewritten, 640, 128, 3)];
    expect(b.errors).toEqual([]);
    let worst = 0;
    a.heights.forEach((h, i) => (worst = Math.max(worst, Math.abs(h - b.heights[i]))));
    expect(worst).toBeLessThan(1e-3);
  });

  it("tells the same story once through the editor", () => {
    const [a, b] = [parseStory(read("story.txt")), parseStory(writeStoryDoc(readStoryDoc(read("story.txt"))))];
    const plain = (p: typeof a) => ({ beats: p.order.map((x) => [x.name, x.when, x.repeat, x.side, x.commands.map((c) => normal(`${c.name} ${c.text}`))]), places: [...p.places], initial: p.initial, links: p.links });
    expect(b.errors).toEqual([]);
    expect(plain(b)).toEqual(plain(a));
  });

  it("does not reshape a mountain when something is added above it", () => {
    const m = "mountain 0 0 40 30 0.8";
    const [a, b] = [buildLandscape(`base 1\n${m}`, 120, 48, 1), buildLandscape(`base 1\npaint sand 50 50 4 2 1\n# a note\n${m}`, 120, 48, 1)];
    expect([...b.heights]).toEqual([...a.heights]);
    expect([...buildLandscape(`base 1\n${m} shape=9`, 120, 48, 1).heights]).not.toEqual([...a.heights]);
  });

  it("adds, moves and drags a line without touching the others", () => {
    const text = "gem1 3 0\n\ngem2 -3 2";
    expect(insertLine(text, -1, "x 1 1")).toEqual({ text: `${text}\nx 1 1`, line: 3 });
    expect(moveCard(PICKUP_CARDS, text, 0, 1).text).toBe("gem2 -3 2\n\ngem1 3 0");
    expect(replaceLine(text, 0, "a")).toBe("a\n\ngem2 -3 2");
    expect(scriptHandles(PICKUP_CARDS, text, -1)).toHaveLength(2);
    const moved = dragHandle(PICKUP_CARDS, text, -1, 1, 7, 8)!;
    expect(moved.line).toBe(2);
    expect(moved.text.split("\n")[0]).toBe("gem1 3 0");
    expect(moved.text.split("\n")[2]).toMatch(/^gem2 7 8/);
    expect(writePath(readPath("1 2 3, 4 5 6"))).toBe("1 2 3, 4 5 6");
  });

  it("offers landscapes that build", () => {
    for (const [name, p] of Object.entries(LANDSCAPE_PRESETS)) expect(buildLandscape(String((p as { features: string }).features), 200, 48, 1).errors, name).toEqual([]);
  });
});

describe("the game that New Game starts", () => {
  const graph = createGameStarterGraph();

  it("plays with a single wire: ground underfoot, a camera, a story, somebody to talk to", () => {
    const results = play(graph, 1.5);
    const at = results.get("player")!.position as THREE.Vector3;
    expect(Math.hypot(at.x, at.z - 24)).toBeLessThan(0.5);
    expect(results.get("player")!.grounded).toBe(1);
    expect(results.get("player")!.matrix).toBeInstanceOf(THREE.Matrix4);
    expect(findStory("main")!.hud.screen).toBe("play");
    expect(graph.connections).toHaveLength(1);
  });

  it("offers the nearest object and hears it by its name", () => {
    const near: Graph = { ...graph, nodes: graph.nodes.map((n) => (n.id === "player" ? { ...n, params: { ...n.params, location: new THREE.Vector3(6, 0, 15.5) } } : n)) };
    let prompt: string | null = null;
    play(near, 12, () => {
      const story = findStory("main");
      if (!story) return;
      if (story.hud.prompt) prompt = story.hud.prompt;
      if (story.hud.prompt && !story.scope.seen("met")) story.emit("stranger");
    });
    expect(prompt).toBe("Talk");
    expect(findStory("main")!.scope.seen("met")).toBe(true);
  });

  it("leaves the settings as authored until it is played", () => {
    play(graph, 0.2, undefined, false);
    expect(drivenOf(graph.nodes.find((n) => n.type === "game/sky")!)).toBeNull();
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
    const idle = { advance: false, up: false, down: false, journal: false, start: false, resume: false, use: false };
    for (let i = 1; i < 10; i++) story.step(i * 0.1, 0.1, idle, () => null);
    expect(story.hud.locked).toBe(true);
    story.startFrom("b");
    for (let i = 10; i < 20; i++) story.step(i * 0.1, 0.1, idle, () => null);
    expect(story.hud.locked).toBe(false);
    expect(story.hud.fade.alpha).toBe(0);
    expect(story.number("here")).toBe(1);
  });
});

describe("a zone to use", () => {
  it("tells the story once for one press of the key", () => {
    const g = graphOf([
      node("hero", "game/player"),
      node("story", "game/story", { titleScreen: false, save: false, script: "var count 0\n\n== touched [repeat]\nwhen event bell\nadd count 1" }),
      node("zones", "game/zones", { zones: "bell | 0 0 3 | use | Ring" }),
    ]);
    play(g, 2, (_, frame) => (frame === 20 ? pressed.add("e") : frame === 24 && pressed.clear()));
    expect(findStory("main")!.number("count")).toBe(1);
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

describe("one object in several places", () => {
  it("shows it in each, without a new copy every frame", () => {
    const wire = (to: string) => ({ id: to, fromNode: "shape", fromSocket: "geometry", toNode: to, toSocket: "geometry" });
    const g = graphOf([node("shape", "modeling/kitbash"), node("one", "game/thing", { when: "never" }), node("two", "game/thing", { when: "never", location: new THREE.Vector3(5, 0, 0) })], [wire("one"), wire("two")]);
    const seen = new Set<string>();
    play(g, 0.3, (r) => {
      for (const id of ["one", "two"]) (r.get(id)!.geometry as THREE.Object3D).traverse((o) => (o as THREE.Mesh).isMesh && seen.add(`${id}:${o.uuid}`));
    });
    expect([...seen].map((k) => k.split(":")[0]).sort()).toEqual(["one", "two"]);
  });
});

describe("an Interactive Object", () => {
  const wire = (from: string, fromSocket: string, to: string, toSocket: string) => ({ id: `${from}-${to}.${toSocket}`, fromNode: from, fromSocket, toNode: to, toSocket });

  it("reacts where its Matrix takes it, not where it was laid out", () => {
    const moved = (id: string, to: THREE.Vector3, location: THREE.Vector3) =>
      graphOf(
        [node("hero", "game/player"), node("mover", "object/empty", { location: to }), node(id, "game/thing", { name: id, location, when: "near", radius: 2, then: `set ${id} 1` })],
        [wire("mover", "matrix", id, "matrix")],
      );
    // Carried from far away to the player's feet…
    const here = play(moved("came", new THREE.Vector3(-20, 0, 0), new THREE.Vector3(20, 0, -1)), 1);
    expect(findStory("main")!.number("came")).toBe(1);
    expect((here.get("came")!.position as THREE.Vector3).x).toBeCloseTo(0);
    disposeEvalSession(SESSION);
    // …and from their feet to far away.
    const gone = play(moved("left", new THREE.Vector3(20, 0, 0), new THREE.Vector3(0, 0, -1)), 1);
    expect(findStory("main")!.number("left")).toBe(0);
    expect(gone.get("left")!.near).toBe(0);
  });

  it("that happens once stays done in a saved game, and only that one", () => {
    const chest = (id: string, x: number) => node(id, "game/thing", { name: "chest", location: new THREE.Vector3(x, 0, 0), when: "near", radius: 2, again: false, then: "add coins 1" });
    const story = () => node("tale", "game/story", { script: "== later\nwhen event never\nwait 1", titleScreen: false, save: false });
    const g = () => graphOf([story(), node("hero", "game/player"), chest("a", 0), chest("b", 30)]);
    play(g(), 1);
    expect(findStory("main")!.number("coins")).toBe(1);
    const save = JSON.parse(JSON.stringify(findStory("main")!.snapshot()));
    disposeEvalSession(SESSION);

    const loaded = (at: number) => {
      const graph = g();
      graph.nodes[1].params.location = new THREE.Vector3(at, 0, 0);
      play(graph, 1, (_r, frame) => frame === 0 && findStory("main")!.restore({ ...save, position: null }));
      const coins = findStory("main")!.number("coins");
      disposeEvalSession(SESSION);
      return coins;
    };
    expect(loaded(0)).toBe(1);
    // The other chest shares its name, and is still full.
    expect(loaded(30)).toBe(2);
  });

  it("taken without a name leaves the other nameless ones there, in a saved game too", () => {
    const loose = (id: string, x: number, name = "") => node(id, "game/thing", { name, location: new THREE.Vector3(x, 0, 0), when: "near", radius: 2, vanish: true });
    const g = (at: number) => graphOf([node("walker", "game/player", { location: new THREE.Vector3(at, 0, 0) }), loose("shell1", 0), loose("shell2", 30), loose("shell3", 0, "key")]);
    const there = (results: ReturnType<typeof evaluateGraph>) => ["shell1", "shell2", "shell3"].map((id) => (results.get(id)!.geometry as THREE.Object3D).visible);
    expect(there(play(g(0), 2))).toEqual([false, true, false]);
    // A name is still how the story asks.
    expect(findStory("main")!.number("gone_key")).toBe(1);
    const save = JSON.parse(JSON.stringify(findStory("main")!.snapshot()));
    disposeEvalSession(SESSION);
    expect(there(play(g(-30), 1.2, (_r, frame) => frame === 0 && findStory("main")!.restore({ ...save, position: null })))).toEqual([false, true, false]);
  });

  it("is not done for good while a scene still keeps it waiting", () => {
    const g = graphOf([
      node("tale", "game/story", { script: "== hello\nwhen start\nwait 1", titleScreen: false, save: false }),
      node("hero", "game/player"),
      node("a", "game/thing", { name: "chest", when: "near", radius: 2, again: false, then: "add coins 1" }),
    ]);
    const done = () => Object.keys(findStory("main")!.snapshot().vars).filter((k) => k.startsWith("used_")).length;
    play(g, 2, (_r, frame) => {
      if (frame === 0) return;
      expect(done()).toBe(findStory("main")!.number("coins"));
    });
    expect(done()).toBe(1);
  });
});

describe("a Player with no Story", () => {
  it("still has a voice for the objects around", () => {
    const g = graphOf([
      node("hero", "game/player"),
      node("sign", "game/thing", { name: "sign", location: new THREE.Vector3(0, 0, -1), when: "near", radius: 3, then: "set read 1" }),
    ]);
    play(g, 1);
    expect(findStory("main")!.number("read")).toBe(1);
  });

  it("stands on flat ground when there is no landscape", () => {
    const results = play(graphOf([node("walker", "game/player", { location: new THREE.Vector3(0, 5, 0) })]), 2);
    expect(results.get("walker")!.grounded).toBe(1);
    expect((results.get("walker")!.position as THREE.Vector3).y).toBeCloseTo(5.9, 1);
  });

  it("is given the solid things to bump into", () => {
    const g = graphOf([node("hero", "game/player"), node("box", "modeling/kitbash", { shapes: "box 0 1 0  8 2 0.5  #888", solid: true, location: new THREE.Vector3(0, 0, -1.2) })]);
    const results = play(g, 0.5);
    expect(((results.get("hero")!.__evaluatedInputs as Record<string, unknown[]>).solids ?? []).length).toBe(1);
  });
});

describe("what Tsuji already has, in a game", () => {
  const wire = (from: string, fromSocket: string, to: string, toSocket: string) => ({ id: `${from}-${to}.${toSocket}`, fromNode: from, fromSocket, toNode: to, toSocket });
  /** A Terrain with a bump, on the vertices around its middle. */
  const terrain = (params: Record<string, unknown> = {}) => {
    const sculptOffsets: Record<number, number> = {};
    for (let z = 0; z <= 32; z++) for (let x = 0; x <= 32; x++) sculptOffsets[z * 33 + x] = 4 * Math.exp(-((x - 16) ** 2 + (z - 16) ** 2) / 60);
    return node("hill", "object/terrain", { resolution: "32x32", width: 32, depth: 32, sculptOffsets, ...params });
  };
  const topOf = (results: ReturnType<typeof evaluateGraph>, id: string) => {
    const mesh = results.get(id)!.geometry as THREE.Mesh;
    mesh.geometry.computeBoundingBox();
    return mesh.geometry.boundingBox!.max.y;
  };

  it("puts any object in a kitbash, with its own material, once per card", () => {
    const kit = node("kit", "modeling/kitbash", { shapes: "box 0 0 0\nobject 2 0 0  2 2 2  from=1\nobject -2 0 0  1 1 1  0 90 0  from=1", solid: true });
    const g = graphOf([node("ball", "object/sphere", { location: new THREE.Vector3(0, 1, 0) }), node("cube", "object/box"), kit], [wire("ball", "geometry", "kit", "object0"), wire("cube", "geometry", "kit", "object1")]);
    const results = play(g, 0.1);
    const mesh = results.get("kit")!.geometry as THREE.Mesh;
    // Two copies of the ball, and the cube nobody placed yet, where it was.
    expect(mesh.children).toHaveLength(3);
    const at = (i: number) => new THREE.Vector3().setFromMatrixPosition(mesh.children[i].matrix).toArray().map((v) => Math.round(v * 100) / 100);
    expect(at(0)).toEqual([2, 2, 0]);
    expect(at(1)).toEqual([-2, 1, 0]);
    expect((mesh.children[0] as THREE.Mesh).material).toBe((results.get("ball")!.geometry as THREE.Mesh).material);
    expect(nodeIssues("kit")).toEqual([]);
    expect(collectColliders(mesh)).toHaveLength(4);
  });

  it("says which object a card is waiting for", () => {
    play(graphOf([node("kit2", "modeling/kitbash", { shapes: "box 0 0 0\nobject 0 0 0 from=2" })]), 0.1);
    expect(nodeIssues("kit2")).toEqual(["line 2: nothing is wired into Object 2"]);
  });

  it("reads and writes an Object card", () => {
    const line = "object 1 2 3  2 2 2  0 45 0  from=2";
    const card = readCards(KITBASH_CARDS, line)[0];
    expect(card.values).toMatchObject({ from: 2, x: 1, y: 2, z: 3, sx: 2, ry: 45 });
    expect(readCards(KITBASH_CARDS, card.kind!.write(card.values))[0].values).toEqual(card.values);
  });

  it("walks on a Terrain with no Landscape and no wire", () => {
    const results = play(graphOf([node("me", "game/player"), terrain()]), 1.5);
    const top = topOf(results, "hill");
    expect(top).toBeGreaterThan(3);
    expect((results.get("me")!.position as THREE.Vector3).y).toBeCloseTo(top + 0.9, 0);
    expect(results.get("me")!.grounded).toBe(1);
  });

  it("prefers a Landscape to a Terrain, whichever comes first", () => {
    const nodes = [terrain(), node("land", "game/landscape", { features: "base 9", size: 40, resolution: 16 }), node("me", "game/player")];
    const joined = (list: NodeInstance[]) => autoConnections(graphOf(list), DEFAULT_REGISTRY).connections.find((c) => c.toNode === "me" && c.toSocket === "landscape")!.fromNode;
    expect(joined(nodes)).toBe("land");
    expect(joined([...nodes].reverse())).toBe("land");
  });

  it("stands on ground below zero, and stops at its edge", () => {
    pressed.add("z");
    pressed.add("arrowup");
    const g = graphOf([terrain({ location: new THREE.Vector3(0, -20, 0) }), node("me", "game/player", { location: new THREE.Vector3(0, 0, 0) })]);
    const end = play(g, 12).get("me")!.position as THREE.Vector3;
    pressed.clear();
    expect(Math.hypot(end.x, end.z)).toBeGreaterThan(10);
    expect(Math.max(Math.abs(end.x), Math.abs(end.z))).toBeLessThan(17);
    // On the grass of the edge, not sunk beside it.
    expect(end.y).toBeCloseTo(-19.1, 0);
  });

  it("keeps the look of a wired ground, or sculpts it with the features", () => {
    const land = (groundLook: string) => node("land", "game/landscape", { groundLook, resolution: 32, features: "island 0 0 100 100 5\nflat 10 10 3 7 1" });
    const wires = [wire("hill", "geometry", "land", "ground")];
    const own = play(graphOf([terrain(), land("own")], wires), 0.1);
    expect(own.get("land")!.geometry).toBe(own.get("hill")!.geometry);
    const kept = own.get("land")!.landscape as LandscapeField;
    expect(sampleHeight(kept, 0, 0)).toBeCloseTo(topOf(own, "hill"), 2);
    expect(sampleHeight(kept, 10, 10)).toBeLessThan(2);
    const shaped = play(graphOf([terrain(), land("landscape")], wires), 0.1);
    expect(shaped.get("land")!.geometry).not.toBe(shaped.get("hill")!.geometry);
    const field = shaped.get("land")!.landscape as LandscapeField;
    expect(sampleHeight(field, 10, 10)).toBeCloseTo(7, 1);
    expect(sampleHeight(field, 0, 0)).toBeCloseTo(topOf(shaped, "hill"), 1);
    // The wire gone, the Landscape is its own again.
    expect((play(graphOf([terrain(), land("own")]), 0.1).get("land")!.landscape as LandscapeField).floor).toBeUndefined();
  });

  it("takes an object wired straight into a Landscape input, for that node alone", () => {
    const g = graphOf([node("table", "object/box", { size: new THREE.Vector3(4, 2, 4), location: new THREE.Vector3(0, 5, 0) }), node("spot", "game/ground-point")], [wire("table", "geometry", "spot", "landscape")]);
    const box = new THREE.Box3().setFromObject(play(g, 0.1).get("table")!.geometry as THREE.Object3D);
    expect(Number(play(g, 0.1).get("spot")!.height)).toBeCloseTo(box.max.y, 2);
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

  it("gives an animal the body that is wired in, and pickups the points", () => {
    const points = [new THREE.Vector3(3, 1, 0), new THREE.Vector3(-3, 1, 0)];
    const animal = play(graphOf([node("cube", "object/box"), node("pet", "game/creature", { count: 2 })], [wire("cube", "geometry", "pet", "geometry")]), 0.5);
    const root = (animal.get("pet")!.geometry as THREE.Group).children[0];
    const seen: THREE.Object3D[] = [];
    root.traverseVisible((o) => o instanceof THREE.Mesh && seen.push(o));
    expect(seen).toHaveLength(1);
    const def = DEFAULT_REGISTRY.get("game/pickups")!;
    expect(def.evaluate({ points }, { ...def.defaultParams }, { nodeId: "pick", time: 0 } as never).total).toBe(2);
  });

  it("adds a wired solid to the ones found by themselves", () => {
    const g = graphOf([node("wall", "object/box"), node("rock", "modeling/kitbash", { solid: true }), node("me", "game/player")], [wire("wall", "geometry", "me", "solids")]);
    const results = play(g, 0.2);
    const solids = (results.get("me")!.__evaluatedInputs as Record<string, unknown[]>).solids;
    expect(solids).toContain(results.get("wall")!.geometry);
    expect(solids).toContain(results.get("rock")!.geometry);
  });
});
