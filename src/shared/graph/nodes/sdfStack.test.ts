import * as THREE from "three";
import { describe, expect, it } from "vitest";
import type { EvalContext } from "../types";
import { compileSdfTree, sdfEvaluator } from "../mesh/sdfTree";
import { readPolyMesh } from "../mesh/polyIO";
import { freezeObjectToGeometryData } from "./frozenGeometry";
import { readSdfTree, SDF_SHAPE_NODE, sdfTreeNodeStatus } from "./sdfTreeNodes";
import { isRaymarchEnabled } from "../../three/raymarchMaterial";
import { addLayer, duplicateLayer, layerAt, makeLayer, moveLayer, readLayers, removeLayer, SDF_STACK_NODE, stackTree, traceTree, type SdfLayer } from "./sdfStack";

let n = 0;
const ctx = (extra: Partial<EvalContext> = {}): EvalContext => ({ time: 0, step: 0, nodeId: `stack-${n++}`, ...extra });
const free = () => ctx({ connectedOutputs: new Set() });

function run(params: Record<string, unknown>, c = ctx()) {
  return SDF_STACK_NODE.evaluate({}, { ...(SDF_STACK_NODE.defaultParams as Record<string, unknown>), ...params }, c);
}

const sphere = (x: number, r = 0.5, extra: Partial<SdfLayer> = {}) => makeLayer("sphere", { radius: r, location: [x, 0, 0], blend: 0, ...extra });

describe("SDF Stack layers", () => {
  it("folds the layers left to right with each one's operation", () => {
    const layers = [sphere(0, 0.5), sphere(0.6, 0.3, { op: "subtract" }), sphere(-1, 0.25)];
    const d = sdfEvaluator(compileSdfTree(stackTree(layers)!));
    expect(d(-0.2, 0, 0)).toBeLessThan(0); // inside the base
    expect(d(0.45, 0, 0)).toBeGreaterThan(0); // carved away
    expect(d(-1, 0, 0)).toBeLessThan(0); // added after
  });

  it("skips hidden layers, leading carvers, and shows a solo layer alone", () => {
    const layers = [sphere(5, 0.5, { op: "subtract" }), sphere(0), sphere(2, 0.5, { visible: false })];
    const d = sdfEvaluator(compileSdfTree(stackTree(layers)!));
    expect(d(2, 0, 0)).toBeGreaterThan(0);
    expect(d(0, 0, 0)).toBeLessThan(0);
    // The carver alone, soloed, shows as a solid.
    const solo = sdfEvaluator(compileSdfTree(stackTree(layers, 0)!));
    expect(solo(5, 0, 0)).toBeLessThan(0);
    expect(solo(0, 0, 0)).toBeGreaterThan(0);
    expect(stackTree([sphere(0, 0.5, { visible: false })])).toBeNull();
  });

  it("list edits keep the active and solo layers pointing at the same layers", () => {
    const [a, b, c] = [sphere(0), sphere(1), sphere(2)];
    const moved = moveLayer([a, b, c], 0, 1, 0, 2);
    expect(moved.layers.map((l) => l.id)).toEqual([b.id, a.id, c.id]);
    expect(moved.active).toBe(1);
    expect(moved.solo).toBe(2);
    const removed = removeLayer([a, b, c], 1, 2, 1);
    expect(removed.layers.map((l) => l.id)).toEqual([a.id, c.id]);
    expect(removed.active).toBe(1);
    expect(removed.solo).toBe(-1);
    const added = addLayer([a, b], c, 0);
    expect(added.layers.map((l) => l.id)).toEqual([a.id, c.id, b.id]);
    expect(added.active).toBe(1);
    const dup = duplicateLayer([a], 0);
    expect(dup.layers).toHaveLength(2);
    expect(dup.layers[1].id).not.toBe(a.id);
  });

  it("reads hand-edited or partial layers back to full ones", () => {
    const [l] = readLayers([{ shape: "nope", location: { x: 1, y: 2, z: 3 }, op: "subtract" }]);
    expect(l.shape).toBe("sphere");
    expect(l.op).toBe("subtract");
    expect(l.location).toEqual([1, 2, 3]);
    expect(l.visible).toBe(true);
    expect(readLayers("garbage")).toEqual([]);
  });
});

describe("SDF Stack node", () => {
  it("outputs a mesh carrying the stack's tree, with a handle per layer", () => {
    const c = ctx();
    const out = run({ layers: [sphere(0), sphere(0.8, 0.3)] }, c);
    const obj = out.geometry as THREE.Mesh;
    expect(readSdfTree(obj)?.kind).toBe("op");
    expect(obj.geometry.getAttribute("position").count).toBeGreaterThan(100);
    expect((out.__controlPoints as THREE.Vector3[]).map((p) => p.x)).toEqual([0, 0.8]);
    expect(sdfTreeNodeStatus(c.nodeId)?.[0].text).toBe("2 layers, 2 shown");
  });

  it("raymarches while nothing reads it", () => {
    const obj = run({ display: "raymarch" }, free()).geometry as THREE.Mesh;
    expect(obj.geometry.getAttribute("position").count).toBe(24);
    expect(isRaymarchEnabled(obj.material as THREE.Material)).toBe(true);
  });

  it("with every layer hidden shows nothing and says so", () => {
    const c = ctx();
    const obj = run({ layers: [sphere(0, 0.5, { visible: false })] }, c).geometry as THREE.Mesh;
    expect(obj.geometry.getAttribute("position")?.count ?? 0).toBe(0);
    expect(sdfTreeNodeStatus(c.nodeId)?.[0].warn).toBe(true);
  });

  it("a handle drag moves its layer and makes it active; rotate mode turns it", () => {
    const params = { layers: [sphere(0), makeLayer("box")], active: 0 };
    const moved = SDF_STACK_NODE.paramHandles!(1, new THREE.Vector3(1, 2, 3), params, "x")!;
    expect(readLayers(moved.layers)[1].location).toEqual([1, 2, 3]);
    expect(moved.active).toBe(1);
    const quarter = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);
    const turned = SDF_STACK_NODE.paramHandles!(1, new THREE.Vector3(), params, "x", quarter)!;
    expect(readLayers(turned.layers)[1].rotation[1]).toBeCloseTo(Math.PI / 2, 6);
    expect(readLayers(turned.layers)[1].location).toEqual([0, 0, 0]);
  });

  it("a click picks the layer whose surface it hits, through the node's own transform", () => {
    const layers = [sphere(0, 0.5), sphere(1.2, 0.4)];
    const c = ctx();
    const obj = run({ layers, location: new THREE.Vector3(0, 0, 5) }, c).geometry as THREE.Mesh;
    obj.updateMatrixWorld(true);
    const ray = new THREE.Ray(new THREE.Vector3(1.2, 0, 10), new THREE.Vector3(0, 0, -1));
    expect(SDF_STACK_NODE.pickParams!(ray, obj, { layers, active: 0 }, c.nodeId)).toEqual({ active: 1 });
    const miss = new THREE.Ray(new THREE.Vector3(3, 3, 10), new THREE.Vector3(0, 0, -1));
    expect(SDF_STACK_NODE.pickParams!(miss, obj, { layers, active: 0 }, c.nodeId)).toBeNull();
  });

  it("the carved surface belongs to the carving layer", () => {
    const layers = [sphere(0, 0.5), sphere(0.5, 0.3, { op: "subtract" })];
    const hit = traceTree(stackTree(layers)!, new THREE.Ray(new THREE.Vector3(2, 0, 0), new THREE.Vector3(-1, 0, 0)))!;
    expect(hit.x).toBeCloseTo(0.2, 3);
    expect(layerAt(layers, -1, hit)).toBe(1);
  });

  it("draws the active carver as a wire ghost, left out of Freeze", () => {
    const c = free();
    const layers = [sphere(0, 0.5), sphere(0.5, 0.3, { op: "subtract" })];
    const obj = run({ layers, active: 1 }, c).geometry as THREE.Mesh;
    const ghost = obj.children.find((o) => o.userData.sdfGhost) as THREE.LineSegments;
    expect(ghost?.visible).toBe(true);
    expect(ghost.geometry.getAttribute("position").count).toBeGreaterThan(50);
    const data = freezeObjectToGeometryData(obj)!;
    expect(data.positions.length / 3).toBe(obj.geometry.getAttribute("position").count);
    // A union layer shows by itself: no ghost.
    run({ layers, active: 0 }, c);
    expect(ghost.visible).toBe(false);
  });
});

describe("colours as the Cd attribute", () => {
  it("a painted SDF mesh reads back with corner colours", () => {
    const obj = run({ layers: [sphere(0, 0.5, { color: "#ff0000" })] }).geometry as THREE.Mesh;
    const poly = readPolyMesh(obj)!;
    expect(poly.mesh.faceColors?.length).toBe(poly.mesh.faces.length);
    expect(poly.mesh.faceColors![0]![0][0]).toBeCloseTo(1, 3);
    const shape = run({}).geometry as THREE.Object3D;
    expect(readPolyMesh(shape)?.mesh.faceColors).toBeTruthy();
    expect(SDF_SHAPE_NODE.type).toBe("volume/sdf-shape");
  });
});
