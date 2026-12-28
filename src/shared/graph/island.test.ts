import { readFileSync } from "node:fs";
import * as THREE from "three";
import { afterEach, describe, expect, it } from "vitest";
import { evaluateGraph } from "./evaluate";
import { DEFAULT_REGISTRY } from "./nodes";
import { simulateKeyDown, simulateKeyUp } from "./nodes/keyboard";
import { deserializeProject } from "./storage";

type Outputs = ReturnType<typeof evaluateGraph>;

describe("The Island", { timeout: 60000 }, () => {
  const load = () => deserializeProject(readFileSync("public/demos/demo_game_island.tsuji", "utf8"), DEFAULT_REGISTRY).canvases[0];
  afterEach(() => ["arrowup", "e"].forEach(simulateKeyUp));

  let epoch = 0;

  /** Plays from a place, looking `yaw` (0 = north, a quarter turn = west). Keys: what is held from which second to which. */
  function play(session: string, at: [number, number] | null, yaw: number, seconds: number, keys: [string, number, number][] = [], each?: (out: Outputs) => void): Outputs {
    const graph = load();
    if (at) Object.assign(graph.nodes.find((n) => n.id === "start")!.params, { location: new THREE.Vector3(at[0], 0, at[1]), rotation: new THREE.Vector3(0, yaw, 0) });
    const { params } = graph.nodes.find((n) => n.id === "story")!;
    params.script = String(params.script).replace(/== arrival[^]*?(?=== whale)/, "");
    let out: Outputs = new Map();
    // The body belongs to the node: another play starts it over.
    epoch++;
    for (let i = 0; i < seconds * 60; i++) {
      for (const [key, from, to] of keys) {
        if (i === Math.round(from * 60)) simulateKeyDown(key);
        if (i === Math.round(to * 60)) simulateKeyUp(key);
      }
      out = evaluateGraph(graph, DEFAULT_REGISTRY, { time: i / 60, step: i, nodeId: "", fps: 60, currentFrame: -1, sessionId: session, isPlaying: true, simulationRun: true, simulationEpoch: epoch } as never);
      each?.(out);
    }
    return out;
  }
  const position = (out: Outputs, id = "player") => out.get(id)!.position as THREE.Vector3;

  it("lays the whale on the beach, with no stone in it, nor where one arrives", () => {
    const out = play("island_look", null, 0, 0.2);
    const whale = position(out, "whale_place");
    expect(whale.y).toBeGreaterThan(0.8);
    expect(whale.y).toBeLessThan(2);
    const sown = [...(out.get("sow_boulders")!.points as THREE.Vector3[]), ...(out.get("sow_stones")!.points as THREE.Vector3[])];
    expect(sown.length).toBeGreaterThan(150);
    const clear = (p: THREE.Vector3) => Math.min(...sown.map((q) => Math.hypot(p.x - q.x, p.z - q.z)));
    expect(clear(position(out))).toBeGreaterThan(3);
    // The bones are 11 m long, turned 70 degrees.
    const bones = out.get("whale")!.geometry as THREE.Object3D;
    bones.updateMatrixWorld(true);
    for (let z = -6; z <= 4; z++) expect(clear(new THREE.Vector3(0, 0, z).applyMatrix4(bones.matrixWorld))).toBeGreaterThan(1.6);
  });

  it("stands its three places clear of the track, with no stone in their walls", () => {
    const out = play("island_house", null, 0, 0.2);
    const at = position(out, "house_place");
    // Its half length is 4.8 m, and the track 2 m wide on each side.
    const [a, b] = [new THREE.Vector3(-32, 0, 46), new THREE.Vector3(-50, 0, 26)];
    expect(new THREE.Line3(a, b).closestPointToPoint(at.clone().setY(0), true, new THREE.Vector3()).distanceTo(at.clone().setY(0))).toBeGreaterThan(7);
    const sown = [...(out.get("sow_boulders")!.points as THREE.Vector3[]), ...(out.get("sow_stones")!.points as THREE.Vector3[])];
    const clear = (p: THREE.Vector3) => Math.min(...sown.map((q) => Math.hypot(p.x - q.x, p.z - q.z)));
    expect(clear(at)).toBeGreaterThan(8);
    // Nor in the wreck, 17 m from nose to tail with its torn wing beside it, nor in the lighthouse.
    expect(clear(position(out, "wreck_place"))).toBeGreaterThan(11.5);
    expect(clear(position(out, "lighthouse_place"))).toBeGreaterThan(7);
    expect(position(out, "wreck_place").y).toBeCloseTo(2.8, 0);
    expect(position(out, "lighthouse_place").y).toBeCloseTo(24.85, 0);
  });

  it("strews its beach with pebbles by the water and driftwood above them, in whole shapes", () => {
    const out = play("island_beach", null, 0, 0.2);
    for (const [sow, low, high, least] of [["sow_shingle", 0.12, 1.05, 250], ["sow_wrack", 0.9, 1.75, 25]] as const) {
      const points = out.get(sow)!.points as THREE.Vector3[];
      expect(points.length).toBeGreaterThan(least);
      expect(Math.min(...points.map((p) => p.y))).toBeGreaterThanOrEqual(low - 0.01);
      expect(Math.max(...points.map((p) => p.y))).toBeLessThanOrEqual(high + 0.01);
    }
    for (const id of ["heap", "block", "pebbles", "driftwood"]) {
      const { position, normal } = ((out.get(id)!.geometry as THREE.Mesh).geometry as THREE.BufferGeometry).attributes;
      const [a, b, c, n] = [0, 1, 2, 3].map(() => new THREE.Vector3());
      let inside = 0;
      for (let i = 0; i < position.count; i += 3) {
        [a, b, c].forEach((v, k) => v.fromBufferAttribute(position, i + k));
        n.fromBufferAttribute(normal, i);
        expect(n.length()).toBeCloseTo(1, 1);
        // A triangle that turns its back to its own normal would be a hole.
        if (b.sub(a).cross(c.sub(a)).dot(n) < -1e-6) inside++;
      }
      expect(inside).toBe(0);
    }
  });

  it("offers to touch the bones close by only, and once", () => {
    const shown: boolean[] = [];
    // Two metres north of the spine. The story says one thing at a time: without its arrival, there is nothing to wait for.
    const out = play("island_touch", [-24.6, 115.8], Math.PI, 3, [["e", 2, 2.2]], (o) => shown.push((o.get("prompt")!.geometry as THREE.Object3D).visible));
    expect(shown[90]).toBe(true);
    expect(shown[shown.length - 1]).toBe(false);
    expect(out.get("story")!["out:touched"]).toBe(1);
    const far = play("island_far", null, 0, 1, [["e", 0.5, 0.7]]);
    expect((far.get("prompt")!.geometry as THREE.Object3D).visible).toBe(false);
    expect(far.get("story")!["out:touched"]).toBe(0);
  });

  it("lights the lighthouse with the lens of the wreck, and not without it", () => {
    const graph = load();
    // Somebody who goes from place to place without walking there.
    graph.nodes.push({ id: "ghost", type: "object/empty", position: { x: 0, y: 0 }, params: { ...DEFAULT_REGISTRY.get("object/empty")!.defaultParams, location: new THREE.Vector3(0, 3, 90) } });
    graph.connections = graph.connections.map((c) => (/^(at_lens|at_light)$/.test(c.toNode) && c.toSocket === "target" ? { ...c, fromNode: "ghost", fromSocket: "matrix" } : c));
    const params = graph.nodes.find((n) => n.id === "story")!.params;
    params.script = String(params.script).replace(/== arrival[^]*?(?=== whale)/, "");
    epoch++;
    let out: Outputs = new Map();
    let step = 0;
    const wait = (seconds: number) => {
      for (let i = 0; i < seconds * 30; i++, step++) out = evaluateGraph(graph, DEFAULT_REGISTRY, { time: step / 30, step, nodeId: "", fps: 30, currentFrame: -1, sessionId: "island_quest", isPlaying: true, simulationRun: true, simulationEpoch: epoch } as never);
    };
    const go = (x: number, y: number, z: number) => {
      const ghost = graph.nodes.find((n) => n.id === "ghost")!;
      ghost.params = { ...ghost.params, location: new THREE.Vector3(x, y, z) };
      wait(0.2);
    };
    const press = () => {
      simulateKeyDown("e");
      wait(0.2);
      simulateKeyUp("e");
      wait(0.2);
    };
    const seen = (id: string) => (out.get(id)!.geometry as THREE.Object3D).visible;
    const story = () => out.get("story")!;

    // At the lighthouse with empty hands: nothing to fit, and the story says where to look.
    go(-89.6, 25.9, -57.5);
    press();
    expect(seen("fit_prompt")).toBe(false);
    wait(20);
    expect(story()["out:lit"]).toBe(0);
    expect(story().text).toMatch(/lens/);
    expect(seen("beams")).toBe(false);

    // In the wreck: the lens is offered, taken, gone from the sand.
    const lens = position(out, "lens_place");
    expect(seen("take_prompt")).toBe(false);
    go(lens.x + 1, lens.y + 0.6, lens.z);
    expect(seen("lens") && seen("take_prompt")).toBe(true);
    press();
    expect(out.get("pocket")!.value).toBe(1);
    expect(seen("lens") || seen("take_prompt")).toBe(false);
    wait(12);
    expect(story()["out:evening"] as number).toBeGreaterThan(0);
    expect(out.get("hour")!.value as number).toBeGreaterThan(17.2);

    // Back at the lighthouse: fitted, lit, and the player let go again.
    go(-89.6, 25.9, -57.5);
    expect(seen("fit_prompt")).toBe(true);
    press();
    wait(3);
    expect(story().locked).toBe(1);
    wait(20);
    expect(story()["out:lit"]).toBe(1);
    expect(seen("beams") && seen("lamp")).toBe(true);
    expect(seen("fit_prompt")).toBe(false);
    expect(story().locked).toBe(0);
    expect(story().text).toBe("");
  });

  it("answers a knock: somebody comes out, talks, and puts a lantern in Simon's hand", () => {
    const graph = load();
    const start = graph.nodes.find((n) => n.id === "start")!;
    Object.assign(start.params, { location: new THREE.Vector3(-36.4, 0, 36.2), rotation: new THREE.Vector3(0, -0.3, 0) });
    const params = graph.nodes.find((n) => n.id === "story")!.params;
    params.script = String(params.script).replace(/== arrival[^]*?(?=== whale)/, "");
    epoch++;
    let out: Outputs = new Map();
    let step = 0;
    const wait = (seconds: number) => {
      for (let i = 0; i < seconds * 30; i++, step++) out = evaluateGraph(graph, DEFAULT_REGISTRY, { time: step / 30, step, nodeId: "", fps: 30, currentFrame: -1, sessionId: "island_house_quest", isPlaying: true, simulationRun: true, simulationEpoch: epoch } as never);
    };
    const press = () => {
      simulateKeyDown("e");
      wait(0.15);
      simulateKeyUp("e");
      wait(0.15);
    };
    const seen = (id: string) => (out.get(id)!.geometry as THREE.Object3D).visible;
    const story = () => out.get("story")!;

    wait(1);
    expect(seen("knock_prompt")).toBe(true);
    expect(seen("lantern")).toBe(false);
    press();
    wait(8);
    expect(story()["out:sigrun"]).toBe(1);
    expect(story().locked).toBe(1);
    expect(seen("knock_prompt") || seen("talk_prompt")).toBe(false);
    // Through the talk, the first answer taken.
    for (let i = 0; i < 14 && story()["out:lantern"] !== 1; i++) {
      wait(3);
      press();
    }
    wait(5);
    expect(story()["out:lantern"]).toBe(1);
    expect(story().text).toMatch(/wreck/);
    expect(seen("lantern") && out.get("in_hand")!.held === 1).toBe(true);
    // In the hand, not at the feet nor where it was made.
    const away = position(out, "in_hand").clone().sub(position(out));
    expect(Math.hypot(away.x, away.z)).toBeLessThan(0.7);
    expect(Math.abs(away.y)).toBeLessThan(0.7);
    // Out by day, whoever holds it.
    expect(out.get("lantern_level")!.value).toBe(0);
  });

  it("lets nobody walk out into the sea", () => {
    let lowest = Infinity;
    const out = play("island_sea", [-4, 126], Math.PI, 25, [["arrowup", 0.2, 25]], (o) => (lowest = Math.min(lowest, position(o).y)));
    expect(position(out).z).toBeGreaterThan(126.5);
    expect(lowest).toBeGreaterThan(-1);
  });

  it("has a track that can be walked to each place", () => {
    const land = play("island_track", null, 0, 0.1).get("land")!.geometry as THREE.Mesh;
    land.updateMatrixWorld(true);
    const ray = new THREE.Raycaster();
    const ground = (x: number, z: number) => {
      ray.set(new THREE.Vector3(x, 100, z), new THREE.Vector3(0, -1, 0));
      return ray.intersectObject(land)[0].point.y;
    };
    for (const line of [[[6, 108], [0, 84], [-18, 62], [-32, 46], [-50, 26], [-66, 6], [-80, -16], [-90, -38], [-90, -62]], [[0, 84], [22, 84], [46, 78], [72, 74]]]) {
      for (let k = 0; k + 1 < line.length; k++) {
        const [[ax, az], [bx, bz]] = [line[k], line[k + 1]];
        const steps = Math.ceil(Math.hypot(bx - ax, bz - az));
        for (let s = 0; s < steps; s++) {
          const at = (t: number) => ground(ax + (bx - ax) * t, az + (bz - az) * t);
          // 1 in 2 at the most: 27 degrees, where a body slides at 49.
          expect(Math.abs(at((s + 1) / steps) - at(s / steps))).toBeLessThan(0.5);
        }
      }
    }
  });
});
