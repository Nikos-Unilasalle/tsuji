import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { DEFAULT_REGISTRY } from "../graph/nodes";
import type { TriggerZoneView } from "../graph/nodes/trigger";
import { createTriggerZoneOverlay, zoneGizmoModes, zoneScalePatch } from "./triggerZones";

const def = DEFAULT_REGISTRY.get("logic/trigger-zone")!;
const evaluate = (params: Record<string, unknown> = {}, inputs: Record<string, unknown> = {}, patch: Record<string, unknown> = {}) =>
  def.evaluate(inputs, { ...def.defaultParams, ...params }, { nodeId: `z${Math.random()}`, time: 0, step: 0, simulationRun: false, connectedInputs: new Set(Object.keys(inputs)), ...patch } as never);
const view = (...args: Parameters<typeof evaluate>) => evaluate(...args).__triggerZone as TriggerZoneView;
const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

describe("Trigger Zone in the 3D view", () => {
  it("offers the modes that mean something", () => {
    expect(zoneGizmoModes(view())).toEqual(["translate", "scale"]);
    expect(zoneGizmoModes(view({ shape: "box" }))).toEqual(["translate", "rotate", "scale"]);
    expect(zoneGizmoModes(view({ shape: "cone" }, { zone: new THREE.Matrix4() }))).toEqual(["scale"]);
    expect(zoneGizmoModes(view({}, { zone: new THREE.Matrix4(), radius: 3 }))).toEqual([]);
  });

  it("turns with its own Rotation", () => {
    const out = (x: number, z: number) => evaluate({ shape: "box", size: v(4, 2, 1), rotation: v(0, Math.PI / 2, 0) }, { target: v(x, 0, z) }).inside;
    expect(out(0, 1.8)).toBe(1);
    expect(out(1.8, 0)).toBe(0);
  });

  it("writes a scale drag into the zone's own dimensions", () => {
    expect(zoneScalePatch(view({ shape: "box" }), v(3, -2, 0))).toEqual({ size: v(3, 2, 0.01) });
    expect(zoneScalePatch(view({ radius: 2 }), v(2, 5, 2))).toEqual({ radius: 5 });
    const cone = view({ shape: "cone", radius: 10, angle: 60 });
    expect(zoneScalePatch(cone, v(15, 15, 15))).toEqual({ radius: 15 });
    expect(zoneScalePatch(cone, v(10, 10, 4))).toEqual({ radius: 4 });
    expect(zoneScalePatch(cone, v(10 * Math.sqrt(3), 10, 10))).toEqual({ angle: 90 });
  });

  it("draws every zone unwired, those in groups too, and picks one by its outline", () => {
    const overlay = createTriggerZoneOverlay();
    const inner = new Map([["inner", evaluate({ location: v(50, 0, 0) })]]);
    const results = new Map<string, Record<string, unknown>>([["a", evaluate({ radius: 2 })], ["g", { __subResults: inner }]]);
    overlay.sync(results as never, null, 0xffffff);
    expect(overlay.group.children).toHaveLength(2);
    expect(overlay.boundsOf("a")!.getSize(v(0, 0, 0)).x).toBeCloseTo(4, 1);

    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 200);
    const pickAt = (from: THREE.Vector3, to: THREE.Vector3) => {
      camera.position.copy(from);
      const ray = new THREE.Raycaster(from, to.clone().sub(from).normalize());
      return overlay.pick(ray, camera, 800)?.nodeId ?? null;
    };
    expect(pickAt(v(0, 0, 10), v(2, 0, 0))).toBe("a");
    expect(pickAt(v(0.5, 0.5, 10), v(0.7, 0.6, 0))).toBeNull();
    expect(pickAt(v(50, 0, 10), v(52, 0, 0))).toBe("g");
    results.delete("g");
    overlay.sync(results as never, null, 0xffffff);
    expect(overlay.group.children).toHaveLength(1);
  });

  it("keeps only the selected zone while the game runs", () => {
    const overlay = createTriggerZoneOverlay();
    const run = { simulationRun: true, isPlaying: true };
    const results = new Map([["a", evaluate({}, {}, run)], ["b", evaluate({}, {}, run)]]);
    overlay.sync(results as never, "b", 0xffffff);
    expect(overlay.boundsOf("a")).toBeNull();
    expect(overlay.boundsOf("b")).not.toBeNull();
  });

  it("draws a cone to where it really reaches", () => {
    const overlay = createTriggerZoneOverlay();
    overlay.sync(new Map([["c", evaluate({ shape: "cone", radius: 10, angle: 90 })]]) as never, null, 0xffffff);
    const box = overlay.boundsOf("c")!;
    expect(box.min.z).toBeCloseTo(-10, 1);
    expect(box.max.x).toBeCloseTo(10 * Math.SQRT1_2, 1);
  });
});
