import * as THREE from "three";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_REGISTRY } from "../graph/nodes";
import { disposeEvalSession, evaluateGraph } from "../graph/evaluate";
import { disposeNodeCaches } from "../graph/nodeCaches";
import { nodeIssues } from "../graph/nodeIssues";
import { readMotionClip, sampleClip, type MotionClip } from "../graph/ik/animationClip";
import { buildHumanSkeleton } from "../graph/ik/skeletons";
import type { RigData } from "../graph/ik/skinning";
import type { Graph, NodeInstance } from "../graph/types";
import { airPose } from "./behavior";
import { findStory } from "./storyRuntime";

const pressed = vi.hoisted(() => new Set<string>());
vi.mock("../graph/nodes/keyboard", async (original) => ({ ...(await original<typeof import("../graph/nodes/keyboard")>()), isKeyPressed: (key: string) => pressed.has(key) }));
const rigs = vi.hoisted(() => new Map<string, unknown>());
vi.mock("../graph/ik/skinning", async (original) => {
  const real = await original<typeof import("../graph/ik/skinning")>();
  return { ...real, publishRig: (target: THREE.Object3D, ...rest: unknown[]) => {
    (real.publishRig as (...a: unknown[]) => void)(target, ...rest);
    if (!(target instanceof THREE.Group)) rigs.set("figure", target.userData.rig);
  } };
});

const node = (id: string, type: string, params: Record<string, unknown> = {}): NodeInstance => ({ id, type, position: { x: 0, y: 0 }, params: { ...DEFAULT_REGISTRY.get(type)!.defaultParams, ...params } });
const wire = (fromNode: string, fromSocket: string, toNode: string, toSocket: string) => ({ id: `${fromNode}.${fromSocket}->${toNode}.${toSocket}`, fromNode, fromSocket, toNode, toSocket });
const graphOf = (nodes: NodeInstance[], connections: Graph["connections"] = []): Graph => ({ nodes, connections, keyframes: {}, markers: [], exposedParams: [] });
const SESSION = "behavior-test";
let ids: string[] = [];
const stop = () => {
  pressed.clear();
  disposeNodeCaches(ids);
  disposeEvalSession(SESSION);
};
afterEach(stop);
type Results = ReturnType<typeof evaluateGraph>;
function play(graph: Graph, seconds: number, each?: (r: Results, frame: number) => void): Results {
  ids = graph.nodes.map((n) => n.id);
  let r!: Results;
  for (let frame = 0; frame <= seconds * 60; frame++) {
    r = evaluateGraph(graph, DEFAULT_REGISTRY, { time: frame / 60, step: frame, nodeId: "", renderSize: { width: 1280, height: 720 }, fps: 60, currentFrame: frame, sessionId: SESSION, isPlaying: true, simulationRun: true } as never);
    each?.(r, frame);
  }
  return r;
}
const { joint } = buildHumanSkeleton();
const at = (i: number) => {
  const rig = rigs.get("figure") as RigData;
  return rig.pose[i].clone().applyMatrix4(rig.matrix);
};
const palm = () => at(joint.hand[1]).lerp(at(joint.fingers[1]), 0.6);
const hero = (params = {}) => node("hero", "game/player", params);
const played = (nodes: NodeInstance[], behavior = {}, connections: Graph["connections"] = []) => graphOf([node("mind", "game/behavior", behavior), hero(), ...nodes], [wire("mind", "geometry", "hero", "character"), ...connections]);

/** Still, but for one arm held up; or a leap: up 60 cm between 0.4 and 0.8 s of a clip of 1.2. */
function clip(kind: "armUp" | "leap"): MotionClip {
  const rest: Record<string, number[]> = {
    Hips: [0, 100, 0], Neck: [0, 150, 0], Head: [0, 160, 0], LeftArm: [17, 145, 0], LeftForeArm: [20, 117, 0], LeftHand: [22, 89, 0], RightArm: [-17, 145, 0], RightForeArm: [-20, 117, 0], RightHand: [-22, 89, 0],
    LeftUpLeg: [9, 94, 0], LeftLeg: [9, 51, 0], LeftFoot: [9, 8, 0], LeftToeBase: [9, 1, 12], RightUpLeg: [-9, 94, 0], RightLeg: [-9, 51, 0], RightFoot: [-9, 8, 0], RightToeBase: [-9, 1, 12],
  };
  const root = new THREE.Group();
  const times = Array.from({ length: 37 }, (_, i) => i / 30);
  const tracks = Object.entries(rest).map(([name, p]) => {
    const bone = new THREE.Bone();
    bone.name = `mixamorig${name}`;
    bone.position.set(p[0], p[1], p[2]);
    root.add(bone);
    const up = (t: number) => (kind === "leap" && t > 0.4 && t < 0.8 ? 60 * (1 - ((t - 0.6) / 0.2) ** 2) : 0);
    const raised = kind === "armUp" && name === "RightForeArm" ? 173 : kind === "armUp" && name === "RightHand" ? 201 : p[1];
    return new THREE.VectorKeyframeTrack(`${bone.name}.position`, times, times.flatMap((t) => [p[0], raised + up(t), p[2]]));
  });
  return readMotionClip(root, [new THREE.AnimationClip(kind, 1.2, tracks)]);
}
/** A node that stands for an Animation Clip: its Clip output is this one. */
function given(id: string, value: MotionClip): NodeInstance {
  if (!DEFAULT_REGISTRY.has("test/clip")) DEFAULT_REGISTRY.set("test/clip", { type: "test/clip", label: "", category: "data", inputs: [], outputs: [{ id: "clip", label: "", type: "list" }], defaultParams: {}, evaluate: (_i: unknown, params: Record<string, unknown>) => ({ clip: [params.value] }) } as never);
  return { id, type: "test/clip", position: { x: 0, y: 0 }, params: { value } };
}

describe("a solid thing", () => {
  it("is in the way where it stands, and nowhere else", () => {
    const box = node("box", "object/box", { scale: new THREE.Vector3(0.25, 0.25, 0.25), location: new THREE.Vector3(0, 0.5, 0) });
    const r = play(graphOf([hero({ figure: "human" }), box, node("pot", "game/thing", { location: new THREE.Vector3(0, 0, -7), when: "never" })], [wire("box", "geometry", "pot", "geometry")]), 1);
    // Not stood upon seven metres away; and the soles are on the ground.
    expect((r.get("hero")!.position as THREE.Vector3).y).toBeCloseTo(0.9, 2);
    expect(at(joint.ball[0]).y).toBeCloseTo(0.022, 2);
  });
});

describe("a Character Behavior", () => {
  it("shows any of its actions by itself, before it is wired to anyone", () => {
    const heights: Record<string, number> = {};
    for (const show of ["idle", "walk", "run", "jump", "fall", "crouch", "crouchWalk", "take", "putDown", "wave"]) {
      const r = play(graphOf([node("mind", "game/behavior", { show })]), 0.5);
      expect((r.get("mind")!.geometry as THREE.Object3D).children.length).toBe(1);
      heights[show] = at(joint.head).y;
      expect(Number.isFinite(heights[show])).toBe(true);
      stop();
    }
    expect(heights.crouch).toBeLessThan(heights.idle - 0.35);
    expect(heights.crouchWalk).toBeLessThan(heights.walk - 0.35);
  });

  it("plays what is wired in for the wait, and its own animations for the rest", () => {
    const up = given("up", clip("armUp"));
    const hands = (behavior: object, nodes: NodeInstance[], wires: Graph["connections"]) => {
      const seen: number[] = [];
      play(played(nodes, behavior, wires), 3, (_r, f) => {
        if (f === 90) pressed.add("z");
        if (f === 80 || f === 170) seen.push(at(joint.hand[1]).y);
      });
      stop();
      return seen;
    };
    const [idle, walk] = hands({}, [up], [wire("up", "clip", "mind", "idle")]);
    const [plainIdle, plainWalk] = hands({}, [], []);
    expect(idle).toBeGreaterThan(plainIdle + 0.8);
    expect(Math.abs(walk - plainWalk)).toBeLessThan(0.25);
  });

  it("crouches while its key is held: lower, slower, and under what it could not walk under", () => {
    // A lintel whose underside is 1.5 m up, three metres ahead.
    const beam = node("beam", "object/box", { location: new THREE.Vector3(0, 2, -3), scale: new THREE.Vector3(4, 1, 1) });
    const holder = node("wall", "game/thing", { when: "never", onGround: false });
    const reach = (low: boolean) => {
      const out = { z: 0, head: 0, speed: 0, position: 0, after: 0 };
      play(played([beam, holder], {}, [wire("beam", "geometry", "wall", "geometry")]), 6, (r, f) => {
        if (f === 10 && low) pressed.add("c");
        if (f === 40) {
          pressed.add("z");
          out.position = (r.get("hero")!.position as THREE.Vector3).y;
          out.head = at(joint.head).y;
        }
        if (f === 62) out.speed = Number(r.get("hero")!.speed);
        // Let go right under it.
        const z = Math.abs((r.get("hero")!.position as THREE.Vector3).z);
        if (z > 2.9 && z < 3.1 && low) pressed.delete("c"), pressed.delete("z");
        if (f === 358) Object.assign(out, { z, after: at(joint.head).y });
      });
      stop();
      return out;
    };
    const upright = reach(false);
    const low = reach(true);
    expect(low.head).toBeLessThan(upright.head - 0.35);
    expect(low.speed).toBeLessThan(upright.speed * 0.6);
    // Others still find the player where they are used to.
    expect(low.position).toBeCloseTo(upright.position, 1);
    expect(upright.z).toBeLessThan(2.5);
    expect(low.z).toBeGreaterThan(2.8);
    // No room to stand up there.
    expect(low.after).toBeLessThan(1.45);
  });

  it("walks up to a thing, takes it when the hand is on it, and carries it until it is put down", () => {
    const pot = node("pot", "game/thing", { name: "pot", when: "use", carry: true, radius: 2.5, location: new THREE.Vector3(0, 0, -2), then: "add picked 1" });
    const box = node("box", "object/box", { scale: new THREE.Vector3(0.2, 0.2, 0.2), location: new THREE.Vector3(0, 0.5, 0) }); // its middle 10 cm up: a Box turns about its base
    const where = (r: Results) => new THREE.Vector3(0, 0.1, 0).applyMatrix4((r.get("pot")!.geometry as THREE.Object3D).matrix);
    const story = () => findStory("main")!;
    let touched = -1;
    let gap = Infinity;
    let carriedFar = 0;
    const g = played([pot, box], {}, [wire("box", "geometry", "pot", "geometry")]);
    const end = play(g, 9, (r, f) => {
      if (f === 60) pressed.add("e");
      if (f === 64) pressed.clear();
      if (touched < 0 && story().number("held_pot")) {
        touched = f;
        gap = palm().distanceTo(new THREE.Vector3(0, 0.1, -2));
      }
      if (f === 240) pressed.add("z");
      if (f === 330) pressed.clear();
      if (f > 260 && f < 330) carriedFar = Math.max(carriedFar, where(r).distanceTo(palm()));
      if (f === 400) pressed.add("e");
      if (f === 404) pressed.clear();
    });
    // Not at the press of the key: it has to be walked to and bent down for.
    expect(touched).toBeGreaterThan(64 + 20);
    expect(gap).toBeLessThan(0.1);
    expect(story().number("picked")).toBe(1);
    expect(carriedFar).toBeLessThan(0.08);
    expect(story().number("held_pot")).toBe(0);
    const put = where(end);
    expect(put.y).toBeCloseTo(0.1, 1);
    expect(put.z).toBeLessThan(-3);
    // Still there in a saved game.
    const save = JSON.parse(JSON.stringify(story().snapshot()));
    stop();
    const again = play(g, 1, (_r, f) => f === 0 && story().restore({ ...save, position: null }));
    expect(where(again).distanceTo(put)).toBeLessThan(0.02);
  });

  it("pockets what disappears once taken, only when the hand gets there; anyone else, at once", () => {
    const key = () => node("key", "game/thing", { name: "key", vanish: true, radius: 2.5, location: new THREE.Vector3(0, 0, -1.5), then: "" });
    const when = (g: Graph) => {
      let frame = -1;
      let fired = 0;
      const r = play(g, 5, (now, f) => {
        if (f === 60) pressed.add("e");
        if (f === 64) pressed.clear();
        if (frame < 0 && findStory("main")!.number("gone_key")) frame = f;
        fired += Number(now.get("key")!.triggered);
      });
      const there = (r.get("key")!.geometry as THREE.Object3D).visible;
      stop();
      return { frame, there, fired };
    };
    expect(when(graphOf([hero(), key()]))).toEqual({ frame: expect.any(Number), there: false, fired: 1 });
    const plain = when(graphOf([hero(), key()])).frame;
    const mine = when(played([key()]));
    expect(plain).toBeLessThan(66);
    expect(mine.frame).toBeGreaterThan(plain + 15);
    expect(mine).toMatchObject({ there: false, fired: 1 });
  });

  it("does the author's own actions at their key, tells the story, and stands still meanwhile", () => {
    const story = node("tale", "game/story", { titleScreen: false, save: false, script: "var count 0\n\n== heard [repeat]\nwhen event cheered\nadd count 1" });
    let highest = 0;
    let after = 0;
    let moved = 0;
    let from = 0;
    play(played([story, given("up", clip("armUp"))], { actions: "cheer | g | none | cheered" }, [wire("up", "clip", "mind", "action0")]), 4, (r, f) => {
      const z = (r.get("hero")!.position as THREE.Vector3).z;
      if (f === 60) pressed.add("g");
      if (f === 70) pressed.add("z"), (from = z);
      if (f > 60 && f < 130) highest = Math.max(highest, at(joint.hand[1]).y);
      if (f === 120) moved = Math.abs(z - from), pressed.clear();
      if (f === 230) after = at(joint.hand[1]).y;
    });
    expect(highest).toBeGreaterThan(1.6);
    expect(moved).toBeLessThan(0.05);
    expect(after).toBeLessThan(1.1);
    expect(findStory("main")!.number("count")).toBe(1);
  });

  it("leaps with the clip in step with the body, which does the rising itself", () => {
    const leap = clip("leap");
    const skeleton = buildHumanSkeleton();
    for (const [vertical, falling] of [[7.9, false], [4, false], [0, false], [-4, true], [-7.9, true]] as const) {
      const pose = airPose({ clip: leap }, skeleton, vertical, 8, falling, 0)!;
      for (const s of [4, 5]) expect(pose.controls[s].y).toBeCloseTo(skeleton.foot.ankleY, 1);
    }
    expect(sampleClip(leap, 0.6, false).joints.leftfoot.y).toBeGreaterThan(60);
  });

  it("says what it cannot do", () => {
    const idle = Array.from({ length: 14 }, () => new THREE.Vector3());
    const def = DEFAULT_REGISTRY.get("game/behavior")!;
    ids = ["warned"];
    def.evaluate({ walk: idle, run: [clip("armUp")] }, { ...def.defaultParams, crouchKey: "e", actions: "one | g\ntwo | g\nwalk | h" }, { time: 0, step: 0, nodeId: "warned" });
    const said = nodeIssues("warned").join("\n");
    for (const part of [/Walk: a pose/, /Run: this clip takes no steps/, /Crouch: the Player already/, /two: the key G/, /walk: call it something else/]) expect(said).toMatch(part);
  });
});
