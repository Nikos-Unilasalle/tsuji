import { afterEach, describe, expect, it } from "vitest";
import * as THREE from "three";
import { evaluateGraph, disposeEvalSession, topoSort, type EvalResult } from "./evaluate";
import { wiresOnDrop } from "./dropWires";
import { resolveDefinition, walkNodes } from "./groups";
import { DEFAULT_REGISTRY } from "./nodes";
import { simulateKeyDown, simulateKeyUp } from "./nodes/keyboard";
import { playerNodes } from "./playerGroup";
import { pruneDanglingConnections } from "./pruneConnections";
import { deserializeProject, serializeProject } from "./storage";
import { emptyGraph, type Graph, type NodeInstance } from "./types";

const SESSION = "player-group";
const KEYS = ["arrowup", "arrowleft", "arrowright", "space", "shift", "w"];
afterEach(() => {
  disposeEvalSession(SESSION);
  KEYS.forEach(simulateKeyUp);
});

let count = 0;
const node = (id: string, type: string, params: Record<string, unknown> = {}): NodeInstance => ({ id, type, position: { x: 0, y: 0 }, params: { ...DEFAULT_REGISTRY.get(type)!.defaultParams, ...params } });
const graphOf = (nodes: NodeInstance[], connections: Graph["connections"] = []): Graph => ({ nodes, connections, keyframes: {}, markers: [], exposedParams: [] });

/** What the editor does when Player is picked in the palette. */
function drop(graph: Graph) {
  const made = playerNodes({ x: 0, y: 0 }, DEFAULT_REGISTRY, () => `made${count++}`);
  const placed: Graph = { ...graph, nodes: [...graph.nodes, made.start, made.body, made.player], connections: [...graph.connections, ...made.wires] };
  const wires = wiresOnDrop(placed, new Set([made.player.id]), DEFAULT_REGISTRY);
  const part = (type: string) => made.player.subgraph!.nodes.find((n) => n.type === type)!.id;
  return { ...made, wires, part, graph: { ...placed, connections: [...placed.connections, ...wires] } as Graph };
}

function play(graph: Graph) {
  let frame = 0;
  let results: EvalResult = new Map() as EvalResult;
  const step = (patch: Record<string, unknown> = {}) => {
    frame++;
    results = evaluateGraph(graph, DEFAULT_REGISTRY, { time: frame / 30, step: frame, nodeId: "", fps: 30, currentFrame: 0, sessionId: SESSION, isPlaying: true, simulationRun: true, ...patch } as never);
  };
  return { step, run: (seconds: number) => { for (let i = 0; i < seconds * 30; i++) step(); }, out: (id: string) => results.get(id)! as Record<string, any> };
}
const ends = (graph: Graph, wires: Graph["connections"]) => wires.map((c) => [c.fromNode, c.toNode].map((id) => graph.nodes.find((n) => n.id === id)!.type).join(" > ") + ` ${c.fromSocket}>${c.toSocket}`);

describe("the Player group", () => {
  it("is made of known nodes, with every wire on a socket that exists", () => {
    const { player } = drop(emptyGraph());
    expect(player.subgraph!.nodes.every((n) => DEFAULT_REGISTRY.has(n.type))).toBe(true);
    expect(pruneDanglingConnections(player.subgraph!, DEFAULT_REGISTRY).connections).toHaveLength(player.subgraph!.connections.length);
    expect(topoSort(player.subgraph!).cyclic).toEqual([]);
    // Two of them share no id.
    const other = drop(emptyGraph()).player;
    const ids = new Set(walkNodes(graphOf([player])).map((n) => n.id));
    expect(walkNodes(graphOf([other])).some((n) => ids.has(n.id))).toBe(false);
  });

  it("walks on a flat floor in an empty scene, runs, and stops", () => {
    const { graph, player, part } = drop(emptyGraph());
    const game = play(graph);
    game.run(0.5);
    expect(game.out(player.id).position.y).toBeCloseTo(0.9, 1);
    expect(game.out(player.id).grounded).toBe(1);
    simulateKeyDown("w");
    game.run(1);
    const walked = -game.out(player.id).position.z;
    // A walk, not the jog it used to be.
    expect(walked).toBeGreaterThan(0.8);
    expect(walked).toBeLessThan(1.4);
    simulateKeyDown("shift");
    game.run(1);
    expect(-game.out(player.id).position.z - walked).toBeGreaterThan(walked * 1.6);
    simulateKeyUp("shift");
    simulateKeyUp("w");
    game.run(1.5);
    expect(game.out(player.id).speed).toBeLessThan(0.05);
    const view = game.out(part("calibration/camera"));
    expect(view.active).toBe(1);
    expect(new THREE.Vector3().setFromMatrixPosition(view.matrix).distanceTo(game.out(player.id).position)).toBeGreaterThan(3);
  });

  it("is walked by Biped Motion: it goes with the body, turned its way, and lifts off with it", () => {
    const { graph, player, part } = drop(emptyGraph());
    const game = play(graph);
    const walk = part("rig/biped-motion");
    const at = () => new THREE.Vector3().setFromMatrixPosition(game.out(walk).matrix);
    game.run(0.5);
    simulateKeyDown("arrowup");
    game.run(2);
    const body = game.out(player.id).position as THREE.Vector3;
    expect(at().distanceTo(body.clone().setY(body.y - 0.9))).toBeLessThan(0.02);
    expect(new THREE.Vector3(0, 0, 1).transformDirection(game.out(walk).matrix).z).toBeLessThan(-0.95);
    expect(game.out(walk).gaitSpeed).toBeCloseTo(game.out(player.id).speed, 1);
    let falls = 0;
    for (let i = 0; i < 60; i++) { game.step(); falls += game.out(walk).footfall; }
    // Two to three steps a second.
    expect(falls).toBeGreaterThanOrEqual(3);
    expect(falls).toBeLessThanOrEqual(6);
    simulateKeyDown("space");
    game.run(0.2);
    simulateKeyUp("space");
    expect(game.out(walk).airborne).toBe(1);
  });

  it("starts where the Empty is, facing its way, even before Play", () => {
    const { graph, player, start, part } = drop(emptyGraph());
    start.params = { ...start.params, location: new THREE.Vector3(3, 0, 4), rotation: new THREE.Vector3(0, Math.PI / 2, 0) };
    const game = play(graph);
    game.step({ simulationRun: false, isPlaying: false });
    start.params = { ...start.params, location: new THREE.Vector3(6, 0, 4) };
    game.step({ simulationRun: false, isPlaying: false });
    expect(game.out(player.id).position.x).toBeCloseTo(6);
    expect(game.out(part("game/player-look")).yaw).toBeCloseTo(Math.PI / 2);
    game.run(0.3);
    simulateKeyDown("arrowup");
    game.run(2.5);
    // A quarter turn to the left of −Z is −X.
    expect(game.out(player.id).position.x).toBeLessThan(4);
    expect(game.out(player.id).position.z).toBeCloseTo(4, 1);
  });

  it("comes back whole from a saved file", () => {
    const { graph, player } = drop(emptyGraph());
    const again = deserializeProject(serializeProject({ canvases: [graph, ...Array.from({ length: 5 }, emptyGraph)], activeCanvas: 0 } as never), DEFAULT_REGISTRY).canvases[0];
    const inside = again.nodes.find((n) => n.id === player.id)!.subgraph!;
    expect(inside.connections).toHaveLength(player.subgraph!.connections.length);
    expect(wiresOnDrop({ ...again, nodes: [...again.nodes, node("sheep", "game/creature")] }, new Set(["sheep"]), DEFAULT_REGISTRY)).toHaveLength(1);
  });
});

describe("the wires it comes with", () => {
  const land = () => node("land", "object/terrain", { width: 60, depth: 60, resolution: "32x32", location: new THREE.Vector3(0, 2, 0) });

  it("joins it to the ground and the story, for real", () => {
    const { graph, wires, player } = drop(graphOf([land(), node("story", "game/story", { script: "", titleScreen: false, save: false })]));
    expect(ends(graph, wires).sort()).toEqual([
      "game/story > structure/group locked>held", "game/story > structure/group shot>shot", "game/story > structure/group shotFov>shotFov", "game/story > structure/group shotWeight>shotWeight",
      "game/story > structure/group teleport>teleport", "game/story > structure/group teleported>teleported", "object/terrain > structure/group geometry>ground", "structure/group > game/story position>player",
    ]);
    const sockets = resolveDefinition(player, DEFAULT_REGISTRY)!.inputs.map((s) => s.id);
    expect(wires.filter((w) => w.toNode === player.id).every((w) => sockets.includes(w.toSocket))).toBe(true);
    const game = play(graph);
    game.run(0.5);
    expect(game.out(player.id).position.y).toBeCloseTo(2.9, 1);
  });

  it("gives them to what is dropped afterwards, never twice, and leaves a cut wire cut", () => {
    const { graph } = drop(graphOf([land()]));
    const later = { ...graph, nodes: [...graph.nodes, node("sheep", "game/creature")] };
    const wires = wiresOnDrop(later, new Set(["sheep"]), DEFAULT_REGISTRY);
    expect(ends(later, wires)).toEqual(["structure/group > game/creature position>friend"]);
    expect(wiresOnDrop({ ...later, connections: [...later.connections, ...wires] }, new Set(["sheep"]), DEFAULT_REGISTRY)).toEqual([]);
    const cut = { ...graph, connections: [], nodes: [...graph.nodes, node("cube", "object/box")] };
    expect(wiresOnDrop(cut, new Set(["cube"]), DEFAULT_REGISTRY)).toEqual([]);
  });

  it("adds nothing between ordinary nodes", () => {
    expect(wiresOnDrop(graphOf([land(), node("sea", "game/water"), node("sheep", "game/creature")]), new Set(["sheep", "sea"]), DEFAULT_REGISTRY)).toEqual([]);
  });
});

describe("a story and the Player group, by wires alone", () => {
  const told = (script: string) => drop(graphOf([node("story", "game/story", { script, titleScreen: false, save: false })]));

  it("holds the player still, and only through its wire", () => {
    const script = "== a\nwhen start\nlock on\n";
    const held = told(script);
    simulateKeyDown("arrowup");
    const game = play(held.graph);
    game.run(1);
    expect(game.out(held.player.id).position.z).toBeCloseTo(0, 1);
    const free = told(script);
    const other = play({ ...free.graph, connections: free.graph.connections.filter((c) => c.toSocket !== "held") });
    other.run(1);
    expect(other.out(free.player.id).position.z).toBeLessThan(-0.8);
  });

  it("puts the player elsewhere, turned as the script says", () => {
    const { graph, player, part } = told("place well 5 -8\n== a\nwhen start\nwait 0.3\nteleport @well yaw 90\n");
    const game = play(graph);
    game.run(1.5);
    const at = game.out(player.id).position;
    expect([at.x, at.z]).toEqual([expect.closeTo(5, 1), expect.closeTo(-8, 1)]);
    expect(game.out(part("game/player-look")).yaw).toBeCloseTo(Math.PI / 2, 2);
  });

  it("takes the camera for a shot and gives it back gently", () => {
    const { graph, player } = told("== a\nwhen start\nshot 20 20 6 -> 0 0 1\nwait 1\ncamera back 1\n");
    const game = play(graph);
    const eye = () => new THREE.Vector3().setFromMatrixPosition(game.out(player.id).view);
    game.run(0.8);
    expect(eye().distanceTo(new THREE.Vector3(20, 6, 20))).toBeLessThan(0.2);
    game.run(0.8);
    const halfway = eye().distanceTo(game.out(player.id).position);
    expect(halfway).toBeGreaterThan(6);
    expect(halfway).toBeLessThan(27);
    game.run(1.5);
    expect(eye().distanceTo(game.out(player.id).position)).toBeLessThan(6);
  });
});
