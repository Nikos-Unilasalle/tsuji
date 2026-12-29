import * as THREE from "three";
import { describe, expect, it } from "vitest";
import type { Graph } from "../types";
import { evaluateGraph } from "../evaluate";
import { DEFAULT_REGISTRY } from "./index";
import { SNAP_TO_SURFACE_NODE } from "./snapToSurface";

const material = new THREE.MeshBasicMaterial();
const mesh = (geometry: THREE.BufferGeometry, x = 0, y = 0, z = 0) => {
  const made = new THREE.Mesh(geometry, material);
  made.position.set(x, y, z);
  return made;
};
/** A slope of 45°, higher towards +x. */
const slope = () => mesh(new THREE.PlaneGeometry(40, 40).rotateX(-Math.PI / 2).rotateZ(Math.PI / 4));
const floor = (y = 0) => mesh(new THREE.PlaneGeometry(40, 40).rotateX(-Math.PI / 2), 0, y);

let count = 0;
function snap(inputs: Record<string, unknown>, params: Record<string, unknown> = {}) {
  const out = SNAP_TO_SURFACE_NODE.evaluate(inputs, { ...SNAP_TO_SURFACE_NODE.defaultParams, ...params }, { nodeId: `snap${count++}` } as never) as unknown as {
    geometry: THREE.Group; matrix: THREE.Matrix4; position: THREE.Vector3; normal: THREE.Vector3; height: number; found: number; points: THREE.Vector3[]; normals: THREE.Vector3[];
  };
  out.geometry.updateMatrixWorld(true);
  return out;
}
const near = (v: THREE.Vector3, ...to: number[]) => v.toArray().forEach((n, i) => expect(n).toBeCloseTo(to[i], 4));

describe("Snap to Surface", () => {
  it("puts an object down on its lowest point, or on its origin", () => {
    const box = () => mesh(new THREE.BoxGeometry(2, 2, 2), 3, 9, 1);
    near(snap({ object: box(), surface: floor(0.5) }).position, 3, 1.5, 1);
    near(snap({ object: box(), surface: floor(0.5) }, { rests: "origin", lift: 0.25 }).position, 3, 0.75, 1);
    // On its edge, it is as high as its corner reaches.
    const turned = box();
    turned.rotation.z = Math.PI / 4;
    expect(snap({ object: turned, surface: floor() }).position.y).toBeCloseTo(Math.SQRT2);
  });

  it("leans with the slope as much as asked, its base against it", () => {
    const at = (lean: number) => snap({ object: mesh(new THREE.BoxGeometry(2, 2, 2), 3, 9, 1), surface: slope() }, { lean });
    const flat = at(1);
    near(flat.normal, -Math.SQRT1_2, Math.SQRT1_2, 0);
    expect(flat.height).toBeCloseTo(3);
    near(flat.position, 3 - Math.SQRT1_2, 3 + Math.SQRT1_2, 1);
    // All four corners of the base lie on the slope.
    const base = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([x, z]) => new THREE.Vector3(x, -1, z).applyMatrix4(flat.geometry.children[0].matrixWorld));
    for (const corner of base) expect(corner.y).toBeCloseTo(corner.x);
    near(at(0).position, 3, 4, 1);
  });

  it("moves what a Transform wrapped by its own place, not by the wrapper's", () => {
    const wrapper = new THREE.Group();
    wrapper.add(mesh(new THREE.BoxGeometry(2, 2, 2), 3, 9, 1));
    const { geometry } = snap({ object: wrapper, surface: slope() }, { lean: 0 });
    near(new THREE.Vector3().setFromMatrixPosition(wrapper.children[0].matrixWorld), 3, 4, 1);
    expect(geometry.children[0]).toBe(wrapper);
  });

  it("takes a place, or a matrix for the way it faces too, and turns it", () => {
    const thing = mesh(new THREE.BoxGeometry(2, 2, 2));
    thing.scale.setScalar(3);
    snap({ object: thing, surface: floor(), place: new THREE.Matrix4().makeRotationY(0.5).setPosition(4, 7, 4), turn: 90 });
    const [at, q, size] = [new THREE.Vector3(), new THREE.Quaternion(), new THREE.Vector3()];
    thing.matrixWorld.decompose(at, q, size);
    near(at, 4, 3, 4);
    near(size, 3, 3, 3);
    expect(new THREE.Euler().setFromQuaternion(q, "YXZ").y).toBeCloseTo(0.5 + Math.PI / 2);
    near(snap({ surface: floor(2), place: new THREE.Vector3(1, 0, 1) }).position, 1, 2, 1);
    near(snap({ surface: slope() }, { at: { x: -5, y: 0, z: 1 } }).position, -5, -5, 1);
  });

  it("lands on the roof or on the floor under it", () => {
    const house = new THREE.Group().add(floor(0), floor(5));
    const place = new THREE.Vector3(0.3, 2, 0.2);
    expect(snap({ surface: house, place }).height).toBeCloseTo(5);
    expect(snap({ surface: house, place }, { way: "below" }).height).toBeCloseTo(0);
    const ceiling = snap({ surface: house, place, direction: new THREE.Vector3(0, 1, 0) }, { way: "direction", lift: 0.5 });
    near(ceiling.position, 0.3, 4.5, 0.2);
    near(ceiling.normal, 0, -1, 0);
  });

  it("sticks to the nearest point, of a stretched mesh too", () => {
    const wall = mesh(new THREE.BoxGeometry(1, 1, 1));
    wall.scale.set(2, 20, 20);
    const stuck = snap({ surface: wall, place: new THREE.Vector3(3, 5, -4) }, { way: "nearest", lift: 0.1 });
    near(stuck.position, 1.1, 5, -4);
    near(stuck.normal, 1, 0, 0);
    const ball = snap({ surface: mesh(new THREE.SphereGeometry(1, 96, 48)), place: new THREE.Vector3(3, 3, 0) }, { way: "nearest" });
    expect(ball.position.distanceTo(new THREE.Vector3(Math.SQRT1_2, Math.SQRT1_2, 0))).toBeLessThan(0.02);
  });

  it("lays a list of points, each with its normal", () => {
    const { points, normals, position } = snap({ surface: slope(), place: [new THREE.Vector3(1, 0, 0), new THREE.Vector3(2, 0, 3), new THREE.Vector3(500, 7, 0)] });
    near(points[0], 1, 1, 0);
    near(points[1], 2, 2, 3);
    near(normals[1], -Math.SQRT1_2, Math.SQRT1_2, 0);
    // Off the edge, it stays: the lists that go with this one keep their order.
    near(points[2], 500, 7, 0);
    near(position, 1, 1, 0);
  });

  it("stands on each copy of an instanced mesh", () => {
    const stones = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), material, 2);
    stones.setMatrixAt(0, new THREE.Matrix4().setPosition(0, 0, 0));
    stones.setMatrixAt(1, new THREE.Matrix4().setPosition(5, 3, 0));
    expect(snap({ surface: stones, place: new THREE.Vector3(5.2, 0, 0.1) }).height).toBeCloseTo(3.5);
  });

  it("leaves everything where it is with no surface, or nothing under it", () => {
    for (const surface of [undefined, mesh(new THREE.BoxGeometry())]) {
      const out = snap({ object: mesh(new THREE.BoxGeometry(2, 2, 2), 3, 9, 1), surface });
      near(out.position, 3, 9, 1);
      expect(out.found).toBe(0);
      expect(out.geometry.matrix.elements.every((n, i) => Math.abs(n - new THREE.Matrix4().elements[i]) < 1e-9)).toBe(true);
    }
  });

  it("never slips between the triangles of a terrain", () => {
    const terrain = mesh(new THREE.PlaneGeometry(10, 10, 20, 20).rotateX(-Math.PI / 2));
    const place: THREE.Vector3[] = [];
    for (let x = -5; x <= 5; x += 0.25) for (let z = -5; z <= 5; z += 0.25) place.push(new THREE.Vector3(x, -3, z));
    const { points } = snap({ surface: terrain, place });
    expect(points.filter((p) => Math.abs(p.y) > 1e-6)).toEqual([]);
  });

  it("drops an object from its own place in a graph, where unwired sockets are given their param", () => {
    const node = (id: string, type: string, params: Record<string, unknown> = {}) => ({ id, type, params, position: { x: 0, y: 0 } });
    const wire = (from: string, to: string, toSocket: string) => ({ id: `${from}-${to}`, fromNode: from, fromSocket: "geometry", toNode: to, toSocket });
    const graph = {
      nodes: [node("crate", "object/box", { location: new THREE.Vector3(3, 9, 1) }), node("ground", "object/box", { location: new THREE.Vector3(0, 0, 0), scale: new THREE.Vector3(20, 2, 20) }), node("snap", "transform/snap-to-surface")],
      connections: [wire("crate", "snap", "object"), wire("ground", "snap", "surface")],
    } as unknown as Graph;
    const out = evaluateGraph(graph, DEFAULT_REGISTRY, { nodeId: "", time: 0, step: 0, currentFrame: 0, keyframes: {}, simulationEpoch: 0, sessionId: "snap" } as never).get("snap")!;
    (out.geometry as THREE.Object3D).updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(out.geometry as THREE.Object3D);
    const ground = new THREE.Box3().setFromObject(evaluateGraph({ ...graph, connections: [] }, DEFAULT_REGISTRY, { nodeId: "", time: 0, step: 0, currentFrame: 0, keyframes: {}, simulationEpoch: 0, sessionId: "snap2" } as never).get("ground")!.geometry as THREE.Object3D);
    near(box.min, 2.5, ground.max.y, 0.5);
  });
});
