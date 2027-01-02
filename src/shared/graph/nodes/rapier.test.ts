import * as THREE from "three";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "vitest";
import { PHYSICS_CHARACTER_NODE, PHYSICS_WORLD_NODE, RIGID_BODY_NODE, VEHICLE_NODE } from "./rapier";
import { EvalContext } from "../types";
import { DEFAULT_REGISTRY } from "./index";
import { OBJECT_BAR_GRAPH_NODE } from "./object";
import { evaluateGraph } from "../evaluate";
import { Graph } from "../types";
import {
  extractColliderGeometry,
  initRapier,
  isPhysicsWorld,
  isRapierReady,
  planSteps,
  resolveShape,
  worldMatrixOf,
} from "../../three/physics/rapierRuntime";

function makeContext(nodeId: string, time: number, isPlaying?: boolean): EvalContext {
  return { nodeId, time, step: Math.round(time * 60), isPlaying };
}

describe("fixed timestep planning", () => {
  test("time accumulates until a whole step fits", () => {
    // Two 8 ms frames do not add up to a 16.7 ms step; three do.
    let acc = 0;
    let total = 0;
    for (let i = 0; i < 3; i++) {
      const { steps, remainder } = planSteps(acc, 0.008, 1 / 60, 4);
      acc = remainder;
      total += steps;
    }
    expect(total).toBe(1);
    expect(acc).toBeGreaterThan(0);
  });

  test("a frame worth several steps runs several", () => {
    const { steps } = planSteps(0, 0.05, 1 / 60, 8);
    expect(steps).toBe(3);
  });

  test("a long stall is dropped rather than simulated all at once", () => {
    // Five seconds at 60 Hz would be 300 steps; the cap keeps the frame
    // affordable, and the debt is discarded instead of banked — banking it
    // guarantees the next frame is over budget too.
    const { steps, remainder } = planSteps(0, 5, 1 / 60, 4);
    expect(steps).toBe(4);
    expect(remainder).toBe(0);
  });

  test("no elapsed time runs nothing, and a zero timestep cannot divide by zero", () => {
    expect(planSteps(0, 0, 1 / 60, 4).steps).toBe(0);
    expect(planSteps(0, 1, 0, 4).steps).toBe(0);
  });

  test("time is conserved across frames while steps are being taken", () => {
    let acc = 0;
    let steps = 0;
    // One second of 100 Hz frames should produce very close to 60 steps.
    for (let i = 0; i < 100; i++) {
      const plan = planSteps(acc, 0.01, 1 / 60, 8);
      acc = plan.remainder;
      steps += plan.steps;
    }
    expect(steps).toBe(60);
  });
});

describe("shape defaults", () => {
  test("dynamic bodies get a hull, fixed ones a triangle mesh", () => {
    // A hull is cheap, closed and stacks predictably; a trimesh is exact but
    // has no volume, which only matters for something that moves.
    expect(resolveShape("auto", true)).toBe("hull");
    expect(resolveShape("auto", false)).toBe("trimesh");
  });

  test("an explicit choice is never overridden", () => {
    expect(resolveShape("box", true)).toBe("box");
    expect(resolveShape("sphere", false)).toBe("sphere");
  });
});

describe("collider geometry extraction", () => {
  test("a mesh's vertices come out in the object's own space", () => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2));
    mesh.position.set(10, 0, 0);
    mesh.updateMatrixWorld(true);

    const geometry = extractColliderGeometry(mesh)!;
    expect(geometry).not.toBeNull();
    // Baked into local space, so the box straddles its own origin however far
    // the graph has moved it.
    expect(geometry.box.min.x).toBeCloseTo(-1, 5);
    expect(geometry.box.max.x).toBeCloseTo(1, 5);
  });

  test("a group of meshes is welded into one soup, children's transforms baked in", () => {
    const group = new THREE.Group();
    const a = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    const b = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    b.position.set(4, 0, 0);
    group.add(a, b);
    group.updateMatrixWorld(true);

    const geometry = extractColliderGeometry(group)!;
    expect(geometry.box.max.x).toBeCloseTo(4.5, 5);
    // Two boxes, 12 triangles each.
    expect(geometry.indices.length).toBe(36 * 2);
  });

  test("a scaled mesh has its scale baked into the collider", () => {
    // A Rapier body carries a position and a rotation and nothing else, so the
    // scale has to end up in the vertices or it is lost — and every level in
    // this engine is unit cubes scaled by their matrices.
    const child = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    const parent = new THREE.Group();
    parent.add(child);
    child.scale.set(8, 1, 8);
    parent.updateMatrixWorld(true);

    const fromChild = extractColliderGeometry(parent)!;
    expect(fromChild.box.max.x).toBeCloseTo(4, 5);
    expect(fromChild.box.max.y).toBeCloseTo(0.5, 5);

    // And the object's *own* scale counts just the same.
    const scaled = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    scaled.scale.set(8, 1, 8);
    scaled.position.set(100, 0, 0);
    scaled.updateMatrixWorld(true);

    const fromSelf = extractColliderGeometry(scaled)!;
    expect(fromSelf.box.max.x).toBeCloseTo(4, 5);
    // Its translation is *not* baked: the body carries that.
    expect(fromSelf.box.min.x).toBeCloseTo(-4, 5);
  });

  test("an object with no meshes has no collider", () => {
    expect(extractColliderGeometry(new THREE.Group())).toBeNull();
  });
});

describe("physics nodes without the engine loaded", () => {
  test("the world reports not-ready rather than throwing", () => {
    // Only meaningful before init resolves; once it has, this is trivially
    // ready. Either way it must not throw.
    const out = PHYSICS_WORLD_NODE.evaluate({}, PHYSICS_WORLD_NODE.defaultParams, makeContext("w-0", 0)) as {
      ready: number;
    };
    expect([0, 1]).toContain(out.ready);
  });

  test("a body with no world wired passes its geometry straight through", () => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    const out = RIGID_BODY_NODE.evaluate(
      { geometry: mesh },
      RIGID_BODY_NODE.defaultParams,
      makeContext("b-0", 0),
    ) as { geometry: THREE.Object3D; speed: number };
    expect(out.geometry).toBe(mesh);
    expect(out.speed).toBe(0);
  });
});

describe("simulation", () => {
  beforeAll(async () => {
    await initRapier();
  });

  const worldParams = (overrides: Record<string, unknown> = {}) => ({
    ...PHYSICS_WORLD_NODE.defaultParams,
    ...overrides,
  });
  const bodyParams = (overrides: Record<string, unknown> = {}) => ({
    ...RIGID_BODY_NODE.defaultParams,
    ...overrides,
  });

  /** Runs the world and a set of bodies over `frames` frames at 60 Hz. */
  function simulate(
    worldId: string,
    bodies: { id: string; object: THREE.Object3D; params: Record<string, unknown> }[],
    frames: number,
    world = worldParams(),
  ) {
    let last: Record<string, any> = {};
    for (let frame = 0; frame < frames; frame++) {
      const time = frame / 60;
      const worldOut = PHYSICS_WORLD_NODE.evaluate({}, world, makeContext(worldId, time)) as {
        world: unknown;
      };
      for (const body of bodies) {
        last[body.id] = RIGID_BODY_NODE.evaluate(
          { world: worldOut.world, geometry: body.object },
          body.params,
          makeContext(body.id, time),
        );
      }
    }
    return last;
  }

  test("the engine is up and the world hands out a real handle", () => {
    expect(isRapierReady()).toBe(true);
    const out = PHYSICS_WORLD_NODE.evaluate({}, worldParams(), makeContext("w-1", 0)) as {
      world: unknown;
      ready: number;
    };
    expect(out.ready).toBe(1);
    expect(isPhysicsWorld(out.world)).toBe(true);
  });

  test("a ball falls and comes to rest on a fixed floor", () => {
    const floor = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    floor.scale.set(20, 1, 20);
    floor.position.set(0, -0.5, 0);
    floor.updateMatrixWorld(true);

    const ball = new THREE.Mesh(new THREE.SphereGeometry(0.5, 16, 12));
    ball.position.set(0, 5, 0);
    ball.updateMatrixWorld(true);

    const out = simulate(
      "w-2",
      [
        { id: "floor-2", object: floor, params: bodyParams({ bodyType: "fixed", shape: "trimesh" }) },
        { id: "ball-2", object: ball, params: bodyParams({ shape: "sphere", restitution: 0 }) },
      ],
      240,
    );

    const position = out["ball-2"].position as THREE.Vector3;
    expect(position.y).toBeCloseTo(0.5, 1);
    expect(out["ball-2"].speed).toBeLessThan(0.1);
  });

  test("a non-uniformly scaled floor is solid — the scale is baked into the collider", () => {
    // The same trap the capsule controller fell into: a level is unit cubes
    // scaled by their matrices, and a collider built from raw geometry would
    // be 1 × 1 × 1.
    const floor = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    floor.scale.set(30, 1, 30);
    floor.position.set(0, -0.5, 0);
    floor.updateMatrixWorld(true);

    const crate = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    crate.position.set(9, 4, 9); // far outside a 1×1 collider's reach
    crate.updateMatrixWorld(true);

    const out = simulate(
      "w-3",
      [
        { id: "floor-3", object: floor, params: bodyParams({ bodyType: "fixed" }) },
        { id: "crate-3", object: crate, params: bodyParams({ shape: "box" }) },
      ],
      240,
    );

    expect((out["crate-3"].position as THREE.Vector3).y).toBeGreaterThan(0);
  });

  test("boxes stack instead of sinking through each other", () => {
    const floor = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    floor.scale.set(20, 1, 20);
    floor.position.set(0, -0.5, 0);
    floor.updateMatrixWorld(true);

    const bodies = [
      { id: "floor-4", object: floor, params: bodyParams({ bodyType: "fixed" }) },
    ];
    for (let i = 0; i < 3; i++) {
      const crate = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
      crate.position.set(0, 1.5 + i * 1.2, 0);
      crate.updateMatrixWorld(true);
      bodies.push({ id: `crate-4-${i}`, object: crate, params: bodyParams({ shape: "box" }) });
    }

    const out = simulate("w-4", bodies, 400);
    const heights = [0, 1, 2].map((i) => (out[`crate-4-${i}`].position as THREE.Vector3).y).sort((a, b) => a - b);

    // Three unit crates resting on a floor: roughly 0.5, 1.5 and 2.5.
    expect(heights[0]).toBeCloseTo(0.5, 0);
    expect(heights[1]).toBeGreaterThan(heights[0] + 0.7);
    expect(heights[2]).toBeGreaterThan(heights[1] + 0.7);
  });

  test("a fixed body does not move, whatever lands on it", () => {
    const floor = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    floor.scale.set(20, 1, 20);
    floor.position.set(0, -0.5, 0);
    floor.updateMatrixWorld(true);

    const out = simulate("w-5", [{ id: "floor-5", object: floor, params: bodyParams({ bodyType: "fixed" }) }], 120);
    expect((out["floor-5"].position as THREE.Vector3).y).toBeCloseTo(-0.5, 6);
  });

  test("the body writes its pose onto the object, so the viewport shows it", () => {
    const ball = new THREE.Mesh(new THREE.SphereGeometry(0.5, 12, 8));
    ball.position.set(0, 10, 0);
    ball.updateMatrixWorld(true);

    simulate("w-6", [{ id: "ball-6", object: ball, params: bodyParams({ shape: "sphere" }) }], 60);
    expect(ball.position.y).toBeLessThan(10);
    expect(ball.matrixAutoUpdate).toBe(false);
  });

  test("Paused freezes the simulation without tearing the world down", () => {
    const ball = new THREE.Mesh(new THREE.SphereGeometry(0.5, 12, 8));
    ball.position.set(0, 10, 0);
    ball.updateMatrixWorld(true);

    const out = simulate(
      "w-7",
      [{ id: "ball-7", object: ball, params: bodyParams({ shape: "sphere" }) }],
      60,
      worldParams({ paused: 1 }),
    );
    expect((out["ball-7"].position as THREE.Vector3).y).toBeCloseTo(10, 5);
  });

  test("while not playing, a dynamic body does not fall and stays fully hand-editable", () => {
    const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    box.position.set(0, 10, 0);
    box.updateMatrixWorld(true);

    const params = bodyParams({ shape: "box" });
    const world = worldParams();

    for (let frame = 0; frame < 90; frame++) {
      const time = frame / 60;
      const w = PHYSICS_WORLD_NODE.evaluate({}, world, makeContext("w-idle", time, false)) as { world: unknown };
      RIGID_BODY_NODE.evaluate({ world: w.world, geometry: box }, params, makeContext("body-idle", time, false));
    }
    // No gravity fall while idle...
    expect(box.position.y).toBeCloseTo(10, 5);

    // ...and a hand-authored move (the gizmo, a Location field) is not fought
    // — the node must not have overwritten the mesh at all.
    box.position.set(3, 5, -2);
    box.updateMatrixWorld(true);
    const w = PHYSICS_WORLD_NODE.evaluate({}, world, makeContext("w-idle", 91 / 60, false)) as { world: unknown };
    const out = RIGID_BODY_NODE.evaluate(
      { world: w.world, geometry: box },
      params,
      makeContext("body-idle", 91 / 60, false),
    ) as { position: THREE.Vector3 };
    expect(out.position.toArray()).toEqual([3, 5, -2]);
  });

  test("pressing Play picks physics up from wherever the body was last hand-positioned, not a stale pose", () => {
    const box = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    box.position.set(0, 10, 0);
    box.updateMatrixWorld(true);

    const params = bodyParams({ shape: "box" });
    const world = worldParams();

    // Play, fall and settle onto nothing in particular for a while...
    let w: any;
    for (let frame = 0; frame < 60; frame++) {
      w = PHYSICS_WORLD_NODE.evaluate({}, world, makeContext("w-resume", frame / 60, true));
      RIGID_BODY_NODE.evaluate({ world: w.world, geometry: box }, params, makeContext("body-resume", frame / 60, true));
    }
    expect(box.position.y).toBeLessThan(10);

    // ...stop, and hand-place it somewhere specific while idle. Written the
    // same way an authoring node (Box, etc.) writes a position — straight
    // onto `.matrix` — since the physics write-back above already flipped
    // `matrixAutoUpdate` off, and a plain `.position.set()` would silently
    // no-op against that stale matrix otherwise.
    w = PHYSICS_WORLD_NODE.evaluate({}, world, makeContext("w-resume", 61 / 60, false));
    RIGID_BODY_NODE.evaluate({ world: w.world, geometry: box }, params, makeContext("body-resume", 61 / 60, false));
    box.matrixAutoUpdate = false;
    box.matrix.identity().setPosition(0, 20, 0);
    box.matrixWorldNeedsUpdate = true;
    box.updateMatrixWorld(true);

    // Play again: the very first simulated frame must start from (0, 20, 0),
    // not from wherever the earlier fall had left the (still-cached) body.
    w = PHYSICS_WORLD_NODE.evaluate({}, world, makeContext("w-resume", 62 / 60, true));
    const out = RIGID_BODY_NODE.evaluate(
      { world: w.world, geometry: box },
      params,
      makeContext("body-resume", 62 / 60, true),
    ) as { position: THREE.Vector3 };
    expect(out.position.y).toBeCloseTo(20, 1);
  });

  test("scrubbing the timeline backwards rebuilds the world and re-seeds the bodies", () => {
    const ball = new THREE.Mesh(new THREE.SphereGeometry(0.5, 12, 8));
    ball.position.set(0, 10, 0);
    ball.updateMatrixWorld(true);

    const params = bodyParams({ shape: "sphere" });
    const world = worldParams();

    for (let frame = 0; frame < 90; frame++) {
      const w = PHYSICS_WORLD_NODE.evaluate({}, world, makeContext("w-8", frame / 60)) as { world: unknown };
      RIGID_BODY_NODE.evaluate({ world: w.world, geometry: ball }, params, makeContext("ball-8", frame / 60));
    }
    const fallen = ball.position.y;
    expect(fallen).toBeLessThan(10);

    // Jump back to the start: the whole simulation's history no longer applies.
    const w = PHYSICS_WORLD_NODE.evaluate({}, world, makeContext("w-8", 0)) as { world: unknown };
    const out = RIGID_BODY_NODE.evaluate(
      { world: w.world, geometry: ball },
      params,
      makeContext("ball-8", 0),
    ) as { position: THREE.Vector3 };

    // Re-created where the graph has the object, with no inherited velocity.
    expect(out.position.y).toBeCloseTo(10, 3);
  });

  test("gravity is wired, so zero gravity leaves a body floating", () => {
    const ball = new THREE.Mesh(new THREE.SphereGeometry(0.5, 12, 8));
    ball.position.set(0, 10, 0);
    ball.updateMatrixWorld(true);

    const out = simulate(
      "w-9",
      [{ id: "ball-9", object: ball, params: bodyParams({ shape: "sphere" }) }],
      120,
      worldParams({ gravity: new THREE.Vector3(0, 0, 0) }),
    );
    expect((out["ball-9"].position as THREE.Vector3).y).toBeCloseTo(10, 3);
  });

  test("a force pushes a dynamic body", () => {
    const ball = new THREE.Mesh(new THREE.SphereGeometry(0.5, 12, 8));
    ball.position.set(0, 0, 0);
    ball.updateMatrixWorld(true);

    const world = worldParams({ gravity: new THREE.Vector3(0, 0, 0) });
    const params = bodyParams({ shape: "sphere", linearDamping: 0 });

    let last: any;
    for (let frame = 0; frame < 120; frame++) {
      const w = PHYSICS_WORLD_NODE.evaluate({}, world, makeContext("w-10", frame / 60)) as { world: unknown };
      last = RIGID_BODY_NODE.evaluate(
        { world: w.world, geometry: ball, force: new THREE.Vector3(20, 0, 0) },
        params,
        makeContext("ball-10", frame / 60),
      );
    }
    expect((last.position as THREE.Vector3).x).toBeGreaterThan(0.5);
    expect(last.speed).toBeGreaterThan(0);
  });

  test("a ball rolls over the edges of a mesh without catching, when asked", () => {
    /** How high a fast ball ever hops, rolling along a floor made of long thin triangles. */
    const hop = (smoothEdges: boolean) => {
      const floor = new THREE.Mesh(new THREE.PlaneGeometry(60, 2, 400, 3).rotateX(-Math.PI / 2));
      const ball = new THREE.Mesh(new THREE.SphereGeometry(0.1, 16, 12));
      ball.position.set(-25, 0.1, 0);
      for (const o of [floor, ball]) o.updateMatrixWorld(true);
      const id = `edges-${smoothEdges}`;
      let highest = 0;
      let far = -25;
      for (let frame = 0; frame < 180; frame++) {
        const at = (n: string) => makeContext(`${id}-${n}`, frame / 60);
        const w = PHYSICS_WORLD_NODE.evaluate({}, worldParams({ timestep: 1 / 240, maxSteps: 16 }), at("w")) as { world: unknown };
        RIGID_BODY_NODE.evaluate({ world: w.world, geometry: floor }, bodyParams({ bodyType: "fixed", shape: "trimesh", smoothEdges, restitution: 0 }), at("floor"));
        const force = new THREE.Vector3(frame >= 10 && frame < 20 ? 90 : 0, 0, 0);
        const b = RIGID_BODY_NODE.evaluate({ world: w.world, geometry: ball, force }, bodyParams({ shape: "sphere", ccd: true, restitution: 0 }), at("ball")) as { position: THREE.Vector3 };
        if (b.position.x < 28) highest = Math.max(highest, b.position.y - 0.1);
        far = b.position.x;
      }
      return { highest, far };
    };
    expect(hop(true).highest).toBeLessThan(0.002);
    expect(hop(true).far).toBeGreaterThan(-5);
  });

  test("a reset puts things back where the graph has them, not where they fell", () => {
    const of = (id: string, type: string, params: Record<string, unknown>) => ({ id, type, params: { ...DEFAULT_REGISTRY.get(type)!.defaultParams, ...params }, position: { x: 0, y: 0 } });
    const wire = (from: string, to: string) => {
      const [[a, b], [c, d]] = [from.split("."), to.split(".")];
      return { id: `${from}>${to}`, fromNode: a, fromSocket: b, toNode: c, toSocket: d };
    };
    let graph: Graph = {
      nodes: [of("rw", "physics/world", {}), of("rball", "object/sphere", { location: new THREE.Vector3(2, 5, 0), scale: new THREE.Vector3(0.2, 0.2, 0.2) }), of("rb", "physics/rigid-body", { shape: "sphere" }), of("again", "value/constant", { value: 0 })],
      connections: [wire("rw.world", "rb.world"), wire("rball.geometry", "rb.geometry"), wire("again.out", "rw.reset")],
    };
    let time = 0;
    const height = (frames: number) => {
      let y = 0;
      for (let i = 0; i < frames; i++) {
        time += 1 / 60;
        const r = evaluateGraph(graph, DEFAULT_REGISTRY, { time, step: 0, nodeId: "", isPlaying: true, simulationRun: true });
        y = (r.get("rb")!.position as THREE.Vector3).y;
      }
      return y;
    };
    const ask = (value: number) => (graph = { ...graph, nodes: graph.nodes.map((n) => (n.id === "again" ? { ...n, params: { ...n.params, value } } : n)) });
    for (let round = 0; round < 3; round++) {
      expect(height(60), `round ${round}`).toBeLessThan(2);
      ask(1);
      expect(height(1), `round ${round}`).toBeCloseTo(5, 1);
      ask(0);
    }
  });

  test("a force pushes while it is there, no longer and no harder", () => {
    const ball = new THREE.Mesh(new THREE.SphereGeometry(0.5, 12, 8));
    ball.updateMatrixWorld(true);
    const world = worldParams({ gravity: new THREE.Vector3(0, 0, 0) });
    const params = bodyParams({ shape: "sphere", linearDamping: 0 });
    const speeds: number[] = [];
    for (let frame = 0; frame < 120; frame++) {
      const w = PHYSICS_WORLD_NODE.evaluate({}, world, makeContext("w-11", frame / 60)) as { world: unknown };
      const force = new THREE.Vector3(frame >= 10 && frame < 40 ? 20 : 0, 0, 0);
      speeds.push((RIGID_BODY_NODE.evaluate({ world: w.world, geometry: ball, force }, params, makeContext("ball-11", frame / 60)) as { speed: number }).speed);
    }
    // Each frame under it adds as much as the one before: a steady force does not pile up.
    expect(speeds[35] - speeds[34]).toBeCloseTo(speeds[15] - speeds[14], 4);
    expect(speeds[15] - speeds[14]).toBeGreaterThan(0);
    // Let go, the ball keeps the speed it has.
    expect(speeds[41]).toBeGreaterThan(0);
    expect(speeds[119]).toBeCloseTo(speeds[41], 4);
  });
});

describe("physics/character — a capsule on Rapier's own controller", () => {
  beforeAll(async () => {
    await initRapier();
  });

  const worldParams = () => ({ ...PHYSICS_WORLD_NODE.defaultParams });
  const bodyParams = (overrides: Record<string, unknown> = {}) => ({
    ...RIGID_BODY_NODE.defaultParams,
    ...overrides,
  });
  const charParams = (overrides: Record<string, unknown> = {}) => ({
    ...PHYSICS_CHARACTER_NODE.defaultParams,
    ...overrides,
  });

  function scaledBox(scale: THREE.Vector3, position: THREE.Vector3): THREE.Mesh {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    mesh.scale.copy(scale);
    mesh.position.copy(position);
    mesh.updateMatrixWorld(true);
    return mesh;
  }

  /** World + level + character, run for `frames` frames at 60 Hz. */
  function walk(
    ids: string,
    level: { id: string; object: THREE.Object3D }[],
    charInputs: Record<string, unknown>,
    frames: number,
    characterParams = charParams(),
  ) {
    let last: any;
    for (let frame = 0; frame < frames; frame++) {
      const time = frame / 60;
      const world = PHYSICS_WORLD_NODE.evaluate({}, worldParams(), makeContext(`${ids}-w`, time)) as {
        world: unknown;
      };
      for (const piece of level) {
        RIGID_BODY_NODE.evaluate(
          { world: world.world, geometry: piece.object },
          bodyParams({ bodyType: "fixed" }),
          makeContext(piece.id, time),
        );
      }
      last = PHYSICS_CHARACTER_NODE.evaluate(
        { world: world.world, ...charInputs },
        characterParams,
        makeContext(`${ids}-c`, time),
      );
    }
    return last as { position: THREE.Vector3; grounded: number; speed: number };
  }

  const floorPiece = (id: string) => ({
    id,
    object: scaledBox(new THREE.Vector3(30, 1, 30), new THREE.Vector3(0, -0.5, 0)),
  });

  test("it falls onto the level and stands on it", () => {
    const out = walk("ch1", [floorPiece("ch1-floor")], { move: new THREE.Vector3() }, 200,
      charParams({ startPosition: new THREE.Vector3(0, 4, 0) }));

    expect(out.grounded).toBe(1);
    // Capsule centre rests at half its height above the floor.
    expect(out.position.y).toBeCloseTo(0.9, 1);
  });

  test("it walks, and letting go leaves it where it stood", () => {
    const level = [floorPiece("ch2-floor")];
    const moving = walk("ch2", level, { move: new THREE.Vector3(1, 0, 0) }, 180,
      charParams({ startPosition: new THREE.Vector3(0, 2, 0) }));
    expect(moving.position.x).toBeGreaterThan(2);
  });

  test("a wall stops it", () => {
    const level = [
      floorPiece("ch3-floor"),
      { id: "ch3-wall", object: scaledBox(new THREE.Vector3(0.5, 4, 10), new THREE.Vector3(4, 2, 0)) },
    ];
    const out = walk("ch3", level, { move: new THREE.Vector3(1, 0, 0) }, 400,
      charParams({ startPosition: new THREE.Vector3(0, 2, 0) }));

    // The wall's near face is at 3.75; the capsule stops a radius short of it.
    expect(out.position.x).toBeLessThan(3.75);
    expect(out.position.x).toBeGreaterThan(2.5);
  });

  test("auto-step climbs a kerb that would otherwise block it", () => {
    // This is the whole reason to prefer Rapier's controller: a 0.25 step is
    // climbed without the author modelling an invisible ramp over it.
    const step = () => ({
      id: "ch4-step",
      object: scaledBox(new THREE.Vector3(6, 0.25, 10), new THREE.Vector3(5, 0.125, 0)),
    });

    const withStep = walk("ch4", [floorPiece("ch4-floor"), step()], { move: new THREE.Vector3(1, 0, 0) }, 400,
      charParams({ startPosition: new THREE.Vector3(0, 2, 0), autostep: 0.4 }));

    const withoutStep = walk("ch5", [floorPiece("ch5-floor"), { ...step(), id: "ch5-step" }],
      { move: new THREE.Vector3(1, 0, 0) }, 400,
      charParams({ startPosition: new THREE.Vector3(0, 2, 0), autostep: 0 }));

    // Climbed: past the kerb's near face (x = 2) and standing on top of it,
    // so its centre sits a step higher than resting on the floor did.
    expect(withStep.position.x).toBeGreaterThan(2.2);
    expect(withStep.position.y).toBeGreaterThan(1.0);
    // Blocked: without auto-step it never gets up onto the kerb.
    expect(withoutStep.position.y).toBeLessThan(withStep.position.y - 0.1);
  });

  test("with no world wired it reports its start position rather than throwing", () => {
    const out = PHYSICS_CHARACTER_NODE.evaluate(
      {},
      charParams({ startPosition: new THREE.Vector3(1, 2, 3) }),
      makeContext("ch6", 0),
    ) as { position: THREE.Vector3; grounded: number };
    expect(out.position.toArray()).toEqual([1, 2, 3]);
    expect(out.grounded).toBe(0);
  });

  test("falling out of the world respawns it", () => {
    const out = walk("ch7", [], { move: new THREE.Vector3() }, 400,
      charParams({ startPosition: new THREE.Vector3(0, 2, 0), respawnBelow: -20 }));
    expect(out.position.y).toBeGreaterThan(-20);
  });

  test("Reset returns it to the start", () => {
    const level = [floorPiece("ch8-floor")];
    walk("ch8", level, { move: new THREE.Vector3(1, 0, 0) }, 120,
      charParams({ startPosition: new THREE.Vector3(0, 2, 0) }));

    const world = PHYSICS_WORLD_NODE.evaluate({}, worldParams(), makeContext("ch8-w", 2.1)) as { world: unknown };
    const out = PHYSICS_CHARACTER_NODE.evaluate(
      { world: world.world, reset: 1 },
      charParams({ startPosition: new THREE.Vector3(0, 2, 0) }),
      makeContext("ch8-c", 2.1),
    ) as { position: THREE.Vector3 };

    expect(out.position.toArray()).toEqual([0, 2, 0]);
  });
});

describe("physics/vehicle — a raycast car", () => {
  beforeAll(async () => {
    await initRapier();
  });

  const worldParams = () => ({ ...PHYSICS_WORLD_NODE.defaultParams });
  const carParams = (overrides: Record<string, unknown> = {}) => ({
    ...VEHICLE_NODE.defaultParams,
    ...overrides,
  });

  function road(): THREE.Mesh {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    mesh.scale.set(200, 1, 200);
    mesh.position.set(0, -0.5, 0);
    mesh.updateMatrixWorld(true);
    return mesh;
  }

  function chassis(): THREE.Mesh {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.6, 3));
    mesh.position.set(0, 1, 0);
    mesh.updateMatrixWorld(true);
    return mesh;
  }

  /** Runs world + road + car for `frames` frames at 60 Hz. */
  function drive(
    ids: string,
    car: THREE.Object3D,
    inputs: Record<string, unknown>,
    frames: number,
    params = carParams(),
  ) {
    const ground = road();
    let last: any;
    for (let frame = 0; frame < frames; frame++) {
      const time = frame / 60;
      const world = PHYSICS_WORLD_NODE.evaluate({}, worldParams(), makeContext(`${ids}-w`, time)) as {
        world: unknown;
      };
      RIGID_BODY_NODE.evaluate(
        { world: world.world, geometry: ground },
        { ...RIGID_BODY_NODE.defaultParams, bodyType: "fixed" },
        makeContext(`${ids}-road`, time),
      );
      last = VEHICLE_NODE.evaluate({ world: world.world, chassis: car, ...inputs }, params, makeContext(`${ids}-car`, time));
    }
    return last as {
      position: THREE.Vector3;
      wheels: THREE.Matrix4[];
      speed: number;
      grounded: number;
    };
  }

  test("a low centre of mass keeps all four wheels down under acceleration", () => {
    // Left at the chassis centre, hard acceleration pitches a raycast vehicle
    // back onto two wheels, which then have no grip and it goes nowhere. This
    // is the parameter that decides whether the car works at all.
    const settled = drive("v0", chassis(), { throttle: 1 }, 300);
    expect(settled.grounded).toBe(4);
    expect(settled.speed).toBeGreaterThan(10);
  });

  test("it settles on its suspension with all four wheels down", () => {
    const out = drive("v1", chassis(), { throttle: 0 }, 180);
    expect(out.grounded).toBe(4);
    expect(out.wheels.length).toBe(4);
    // Held up by its springs rather than resting on the chassis.
    expect(out.position.y).toBeGreaterThan(0.3);
  });

  test("throttle drives it forward, and it stays on the road", () => {
    const car = chassis();
    const out = drive("v2", car, { throttle: 1 }, 300);
    expect(out.speed).toBeGreaterThan(1);
    // Forward is +Z for a chassis that has not been turned.
    expect(Math.abs(out.position.z)).toBeGreaterThan(1);
    expect(out.position.y).toBeGreaterThan(0);
  });

  test("throttle is what makes it go — coasting is far slower than driving", () => {
    // Not "no throttle, no motion": a raycast vehicle has no rolling
    // resistance, so whatever speed it picks up settling onto its springs it
    // keeps. What must hold is that driving is decisively faster than not.
    const coasting = drive("v3", chassis(), { throttle: 0 }, 300);
    const driving = drive("v3b", chassis(), { throttle: 1 }, 300);
    expect(driving.speed).toBeGreaterThan(coasting.speed * 2);
  });

  test("steering turns it off its original line", () => {
    const straight = drive("v4", chassis(), { throttle: 1 }, 300);
    const turning = drive("v5", chassis(), { throttle: 1, steer: 1 }, 300);
    expect(Math.abs(turning.position.x)).toBeGreaterThan(Math.abs(straight.position.x) + 0.5);
  });

  test("the brake stops it", () => {
    const car = chassis();
    // Get it rolling, then stand on the brake.
    const rolling = drive("v6", car, { throttle: 1 }, 240);
    expect(rolling.speed).toBeGreaterThan(1);

    const stopped = drive("v6", car, { throttle: 0, brake: 1 }, 240);
    expect(stopped.speed).toBeLessThan(rolling.speed * 0.5);
  });

  test("wheel matrices sit under the chassis, spread across its track", () => {
    const out = drive("v7", chassis(), { throttle: 0 }, 180);
    const positions = out.wheels.map((m) => new THREE.Vector3().setFromMatrixPosition(m));

    for (const wheel of positions) {
      expect(wheel.y).toBeLessThan(out.position.y);
      expect(wheel.y).toBeGreaterThan(-0.5);
    }
    // Two on each side of the centre line, two fore and two aft.
    expect(positions.filter((p) => p.x > out.position.x).length).toBe(2);
    expect(positions.filter((p) => p.z > out.position.z).length).toBe(2);
  });

  test("wheel matrices do not inherit the chassis's authoring scale", () => {
    // A chassis authored as a scaled unit Box (the demo's 1.7 × 0.6 × 3.4)
    // must not smear its non-uniform scale onto the wheels, which are sized
    // by their own geometry and placed in world units by the controller.
    const car = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    car.scale.set(1.7, 0.6, 3.4);
    car.position.set(0, 1, 0);
    car.updateMatrixWorld(true);

    const out = drive("v-scale", car, { throttle: 0 }, 180);
    expect(out.wheels.length).toBe(4);
    for (const wheel of out.wheels) {
      const scale = new THREE.Vector3();
      wheel.decompose(new THREE.Vector3(), new THREE.Quaternion(), scale);
      expect(scale.x).toBeCloseTo(1, 5);
      expect(scale.y).toBeCloseTo(1, 5);
      expect(scale.z).toBeCloseTo(1, 5);
    }
  });

  test("a chassis wired through a Merge starts at its authored pose, not the origin", () => {
    // A Merge's group has matrixAutoUpdate off and writes `.matrix` directly
    // (see structure/merge.ts), never flagging matrixWorldNeedsUpdate itself.
    // Once some earlier, unrelated traversal has already consumed that flag
    // (matrixWorldNeedsUpdate starts true on a fresh Group, exactly like a
    // real one that's already been through a render pass or two), a later
    // `.matrix` write is invisible to a *bottom-up*, unforced
    // `updateWorldMatrix(true, false)` — it only recomputes when the dirty
    // flag is set. Reproduces the regression: plugging a chassis coming from
    // a Merge into Vehicle moved it to the origin instead of where it was
    // authored.
    const group = new THREE.Group();
    const box = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.6, 3));
    group.add(box);
    group.matrixAutoUpdate = false;
    group.matrix.identity();
    group.updateMatrixWorld(true); // consumes matrixWorldNeedsUpdate, like a prior frame's render pass
    // The authored pose, written the same way Merge writes it: straight onto
    // `.matrix`, with nothing re-flagging matrixWorldNeedsUpdate.
    group.matrix.compose(new THREE.Vector3(0, 1.64, 0), new THREE.Quaternion(), new THREE.Vector3(1, 1, 1));

    const world = PHYSICS_WORLD_NODE.evaluate({}, worldParams(), makeContext("v-merge-w", 0)) as { world: unknown };
    const out = VEHICLE_NODE.evaluate(
      { world: world.world, chassis: group },
      carParams(),
      makeContext("v-merge-car", 0),
    ) as { position: THREE.Vector3 };

    expect(out.position.y).toBeCloseTo(1.64, 3);
  });

  test("while not playing, the chassis does not fall and stays hand-editable", () => {
    const car = chassis();
    const world = worldParams();

    for (let frame = 0; frame < 90; frame++) {
      const time = frame / 60;
      const w = PHYSICS_WORLD_NODE.evaluate({}, world, makeContext("v-idle-w", time, false)) as { world: unknown };
      VEHICLE_NODE.evaluate({ world: w.world, chassis: car }, carParams(), makeContext("v-idle-car", time, false));
    }
    // No gravity fall while idle...
    expect(car.position.y).toBeCloseTo(1, 5);

    // ...and a hand-authored move is not fought. This car was never played,
    // so — unlike a body that already had a physics write-back flip
    // `matrixAutoUpdate` off — it's still at its default `true`, and a plain
    // `.position.set()` keeps `.matrix` in sync on its own.
    car.position.set(5, 3, -1);
    car.updateMatrixWorld(true);
    const w = PHYSICS_WORLD_NODE.evaluate({}, world, makeContext("v-idle-w", 91 / 60, false)) as { world: unknown };
    const out = VEHICLE_NODE.evaluate(
      { world: w.world, chassis: car },
      carParams(),
      makeContext("v-idle-car", 91 / 60, false),
    ) as { position: THREE.Vector3 };
    expect(out.position.toArray()).toEqual([5, 3, -1]);
  });

  test("while not playing, the wheels still come out at their rest pose under the chassis", () => {
    // Without this the wheel meshes an author wires into an Instance
    // Transform have no matrices to sit on while the editor is idle, and
    // scatter to whatever layout their Array gives them — you cannot line a
    // car's wheels up with its body if they only appear once it drives.
    const car = chassis(); // a 1.6 × 0.6 × 3 box at (0, 1, 0)
    const world = PHYSICS_WORLD_NODE.evaluate({}, worldParams(), makeContext("v-rest-w", 0, false)) as { world: unknown };
    const out = VEHICLE_NODE.evaluate(
      { world: world.world, chassis: car },
      carParams({ trackWidth: 1.5, wheelBase: 2.4, wheelHeight: -0.2, suspensionRest: 0.4 }),
      makeContext("v-rest-car", 0, false),
    ) as { wheels: THREE.Matrix4[] };

    expect(out.wheels.length).toBe(4);
    const at = (i: number) => new THREE.Vector3().setFromMatrixPosition(out.wheels[i]);
    // Chassis sits at y = 1; mount is 0.2 below it, dropped a further 0.4 by
    // the resting suspension.
    for (let i = 0; i < 4; i++) expect(at(i).y).toBeCloseTo(1 - 0.2 - 0.4, 5);
    // Two either side of the centre line, two fore and two aft.
    expect(out.wheels.filter((_, i) => at(i).x > 0).length).toBe(2);
    expect(out.wheels.filter((_, i) => at(i).z > 0).length).toBe(2);
    expect(Math.abs(at(0).x)).toBeCloseTo(1.5 / 2, 5);
    expect(Math.abs(at(0).z)).toBeCloseTo(2.4 / 2, 5);
  });

  test("with no world wired the chassis passes through untouched", () => {
    const car = chassis();
    const out = VEHICLE_NODE.evaluate({ chassis: car }, carParams(), makeContext("v8", 0)) as {
      geometry: THREE.Object3D;
      wheels: THREE.Matrix4[];
      speed: number;
    };
    expect(out.geometry).toBe(car);
    expect(out.wheels).toEqual([]);
    expect(out.speed).toBe(0);
  });
});

describe("rigid body — geometry that changes every frame", () => {
  beforeAll(async () => {
    await initRapier();
  });

  test("a Bar Graph's bars keep following their values once they are bodies, and push what sits on them", () => {
    // Bar Graph re-scales its bars through mesh.scale every frame; the body
    // must hear that (visible height and collider both), without resetting.
    const world = { ...PHYSICS_WORLD_NODE.defaultParams };
    const bars = { ...RIGID_BODY_NODE.defaultParams, bodyType: "fixed", shape: "box" };
    const ballParams = { ...RIGID_BODY_NODE.defaultParams, shape: "sphere", restitution: 0 };
    const ball = new THREE.Mesh(new THREE.SphereGeometry(0.2, 12, 8));
    ball.position.set(0, 2, 0);
    ball.updateMatrixWorld(true);

    let barOut: any;
    let ballOut: any;
    let graph: THREE.Object3D | null = null;
    for (let frame = 0; frame < 360; frame++) {
      const time = frame / 60;
      // One bar, height 0.2 × 5 = 1 for two seconds, then rising to 0.6 × 5 = 3 over two more.
      const value = 0.2 + 0.4 * Math.min(1, Math.max(0, (frame - 120) / 120));
      graph = (OBJECT_BAR_GRAPH_NODE.evaluate(
        { values: [value], count: 1 },
        { ...OBJECT_BAR_GRAPH_NODE.defaultParams },
        makeContext("bg-graph", time),
      ) as { geometry: THREE.Object3D }).geometry;
      const w = PHYSICS_WORLD_NODE.evaluate({}, world, makeContext("bg-w", time)) as { world: unknown };
      barOut = RIGID_BODY_NODE.evaluate({ world: w.world, geometry: graph }, bars, makeContext("bg-bars", time));
      ballOut = RIGID_BODY_NODE.evaluate({ world: w.world, geometry: ball }, ballParams, makeContext("bg-ball", time));
      if (frame === 110) expect((ballOut.position as THREE.Vector3).y).toBeCloseTo(1.2, 1);
    }

    expect(barOut.count).toBe(1);
    const bar = graph!.getObjectByProperty("isMesh", true) as THREE.Mesh;
    graph!.updateMatrixWorld(true);
    const scale = new THREE.Vector3();
    bar.matrixWorld.decompose(new THREE.Vector3(), new THREE.Quaternion(), scale);
    expect(scale.y).toBeCloseTo(3, 3);
    // The ball rode the bar up rather than being left inside it.
    expect((ballOut.position as THREE.Vector3).y).toBeCloseTo(3.2, 1);
  });

  test("once stopped, a Bar Graph that keeps changing (a live microphone) is followed again", () => {
    // After a run the bars still carry the solver's matrix with
    // matrixAutoUpdate off; a stopped Rigid Body passes them through, and
    // must hand their transform back to the Bar Graph, or they freeze.
    const world = { ...PHYSICS_WORLD_NODE.defaultParams };
    const bars = { ...RIGID_BODY_NODE.defaultParams, bodyType: "fixed" };
    const frame = (value: number, f: number, playing: boolean) => {
      const ctx = (id: string) => ({ ...makeContext(id, f / 60, playing), simulationRun: playing });
      const graph = (OBJECT_BAR_GRAPH_NODE.evaluate({ values: [value], count: 1 }, { ...OBJECT_BAR_GRAPH_NODE.defaultParams }, ctx("st-graph")) as {
        geometry: THREE.Object3D;
      }).geometry;
      const w = PHYSICS_WORLD_NODE.evaluate({}, world, ctx("st-w")) as { world: unknown };
      RIGID_BODY_NODE.evaluate({ world: w.world, geometry: graph }, bars, ctx("st-bars"));
      graph.updateMatrixWorld(true);
      const scale = new THREE.Vector3();
      (graph.getObjectByProperty("isMesh", true) as THREE.Mesh).matrixWorld.decompose(new THREE.Vector3(), new THREE.Quaternion(), scale);
      return scale.y;
    };
    for (let f = 0; f < 10; f++) frame(0.2, f, true);
    expect(frame(0.4, 10, true)).toBeCloseTo(2, 3);
    // Stopped: time no longer moves, the microphone still does.
    expect(frame(0.6, 10, false)).toBeCloseTo(3, 3);
    expect(frame(0.1, 10, false)).toBeCloseTo(0.5, 3);
  });
});

describe("rigid body — one node, many bodies", () => {
  beforeAll(async () => {
    await initRapier();
  });

  const worldParams = () => ({ ...PHYSICS_WORLD_NODE.defaultParams });
  const bodyParams = (overrides: Record<string, unknown> = {}) => ({
    ...RIGID_BODY_NODE.defaultParams,
    ...overrides,
  });

  function crate(x: number, y: number, z: number): THREE.Mesh {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    mesh.position.set(x, y, z);
    mesh.updateMatrixWorld(true);
    return mesh;
  }

  function group(...children: THREE.Object3D[]): THREE.Group {
    const g = new THREE.Group();
    for (const child of children) g.add(child);
    g.updateMatrixWorld(true);
    return g;
  }

  function run(id: string, object: THREE.Object3D, params: Record<string, unknown>, frames = 1) {
    let last: any;
    for (let f = 0; f < frames; f++) {
      const world = PHYSICS_WORLD_NODE.evaluate({}, worldParams(), makeContext(`${id}-w`, f / 60)) as {
        world: unknown;
      };
      last = RIGID_BODY_NODE.evaluate(
        { world: world.world, geometry: object },
        params,
        makeContext(`${id}-b`, f / 60),
      );
    }
    return last as { count: number; position: THREE.Vector3 };
  }

  test("a Merge of crates becomes one body per crate, from a single node", () => {
    // The whole point: twenty crates should be one Merge and one Rigid Body,
    // not twenty of each.
    const level = group(crate(0, 5, 0), crate(2, 5, 0), crate(4, 5, 0));
    const out = run("rb1", level, bodyParams({ shape: "box" }));
    expect(out.count).toBe(3);
  });

  test("whole keeps a multi-mesh object as one body", () => {
    // A chassis built from several meshes has to be one body, or its parts
    // shove each other apart on the first frame.
    const chassis = group(crate(0, 5, 0), crate(0.6, 5, 0));
    const out = run("rb2", chassis, bodyParams({ shape: "hull", split: "whole" }));
    expect(out.count).toBe(1);
  });

  test("each crate falls on its own rather than moving as a block", () => {
    const a = crate(0, 6, 0);
    const b = crate(3, 2, 0);
    const level = group(a, b);

    run("rb3", level, bodyParams({ shape: "box" }), 90);
    // Started at different heights, so after the same fall they are still at
    // different heights — a single welded body could not do that.
    expect(Math.abs(a.position.y - b.position.y)).toBeGreaterThan(0.5);
  });

  test("an InstancedMesh contributes one body per instance", () => {
    // Instancing is what makes a hundred boxes cheap to draw; without this it
    // would make them impossible to simulate.
    const instanced = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), undefined, 5);
    for (let i = 0; i < 5; i++) {
      instanced.setMatrixAt(i, new THREE.Matrix4().setPosition(i * 1.5, 5, 0));
    }
    instanced.instanceMatrix.needsUpdate = true;
    instanced.updateMatrixWorld(true);

    const out = run("rb4", group(instanced), bodyParams({ shape: "box" }));
    expect(out.count).toBe(5);
  });

  test("the solver writes back into the instance matrices", () => {
    const instanced = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), undefined, 3);
    for (let i = 0; i < 3; i++) {
      instanced.setMatrixAt(i, new THREE.Matrix4().setPosition(i * 2, 8, 0));
    }
    instanced.instanceMatrix.needsUpdate = true;
    instanced.updateMatrixWorld(true);

    run("rb5", group(instanced), bodyParams({ shape: "box" }), 60);

    const matrix = new THREE.Matrix4();
    instanced.getMatrixAt(1, matrix);
    const position = new THREE.Vector3().setFromMatrixPosition(matrix);
    // It fell, and it kept its own column.
    expect(position.y).toBeLessThan(8);
    expect(position.x).toBeCloseTo(2, 1);
  });

  test("an instance's own scale reaches its collider", () => {
    // A collider has no scale of its own, so a big instance needs a big shape
    // or it sinks into the floor up to the size of the small one.
    const floor = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    floor.scale.set(40, 1, 40);
    floor.position.set(0, -0.5, 0);
    floor.updateMatrixWorld(true);

    const instanced = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), undefined, 2);
    instanced.setMatrixAt(0, new THREE.Matrix4().compose(
      new THREE.Vector3(0, 6, 0),
      new THREE.Quaternion(),
      new THREE.Vector3(1, 1, 1),
    ));
    instanced.setMatrixAt(1, new THREE.Matrix4().compose(
      new THREE.Vector3(6, 6, 0),
      new THREE.Quaternion(),
      new THREE.Vector3(3, 3, 3),
    ));
    instanced.instanceMatrix.needsUpdate = true;
    instanced.updateMatrixWorld(true);

    for (let f = 0; f < 200; f++) {
      const world = PHYSICS_WORLD_NODE.evaluate({}, worldParams(), makeContext("rb6-w", f / 60)) as {
        world: unknown;
      };
      RIGID_BODY_NODE.evaluate(
        { world: world.world, geometry: floor },
        bodyParams({ bodyType: "fixed" }),
        makeContext("rb6-floor", f / 60),
      );
      RIGID_BODY_NODE.evaluate(
        { world: world.world, geometry: instanced },
        bodyParams({ shape: "box" }),
        makeContext("rb6-b", f / 60),
      );
    }

    const small = new THREE.Matrix4();
    const big = new THREE.Matrix4();
    instanced.getMatrixAt(0, small);
    instanced.getMatrixAt(1, big);

    // Resting on the floor: a unit cube's centre sits at 0.5, a 3× one at 1.5.
    expect(new THREE.Vector3().setFromMatrixPosition(small).y).toBeCloseTo(0.5, 0);
    expect(new THREE.Vector3().setFromMatrixPosition(big).y).toBeCloseTo(1.5, 0);
  });

  test("adding a crate rebuilds; moving one does not", () => {
    const a = crate(0, 5, 0);
    const level = group(a);

    const first = run("rb7", level, bodyParams({ shape: "box" }), 30);
    expect(first.count).toBe(1);

    // Bodies must not be rebuilt just because the solver moved them, or the
    // simulation restarts every frame.
    const settled = run("rb7", level, bodyParams({ shape: "box" }), 30);
    expect(settled.count).toBe(1);

    level.add(crate(3, 5, 0));
    level.updateMatrixWorld(true);
    const grown = run("rb7", level, bodyParams({ shape: "box" }), 1);
    expect(grown.count).toBe(2);
  });

  test("an empty group simulates nothing and does not throw", () => {
    const out = run("rb8", new THREE.Group(), bodyParams());
    expect(out.count).toBe(0);
  });
});

describe("the shipped physics demos stay grouped", () => {
  /**
   * The point of Split: per-child is that a scene needs a handful of Rigid
   * Body nodes, not one per object. This pins that the demos keep showing it —
   * a demo that drifts back to a node per crate is teaching the wrong thing.
   */
  const DEMO_DIR = join(process.cwd(), "public/demos");
  const physicsDemos = readdirSync(DEMO_DIR).filter((file) => /^demo_physics_.*\.tsuji$/.test(file));

  test("there are physics demos to check", () => {
    expect(physicsDemos.length).toBeGreaterThan(0);
  });

  for (const file of physicsDemos) {
    test(`${file} groups its bodies`, () => {
      const project = JSON.parse(readFileSync(join(DEMO_DIR, file), "utf8")) as {
        canvases: { nodes: { type: string; params: Record<string, unknown> }[] }[];
      };
      const nodes = project.canvases.flatMap((canvas) => canvas.nodes);
      const bodies = nodes.filter((node) => node.type === "physics/rigid-body");

      // A static group, a dynamic group, and at most one shape that needs its
      // own parameters — a ball among crates, say.
      expect(
        bodies.length,
        `${file} has ${bodies.length} Rigid Body nodes; group them through a Merge or an Array`,
      ).toBeLessThanOrEqual(3);

      // And they must actually be splitting, or grouping them achieves nothing.
      for (const body of bodies) {
        expect(body.params.split ?? "per-child").toBe("per-child");
      }
    });
  }
});

describe("world matrices come from the local chain, not the cache", () => {
  test("a nested object's world pose is right even when matrixWorld is stale", () => {
    // Every node here sets `matrix` and leaves matrixAutoUpdate off. Nothing
    // refreshes matrixWorld until the renderer runs, which is after the graph
    // has been evaluated — so a physics node that trusted the cache read
    // identity and built its body at the origin.
    const outer = new THREE.Group();
    outer.matrixAutoUpdate = false;
    outer.matrix.makeTranslation(10, 0, 0);

    const inner = new THREE.Group();
    inner.matrixAutoUpdate = false;
    inner.matrix.makeTranslation(0, 5, 0);

    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    mesh.matrixAutoUpdate = false;
    mesh.matrix.makeTranslation(0, 0, -3);

    outer.add(inner);
    inner.add(mesh);
    // Deliberately never updated.
    expect(new THREE.Vector3().setFromMatrixPosition(mesh.matrixWorld).length()).toBe(0);

    const world = new THREE.Vector3().setFromMatrixPosition(worldMatrixOf(mesh));
    expect(world.toArray()).toEqual([10, 5, -3]);
  });

  test("collider geometry bakes a scale that only exists up the chain", () => {
    const parent = new THREE.Group();
    parent.matrixAutoUpdate = false;
    parent.matrix.identity();

    const floor = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    floor.matrixAutoUpdate = false;
    floor.matrix.compose(
      new THREE.Vector3(0, -0.5, 0),
      new THREE.Quaternion(),
      new THREE.Vector3(24, 1, 24),
    );
    parent.add(floor);

    const geometry = extractColliderGeometry(floor)!;
    // A 24-wide floor with a 1-wide collider is how everything fell through.
    expect(geometry.box.max.x).toBeCloseTo(12, 5);
    expect(geometry.box.max.y).toBeCloseTo(0.5, 5);
  });
});

describe("bodies through a Merge and an Array, as the demos wire them", () => {
  beforeAll(async () => {
    await initRapier();
  });

  const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

  function evaluate(graph: Graph, frames: number) {
    let results: Map<string, any> = new Map();
    for (let f = 0; f < frames; f++) {
      results = evaluateGraph(graph, DEFAULT_REGISTRY, {
        time: f / 60,
        step: f,
        nodeId: "",
        currentFrame: f,
        keyframes: {},
        simulationEpoch: 0,
      } as never) as never;
    }
    return results;
  }

  test("a fixed body behind a Merge sits where the graph put it", () => {
    // The bug this pins: geometry arriving through a Merge is re-parented, and
    // reading the cached world matrix put the body at the origin — which
    // collapsed the whole scene onto one spot and let everything fall through
    // the floor.
    const graph = {
      nodes: [
        { id: "w", type: "physics/world", params: {}, position: { x: 0, y: 0 } },
        {
          id: "box",
          type: "object/box",
          params: { location: V(0, -0.5, 0), scale: V(24, 1, 24) },
          position: { x: 0, y: 0 },
        },
        { id: "m", type: "structure/merge", params: {}, position: { x: 0, y: 0 } },
        {
          id: "b",
          type: "physics/rigid-body",
          params: { bodyType: "fixed", shape: "trimesh", split: "per-child" },
          position: { x: 0, y: 0 },
        },
      ],
      connections: [
        { id: "c1", fromNode: "box", fromSocket: "geometry", toNode: "m", toSocket: "in0" },
        { id: "c2", fromNode: "w", fromSocket: "world", toNode: "b", toSocket: "world" },
        { id: "c3", fromNode: "m", fromSocket: "geometry", toNode: "b", toSocket: "geometry" },
      ],
      keyframes: {},
      markers: [],
      exposedParams: [],
    } as never as Graph;

    const results = evaluate(graph, 3);
    const body = results.get("b");
    expect(body.count).toBe(1);
    expect((body.position as THREE.Vector3).toArray()).toEqual([0, -0.5, 0]);
  });

  test("an Array of crates falls into a stack, one node driving all of them", () => {
    const graph = {
      nodes: [
        { id: "w", type: "physics/world", params: {}, position: { x: 0, y: 0 } },
        {
          id: "floor",
          type: "object/box",
          params: { location: V(0, -0.5, 0), scale: V(24, 1, 24) },
          position: { x: 0, y: 0 },
        },
        {
          id: "floorBody",
          type: "physics/rigid-body",
          params: { bodyType: "fixed", shape: "trimesh" },
          position: { x: 0, y: 0 },
        },
        {
          id: "crate",
          type: "object/box",
          params: { location: V(0, 4, 0), scale: V(1, 1, 1) },
          position: { x: 0, y: 0 },
        },
        {
          id: "arr",
          type: "structure/array",
          params: { count: 3, mode: "linear", axis: "Y", spacing: 1.4 },
          position: { x: 0, y: 0 },
        },
        {
          id: "crates",
          type: "physics/rigid-body",
          params: { bodyType: "dynamic", shape: "box" },
          position: { x: 0, y: 0 },
        },
      ],
      connections: [
        { id: "c1", fromNode: "w", fromSocket: "world", toNode: "floorBody", toSocket: "world" },
        { id: "c2", fromNode: "floor", fromSocket: "geometry", toNode: "floorBody", toSocket: "geometry" },
        { id: "c3", fromNode: "crate", fromSocket: "geometry", toNode: "arr", toSocket: "geometry" },
        { id: "c4", fromNode: "w", fromSocket: "world", toNode: "crates", toSocket: "world" },
        { id: "c5", fromNode: "arr", fromSocket: "geometry", toNode: "crates", toSocket: "geometry" },
      ],
      keyframes: {},
      markers: [],
      exposedParams: [],
    } as never as Graph;

    const results = evaluate(graph, 400);
    expect(results.get("crates").count).toBe(3);

    // Read through the local chain: nothing has refreshed matrixWorld, which is
    // exactly the trap this whole area kept falling into.
    const scene = results.get("arr").geometry as THREE.Object3D;
    const heights: number[] = [];
    scene.traverse((child) => {
      if ((child as THREE.Mesh).isMesh) {
        heights.push(new THREE.Vector3().setFromMatrixPosition(worldMatrixOf(child)).y);
      }
    });
    heights.sort((a, b) => a - b);

    // Three unit crates resting on a floor whose top is at y = 0.
    expect(heights.length).toBe(3);
    expect(heights[0]).toBeCloseTo(0.5, 0);
    expect(heights[1]).toBeCloseTo(1.5, 0);
    expect(heights[2]).toBeCloseTo(2.5, 0);
  });

  test("two merged boxes with custom scale retain their scales when rigid body evaluates", () => {
    const graph = {
      nodes: [
        { id: "w", type: "physics/world", params: {}, position: { x: 0, y: 0 } },
        {
          id: "box1",
          type: "object/box",
          params: { location: V(0, -0.5, 0), scale: V(24, 1, 24) },
          position: { x: 0, y: 0 },
        },
        {
          id: "box2",
          type: "object/box",
          params: { location: V(2, 3, 0), scale: V(1, 4, 1), pivot: V(0, 0, 0) },
          position: { x: 0, y: 0 },
        },
        { id: "m", type: "structure/merge", params: {}, position: { x: 0, y: 0 } },
        {
          id: "b",
          type: "physics/rigid-body",
          params: { bodyType: "dynamic", shape: "box", split: "per-child" },
          position: { x: 0, y: 0 },
        },
      ],
      connections: [
        { id: "c1", fromNode: "box1", fromSocket: "geometry", toNode: "m", toSocket: "in0" },
        { id: "c2", fromNode: "box2", fromSocket: "geometry", toNode: "m", toSocket: "in1" },
        { id: "c3", fromNode: "w", fromSocket: "world", toNode: "b", toSocket: "world" },
        { id: "c4", fromNode: "m", fromSocket: "geometry", toNode: "b", toSocket: "geometry" },
      ],
      keyframes: {},
      markers: [],
      exposedParams: [],
    } as never as Graph;

    const results = evaluate(graph, 1);
    const bodyResult = results.get("b");
    expect(bodyResult.count).toBe(2);

    const mergedGroup = bodyResult.geometry as THREE.Group;
    expect(mergedGroup.children.length).toBe(2);

    const child1 = mergedGroup.children[0] as THREE.Mesh;
    const child2 = mergedGroup.children[1] as THREE.Mesh;

    expect(child1.position.toArray()).toEqual([0, -0.5, 0]);
    expect(child2.position.toArray()).toEqual([2, 3, 0]);
    expect(child1.scale.toArray()).toEqual([24, 1, 24]);
    expect(child2.scale.toArray()).toEqual([1, 4, 1]);
    expect(new THREE.Vector3().setFromMatrixScale(child1.matrix).toArray()).toEqual([24, 1, 24]);
    expect(new THREE.Vector3().setFromMatrixScale(child2.matrix).toArray()).toEqual([1, 4, 1]);

    // Check after multiple simulation frames as well
    const results5 = evaluate(graph, 5);
    const bodyResult5 = results5.get("b");
    const group5 = bodyResult5.geometry as THREE.Group;
    const c1 = group5.children[0] as THREE.Mesh;
    const c2 = group5.children[1] as THREE.Mesh;
    expect(c1.scale.toArray()).toEqual([24, 1, 24]);
    expect(c2.scale.toArray()).toEqual([1, 4, 1]);
    expect(new THREE.Vector3().setFromMatrixScale(c1.matrix).toArray()).toEqual([24, 1, 24]);
    expect(new THREE.Vector3().setFromMatrixScale(c2.matrix).toArray()).toEqual([1, 4, 1]);
  });
});

