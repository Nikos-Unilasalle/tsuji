import { readClipOrder } from "./clipOrders";
import { clipSequences, sequenceFrame } from "./clipSequences";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as THREE from "three";
import { askClips, clipHolding, frameForNode, nodesOnTimeline, scrubClip } from "./clipPlayback";
import { evaluateGraph } from "./evaluate";
import { emptyTimeline, groupSelection, withWhatServesOnly } from "./groupSelection";
import { GROUP_TYPE, resolveDefinition } from "./groups";
import { nodeIssues } from "./nodeIssues";
import { DEFAULT_REGISTRY } from "./nodes";
import { disposeNodeCaches } from "./nodeCaches";
import { setOpenClip, usePlayheadStore } from "./playheadStore";
import { deserializeGraph, serializeGraph } from "./storage";
import { MARKER_CARDS } from "../game/cards/markerCards";
import { readCards } from "../game/cards/cards";
import { publishStory, StoryRuntime, withdrawStory } from "../game/storyRuntime";
import { parseStory } from "../game/storyScript";
import { emptyGraph, type Graph, type Marker, type NodeInstance } from "./types";

const node = (id: string, type: string, params: Record<string, unknown> = {}): NodeInstance => ({ id, type, params, position: { x: 0, y: 0 } });

/** A box keyed from x = 0 to x = 10 over ten frames, inside a Timeline called "door". */
function scene(params: Record<string, unknown> = {}, markers: Marker[] = [], more: NodeInstance[] = [], wires: Graph["connections"] = []): Graph {
  const linear = (frame: number, value: number) => ({ frame, value, easeIn: "linear" as const });
  const keys = { "location.x": [linear(0, 0), linear(10, 10)] };
  return {
    ...emptyGraph(),
    nodes: [
      { ...node("clip", GROUP_TYPE, { name: "door", timeline: true, clipLength: 11, ...params }), subgraph: { ...emptyGraph(), nodes: [node("box", "object/box")], markers } },
      node("outside", "object/box"),
      ...more,
    ],
    connections: wires,
    keyframes: { box: keys, outside: keys },
  };
}

/** Plays a graph frame by frame, as a viewport does: `frame` is the project's. */
function player(graph: Graph) {
  let time = 0;
  let current = graph;
  let latest: ReturnType<typeof evaluateGraph> | null = null;
  const run = (over: { frame?: number; isPlaying?: boolean; epoch?: number; dt?: number; session?: string } = {}) => {
    time += over.dt ?? 0;
    const results = evaluateGraph(current, DEFAULT_REGISTRY, {
      time, step: Math.round(time * 60), nodeId: "", fps: 30, currentFrame: over.frame ?? 0, isPlaying: over.isPlaying ?? true,
      simulationEpoch: over.epoch ?? 0, sessionId: over.session ?? "a", keyframes: current.keyframes,
    });
    latest = results;
    const inner = (results.get("clip")?.__subResults as Map<string, Record<string, unknown>>)?.get("box")?.geometry as THREE.Object3D;
    const clip = results.get("clip")!;
    return {
      x: Math.round(new THREE.Vector3().setFromMatrixPosition(inner.matrix).x * 1000) / 1000,
      outside: new THREE.Vector3().setFromMatrixPosition((results.get("outside")!.geometry as THREE.Object3D).matrix).x,
      playing: clip.clipPlaying, frame: clip.clipFrame as number, finished: clip.clipFinished, label: clip.clipLabel,
    };
  };
  return {
    run,
    last: (id: string) => latest?.get(id),
    /** So many frames of the project's clock. */
    play: (frames: number, frame = 0) => {
      let last = run({ frame });
      for (let i = 0; i < frames; i++) last = run({ dt: 1 / 30, frame });
      return last;
    },
    set: (next: Graph) => (current = next),
  };
}

beforeEach(() => disposeNodeCaches(["clip", "box", "outside", "trigger", "goto"]));
afterEach(() => setOpenClip(null));

describe("a Timeline", () => {
  it("runs its inside on its own frames, looping while the project's playhead stands still", () => {
    const p = player(scene());
    expect(p.play(4)).toMatchObject({ x: 4, outside: 0, playing: 1 });
    expect(p.play(6)).toMatchObject({ x: 10 });
    // Eleven frames long: the next one is the first again.
    expect(p.play(1)).toMatchObject({ x: 0 });
  });

  it("a plain group still follows the project", () => {
    const p = player(scene({ timeline: false }));
    expect(p.run({ frame: 7 }).x).toBe(7);
  });

  it("plays once and says it is finished, or goes back and forth", () => {
    const once = player(scene({ clipPlays: "once" }));
    expect(once.play(9)).toMatchObject({ x: 9, finished: 0, playing: 1 });
    expect(once.play(5)).toMatchObject({ x: 10, finished: 1, playing: 0 });
    disposeNodeCaches(["clip"]);
    const back = player(scene({ clipPlays: "pingpong" }));
    expect(back.play(13).x).toBe(7);
    expect(back.play(9).x).toBe(2);
  });

  it("runs backwards and in slow motion, in between frames", () => {
    expect(player(scene({ clipSpeed: -1, clipPlays: "once" })).play(3).x).toBe(7);
    disposeNodeCaches(["clip"]);
    expect(player(scene({ clipSpeed: 0.5 })).play(3).x).toBe(1.5);
  });

  it("follows the project's playhead while one scrubs, paused", () => {
    const p = player(scene());
    p.run({ isPlaying: false });
    expect(p.run({ frame: 4, isPlaying: false }).x).toBe(4);
    expect(p.run({ frame: 15, isPlaying: false }).x).toBe(4);
    const waiting = player(scene({ clipAutoplay: false }));
    disposeNodeCaches(["clip"]);
    waiting.run({ isPlaying: false });
    expect(waiting.run({ frame: 4, isPlaying: false }).x).toBe(0);
  });

  it("a pause does not make it jump, and a reset starts it over", () => {
    const p = player(scene());
    expect(p.play(5, 40).x).toBe(1); // 40 mod 11 = 7, five frames on
    expect(p.run({ frame: 41, isPlaying: false }).x).toBe(1);
    expect(p.run({ frame: 0, epoch: 1 }).x).toBe(0);
  });

  it("is moved by one viewport only when several show the same graph", () => {
    const p = player(scene());
    p.play(3);
    expect(p.run({ dt: 1 / 30, session: "b" }).x).toBe(3);
  });

  it("starts on the Play input, holds on Stop and goes on from there", () => {
    const wires = [
      { id: "1", fromNode: "trigger", fromSocket: "out", toNode: "clip", toSocket: "clipPlay" },
      { id: "2", fromNode: "stop", fromSocket: "out", toNode: "clip", toSocket: "clipStop" },
    ];
    const at = (playIn: number, stop: number) =>
      scene({ clipAutoplay: false, clipPlays: "once" }, [], [node("trigger", "value/constant", { value: playIn }), node("stop", "value/constant", { value: stop })], wires);
    const p = player(at(0, 0));
    expect(p.play(5)).toMatchObject({ x: 0, playing: 0 });
    p.set(at(1, 0));
    expect(p.play(3)).toMatchObject({ playing: 1 });
    const before = p.run().x;
    expect(before).toBeGreaterThan(1);
    p.set(at(0, 1));
    expect(p.play(4)).toMatchObject({ x: before, playing: 0 });
    p.set(at(1, 0));
    expect(p.play(2).x).toBeGreaterThan(before);
  });

  it("shows the frame wired into Go to Frame", () => {
    const at = (v: number) => scene({ clipAutoplay: false }, [], [node("goto", "value/constant", { value: v })], [{ id: "1", fromNode: "goto", fromSocket: "out", toNode: "clip", toSocket: "clipGoTo" }]);
    const p = player(at(6));
    expect(p.play(3).x).toBe(6);
    p.set(at(2));
    expect(p.play(3).x).toBe(2);
  });

  it("is played by name, from a marker to the next", () => {
    const markers = [{ frame: 0, label: "closed" }, { frame: 2, label: "open" }, { frame: 6, label: "opened" }];
    const p = player(scene({ clipAutoplay: false }, markers));
    p.play(2);
    expect(askClips("door", { kind: "play", label: "open" })).toBe(true);
    expect(p.play(2)).toMatchObject({ playing: 1, label: "open" });
    expect(p.play(9)).toMatchObject({ x: 6, playing: 0, finished: 1, label: "opened" });
    askClips("door", { kind: "play", label: "open", loop: true });
    expect(p.play(12)).toMatchObject({ playing: 1 });
    askClips("door", { kind: "pause" });
    expect(p.play(2).playing).toBe(0);
    askClips("door", { kind: "play", label: "open", settled: true });
    expect(p.play(1)).toMatchObject({ x: 6, playing: 0 });
    askClips("door", { kind: "play", label: "nowhere" });
    p.play(1);
    expect(nodeIssues("clip")[0]).toContain("nowhere");
    expect(askClips("window", { kind: "play" })).toBe(false);
  });

  it("while open, is the author's to scrub, whatever the project's playhead does", () => {
    const graph = scene();
    const p = player(graph);
    p.run({ isPlaying: false });
    setOpenClip("clip");
    scrubClip("clip", 8);
    expect(p.run({ isPlaying: false, frame: 3 }).x).toBe(8);
    expect(usePlayheadStore.getState().openClip?.frame).toBe(8);
    expect(frameForNode(graph, "box", 3)).toBe(8);
    expect(frameForNode(graph, "outside", 3)).toBe(3);
    // Closed again, it is back where the project has it.
    setOpenClip(null);
    expect(p.run({ isPlaying: false, frame: 3 }).x).toBe(3);
  });

  it("while open, plays even when it waits to be told", () => {
    const p = player(scene({ clipAutoplay: false, clipPlays: "once" }));
    p.run({ isPlaying: false });
    setOpenClip("clip");
    p.run({ isPlaying: false });
    expect(p.play(4)).toMatchObject({ x: 4, playing: 1 });
  });
});

describe("a marker with actions", () => {
  // The door: closed, it waits; opened, it waits; Play carries on, and the end of the clip is closed again.
  const door: Marker[] = [{ frame: 0, label: "closed", then: "stop" }, { frame: 5, label: "open", then: "stop" }];

  it("stops the timeline there, and Play goes on from it", () => {
    const p = player(scene({}, door));
    expect(p.play(4)).toMatchObject({ x: 0, playing: 0 });
    askClips("door", { kind: "play" });
    expect(p.play(9)).toMatchObject({ x: 5, playing: 0 });
    askClips("door", { kind: "play" });
    expect(p.play(4)).toMatchObject({ x: 9, playing: 1 });
    // Round again, and held by the first one.
    expect(p.play(9)).toMatchObject({ x: 0, playing: 0 });
  });

  it("does not hold back a sequence asked for by its name", () => {
    const p = player(scene({ clipAutoplay: false }, door));
    p.play(1);
    askClips("door", { kind: "play", label: "closed" });
    expect(p.play(2).playing).toBe(1);
    expect(p.play(9)).toMatchObject({ x: 5, playing: 0 });
  });

  it("is never skipped, forwards, backwards or fast", () => {
    for (const clipSpeed of [7, -7]) {
      disposeNodeCaches(["clip"]);
      const p = player(scene({ clipSpeed, clipPlays: "once" }, [{ frame: 5, then: "stop" }]));
      expect(p.play(6)).toMatchObject({ x: 5, playing: 0 });
    }
  });

  it("sends the playhead to another, and two sending each other round do not hang", () => {
    const p = player(scene({ clipPlays: "once" }, [{ frame: 2, label: "again" }, { frame: 6, then: "goto again" }]));
    const seen = Array.from({ length: 20 }, () => p.play(1).x);
    expect(Math.max(...seen.slice(6))).toBeLessThanOrEqual(6);
    expect(Math.min(...seen.slice(6))).toBeGreaterThanOrEqual(2);
    disposeNodeCaches(["clip"]);
    player(scene({}, [{ frame: 1, label: "a", then: "goto b" }, { frame: 3, label: "b", then: "goto a" }])).play(4);
    disposeNodeCaches(["clip"]);
    player(scene({}, [{ frame: 1, then: "goto nowhere" }])).play(3);
    expect(nodeIssues("clip")[0]).toContain("nowhere");
  });

  it("speaks to the story once each time it goes by, and not while one scrubs", () => {
    const heard: string[] = [];
    const story = new StoryRuntime(parseStory(""), { sound: (k) => heard.push(k), save: () => {}, ground: () => 0 }, [], false, false);
    publishStory("main", story);
    const idle = { advance: false, up: false, down: false, journal: false, start: false, resume: false, use: false };
    try {
      const p = player(scene({}, [{ frame: 3, then: "sound chime\nset lit 1" }]));
      p.run({ isPlaying: false });
      p.run({ isPlaying: false, frame: 3 });
      p.run({ isPlaying: false, frame: 0 });
      story.step(0.05, 0.05, idle, () => null);
      expect(heard).toEqual([]);
      p.play(24);
      story.step(0.1, 0.05, idle, () => null);
      story.step(0.15, 0.05, idle, () => null);
      expect(heard).toEqual(["chime", "chime"]);
      expect(story.number("lit")).toBe(1);
    } finally {
      withdrawStory("main", story);
    }
  });

  it("can play another timeline with no story in the scene, and says so when it needs one", () => {
    const other = { ...scene().nodes[0], id: "clip2", params: { name: "wheel", timeline: true, clipLength: 11, clipAutoplay: false }, subgraph: emptyGraph() };
    const p = player(scene({ clipPlays: "once" }, [{ frame: 2, then: "play wheel" }, { frame: 5, then: "emit bell" }], [other]));
    p.play(4);
    expect(p.last("clip2")?.clipPlaying).toBe(1);
    p.play(4);
    expect(nodeIssues("clip")[0]).toContain("emit");
    disposeNodeCaches(["clip2"]);
  });

  it("reads and writes as cards, and is saved", () => {
    const cards = readCards(MARKER_CARDS, "stop\ngoto open\nsound chime 1 1");
    expect(cards.map((c) => c.kind?.label)).toEqual(["Stop here", "Go to a marker", "Sound"]);
    expect(cards.map((c) => c.kind!.write(c.values))).toEqual(["stop", "goto open", "sound chime 1 1"]);
    expect(deserializeGraph(serializeGraph(scene({}, door)), DEFAULT_REGISTRY).nodes[0].subgraph?.markers).toEqual(door);
  });
});

describe("a Timeline's sequences", () => {
  const markers: Marker[] = [{ frame: 0, label: "wait", id: "w" }, { frame: 2, label: "Walk on", loop: true, id: "k" }, { frame: 3, then: "sound step" }, { frame: 5, label: "wave" }];

  it("go from a named marker to the next named one, whatever is said on the way", () => {
    expect(clipSequences(markers, 11)).toEqual([
      { key: "w", label: "wait", start: 0, end: 2, span: 2, loop: false, ownEnd: false },
      { key: "k", label: "Walk on", start: 2, end: 5, span: 3, loop: true, ownEnd: false },
      { key: "wave", label: "wave", start: 5, end: 10, span: 6, loop: false, ownEnd: null },
    ]);
    // Past the end of the clip there is nothing to play; two of a name make one.
    expect(clipSequences([...markers, { frame: 7, label: "wave" }], 5).map((q) => q.key)).toEqual(["w", "k"]);
    expect(clipSequences([{ frame: 0, label: "a" }, { frame: 4, label: "a" }], 9)).toHaveLength(1);
  });

  it("end on the next one's pose, or on their own", () => {
    const own = markers.map((m) => (m.label ? { ...m, loop: undefined, ownEnd: true } : m));
    expect(clipSequences(own, 11).map((q) => [q.end, q.ownEnd])).toEqual([[1, true], [4, true], [10, null]]);
    // One frame long, it is that frame.
    expect(clipSequences([{ frame: 3, label: "a", ownEnd: true }, { frame: 4, label: "b" }], 9)[0].end).toBe(3);
    for (const [ownEnd, x] of [[true, 4], [undefined, 5]] as const) {
      disposeNodeCaches(["clip"]);
      const list: Marker[] = [{ frame: 0, label: "greet", ownEnd }, { frame: 5, label: "walk", then: "sound step" }];
      const p = player(scene({ clipAutoplay: false }, list));
      p.run();
      askClips("door", { kind: "play", label: "greet" });
      expect(p.play(12)).toMatchObject({ x, playing: 0, finished: 1, label: ownEnd ? "greet" : "walk" });
      askClips("door", { kind: "play", label: "greet", settled: true });
      expect(p.play(1).x).toBe(x);
      expect(deserializeGraph(serializeGraph(scene({}, list)), DEFAULT_REGISTRY).nodes[0].subgraph?.markers?.[0].ownEnd).toBe(ownEnd);
    }
  });

  it("have a Play each, that a new name leaves wired", () => {
    const names = (list: Marker[]) => resolveDefinition(scene({}, list).nodes[0], DEFAULT_REGISTRY)!.inputs.filter((i) => i.id.startsWith("clipPlay")).map((i) => [i.id, i.label]);
    expect(names(markers)).toEqual([["clipPlay", "Play"], ["clipPlay:w", "Play wait"], ["clipPlay:k", "Play Walk on"], ["clipPlay:wave", "Play wave"]]);
    expect(names(markers.map((k) => (k.id === "k" ? { ...k, label: "run" } : k)))).toContainEqual(["clipPlay:k", "Play run"]);
  });

  it("play from their own input, once or round and round", () => {
    const at = (walk: number, wave: number) =>
      scene({ clipAutoplay: false }, markers, [node("walk", "value/constant", { value: walk }), node("waveIn", "value/constant", { value: wave })], [
        { id: "1", fromNode: "walk", fromSocket: "out", toNode: "clip", toSocket: "clipPlay:k" },
        { id: "2", fromNode: "waveIn", fromSocket: "out", toNode: "clip", toSocket: "clipPlay:wave" },
      ]);
    const p = player(at(0, 0));
    expect(p.play(3)).toMatchObject({ x: 0, playing: 0 });
    p.set(at(1, 0));
    const seen = Array.from({ length: 12 }, () => p.play(1).x);
    expect([...new Set(seen)].sort()).toEqual([2, 3, 4]);
    expect(p.run().playing).toBe(1);
    // The other one takes over, and ends; the first, still held, does not start again by itself.
    p.set(at(1, 1));
    expect(p.play(12)).toMatchObject({ x: 10, playing: 0, finished: 1 });
    p.set(at(0, 1));
    p.play(1);
    p.set(at(1, 1));
    expect(p.play(2).playing).toBe(1);
  });

  it("are previewed at the frames they would play", () => {
    const [wait, walk] = clipSequences(markers, 11);
    expect([0, 1.5, 9].map((f) => sequenceFrame(wait, f, false))).toEqual([{ frame: 0, ended: false }, { frame: 1, ended: false }, { frame: 2, ended: true }]);
    expect([0, 2, 3, 4].map((f) => sequenceFrame(walk, f, false).frame)).toEqual([2, 4, 2, 3]);
    expect([0, 1, 5].map((f) => sequenceFrame(wait, f, true).frame)).toEqual([2, 1, 0]);
  });

  it("are saved with their loop and their wires' name", () => {
    expect(deserializeGraph(serializeGraph(scene({}, markers)), DEFAULT_REGISTRY).nodes[0].subgraph?.markers).toEqual(markers);
  });
});

describe("a fade between sequences", () => {
  // x is the frame: from 9 to the sequence that starts at 2.
  const markers: Marker[] = [{ frame: 2, label: "low" }, { frame: 6, label: "high" }];
  const at9 = (params: Record<string, unknown> = {}) => {
    const p = player(scene({ clipAutoplay: false, clipSpeed: 1, ...params }, markers));
    askClipsAfter(p, { kind: "play", label: "high", fade: 0 }, 3);
    return p;
  };
  const askClipsAfter = (p: ReturnType<typeof player>, r: Parameters<typeof askClips>[1], frames: number) => {
    p.run();
    askClips("door", r);
    return p.play(frames);
  };

  it("leaves from what is on screen and arrives in so many seconds, the sequence going on meanwhile", () => {
    const p = at9();
    expect(p.run().x).toBe(9);
    askClips("door", { kind: "play", label: "low", fade: 0.2 });
    const seen = Array.from({ length: 7 }, () => (p.run({ dt: 1 / 30 }), p.run().x));
    expect(seen[0]).toBeGreaterThan(7.5);
    expect(seen[2]).toBeCloseTo((9 + 5) / 2, 1);
    // Six frames is the fifth of a second; the sequence itself was over in four.
    expect(seen.slice(5)).toEqual([6, 6]);
    expect([...seen].sort((a, b) => b - a)).toEqual(seen);
  });

  it("is the Timeline's own setting, unless the order says otherwise", () => {
    const set = at9({ clipFade: 0.2 });
    askClips("door", { kind: "play", label: "low" });
    expect(set.play(1).x).toBeGreaterThan(7.5);
    disposeNodeCaches(["clip"]);
    const cut = at9({ clipFade: 0.2 });
    askClips("door", { kind: "play", label: "low", fade: 0 });
    expect(cut.play(1).x).toBe(3);
  });

  it("cut short by another, goes on from where it was", () => {
    const p = at9();
    askClips("door", { kind: "play", label: "low", fade: 0.4 });
    const halfway = p.play(5).x;
    askClips("door", { kind: "play", label: "high", fade: 0.4 });
    const next = p.play(1).x;
    expect(Math.abs(next - halfway)).toBeLessThan(0.6);
    expect(p.play(14).x).toBe(10);
  });

  it("waits with a paused Timeline, and is forgotten by a scrub or a saved game", () => {
    const p = at9();
    askClips("door", { kind: "play", label: "low", fade: 0.4 });
    p.play(4);
    askClips("door", { kind: "pause" });
    const held = p.play(1).x;
    expect(p.play(9).x).toBe(held);
    askClips("door", { kind: "play", label: "low", fade: 0.4, settled: true });
    expect(p.play(1).x).toBe(6);
    askClips("door", { kind: "play", label: "high", fade: 0.4 });
    p.play(2);
    scrubClip("clip", 4);
    expect(p.run({ isPlaying: false }).x).toBe(4);
  });

  it("turns the short way round", () => {
    const linear = (frame: number, value: number) => ({ frame, value, easeIn: "linear" as const });
    const graph = scene({ clipAutoplay: false, clipLength: 21 }, [{ frame: 0, label: "a" }, { frame: 10, label: "b" }]);
    // Nearly a full turn at frame 10, none at 0: the same pose but for a tenth.
    graph.keyframes = { box: { "rotation.y": [linear(0, 0), linear(9, 0), linear(10, Math.PI * 2 - 0.1), linear(20, Math.PI * 2 - 0.1)] } };
    const p = player(graph);
    askClipsAfter(p, { kind: "play", label: "b", fade: 0 }, 1);
    askClips("door", { kind: "play", label: "a", fade: 0.2 });
    p.play(3);
    const object = (p.last("clip")!.__subResults as Map<string, Record<string, unknown>>).get("box")!.geometry as THREE.Object3D;
    const turned = new THREE.Quaternion().setFromRotationMatrix(object.matrix).angleTo(new THREE.Quaternion());
    expect(turned).toBeLessThan(0.11);
  });

  it("is said in the Story's words", () => {
    expect(readClipOrder("play", "hero walk on loop in 0.3")).toEqual({ name: "hero", request: { kind: "play", label: "walk on", loop: true, fade: 0.3 } });
    expect(readClipOrder("play", "hero in .5 loop")?.request).toEqual({ kind: "play", label: "", loop: true, fade: 0.5 });
    expect(readClipOrder("play", "hero walk in")?.request.label).toBe("walk in");
    for (const line of ["play hero walk loop in 0.3", "play hero walk in 0", "play hero"]) {
      const [card] = readCards(MARKER_CARDS, line);
      expect(card.kind!.write(card.values)).toBe(line);
    }
  });
});

describe("Timelines in a graph", () => {
  it("have the sockets to be played only while they are Timelines", () => {
    const clip = scene().nodes[0];
    const ids = (n: NodeInstance) => resolveDefinition(n, DEFAULT_REGISTRY)!.inputs.map((s) => s.id);
    expect(ids(clip)).toContain("clipPlay");
    expect(ids({ ...clip, params: { ...clip.params, timeline: 0 } })).not.toContain("clipPlay");
  });

  it("are saved with their markers and keys", () => {
    const back = deserializeGraph(serializeGraph(scene({}, [{ frame: 2, label: "open" }])), DEFAULT_REGISTRY);
    expect(back.nodes[0].subgraph?.markers).toEqual([{ frame: 2, label: "open" }]);
    expect(back.keyframes?.box["location.x"]).toHaveLength(2);
  });

  it("know which timeline a node is keyed on", () => {
    const graph = scene();
    graph.nodes.push({ ...node("folder", GROUP_TYPE), subgraph: { ...emptyGraph(), nodes: [node("plain", "object/box")] } });
    expect(clipHolding(graph, "box")).toBe("clip");
    expect(clipHolding(graph, "plain")).toBeNull();
    expect(nodesOnTimeline(graph).map((n) => n.id)).toEqual(["clip", "outside", "folder", "plain"]);
  });

  it("take along what serves only the object, and leave what is shared", () => {
    const wire = (fromNode: string, fromSocket: string, toNode: string, toSocket: string) => ({ id: `${fromNode}-${toNode}`, fromNode, fromSocket, toNode, toSocket });
    const graph: Graph = {
      ...emptyGraph(),
      nodes: [node("mat", "transform"), node("own", "transform"), node("a", "object/box"), node("b", "object/box"), node("twist", "geometry/wave-ripple")],
      connections: [wire("own", "matrix", "a", "matrix"), wire("a", "geometry", "twist", "geometry"), wire("mat", "matrix", "own", "matrix"), wire("mat", "matrix", "b", "matrix")],
    };
    const ids = withWhatServesOnly(graph, ["twist"], DEFAULT_REGISTRY);
    expect(ids.sort()).toEqual(["a", "own", "twist"]);
    expect(groupSelection(graph, ids, DEFAULT_REGISTRY, () => Math.random().toString())!.graph.nodes.map((n) => n.id)).toContain("b");
  });

  it("can be placed empty", () => {
    let n = 0;
    const placed = emptyTimeline({ x: 0, y: 0 }, () => `n${n++}`);
    const results = evaluateGraph({ ...emptyGraph(), nodes: [placed] }, DEFAULT_REGISTRY, { time: 0, step: 0, nodeId: "", currentFrame: 0 });
    expect(results.get(placed.id)?.geometry).toBeInstanceOf(THREE.Group);
  });
});
