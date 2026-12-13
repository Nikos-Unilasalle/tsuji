import { describe, expect, it } from "vitest";
import * as THREE from "three";
import type { GreaseStroke, StrokePoint } from "../nodes/greasePencil";
import { chainJoints, strokesRig } from "./strokeRig";
import { makeSkeletonNodes } from "../nodes/strokesMakeSkeleton";
import { STROKES_TO_SDF_NODE } from "../nodes/strokesToSdf";
import { readRig } from "../ik/skinning";

const pt = (x: number, y: number, z = 0, pressure = 1): StrokePoint => ({ x, y, z, pressure });
/** A body: a closed outline (Fill), a 1 × 2 rectangle round the origin. */
const body: GreaseStroke = { id: "body", closed: true, width: 4, points: [pt(-0.5, -1), pt(0.5, -1), pt(0.5, 1), pt(-0.5, 1)] };
/** A straight tube from a to b, `n` points, width 10 (radius 0.2). */
const tube = (id: string, a: [number, number], b: [number, number], n = 20, extra: Partial<GreaseStroke> = {}): GreaseStroke => ({
  id,
  width: 10,
  points: Array.from({ length: n }, (_, i) => pt(a[0] + ((b[0] - a[0]) * i) / (n - 1), a[1] + ((b[1] - a[1]) * i) / (n - 1))),
  ...extra,
});

describe("clay rig from strokes", () => {
  it("a fill is one joint at its centre; a tube is a chain", () => {
    const r = strokesRig([body, tube("arm", [0.4, 0.5], [2, 0.2])]);
    expect(r.points[0].toArray()).toEqual([0, 0, 0]);
    expect(r.parents[0]).toBe(-1);
    expect(r.points.length).toBeGreaterThanOrEqual(3); // body + at least two arm joints
    expect(r.names[0]).toBe("Shape 1");
  });

  it("a tube starting on the body hangs from it; its chain runs outward", () => {
    const r = strokesRig([body, tube("arm", [0.4, 0.5], [2, 0.2])]);
    expect(r.parents[1]).toBe(0);
    for (let j = 2; j < r.points.length; j++) expect(r.parents[j]).toBe(j - 1);
    expect(r.points[1].x).toBeLessThan(r.points[r.points.length - 1].x);
  });

  it("a tube drawn towards the body is turned round, so its root is the attached end", () => {
    const r = strokesRig([body, tube("arm", [2, 0.2], [0.4, 0.5])]);
    expect(r.parents[1]).toBe(0);
    expect(r.points[1].x).toBeCloseTo(0.4, 6);
  });

  it("a tube far from everything is a root of its own; a fill touching the body hangs from it", () => {
    const head: GreaseStroke = { id: "head", closed: true, width: 4, points: [pt(-0.4, 0.9), pt(0.4, 0.9), pt(0.4, 1.7), pt(-0.4, 1.7)] };
    const r = strokesRig([body, head, tube("far", [5, 5], [6, 5])]);
    expect(r.parents[1]).toBe(0); // head on body
    expect(r.parents[2]).toBe(-1); // the far stroke
  });

  it("carve strokes make no joints; long wiggly strokes keep few", () => {
    const carve = tube("mouth", [0, 0], [0.2, 0], 5, { clay: { op: "subtract" } });
    expect(strokesRig([body, carve]).points).toHaveLength(1);
    const dot = tube("eye", [0.1, 0.5], [0.11, 0.5], 2);
    expect(strokesRig([body, dot]).points).toHaveLength(1); // a dot is no limb
    const wiggle: GreaseStroke = { id: "w", width: 4, points: Array.from({ length: 200 }, (_, i) => pt(i * 0.02, 0.3 * Math.sin(i * 0.3))) };
    expect(chainJoints(wiggle, 1).length).toBeLessThanOrEqual(5);
  });
});

describe("Make Skeleton", () => {
  it("adds a Skeleton in Pose mode at the rig's rest and a Skin, wired to the clay and the Grease Pencil's matrix", () => {
    const clay = { id: "clay", type: "volume/strokes-to-sdf", params: {}, position: { x: 0, y: 0 } };
    const incoming = [{ id: "w", fromNode: "gp", fromSocket: "geometry", toNode: "clay", toSocket: "geometry" }];
    let n = 0;
    const made = makeSkeletonNodes(clay, incoming, { parents: [-1, 0], rest: [new THREE.Vector3(0, 0, 0), new THREE.Vector3(1, 0, 0)], names: ["a", "b"] }, () => `id${n++}`)!;
    const [skeleton, skin] = made.nodes;
    expect(skeleton).toMatchObject({ type: "rig/skeleton", params: { mode: "Pose", parents: [-1, 0], names: ["a", "b"] } });
    expect((skeleton.params.pointsList as THREE.Vector3[])[1].x).toBe(1);
    expect(skin).toMatchObject({ type: "rig/skin", params: { bindSpace: "World" } });
    const wires = made.connections.map((c) => `${c.fromNode}.${c.fromSocket}->${c.toNode}.${c.toSocket}`);
    expect(wires).toEqual([`clay.geometry->${skin.id}.geometry`, `${skeleton.id}.geometry->${skin.id}.rig`, `gp.matrix->${skeleton.id}.matrix`]);
    expect(makeSkeletonNodes(clay, incoming, { parents: [], rest: [], names: [] }, () => "x")).toBeNull();
  });

  it("the node's Rig output publishes the joints at rest, in the clay's coordinates (identity matrix: the clay places them)", () => {
    const group = new THREE.Group();
    group.matrix.makeTranslation(0, 2, 0);
    group.userData.greaseStrokes = [body, tube("arm", [0.4, 0.5], [2, 0.2])];
    const out = STROKES_TO_SDF_NODE.evaluate({ geometry: group }, { ...STROKES_TO_SDF_NODE.defaultParams }, { nodeId: `n${Math.random()}` } as never) as Record<string, unknown>;
    const rig = readRig(out.rig)!;
    expect(rig.rest.length).toBeGreaterThanOrEqual(3);
    expect(rig.pose.map((p) => p.toArray())).toEqual(rig.rest.map((p) => p.toArray()));
    expect(rig.matrix.equals(new THREE.Matrix4())).toBe(true);
    expect(rig.rest[0].y).toBeCloseTo(0, 6); // the body's centre, not moved by the group's translation
  });
});
