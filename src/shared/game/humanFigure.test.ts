import * as THREE from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_REGISTRY } from "../graph/nodes";
import { disposeEvalSession, evaluateGraph } from "../graph/evaluate";
import { disposeNodeCaches } from "../graph/nodeCaches";
import { readRig, type RigData } from "../graph/ik/skinning";
import { buildHumanSkeleton } from "../graph/ik/skeletons";
import type { Graph, NodeInstance } from "../graph/types";
import { landscapeInput } from "../graph/nodes/gameShared";
import { sampleHeight } from "./landscapeField";

const node = (id: string, type: string, params: Record<string, unknown> = {}): NodeInstance => ({ id, type, position: { x: 0, y: 0 }, params: { ...DEFAULT_REGISTRY.get(type)!.defaultParams, ...params } });
const wire = (from: string, to: string, toSocket: string, fromSocket = "geometry") => ({ id: `${from}->${to}.${toSocket}`, fromNode: from, fromSocket, toNode: to, toSocket });
const graphOf = (nodes: NodeInstance[], connections: Graph["connections"] = []): Graph => ({ nodes, connections, keyframes: {}, markers: [], exposedParams: [] });

const pressed = vi.hoisted(() => new Set<string>());
vi.mock("../graph/nodes/keyboard", async (original) => ({ ...(await original<typeof import("../graph/nodes/keyboard")>()), isKeyPressed: (key: string) => pressed.has(key) }));
/** The rig each figure publishes: what its clothes, bones and skins are all posed by. */
const rigs = vi.hoisted(() => new Map<string, unknown>());
vi.mock("../graph/ik/skinning", async (original) => {
  const real = await original<typeof import("../graph/ik/skinning")>();
  return { ...real, publishRig: (target: THREE.Object3D, ...rest: unknown[]) => {
    (real.publishRig as (...a: unknown[]) => void)(target, ...rest);
    if (!(target instanceof THREE.Group)) rigs.set("figure", target.userData.rig);
  } };
});

const SESSION = "figure-test";
const FPS = 60;
let nodes: NodeInstance[] = [];
afterEach(() => {
  pressed.clear();
  rigs.clear();
  disposeNodeCaches(nodes.map((n) => n.id));
  disposeEvalSession(SESSION);
});

type Results = ReturnType<typeof evaluateGraph>;
function play(graph: Graph, seconds: number, each?: (results: Results, frame: number) => void): Results {
  nodes = graph.nodes;
  let results!: Results;
  for (let frame = 0; frame <= seconds * FPS; frame++) {
    results = evaluateGraph(graph, DEFAULT_REGISTRY, { time: frame / FPS, step: frame, nodeId: "", renderSize: { width: 1280, height: 720 }, fps: FPS, currentFrame: frame, sessionId: SESSION, isPlaying: true, simulationRun: true } as never);
    each?.(results, frame);
  }
  return results;
}

const { joint } = buildHumanSkeleton();
const rigNow = () => rigs.get("figure") as RigData;
const at = (index: number) => rigNow().pose[index].clone().applyMatrix4(rigNow().matrix);
const forwards = "z";

/** A Terrain 64 m wide, of the heights that are asked for. */
const terrain = (height: (x: number, z: number) => number) => {
  const sculptOffsets: Record<number, number> = {};
  for (let j = 0; j <= 64; j++) for (let i = 0; i <= 64; i++) sculptOffsets[j * 65 + i] = height(i - 32, j - 32);
  return node("land", "object/terrain", { resolution: "64x64", width: 64, depth: 64, sculptOffsets });
};
/** Keys, Player Look, Capsule Controller and Person: what the Player group is made of, with the Human figure. */
function walker(params: Record<string, unknown> = {}, land: NodeInstance[] = []): Graph {
  return graphOf(
    [...land, node("keys", "io/move-input"), node("look", "game/player-look"), node("hero", "physics/capsule-controller", { height: 1.8, radius: 0.32, ...params }), node("body", "game/avatar", { figure: "human", looksAtPlayer: false })],
    [
      wire("keys", "look", "move", "move"), wire("look", "hero", "move", "move"), wire("keys", "hero", "jump", "jump"),
      wire("hero", "body", "position", "position"), wire("hero", "body", "velocity", "velocity"), wire("hero", "body", "grounded", "grounded"),
      ...land.map((l) => wire(l.id, "hero", "ground")),
    ],
  );
}

describe("the Human figure of whoever is played", () => {
  it("walks with its feet on uneven ground, and neither sinks nor skates", () => {
    const land = terrain((x, z) => 2 + 6 * Math.exp(-(x * x + (z + 8) ** 2) / 120) + 0.4 * Math.sin(x * 0.5) * Math.cos(z * 0.6));
    let lowest = 0;
    let down = 0;
    let frames = 0;
    const slides: number[] = [];
    let slope = 0;
    const before: (THREE.Vector3 | null)[] = [null, null];
    play(walker({ walkSpeed: 1.6, startPosition: new THREE.Vector3(0, 4, 10) }, [land]), 9, (r, frame) => {
      if (frame === 60) pressed.add(forwards);
      if (frame < 120) return;
      const player = r.get("hero")!;
      const field = landscapeInput(r.get("land")!.geometry)!;
      const p = player.position as THREE.Vector3;
      slope = Math.max(slope, Math.abs(sampleHeight(field, p.x, p.z + 0.5) - sampleHeight(field, p.x, p.z - 0.5)));
      expect(Math.abs(p.y - 0.9 - sampleHeight(field, p.x, p.z))).toBeLessThan(0.35);
      const gaps = [0, 1].map((i) => {
        const ball = at(joint.ball[i]);
        const gap = ball.y - sampleHeight(field, ball.x, ball.z);
        lowest = Math.min(lowest, gap);
        const last = before[i];
        if (gap < 0.04 && last) slides.push(Math.hypot(ball.x - last.x, ball.z - last.z));
        before[i] = gap < 0.04 ? ball : null;
        return gap;
      });
      frames++;
      if (Math.min(...gaps) < 0.05) down++;
    });
    expect(slope).toBeGreaterThan(0.25);
    expect(lowest).toBeGreaterThan(-0.06);
    expect(down / frames).toBeGreaterThan(0.9);
    // The middle one: a swinging foot also passes this close to the ground, and moves fast there.
    slides.sort((a, b) => a - b);
    expect(slides[Math.floor(slides.length / 2)]).toBeLessThan(0.004);
  });

  it("runs, turns, stops, jumps and lands", () => {
    const states: { knee: number; height: number; speed: number }[] = [];
    let highest = 0;
    let steps = 0;
    play(walker({ walkSpeed: 5.6, startPosition: new THREE.Vector3(0, 1, 0) }, [terrain(() => 0)]), 6, (r, frame) => {
      if (frame === 30) pressed.add("z").add("shift");
      if (frame === 120) pressed.delete("z"), pressed.add("q");
      if (frame === 180) pressed.clear();
      if (frame === 280) pressed.add("space");
      if (frame === 284) pressed.clear();
      const feet = [0, 1].map((i) => at(joint.foot[i]).y);
      if (frame > 284) highest = Math.max(highest, Math.min(...feet));
      states.push({ knee: Math.abs(feet[0] - feet[1]), height: at(joint.head).y, speed: Number(r.get("hero")!.speed) });
      for (const p of rigNow().pose) expect(Number.isFinite(p.x + p.y + p.z)).toBe(true);
      steps += frame > 30 && frame < 180 ? 1 : 0;
    });
    expect(Math.max(...states.slice(60, 180).map((s) => s.speed))).toBeGreaterThan(5);
    expect(Math.max(...states.slice(60, 180).map((s) => s.knee))).toBeGreaterThan(0.2);
    expect(states[270].speed).toBeLessThan(0.05);
    expect(states[270].knee).toBeLessThan(0.02);
    expect(highest).toBeGreaterThan(0.6);
    expect(states[states.length - 1].knee).toBeLessThan(0.05);
    expect(states[states.length - 1].height).toBeCloseTo(states[270].height, 1);
  });

  it("stands still on a slope", () => {
    const land = terrain((x, z) => 2 + 9 * Math.exp(-(x * x + z * z) / 500));
    const at0: THREE.Vector3[] = [];
    let moved = 0;
    play(walker({ startPosition: new THREE.Vector3(12, 10, 12) }, [land]), 6, (_, frame) => {
      if (frame < 200) return;
      const feet = [0, 1].map((i) => rigNow().pose[joint.foot[i]].clone());
      if (at0.length === 0) at0.push(...feet);
      feet.forEach((f, i) => (moved = Math.max(moved, f.distanceTo(at0[i]))));
    });
    expect(moved).toBeLessThan(0.02);
  });

  it("walks as upright on a slow machine", () => {
    const lowest = (fps: number) => {
      disposeNodeCaches(["p"]);
      disposeEvalSession(SESSION);
      let low = 9;
      for (let i = 0; i <= 6 * fps; i++) {
        const z = (i / fps) * 1.5;
        DEFAULT_REGISTRY.get("game/avatar")!.evaluate({ position: new THREE.Vector3(0, 0.9, z), velocity: new THREE.Vector3(0, 0, 1.5) }, { ...DEFAULT_REGISTRY.get("game/avatar")!.defaultParams, figure: "human" }, { time: i / fps, nodeId: "p", isPlaying: true, sessionId: SESSION } as never);
        if (i > fps) low = Math.min(low, at(joint.pelvis).y);
      }
      return low;
    };
    expect(lowest(10)).toBeGreaterThan(lowest(60) - 0.03);
  });

  it("bows under a weight", () => {
    const head = (slump: number) => (play(graphOf([node("hero", "game/avatar", { figure: "human", slump })]), 1.5), at(joint.head).y);
    const upright = head(0);
    disposeNodeCaches(["hero"]);
    disposeEvalSession(SESSION);
    expect(head(1)).toBeLessThan(upright - 0.02);
  });
});

describe("the Human figure of a Person", () => {
  it("walks where its place is moved, and stands again", () => {
    let moving = 0;
    // Five metres at 1.4 m/s, from frame 30.
    const walk = [{ frame: 30, value: 0, easeIn: "linear" as const }, { frame: 30 + Math.round((5 / 1.4) * FPS), value: 5, easeIn: "linear" as const }];
    const graph: Graph = { ...graphOf([node("p", "game/avatar", { figure: "human" })]), keyframes: { p: { "location.x": walk } } };
    play(graph, 6, (_, frame) => {
      if (frame > 90 && frame < 210) moving = Math.max(moving, Math.abs(at(joint.foot[0]).x - at(joint.foot[1]).x));
    });
    expect(moving).toBeGreaterThan(0.4);
    expect(at(joint.pelvis).x).toBeCloseTo(5, 1);
    expect(Math.abs(at(joint.foot[0]).y - at(joint.foot[1]).y)).toBeLessThan(0.02);
  });

  it("does what a scene asks: every gesture moves it, and it comes back", () => {
    const pose = (action: string) => {
      disposeNodeCaches(["p"]);
      disposeEvalSession(SESSION);
      play(graphOf([node("p", "game/avatar", { figure: "human", action })]), 1.5);
      return rigNow().pose.map((v) => v.clone());
    };
    const still = pose("none");
    for (const action of ["reach", "strike", "sit", "phone", "wave", "cold"]) {
      const posed = pose(action);
      expect(Math.max(posed[joint.hand[1]].distanceTo(still[joint.hand[1]]), posed[joint.pelvis].distanceTo(still[joint.pelvis])), action).toBeGreaterThan(0.2);
      for (const i of [0, 1]) expect(posed[joint.ball[i]].y, action).toBeGreaterThan(-0.005);
    }
  });

  it("plays a Biped Pose by its name, without the pose standing in the game", () => {
    const pointsList = buildHumanSkeleton().relaxedControls.map((c) => c.clone());
    pointsList[3].set(-0.3, 1.9, 0.1);
    pointsList[7].set(-0.8, 1.4, 0);
    const g = graphOf([node("h", "rig/human"), node("salute", "rig/biped-pose", { name: "Salut", pointsList }), node("p", "game/avatar", { figure: "human", action: "salut" })], [wire("h", "salute", "skeleton")]);
    const results = play(g, 2);
    expect(rigNow().pose[joint.hand[1]].y).toBeGreaterThan(1.5);
    expect((results.get("salute")!.geometry as THREE.Object3D).visible).toBe(false);
  });
});

describe("a body wired into Character", () => {
  const tube = () => node("mesh", "object/cylinder", { radius: 0.25, height: 1.7, location: new THREE.Vector3(0, 0.85, 0) });

  it("takes the proportions of a Human Skeleton, whatever the figure chosen", () => {
    play(graphOf([node("h", "rig/human", { height: 1.2 }), node("p", "game/avatar")], [wire("h", "p", "character")]), 0.5);
    expect(at(joint.head).y).toBeLessThan(1.25);
  });

  it("wears a Skin made for its skeleton, one copy for each who wears it", () => {
    const g = graphOf(
      [node("h", "rig/human"), tube(), node("skin", "rig/skin"), node("a", "game/avatar"), node("b", "game/avatar", { location: new THREE.Vector3(4, 0, 0) })],
      [wire("mesh", "skin", "geometry"), wire("h", "skin", "rig"), wire("skin", "a", "character"), wire("skin", "b", "character")],
    );
    const r = play(g, 0.5);
    const boxes = ["a", "b"].map((id) => new THREE.Box3().setFromObject(r.get(id)!.geometry as THREE.Object3D, true).getCenter(new THREE.Vector3()));
    expect(boxes[0].x).toBeCloseTo(0, 0);
    expect(boxes[1].x).toBeCloseTo(4, 0);
    expect((r.get("h")!.geometry as THREE.Object3D).visible).toBe(false);
  });

  it("skins a plain mesh for the Human, and carries it as it is for the Hiker", () => {
    const g = (figure: string) => graphOf([tube(), node("p", "game/avatar", { figure, location: new THREE.Vector3(3, 0, 0) })], [wire("mesh", "p", "character")]);
    const human = play(g("human"), 0.3).get("p")!.geometry as THREE.Object3D;
    const box = new THREE.Box3().setFromObject(human, true);
    expect(box.getCenter(new THREE.Vector3()).x).toBeCloseTo(3, 0);
    expect(box.min.y).toBeGreaterThan(-0.15);
    expect(readRig(human)).toBeNull();
    disposeNodeCaches(["p", "mesh"]);
    const rigid = play(g("hiker"), 0.3);
    expect(rigid.get("p")!.geometry).toBe(rigid.get("mesh")!.geometry);
  });

  it("stands the way a Biped Dance dances", () => {
    const g = graphOf([node("h", "rig/human"), node("dance", "rig/biped-dance", { energy: 1.5 }), node("p", "game/avatar")], [wire("h", "dance", "skeleton"), wire("dance", "p", "character")]);
    const heights: number[] = [];
    play(g, 3, (_, f) => f > 60 && heights.push(at(joint.pelvis).y));
    expect(Math.max(...heights) - Math.min(...heights)).toBeGreaterThan(0.015);
  });
});
