import { readFileSync } from "node:fs";
import * as THREE from "three";
import { afterEach, describe, expect, it } from "vitest";
import { evaluateGraph } from "./evaluate";
import { DEFAULT_REGISTRY } from "./nodes";
import { simulateKeyDown, simulateKeyUp } from "./nodes/keyboard";
import { deserializeProject } from "./storage";
import type { Graph } from "./types";

/*
 * Two games of two kinds, played by their keys: the proof that the generic nodes are enough. Each is played by a
 * bot that sees what a player would see, and presses what a player would press.
 */

const KEYS = ["arrowup", "arrowdown", "arrowleft", "arrowright", "space"];
let epoch = 0;

function play(file: string, change?: (graph: Graph) => void) {
  const graph = deserializeProject(readFileSync(`public/demos/${file}`, "utf8"), DEFAULT_REGISTRY).canvases[0];
  change?.(graph);
  epoch++;
  let step = 0;
  let out: ReturnType<typeof evaluateGraph> = new Map();
  const FPS = 30;
  return {
    graph,
    get time() {
      return step / FPS;
    },
    step() {
      out = evaluateGraph(graph, DEFAULT_REGISTRY, { time: step / FPS, step: step++, nodeId: "", fps: FPS, currentFrame: -1, sessionId: file, isPlaying: true, simulationRun: true, simulationEpoch: epoch } as never);
    },
    out: (id: string) => out.get(id) as Record<string, number>,
    at: (id: string, socket = "position") => out.get(id)![socket] as THREE.Vector3,
    hold: (key: string, on: boolean) => (on ? simulateKeyDown(key) : simulateKeyUp(key)),
  };
}
type Game = ReturnType<typeof play>;

/** What the project could not do without a node made for games of one kind. */
const special = (graph: Graph) => graph.nodes.map((n) => n.type).filter((type) => /^game\//.test(type) && !/^game\/(sky|ground-cover|follow-camera|player-look)$/.test(type));

/** A game without what changes nothing in it and costs most of the time: leaves, grass, mouldings. */
function without(graph: Graph, types: RegExp, ids = /^$/) {
  const gone = new Set(graph.nodes.filter((n) => types.test(n.type) || ids.test(n.id)).map((n) => n.id));
  graph.nodes = graph.nodes.filter((n) => !gone.has(n.id));
  graph.connections = graph.connections.filter((c) => !gone.has(c.fromNode) && !gone.has(c.toNode));
}

afterEach(() => KEYS.forEach(simulateKeyUp));

describe("Hill Race", { timeout: 120_000 }, () => {
  const FILE = "demo_game_hill_race.tsuji";

  const race = () => play(FILE, (graph) => without(graph, /^(structure\/spawn|game\/ground-cover|object\/tree)$/));

  /** Drives by looking a little way down the road; `gas` says how much of the time the foot is down. */
  function drive(game: Game, gas: number, until: () => boolean) {
    const slowest: number[] = [];
    for (game.step(); game.time < 150 && !until(); game.step()) {
      const road = game.out("road_points").list as unknown as THREE.Vector3[];
      const p = game.at("on_the_road");
      let near = 0;
      road.forEach((q, i) => (Math.hypot(q.x - p.x, q.z - p.z) < Math.hypot(road[near].x - p.x, road[near].z - p.z) ? (near = i) : 0));
      const aim = road[(near + 9) % road.length];
      const off = Math.atan2(-(aim.x - p.x), -(aim.z - p.z)) - game.out("heading").value;
      const turn = Math.atan2(Math.sin(off), Math.cos(off));
      game.hold("arrowleft", turn > 0.06);
      game.hold("arrowright", turn < -0.06);
      game.hold("arrowup", (game.time * 10) % 10 < gas * 10);
      if (game.time > 12) slowest.push(game.out("speed").value);
    }
    return slowest;
  }

  it("is made of nodes that know nothing of cars", () => expect(special(play(FILE).graph)).toEqual([]));

  it("waits for the start, then can be won in three laps", () => {
    const game = race();
    drive(game, 1, () => game.time > 3.5);
    expect(game.out("speed").value).toBe(0);
    const speeds = drive(game, 1, () => game.out("result").value > 0);
    expect(game.out("result").value, `${game.time.toFixed(1)} s, gate ${game.out("gates").value}, rival ${game.out("rival_laps").value.toFixed(2)}`).toBe(1);
    expect(game.out("gates").value).toBe(18);
    expect(Math.min(...speeds)).toBeGreaterThan(10);
    // The wheels are on the ground, and the car leans with it.
    expect(game.out("on_the_road").found).toBe(1);
  });

  it("keeps the sun's shadows round the car, and none under the words", () => {
    const game = play(FILE);
    game.step();
    const sky = game.graph.connections.find((c) => c.toNode === "sky" && c.toSocket === "focus");
    expect(sky?.fromNode).toBe("on_the_road");
    let casts = 0;
    (game.out("in_front").geometry as unknown as THREE.Object3D).traverse((o) => (casts += o.castShadow ? 1 : 0));
    expect(casts).toBe(0);
  });

  it("is lost by whoever dawdles", () => {
    const game = race();
    drive(game, 0.5, () => game.out("result").value > 0);
    expect(game.out("result").value).toBe(2);
    expect(game.out("rival_laps").value).toBeGreaterThanOrEqual(3);
  });

  it("is slow in the grass", () => {
    const game = race();
    game.graph.nodes.find((n) => n.id === "heading")!.params.initial = Math.PI / 2;
    game.hold("arrowup", true);
    let fastest = 0;
    while (game.time < 12) {
      game.step();
      if (game.time > 9) fastest = Math.max(fastest, game.out("speed").value);
    }
    expect(game.out("off_road").min).toBeGreaterThan(5.4);
    expect(fastest).toBeLessThan(9);
  });
});

describe("The Night Gallery", { timeout: 120_000 }, () => {
  const FILE = "demo_game_night_gallery.tsuji";
  const WORKS = ["sea", "sunflower", "pendulums", "city", "knot", "rain"];

  function visitor(game: Game) {
    const p = () => game.at("body");
    const press = (turn: number, ahead: boolean) => {
      game.hold("arrowleft", turn > 0.08);
      game.hold("arrowright", turn < -0.08);
      game.hold("arrowup", ahead);
      game.step();
    };
    const towards = (x: number, z: number) => {
      const off = Math.atan2(-(x - p().x), -(z - p().z)) - game.out("look").yaw;
      return Math.atan2(Math.sin(off), Math.cos(off));
    };
    const walk = (x: number, z: number) => {
      for (let i = 0; i < 900 && Math.hypot(x - p().x, z - p().z) > 0.5; i++) press(towards(x, z), Math.abs(towards(x, z)) < 0.5);
      KEYS.forEach(simulateKeyUp);
    };
    /** Turns on the spot, or nearly: a turn takes a few steps. */
    const face = (x: number, z: number) => {
      for (let i = 0; i < 150 && Math.abs(towards(x, z)) > 0.12; i++) press(towards(x, z), i % 3 === 0);
      KEYS.forEach(simulateKeyUp);
    };
    return { p, walk, face };
  }

  it("is made of nodes that know nothing of exhibitions", () => expect(special(play(FILE).graph)).toEqual([]));

  it("lives while it is looked at, and opens its last room to who has seen it all", () => {
    const game = play(FILE, (graph) => without(graph, /^(rig\/|object\/tree|curve\/|texture\/|modeling\/|math\/function-surface)/, /^(skirting|chair|picture|cornice|panel|simon|sunflower_(flat|out|in|corner)|portrait|rope|casing|head|cap)/));
    game.step();
    const { p, walk, face } = visitor(game);
    const clock = (name: string) => game.out(`look_${name}`).clock;
    const doorAt = () => Math.abs(game.at("left_swing", "vector").y);
    const shut = doorAt();
    for (const name of WORKS) {
      const at = game.at(`${name}_at`, "location");
      const side = Math.sign(at.x);
      walk(side * 0.9, at.z);
      expect(p().distanceTo(new THREE.Vector3(side * 0.9, p().y, at.z)), `${name}: could not get there`).toBeLessThan(2);
      // Close to what hangs on a wall, before the rope of what stands on the floor.
      walk(Math.abs(at.x) > 6 ? side * 4.6 : side * 2.9, at.z);
      face(at.x, at.z);
      for (let i = 0; i < 120; i++) game.step();
      expect(clock(name), `${name} at ${p().toArray().map((n) => n.toFixed(1))}`).toBeGreaterThan(3);
      expect(game.out(`${name}_label`).geometry).toBeTruthy();
      if (name === "sea") {
        // Its back turned, the sea stands still.
        walk(-1.2, 5);
        walk(1.2, 4.6);
        const still = clock("sea");
        for (let i = 0; i < 30; i++) game.step();
        expect(clock("sea")).toBe(still);
        expect(doorAt()).toBeCloseTo(shut, 3);
      }
    }
    for (let i = 0; i < 120; i++) game.step();
    expect(doorAt()).toBeGreaterThan(1.5);
    walk(0, -14);
    walk(0, -22);
    expect(p().z).toBeLessThan(-21);
  });
});
