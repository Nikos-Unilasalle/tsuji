import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import { evaluateGraph, type EvalResult } from "../graph/evaluate";
import { nodeIssues } from "../graph/nodeIssues";
import { DEFAULT_REGISTRY } from "../graph/nodes";
import { simulateKeyDown, simulateKeyUp } from "../graph/nodes/keyboard";
import { deserializeProject } from "../graph/storage";
import type { Graph } from "../graph/types";
import { musicDescriptionOf } from "../graph/nodes/music";
import { EngineCore } from "../music/engine/core";
import { askChooser, chooserColumns, currentChooser, moveCursor, openLevels, readProgress } from "./levelChooser";
import { findStory } from "./storyRuntime";
import { buildLevel, firstState, isShaded, readHappenings, readLegend, readLevels, solveBoard } from "./tileBoard";

function player(given: Graph | (() => Graph)) {
  let time = 0;
  let results: EvalResult = new Map() as EvalResult;
  const run = (seconds: number) => {
    for (let t = 0; t < seconds; t += 1 / 30) {
      time += 1 / 30;
      const graph = typeof given === "function" ? given() : given;
      results = evaluateGraph(graph, DEFAULT_REGISTRY, { time, step: Math.round(time * 60), nodeId: "", fps: 60, currentFrame: 0, isPlaying: true, simulationRun: true, keyframes: graph.keyframes } as never);
    }
  };
  const press = (key: string, seconds = 0.45) => {
    simulateKeyDown(key);
    run(1 / 30);
    simulateKeyUp(key);
    run(seconds);
  };
  return { run, press, out: (id: string) => results.get(id)! as Record<string, any> };
}
const ARROWS = ["arrowup", "arrowright", "arrowdown", "arrowleft"];

describe("Snow at Noon", () => {
  const graph = deserializeProject(readFileSync("public/demos/demo_game_snow_at_noon.tsuji", "utf8"), DEFAULT_REGISTRY).canvases[0];
  const params = graph.nodes.find((n) => n.id === "board")!.params;
  const { kinds } = readLegend(String(params.tiles));
  const rules = { stepIf: String(params.stepIf), wonIf: String(params.wonIf), lightTurns: 1, shadowLength: Number(params.shadowLength), happens: readHappenings(String(params.happens), kinds).happens };
  const { drafts } = readLevels(String(params.levels));
  const solve = (rows: string[], light = 0) => solveBoard(buildLevel({ name: "", hint: "", light, rows }, kinds).level!, rules);
  const solutions = drafts.map((d) => solve(d.rows, d.light) as { steps: number[]; ways: number });

  it("has ten levels, each with one shortest way", () => {
    expect(solutions.map((s) => s.ways)).toEqual(Array(10).fill(1));
    expect(solutions.map((s) => s.steps.length)).toEqual([7, 11, 13, 11, 16, 19, 14, 21, 28, 33]);
  });

  it("puts nothing on a board for show: without any one stone, block or heap, that way is lost", () => {
    drafts.forEach((d, i) => {
      d.rows.forEach((row, z) => [...row].forEach((c, x) => {
        if (!/[1-3a-cs]/.test(c)) return;
        const rows = d.rows.map((r, k) => (k === z ? `${r.slice(0, x)}.${r.slice(x + 1)}` : r));
        const board = buildLevel({ ...d, rows }, kinds).level!;
        // Some only keep the sun off him before he sets out.
        if (!isShaded(board, rules, firstState(board, rules))) return;
        const without = solve(rows, d.light);
        const same = typeof without === "object" && without.ways === 1 && without.steps.join() === solutions[i].steps.join();
        expect(same, `${d.name}: ${c} at ${x + 1}, ${z + 1}`).toBe(false);
      }));
    });
  });

  it("needs its snow and its marble", () => {
    for (const [name, tile] of [["A Handful of Snow", "s"], ["Two Handfuls", "s"], ["The Last of the Sun", "s"], ["Marble", "="], ["The Last of the Sun", "="]]) {
      const i = drafts.findIndex((d) => d.name === name);
      expect(solve(drafts[i].rows.map((r) => r.split(tile).join(".")), drafts[i].light), `${name} without ${tile}`).toBe("none");
    }
  });

  it("is played from the first level to the last: refused in the sun, undone, won, and night falls", () => {
    const { run, press, out } = player(graph);
    run(0.5);
    expect(graph.nodes.flatMap((n) => nodeIssues(n.id))).toEqual([]);
    const start = out("board").position.clone();
    const light = new THREE.Vector3().setFromMatrixPosition(out("board").light);
    // Shadows first fall away from the viewer, two and a half times as long as things are tall.
    expect(light.z).toBeGreaterThan(5);
    expect(light.y * 2.5).toBeCloseTo(light.z);

    press(ARROWS[solutions[0].steps[0]]);
    expect(out("board").steps).toBe(1);
    press("backspace");
    expect(out("board").steps).toBe(0);
    expect(out("board").position.distanceTo(start)).toBeLessThan(1e-6);

    solutions.forEach(({ steps }, i) => {
      expect(out("board")).toMatchObject({ level: i + 1, steps: 0, won: 0 });
      expect(out("flakes").value).toBeLessThan(0.05);
      expect(findStory("main")!.hud.title?.text).toContain(drafts[i].name);
      let snow = 0;
      for (const way of steps) {
        const before = out("board")["var:snow"];
        press(ARROWS[way]);
        snow = Math.max(snow, out("board")["var:snow"]);
        // In the shade, or for a handful of snow.
        if (!out("board").shade) expect(before).toBeGreaterThan(0);
      }
      // The last step may be a long slide.
      run(0.8);
      expect(out("board")).toMatchObject({ steps: steps.length, won: 1 });
      expect(snow > 0).toBe(drafts[i].rows.join("").includes("s"));
      run(5.5);
      expect(out("flakes").value).toBeCloseTo(0.5);
      expect(out("hour").value).toBeCloseTo(22.5);
      if (i < 9) run(2.4);
    });
    // After the last one, it is night for as long as one likes.
    run(4);
    expect(out("board")).toMatchObject({ level: 10, won: 1 });
    press("r");
    run(2);
    expect(out("board")).toMatchObject({ steps: 0, won: 0 });
    expect(out("flakes").value).toBe(0);
  }, 60000);
});

describe("Gone Fishing", () => {
  const graph = deserializeProject(readFileSync("public/demos/demo_game_gone_fishing.tsuji", "utf8"), DEFAULT_REGISTRY).canvases[0];
  const params = graph.nodes.find((n) => n.id === "board")!.params;
  const { kinds } = readLegend(String(params.tiles));
  const { rows, ...draft } = readLevels(String(params.levels)).drafts[0];
  const rules = { stepIf: String(params.stepIf), wonIf: String(params.wonIf), lightTurns: 0, shadowLength: 1, happens: readHappenings(String(params.happens), kinds).happens };
  const without = (symbol: string) => solveBoard(buildLevel({ ...draft, rows: rows.map((r) => (symbol ? r.split(symbol).join(".") : r)) }, kinds).level!, rules);
  const solution = without("");

  it("is won one way only, and not without its key, its holes or its cube", () => {
    expect(solution).toMatchObject({ ways: 1 });
    expect((solution as { steps: number[] }).steps).toHaveLength(18);
    expect(["k", "0", "x"].map(without)).toEqual(["none", "none", "none"]);
  });

  it("is played to the end, the gate open once the key is taken", () => {
    const { run, press, out } = player(graph);
    run(0.5);
    expect(graph.nodes.flatMap((n) => nodeIssues(n.id))).toEqual([]);
    for (const way of (solution as { steps: number[] }).steps) {
      expect(out("board").won).toBe(0);
      press(ARROWS[way], 1.2);
    }
    expect(out("board")).toMatchObject({ steps: 18, won: 1 });
    expect(out("board")["var:keys"]).toBe(1);
    expect(graph.nodes.flatMap((n) => nodeIssues(n.id))).toEqual([]);
  }, 30000);
});

describe("The Keeper's Memory", () => {
  const graph = deserializeProject(readFileSync("public/demos/demo_game_keepers_memory.tsuji", "utf8"), DEFAULT_REGISTRY).canvases[0];
  const params = graph.nodes.find((n) => n.id === "board")!.params;
  const { kinds } = readLegend(String(params.tiles));
  const { drafts } = readLevels(String(params.levels));
  const rules = { stepIf: String(params.stepIf), wonIf: String(params.wonIf), lightTurns: 0, shadowLength: 1, happens: readHappenings(String(params.happens), kinds).happens };
  const solve = (i: number, but = (row: string) => row) => solveBoard(buildLevel({ ...drafts[i], rows: drafts[i].rows.map(but) }, kinds).level!, rules);
  const solutions = drafts.map((_, i) => solve(i) as { steps: number[]; ways: number });

  it("has four rooms that can all be put back, the bedroom only with its rug", () => {
    expect(solutions.map((s) => [s.steps?.length, s.ways])).toEqual([[20, 2], [29, 1], [34, 1], [37, 1]]);
    expect(solve(1, (row) => row.replace("R", "."))).toBe("none");
  });

  /** Plays the whole evening, asking about her (0) or about the sea (1); every line said on the way. */
  const evening = (asks: 0 | 1) => {
    const { run, press, out } = player(graph);
    const said: string[] = [];
    const hud = () => findStory("main")!.hud;
    const listen = (seconds: number) => {
      for (let t = 0; t < seconds; t += 0.1) {
        run(0.1);
        const line = hud().dialog?.text;
        if (line && said[said.length - 1] !== line) said.push(line);
      }
    };
    /** Turns the pages until the room can be walked, or a question is asked. */
    const read = () => {
      for (let i = 0; i < 400 && (out("story").locked || i < 3) && !hud().choice; i++) {
        listen(0.2);
        if (hud().dialog?.style === "say") press("e", 0.05);
      }
    };
    /** How loud each part of the lullaby is asked to be. */
    const loud = () => Object.fromEntries(["found", "harp", "celesta", "melodica", "strings", "bass"].map((n) => [n, Number(out(`${n}_level`).value)]));
    const put = (room: number, answer = "") => {
      expect(out("board")).toMatchObject({ level: room + 1, won: 0 });
      const grey = out("colour").value;
      for (const way of solutions[room].steps) {
        press(ARROWS[way], 1.2);
        listen(0.1);
      }
      expect(out("board")).toMatchObject({ won: 1, steps: solutions[room].steps.length });
      expect(out("colour").value).toBeGreaterThan(grey);
      listen(4);
      expect(out("colour").value, answer).toBeGreaterThan(1);
    };
    const choose = (index: number) => {
      expect(hud().choice?.index).toBe(0);
      for (let i = 0; i < index; i++) press("arrowdown", 0.1);
      press("e", 0.1);
    };
    listen(1);
    expect(graph.nodes.flatMap((n) => nodeIssues(n.id))).toEqual([]);
    expect(out("colour").value).toBeLessThan(0.2);
    // The music box is alone, and does not remember all of its tune.
    expect(Math.max(...Object.values(loud()))).toBeLessThan(0.01);
    // Held while he speaks: an arrow moves nothing.
    press("arrowright");
    expect(out("board").steps).toBe(0);
    read();
    put(0);
    read();
    expect(loud().found).toBeGreaterThan(0.9);
    expect(loud().celesta + loud().melodica + loud().strings).toBeLessThan(0.01);
    choose(asks);
    listen(1);
    read();
    const hers = asks === 0 ? "celesta" : "melodica";
    expect(loud()[hers], "before anything has come home").toBeLessThan(0.01);
    put(asks === 0 ? 1 : 2);
    expect(loud()[hers], "once the room is as it was").toBeGreaterThan(0.2);
    read();
    put(3);
    expect(out("story")["out:lamp"]).toBe(0);
    read();
    return { said, out, hud, read, choose, listen, press, loud };
  };

  it("has a lullaby that sounds from the first note, and does not clip with every part in", () => {
    const all = JSON.parse(JSON.stringify(graph)) as Graph;
    const story = all.nodes.find((n) => n.id === "story")!.params;
    const render = (text: string) => {
      story.script = text;
      const { run, out } = player(all);
      // Long enough for the next game to be seen as begun again, and the springs with it.
      run(1);
      const inputs = Object.fromEntries(all.connections.filter((c) => c.toNode === "music").map((c) => [c.toSocket, out(c.fromNode)[c.fromSocket]]));
      const engine = new EngineCore(24_000);
      const song = musicDescriptionOf(inputs, all.nodes.find((n) => n.id === "music")!.params, "music");
      engine.describe(song);
      engine.play(0);
      const [left, right] = [new Float32Array(24_000 * 20), new Float32Array(24_000 * 20)];
      for (let s = 0; s < left.length; s += 128) engine.render(left, right, s, Math.min(128, left.length - s));
      return { tracks: song.tracks.length, peak: left.reduce((most, v, i) => Math.max(most, Math.abs(v), Math.abs(right[i])), 0) };
    };
    const script = String(story.script);
    const alone = render(script);
    const together = render(script.replace(/^out (found|harp|celesta|melodica|strings|lamp) 0$/gm, "out $1 1"));
    expect(alone.tracks).toBe(8);
    expect(alone.peak).toBeGreaterThan(0.15);
    expect(together.peak).toBeGreaterThan(alone.peak);
    expect(together.peak).toBeLessThan(0.95);
  }, 60000);

  it("is told to the end by her road: his daughter answers the lamp", () => {
    const { said, out, hud, loud } = evening(0);
    // Hers is the celesta; the melodica belongs to the sea.
    for (const n of ["harp", "celesta", "strings", "bass"]) expect(loud()[n], n).toBeGreaterThan(0.2);
    expect(loud().melodica).toBeLessThan(0.01);
    expect(hud().choice?.options).toHaveLength(2);
    expect(out("story")).toMatchObject({ "out:lamp": 1, "out:look": 1 });
    expect(out("story")["out:answer"]).toBeGreaterThan(0.9);
    const size = (id: string) => new THREE.Vector3().setFromMatrixScale(out(id).geometry.matrix).x;
    expect(size("her_light")).toBeGreaterThan(0.5);
    expect(size("bulb")).toBeGreaterThan(0.3);
    for (const line of ["My chair.", "The table, yes.", "Another chair.", "There. We did that", "The bed,", "That is not a chair.", "This one is for the rocks.", "This one is for the harbour.", "There. Low on the water."]) expect(said.some((s) => s.startsWith(line)), line).toBe(true);
    expect(said.some((s) => s.startsWith("Nobody answers."))).toBe(false);
  }, 60000);

  it("is told to the end by the sea: nobody answers, and one may ask again", () => {
    const { said, out, hud, read, choose, listen, loud } = evening(1);
    expect(loud().melodica).toBeGreaterThan(0.2);
    expect(loud().celesta).toBeLessThan(0.01);
    expect(out("story")).toMatchObject({ "out:lamp": 1, "out:answer": 0 });
    expect(new THREE.Vector3().setFromMatrixScale(out("her_light").geometry.matrix).x).toBeLessThan(0.01);
    for (const line of ["Her nets.", "The sail.", "Nobody answers."]) expect(said.some((s) => s.startsWith(line)), line).toBe(true);
    // A while longer: back to the question, the lamp out; the other room, then all is news again.
    choose(0);
    listen(4);
    expect(hud().choice?.options[0]).toBe("Tell me about her");
    expect(out("story")["out:lamp"]).toBe(0);
    choose(0);
    listen(1);
    read();
    expect(out("board")).toMatchObject({ level: 2, won: 0 });
    expect(out("colour").value).toBeLessThan(0.3);
    expect(["first_mirror", "lights_it", "ending_sea"].some((b) => findStory("main")!.seen.has(b))).toBe(false);
  }, 60000);
});

describe("the levels of a Tile Board", () => {
  afterEach(() => vi.unstubAllGlobals());
  const disk = (kept = new Map<string, string>()) => {
    vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
    return kept;
  };
  let made = 0;
  /** Four rooms of two squares, each game a board of its own. */
  const board = (more: Record<string, unknown> = {}) => {
    const id = `levels${made++}`;
    const params = { ...DEFAULT_REGISTRY.get("game/tile-board")!.defaultParams, levels: "== A\n@o.\n== B\n@.o\n== C\n@o.\n== D\n@o.", wonIf: "on_target", nextAfter: 1, chooser: true, remember: "rooms", ...more };
    const game = player({ nodes: [{ id, type: "game/tile-board", params, position: { x: 0, y: 0 } }], connections: [], keyframes: {}, markers: [], exposedParams: [] } as unknown as Graph);
    game.run(0.2);
    return { ...game, id, now: () => game.out(id), screen: () => currentChooser()!.chooser };
  };

  it("opens them one after the other, and keeps the fewest steps", () => {
    const kept = disk();
    const { press, run, now, screen } = board();
    expect(screen()).toMatchObject({ cursor: -1, index: 0, columns: 4 });
    expect(screen().levels.map((l) => l.open)).toEqual([true, false, false, false]);
    press("arrowright");
    press("arrowleft");
    expect(now().won).toBe(1);
    run(1.2);
    expect(now().level).toBe(2);
    expect(screen().levels.map((l) => [l.open, l.best])).toEqual([[true, 1], [true, null], [false, null], [false, null]]);
    // Won again by a longer way: what was done better stays.
    press("l");
    press("arrowleft");
    press("enter");
    press("r");
    press("arrowdown");
    expect(now().level).toBe(1);
    press("arrowright");
    expect(screen().levels[0].best).toBe(1);
    expect(JSON.parse(kept.get("tsuji-levels:rooms")!)).toEqual({ at: 1, won: { A: 1 } });
  });

  it("starts where it was left, unless told where to start", () => {
    disk(new Map([["tsuji-levels:rooms", JSON.stringify({ at: 2, won: { A: 1, B: 2 } })]]));
    expect(board().now()).toMatchObject({ level: 3, title: "C" });
    expect(board({ level: 2 }).now().level).toBe(2);
    expect(board({ remember: "" }).now().level).toBe(1);
    expect(board({ remember: "other" }).now().level).toBe(1);
  });

  it("is not led astray by what it finds kept", () => {
    for (const text of ["", "null", "{", "[]", "{\"at\":-3,\"won\":{\"A\":\"x\"}}", "{\"at\":\"far\"}", "{\"at\":99}"]) {
      disk(new Map([["tsuji-levels:rooms", text]]));
      expect(board().now().level, text).toBe(1);
    }
    expect(readProgress("rooms").won).toEqual({});
  });

  it("holds the board while one chooses, by keys or by clicks, and only among the open ones", () => {
    disk(new Map([["tsuji-levels:rooms", JSON.stringify({ at: 1, won: { A: 1 } })]]));
    const { press, run, now, screen, id } = board();
    press("arrowright");
    expect(now()).toMatchObject({ level: 2, steps: 1 });
    press("l");
    expect(screen().cursor).toBe(1);
    press("arrowright");
    expect(screen().cursor).toBe(1);
    expect(now().steps).toBe(1);
    // Closed, or the same level chosen: it goes on from where it was.
    press("l");
    expect(screen().cursor).toBe(-1);
    press("l");
    press("enter");
    expect(now()).toMatchObject({ level: 2, steps: 1 });
    askChooser(id, { kind: "toggle" });
    run(0.1);
    askChooser(id, { kind: "pick", level: 3 });
    run(0.1);
    expect([screen().cursor, now().level]).toEqual([1, 2]);
    askChooser(id, { kind: "pick", level: 0 });
    askChooser(id, { kind: "point", level: 1 });
    run(0.1);
    expect(screen().cursor).toBe(-1);
    expect(now()).toMatchObject({ level: 1, steps: 0, won: 0 });
  });

  it("does not go on to the next level behind the screen", () => {
    disk();
    const { press, run, now } = board();
    press("arrowright");
    press("l");
    run(3);
    expect(now()).toMatchObject({ level: 1, won: 1 });
    // Chosen once won, a level begins again.
    press("enter");
    expect(now()).toMatchObject({ level: 1, steps: 0, won: 0 });
  });

  it("moves over the rows without leaving what is open", () => {
    expect([3, 4, 8, 10, 12, 20].map(chooserColumns)).toEqual([3, 4, 4, 5, 6, 6]);
    expect([moveCursor(3, 2, 5, 7), moveCursor(3, 2, 5, 5), moveCursor(6, 0, 5, 7), moveCursor(1, 0, 5, 7), moveCursor(6, 1, 5, 7), moveCursor(0, 3, 5, 7)]).toEqual([6, 3, 1, 1, 6, 0]);
    expect(openLevels([{ name: "A" }, { name: "" }], { "#2": 4 })).toBe(2);
  });
});

describe("a Tile Board by itself", () => {
  const graph = (params: Record<string, unknown>): Graph => ({ nodes: [{ id: "b", type: "game/tile-board", params: { ...DEFAULT_REGISTRY.get("game/tile-board")!.defaultParams, ...params }, position: { x: 0, y: 0 } }], connections: [], keyframes: {}, markers: [] }) as unknown as Graph;

  it("plays the crates it comes with, then the next level", () => {
    const first = String(DEFAULT_REGISTRY.get("game/tile-board")!.defaultParams.levels);
    const rules = { stepIf: "", wonIf: "crate_on_target == crate", lightTurns: 0, shadowLength: 1 };
    const { kinds } = readLegend(String(DEFAULT_REGISTRY.get("game/tile-board")!.defaultParams.tiles));
    const solved = solveBoard(buildLevel(readLevels(first).drafts[0], kinds).level!, rules);
    expect(typeof solved).toBe("object");
    const { run, press, out } = player(graph({ levels: `${first}\n== Two\n@xo` }));
    run(0.3);
    for (const way of (solved as { steps: number[] }).steps) press(ARROWS[way]);
    expect(out("b")).toMatchObject({ won: 1, level: 1 });
    run(5);
    expect(out("b")).toMatchObject({ won: 0, level: 2, title: "Two" });
  });

  it("says each thing once, by an output of its own, and is held and begun again by wires", () => {
    let g = graph({ levels: "== A\n@k..", tiles: ". | floor | floor\n@ | me | player\nk | key | mark", happens: "var keys 0\nwhen enter key set keys = keys + 1 becomes floor", wonIf: "column == 4", nextAfter: 99 });
    const say = (id: string, x = 0) => ({ id, type: "math/expression", params: { formula: "x", x }, position: { x: 0, y: 0 } });
    g.nodes.push(say("held"), say("again"));
    g.connections.push({ id: "1", fromNode: "held", fromSocket: "value", toNode: "b", toSocket: "held" }, { id: "2", fromNode: "again", fromSocket: "value", toNode: "b", toSocket: "restart" });
    const set = (id: string, x: number) => (g = { ...g, nodes: g.nodes.map((n) => (n.id === id ? say(id, x) : n)) });
    const { run, out } = player(() => g);
    const heard: Record<string, number> = {};
    const listen = (frames: number) => {
      for (let i = 0; i < frames; i++) {
        run(1 / 30);
        for (const id of ["started", "stepped", "refused", "blocked", "undone", "on:enter_key"]) heard[id] = (heard[id] ?? 0) + Number(out("b")[id]);
      }
    };
    const press = (key: string) => (simulateKeyDown(key), listen(1), simulateKeyUp(key), listen(14));
    listen(5);
    expect(heard).toMatchObject({ started: 1, stepped: 0 });
    press("arrowright");
    expect(heard).toMatchObject({ stepped: 1, "on:enter_key": 1 });
    expect(out("b")["var:keys"]).toBe(1);
    press("arrowup");
    expect(heard).toMatchObject({ blocked: 1 });
    set("held", 1);
    press("arrowright");
    expect(out("b").steps).toBe(1);
    set("held", 0);
    press("backspace");
    expect(heard).toMatchObject({ undone: 1 });
    expect(out("b")["var:keys"]).toBe(0);
    set("again", 1);
    listen(10);
    expect(heard).toMatchObject({ started: 2 });
  });

  it("shows a mark on the floor it stands on, or on the first one", () => {
    const tiles = ". | sand | floor | 0 | #ff0000\n, | deck | floor | 0 | #0000ff\na | cross | mark | 0 | #ffffff\nb | ring | mark | 0 | #ffffff | 0 | ,";
    const { run, out } = player(graph({ levels: "== A\nab", tiles, wonIf: "" }));
    run(0.1);
    const colours = new Map<number, string>();
    out("b").geometry.traverse((o: THREE.Object3D) => {
      if (o instanceof THREE.Mesh && o.geometry.type !== "RingGeometry" && !(o instanceof THREE.InstancedMesh)) colours.set(o.getWorldPosition(new THREE.Vector3()).x, (o.material as THREE.MeshStandardMaterial).color.getHexString());
    });
    expect([colours.get(-0.5), colours.get(0.5)]).toEqual(["ff0000", "0000ff"]);
  });

  it("lays things out with nobody to play, and says what it cannot read", () => {
    const { run, out } = player(graph({ levels: "== Trees\n.x.\nx.x", pointsOf: "crate", fit: 6 }));
    run(0.1);
    expect(out("b").points.map((p: THREE.Vector3) => [p.x, p.z])).toEqual([[0, -1], [-2, 1], [2, 1]]);
    const wrong = player(graph({ levels: "== X\n@?", wonIf: "crates == 1" }));
    wrong.run(0.1);
    expect(nodeIssues("b")).toEqual(['Level 1: Nothing in Tiles is drawn "?"', 'Won If: nothing is called "crates"']);
  });
});
