import { describe, expect, it } from "vitest";
import * as THREE from "three";
import type { GreaseStroke, StrokePoint } from "../graph/nodes/greasePencil";
import type { SdfTree } from "../graph/mesh/sdfTree";
import {
  chooseAnchor,
  drawingPlaneAt,
  nearestStrokeEnd,
  pickSurface,
  placementSettingsOf,
  rayOnPlane,
  traceSdf,
} from "./strokePlacement";

const v = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);
const ball = (r: number) => (x: number, y: number, z: number) => Math.hypot(x, y, z) - r;
/** Looking down -Z from z = 10. */
const rayAt = (x: number, y: number) => new THREE.Ray(v(x, y, 10), v(0, 0, -1));

describe("stroke placement", () => {
  it("sphere-traces an SDF: the hit, its normal, a miss", () => {
    const hit = traceSdf(ball(1), new THREE.Matrix4(), rayAt(0, 0))!;
    expect(hit.point.z).toBeCloseTo(1, 3);
    expect(hit.normal.z).toBeCloseTo(1, 3);
    expect(traceSdf(ball(1), new THREE.Matrix4(), rayAt(2, 0))).toBeNull();
  });

  it("traces the SDF where its object is: moved and scaled", () => {
    const m = new THREE.Matrix4().compose(v(3, 0, 0), new THREE.Quaternion(), v(2, 2, 2));
    const hit = traceSdf(ball(1), m, rayAt(3, 0))!; // a ball of radius 2 at x = 3
    expect(hit.point.x).toBeCloseTo(3, 4);
    expect(hit.point.z).toBeCloseTo(2, 3);
  });

  it("picks the nearest surface: SDF objects traced (not their proxy mesh), plain meshes raycast", () => {
    const sdf = new THREE.Mesh(new THREE.BoxGeometry(4, 4, 4)); // a raymarch proxy box, larger than the ball
    const tree: SdfTree = { kind: "shape", shape: "sphere", size: [1, 0, 0], round: 0, matrix: new THREE.Matrix4().toArray(), color: null };
    sdf.userData.sdfTree = tree;
    const wall = new THREE.Mesh(new THREE.PlaneGeometry(10, 10));
    wall.position.z = -3;
    const hit = pickSurface([wall, sdf], rayAt(0, 0))!;
    expect(hit.point.z).toBeCloseTo(1, 3); // the ball, not the box face at z = 2
    expect(pickSurface([wall, sdf], rayAt(3, 0))!.point.z).toBeCloseTo(-3, 6);
    expect(pickSurface([wall, sdf], rayAt(3, 0), (o) => o === wall)).toBeNull();
  });

  it("anchors on a stroke end first, then the surface lifted by the offset, then the cursor", () => {
    const surface = { point: v(0, 0, 1), normal: v(0, 0, 1) };
    const cursor = v(5, 5, 5);
    expect(chooseAnchor("auto", { strokeEnd: v(1, 2, 3), surface, cursor }, 0.1)).toMatchObject({ source: "stroke", point: v(1, 2, 3) });
    expect(chooseAnchor("auto", { surface, cursor }, 0.1).point.z).toBeCloseTo(1.1, 9);
    expect(chooseAnchor("auto", { cursor }, 0.1)).toMatchObject({ source: "cursor", point: cursor });
    expect(chooseAnchor("cursor", { surface, cursor }, 0.1).source).toBe("cursor");
  });

  it("snaps to the stroke end nearest on screen, within the radius, open strokes only", () => {
    const pt = (x: number, y: number): StrokePoint => ({ x, y, z: 0, pressure: 1 });
    const strokes: GreaseStroke[] = [
      { id: "a", points: [pt(0, 0), pt(1, 0), pt(2, 0)] },
      { id: "loop", closed: true, points: [pt(5, 5), pt(6, 5), pt(5, 6)] },
    ];
    const project = (p: StrokePoint) => ({ x: p.x * 100, y: p.y * 100 });
    expect(nearestStrokeEnd(strokes, { x: 195, y: 4 }, 14, project)).toBe(strokes[0].points[2]);
    expect(nearestStrokeEnd(strokes, { x: 100, y: 0 }, 14, project)).toBeNull(); // the middle is not an end
    expect(nearestStrokeEnd(strokes, { x: 500, y: 500 }, 14, project)).toBeNull();
  });

  it("draws on a plane through the anchor, facing the view or along an axis", () => {
    const anchor = v(0, 0, 2);
    const view = drawingPlaneAt(anchor, "view", v(0, 0, -1));
    expect(rayOnPlane(rayAt(1, 1), view)!.z).toBeCloseTo(2, 9);
    const top = drawingPlaneAt(v(0, 1.5, 0), "top", v(0, 0, -1));
    expect(rayOnPlane(new THREE.Ray(v(0, 5, 0), v(0, -1, 0)), top)!.y).toBeCloseTo(1.5, 9);
    expect(rayOnPlane(rayAt(0, 0), top)).toBeNull(); // parallel
  });

  it("settings missing from older files take the node defaults", () => {
    expect(placementSettingsOf({})).toMatchObject({ mode: "auto", orientation: "view", offset: 0.02 });
    expect(placementSettingsOf({ placement: "auto", drawPlane: "side", surfaceOffset: 0 })).toMatchObject({ mode: "auto", orientation: "side", offset: 0 });
  });
});
