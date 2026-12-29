import * as THREE from "three";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { buildField, sampleHeight } from "./landscapeField";
import { buildTunnel } from "./tunnel";
import { evalExpr, type ExprScope } from "./storyExpr";
import { parseStory } from "./storyScript";
import { StoryRuntime, type StoryInput, type StorySave } from "./storyRuntime";
import { createAtmosphere, updateAtmosphere } from "./atmosphere";
import { burstPower } from "./plume";
import { CAPSULE_CONTROLLER_NODE } from "../graph/nodes/character";
import { DEFAULT_REGISTRY } from "../graph/nodes";
import { deserializeProject } from "../graph/storage";
import { setLiveGraph } from "../graph/drivenParams";
import { knobs } from "./directory";
import { createCapsuleState, DEFAULT_CAPSULE_PARAMS, stepCapsule } from "../three/controls/capsuleController";

const IDLE: StoryInput = { advance: false, up: false, down: false, journal: false, start: false, resume: false };

function tell(script: string, titleScreen = false) {
  const program = parseStory(script);
  let saved: StorySave | null = null;
  const sounds: string[] = [];
  const story = new StoryRuntime(program, { sound: (k) => sounds.push(k), save: (d) => (saved = JSON.parse(JSON.stringify(d))), ground: () => 0 }, [], false, titleScreen);
  let time = 0;
  const step = (input: Partial<StoryInput> = {}, seconds = 0.05) => {
    for (let t = 0; t < seconds - 1e-9; t += 0.05) story.step((time += 0.05), 0.05, { ...IDLE, ...input }, () => saved);
  };
  return { program, story, step, sounds, saved: () => saved };
}

describe("a story and Timelines", () => {
  const told = (script: string, start?: (s: StoryRuntime) => void, saved: StorySave | null = null) => {
    const asked: string[] = [];
    const story = new StoryRuntime(
      parseStory(script),
      { sound: () => {}, save: () => {}, ground: () => 0, clip: (name, r) => asked.push(`${r.kind} ${name} ${r.label}${r.loop ? " loop" : ""}${r.settled ? " settled" : ""}`) },
      [], false, false,
    );
    if (saved) story.restore(saved);
    start?.(story);
    for (let t = 0.05; t < 0.5; t += 0.05) story.step(t, 0.05, IDLE, () => null);
    return { asked, story };
  };
  const script = "== a\nwhen start\nplay door open\nplay wheel loop\npause fan\n== b\nwhen event never\nwait 1";

  it("plays and pauses them by name", () => {
    expect(parseStory(script).errors).toEqual([]);
    expect(told(script).asked).toEqual(["play door open", "play wheel  loop", "pause fan "]);
  });

  it("leaves them as they were in a game taken up again, or started in the middle", () => {
    const { story } = told(script);
    const save = JSON.parse(JSON.stringify(story.snapshot())) as StorySave;
    expect(told("== z\nwhen event never\nwait 1", undefined, save).asked).toContain("play door open settled");
    expect(told(script, (s) => s.startFrom("b")).asked).toContain("play door open settled");
  });
});

describe("the ground, as a field of heights", () => {
  const ramp = (hit = 1) => {
    const n = 33;
    const heights = Float32Array.from({ length: n * n }, (_, i) => (i % n) * 0.5);
    return buildField(64, 32, { heights, hit: new Uint8Array(n * n).fill(hit), grass: new Float32Array(n * n) });
  };

  it("is read between its samples, on the surface that is drawn", () => {
    expect(sampleHeight(ramp(), -32, 5)).toBeCloseTo(0);
    expect(sampleHeight(ramp(), 1, -7)).toBeCloseTo(8.25);
  });

  it("goes on level without an object, and drops at the edge of one", () => {
    expect(sampleHeight(buildField(50, 32, { level: 3 }), 1e6, -1e6)).toBeCloseTo(3);
    expect(sampleHeight(ramp(), 40, 0)).toBeLessThan(0);
  });
});

describe("a capsule on a height field", () => {
  const ground = { height: (x: number) => -x * 0.4, normal: () => new THREE.Vector3(0.4, 1, 0).normalize() };
  const run = (params: object, input: (i: number) => { move: THREE.Vector3; jump: boolean; impulse?: THREE.Vector3 }, steps: number) => {
    const s = createCapsuleState(new THREE.Vector3(0, 1.1, 0));
    const grounded: boolean[] = [];
    for (let i = 0; i < steps; i++) {
      stepCapsule(s, input(i), [], { ...DEFAULT_CAPSULE_PARAMS, ...params }, 1 / 60, ground);
      grounded.push(s.grounded);
    }
    return { s, grounded };
  };

  it("walks down a hill without leaving it", () => {
    const { s, grounded } = run({}, () => ({ move: new THREE.Vector3(1, 0, 0), jump: false }), 120);
    expect(s.position.x).toBeGreaterThan(5);
    expect(grounded.slice(20).every(Boolean)).toBe(true);
  });

  it("is thrown by an impulse and keeps its way through the air, brake or not", () => {
    const flat = { height: () => 0, normal: () => new THREE.Vector3(0, 1, 0) };
    const s = createCapsuleState(new THREE.Vector3(0, 0.9, 0));
    for (let i = 0; i < 40; i++) stepCapsule(s, { move: new THREE.Vector3(), jump: false, impulse: i === 5 ? new THREE.Vector3(5, 20, 0) : undefined }, [], { ...DEFAULT_CAPSULE_PARAMS, airBrake: 1 }, 1 / 60, flat);
    expect(s.position.y).toBeGreaterThan(5);
    expect(s.velocity.x).toBeCloseTo(5, 1);
  });
});

describe("a fall from a sea cliff", () => {
  it("takes the player back to the cliff top, and leaves a small drop alone", () => {
    const n = 101;
    const heights = Float32Array.from({ length: n * n }, (_, i) => (i % n < 50 ? 30 : 0));
    const cliff = buildField(100, 100, { heights, hit: new Uint8Array(n * n).fill(1), grass: new Float32Array(n * n) });
    const walk = (rescueFall: number, id: string) => {
      let rescued = 0;
      let last = new THREE.Vector3();
      for (let i = 0; i < 420; i++) {
        const out = CAPSULE_CONTROLLER_NODE.evaluate(
          { ground: cliff, move: new THREE.Vector3(i < 260 ? 1 : 0, 0, 0) },
          { ...CAPSULE_CONTROLLER_NODE.defaultParams, startPosition: new THREE.Vector3(-20, 34, 0), rescueFall, rescueBelow: 5 },
          { time: i / 60, step: i, nodeId: id },
        );
        rescued += Number(out.rescued);
        last = out.position as THREE.Vector3;
      }
      return { rescued, y: last.y };
    };
    const saved = walk(14, "cliff-a");
    expect(saved.rescued).toBeGreaterThan(0);
    expect(saved.y).toBeGreaterThan(25);
    const left = walk(0, "cliff-b");
    expect(left.rescued).toBe(0);
    expect(left.y).toBeLessThan(5);
  });
});

describe("story expressions", () => {
  const vars: Record<string, number | string> = { coins: 3, name: "Noa", été: 1 };
  const scope: ExprScope = { get: (n) => vars[n] ?? 0, event: (n) => n === "porte-1", seen: (n) => n === "intro" };
  it.each([
    ["coins >= 3 & !seen porte", 1], ["1 + 2 * 3", 7], ["(1 + 2) * 3", 9], ['name == "Noa"', 1], ["event porte-1", 1], ["seen intro & coins < 3", 0],
    ["len(name)", 3], ["min(coins, 2) + max(0, -4)", 2], ["4 / 0", 0], ["été", 1], ["inconnu", 0], ["-coins", -3],
  ])("%s", (text, value) => expect(evalExpr(text, scope)).toBe(value));

  it("is false, not an exception, when it cannot be read", () => {
    expect(evalExpr("coins >=", scope)).toBe(0);
  });
});

describe("story", () => {
  it("runs its first beat at the start, waits for the reader, then follows a choice", () => {
    const t = tell("== a\nwhen start\nsay Troll: Bonjour\nchoice Alors ? | Oui -> yes | Non -> no\n\n== yes\nset r 1\n\n== no\nset r 2");
    expect(t.program.errors).toEqual([]);
    t.step();
    expect(t.story.hud.dialog?.speaker).toBe("Troll");
    expect(t.story.hud.locked).toBe(true);
    t.step({}, 1);
    t.step({ advance: true });
    expect(t.story.hud.choice?.options).toEqual(["Oui", "Non"]);
    t.step({ down: true });
    t.step({ advance: true });
    expect(t.story.number("r")).toBe(2);
    expect(t.story.hud.locked).toBe(false);
  });

  it("answers an event once, or every time when it repeats", () => {
    const t = tell("== once\nwhen event bell\nadd a 1\n\n== often [repeat]\nwhen event bell\nadd b 1");
    t.step();
    for (let i = 0; i < 3; i++) {
      t.story.emit("bell");
      t.step({}, 0.2);
    }
    expect(t.story.number("a")).toBe(1);
    expect(t.story.number("b")).toBe(3);
  });

  it("runs a repeating condition when it becomes true, not for as long as it is", () => {
    const t = tell("== cold [repeat]\nwhen warmth <= 0\nadd falls 1");
    t.step({}, 1);
    expect(t.story.number("falls")).toBe(1);
    t.story.vars.set("warmth", 5);
    t.step({}, 0.2);
    t.story.vars.set("warmth", 0);
    t.step({}, 0.2);
    expect(t.story.number("falls")).toBe(2);
  });

  it("saves a moving variable where it is going, and drifts on after loading", () => {
    const t = tell("== a\nwhen start\ntween sky 10 60\nset warm 50\nrate warm -10 0 100\nsave");
    t.step({}, 0.2);
    const save = t.saved()!;
    expect(save.vars.sky).toBe(10);
    const u = tell("== a\nwhen start\nset x 1");
    u.story.restore(save);
    u.step({}, 1);
    expect(u.story.number("warm")).toBeLessThan(45);
    expect(u.story.seen.has("a")).toBe(true);
  });

  it("does not hang on a script that jumps in circles", () => {
    const t = tell("== a\nwhen start\ngoto b\n\n== b\ngoto a");
    t.step({}, 0.5);
    expect(t.story.hud.screen).toBe("play");
  });

  it("reports what is wrong with a script, line by line", () => {
    const { errors } = parseStory("dance\n== a\nwhen coins >\nfly away\ngoto nowhere\nteleport @moon yaw 10");
    expect(errors).toHaveLength(5);
  });

  it("lets a slash alone break a line and two leave one empty", () => {
    const t = tell("== a\nwhen start\ncredits #One / / two and/or three");
    t.step();
    expect(t.story.hud.credits?.lines).toEqual(["#One", "", "two and/or three"]);
  });
});

describe("The Island's own story", () => {
  const project = readFileSync("public/demos/demo_game_island.tsuji", "utf8");
  const canvas = deserializeProject(project, DEFAULT_REGISTRY).canvases[0];
  const program = parseStory(String(canvas.nodes.find((n) => n.id === "story")!.params.script));

  it("has no mistake", () => expect(program.errors).toEqual([]));

  it("only turns settings that exist", () => {
    setLiveGraph(canvas, DEFAULT_REGISTRY);
    const known = new Set(knobs().map((k) => k.address));
    const turned = [...program.links.map((l) => l.target), ...program.initial.map((v) => v.name), ...program.order.flatMap((b) => b.commands.filter((c) => /^(set|add|tween|rate)$/.test(c.name)).map((c) => c.text.split(/\s+/)[0]))];
    expect([...new Set(turned.filter((t) => t.includes(".") && !known.has(t)))]).toEqual([]);
  });
});

describe("the rest", () => {
  it("brings the sun up by day and the moon at night, never a dark light below the ground", () => {
    const at = (hour: number) => updateAtmosphere(createAtmosphere(), { hour, noonElevation: 36, azimuth: 0, overcast: 0, mist: 0, clearDensity: 0.002, mistDensity: 0.05, tint: new THREE.Color(), tintAmount: 0 });
    expect(at(12).night).toBe(0);
    expect(at(24).night).toBe(1);
    for (let h = 0; h < 48; h += 0.5) expect(at(h).lightDir.y).toBeGreaterThan(0);
  });

  it("erupts on time", () => {
    expect(burstPower(0.5, 10, 2, 0)).toBe(1);
    expect(burstPower(5, 10, 2, 0)).toBe(0);
    expect(burstPower(123, 0, 2, 0)).toBe(1);
  });

  it("makes a tunnel you can walk under", () => {
    const g = buildTunnel([{ x: 0, y: 0, z: 0, r: 4 }, { x: 0, y: 0, z: -20, r: 4 }], 0.1, 1, Math.PI, 1);
    g.computeBoundingBox();
    expect(g.boundingBox!.max.y).toBeGreaterThan(3);
    expect(buildTunnel([], 0, 1, 1, 1).attributes.position).toBeUndefined();
  });
});
