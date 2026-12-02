import * as THREE from "three";
import type { NodeDefinition, NodeInstance, ParamFieldDef } from "../types";
import { createNodeCache, disposeObject3D } from "../nodeCaches";
import { worldMatrixOf } from "../objectPosition";
import { findFirstMesh } from "../meshRequired";
import { polyMeshToGeometry } from "../mesh/polyIO";
import type { SdfGrid, Vec3 } from "../mesh/sdfGrid";
import {
  isSdfTree,
  rasterizeSdfTree,
  sdfTreeSignature,
  sdfTreeToPolyMesh,
  SDF_IDENTITY,
  SDF_SHAPES,
  SDF_TREE_OPS,
  transformSdfTree,
  type SdfShapeKind,
  type SdfTree,
  type SdfTreeOp,
} from "../mesh/sdfTree";
import { createModifierMesh, emitModifiedMesh, primitiveOutputs } from "./object";
import { asVector3, composeNativeMatrix } from "./transform";
import { asRgb } from "./blobElements";

/*
 * Analytic SDF nodes (phase 1 of docs/sdf-csg-plan.md): SDF Shape makes a
 * primitive, SDF CSG combines trees with smooth booleans. The result is a
 * mesh of the surface carrying the tree in `userData.sdfTree`, in the mesh's
 * local frame — the grid-based Volume nodes read it too (volumeNodes.ts
 * rasterises it on the fly), so "SDF Shape → SDF Offset" just works.
 *
 * SDF Shape keeps its transform on the object, not in the tree: dragging the
 * gizmo moves the mesh without re-meshing it. SDF CSG brings every input into
 * A's frame and hands the result back with A's pose, like any modifier.
 */

// ---------------------------------------------------------------- transport

/** The tree an object carries, or null. Looks at the first mesh, as readSdfGrid does. */
export function readSdfTree(object: unknown): SdfTree | null {
  if (!(object instanceof THREE.Object3D)) return null;
  const mesh = findFirstMesh(object);
  const carried = mesh?.userData?.sdfTree ?? object.userData?.sdfTree;
  return isSdfTree(carried) ? carried : null;
}

const rasterCache = new WeakMap<SdfTree, { key: string; grid: SdfGrid | null }>();

/** A tree rasterised for the grid-based Volume nodes, memoised per tree object. */
export function rasterizedSdfTree(tree: SdfTree, resolution: number): SdfGrid | null {
  const key = `r${resolution}`;
  const hit = rasterCache.get(tree);
  if (hit && hit.key === key) return hit.grid;
  const grid = rasterizeSdfTree(tree, { resolution })?.grid ?? null;
  rasterCache.set(tree, { key, grid });
  return grid;
}

// ---------------------------------------------------------------- shared bits

function num(raw: unknown, fallback: number): number {
  if (typeof raw === "boolean") return raw ? 1 : 0;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

const statuses = new Map<string, { text: string; warn: boolean }[]>();

/** Status lines of a node's last build (tests, panel). */
export function sdfTreeNodeStatus(nodeId: string): { text: string; warn: boolean }[] | undefined {
  return statuses.get(nodeId);
}

function statusFields(nodeId: string): ParamFieldDef[] {
  return (statuses.get(nodeId) ?? []).map((line, i) => ({
    id: `_status${i}`,
    label: (line.warn ? "⚠ " : "") + line.text,
    kind: "note" as const,
    ...(line.warn ? { tone: "warn" as const } : {}),
    group: "Status",
  }));
}

const PREVIEW_FIELDS: ParamFieldDef[] = [
  { id: "resolution", label: "Preview Resolution", kind: "number", step: 1, group: "Preview" },
  { id: "relax", label: "Relax Iterations", kind: "number", step: 1, group: "Preview" },
];
const PREVIEW_DEFAULTS = { resolution: 64, relax: 1 };

function previewResolution(raw: unknown): number {
  return Math.max(8, Math.min(128, Math.round(num(raw, 64))));
}

function previewRelax(raw: unknown): number {
  return Math.max(0, Math.min(8, Math.round(num(raw, 1))));
}

function shapeCount(tree: SdfTree): number {
  return tree.kind === "shape" ? 1 : tree.children.reduce((n, c) => n + shapeCount(c), 0);
}

/** Meshes a tree for the viewport; notes what it did. */
function buildPreview(tree: SdfTree, resolution: number, relax: number, note: (text: string, warn?: boolean) => void): THREE.BufferGeometry {
  const raster = rasterizeSdfTree(tree, { resolution });
  if (!raster) {
    note("The shape is empty", true);
    return polyMeshToGeometry({ positions: [], faces: [] });
  }
  if (raster.capped) note("Preview capped at 128³ samples", true);
  const mesh = sdfTreeToPolyMesh(tree, raster.grid, { relax });
  note(`${shapeCount(tree)} shape${shapeCount(tree) === 1 ? "" : "s"} · grid ${raster.grid.dims.join(" × ")}`);
  note(`${mesh.positions.length} points, ${mesh.faces.length} faces`);
  return polyMeshToGeometry(mesh);
}

// ============================================================ SDF Shape

interface ShapeState {
  mesh: THREE.Mesh;
  material: THREE.MeshStandardMaterial;
  signature?: string;
  tree?: SdfTree;
}

const shapeStates = createNodeCache<ShapeState>((s) => {
  disposeObject3D(s.mesh);
  s.material.dispose();
});

const SHAPE_LABELS: Record<SdfShapeKind, string> = {
  sphere: "Sphere",
  box: "Box",
  cylinder: "Cylinder",
  capsule: "Capsule",
  torus: "Torus",
  cone: "Cone",
  ellipsoid: "Ellipsoid",
};

/** The shape's tree node from the node's resolved parameters (full sizes in, half-extents out). */
export function shapeTree(shape: SdfShapeKind, p: { radius: number; radius2: number; height: number; size: Vec3; round: number; color: Vec3 | null }): SdfTree {
  const r = Math.max(0, p.radius);
  const half = Math.max(0, p.height) / 2;
  const size: Vec3 = (() => {
    switch (shape) {
      case "sphere":
        return [r, 0, 0];
      case "box":
      case "ellipsoid":
        return [Math.max(0, p.size[0]) / 2, Math.max(0, p.size[1]) / 2, Math.max(0, p.size[2]) / 2];
      case "cylinder":
        return [r, half, 0];
      case "capsule":
        // Height is the whole capsule, caps included.
        return [r, Math.max(0, half - r), 0];
      case "torus":
        return [r, Math.max(0, p.radius2), 0];
      case "cone":
        return [r, half, Math.max(0, p.radius2)];
    }
  })();
  return { kind: "shape", shape, size, round: Math.max(0, p.round), matrix: SDF_IDENTITY, color: p.color };
}

export const SDF_SHAPE_NODE: NodeDefinition = {
  type: "volume/sdf-shape",
  label: "SDF Shape",
  category: "volume",
  inputs: [
    { id: "matrix", label: "Matrix", type: "matrix" },
    { id: "radius", label: "Radius", type: "value" },
    { id: "size", label: "Size", type: "vector" },
    { id: "round", label: "Rounding", type: "value" },
    { id: "color", label: "Color", type: "color" },
  ],
  outputs: [
    { id: "geometry", label: "SDF", type: "geometry" },
    { id: "matrix", label: "Matrix", type: "matrix" },
  ],
  defaultParams: {
    shape: "sphere",
    radius: 0.5,
    radius2: 0.15,
    height: 1,
    size: new THREE.Vector3(1, 1, 1),
    round: 0.05,
    color: "#d9d4cc",
    paint: true,
    location: new THREE.Vector3(0, 0, 0),
    rotation: new THREE.Vector3(0, 0, 0),
    scale: new THREE.Vector3(1, 1, 1),
    ...PREVIEW_DEFAULTS,
  },
  paramFields: [],
  dynamicParamFields: (instance: NodeInstance) => [
    { id: "shape", label: "Shape", kind: "select", options: [...SDF_SHAPES], optionLabels: SDF_SHAPES.map((s) => SHAPE_LABELS[s]) },
    { id: "radius", label: "Radius", kind: "number", step: 0.01, showIf: { shape: ["sphere", "cylinder", "capsule", "torus", "cone"] } },
    { id: "radius2", label: "Tube / Top Radius", kind: "number", step: 0.01, showIf: { shape: ["torus", "cone"] } },
    { id: "height", label: "Height", kind: "number", step: 0.01, showIf: { shape: ["cylinder", "capsule", "cone"] } },
    { id: "size", label: "Size", kind: "vector", step: 0.01, showIf: { shape: ["box", "ellipsoid"] } },
    { id: "round", label: "Rounding", kind: "number", step: 0.005, showIf: { shape: ["box", "cylinder", "cone"] } },
    { id: "color", label: "Color", kind: "color", group: "Surface" },
    { id: "paint", label: "Paint (off: carve without colouring)", kind: "boolean", group: "Surface" },
    { id: "location", label: "Location", kind: "vector", group: "Transform" },
    { id: "rotation", label: "Rotation (°)", kind: "vector", step: 1, degrees: true, group: "Transform" },
    { id: "scale", label: "Scale", kind: "vector", group: "Transform" },
    ...PREVIEW_FIELDS,
    ...statusFields(instance.id),
  ],
  evaluate: (inputs, params, ctx) => {
    const param = (id: string) => (inputs[id] !== undefined && inputs[id] !== null ? inputs[id] : params[id] ?? (SDF_SHAPE_NODE.defaultParams as Record<string, unknown>)[id]);
    const shapeRaw = String(params.shape ?? "sphere");
    const shape = ((SDF_SHAPES as readonly string[]).includes(shapeRaw) ? shapeRaw : "sphere") as SdfShapeKind;
    const sizeVec = asVector3(param("size"), new THREE.Vector3(1, 1, 1));
    const paint = params.paint === undefined ? true : Boolean(params.paint);
    const color = paint ? asRgb(param("color")) ?? [0.85, 0.83, 0.8] : null;
    const tree = shapeTree(shape, {
      radius: num(param("radius"), 0.5),
      radius2: num(param("radius2"), 0.15),
      height: num(param("height"), 1),
      size: [sizeVec.x, sizeVec.y, sizeVec.z],
      round: num(param("round"), 0.05),
      color,
    });
    const resolution = previewResolution(params.resolution);
    const relax = previewRelax(params.relax);

    let state = shapeStates.get(ctx.nodeId);
    if (!state) {
      const material = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.55, metalness: 0 });
      const mesh = createModifierMesh();
      mesh.material = material;
      state = { mesh, material };
      shapeStates.set(ctx.nodeId, state);
    }

    // The transform lives on the object: moving the shape never re-meshes it.
    const signature = `${sdfTreeSignature(tree)}|r${resolution}|x${relax}`;
    if (state.signature !== signature) {
      const lines: { text: string; warn: boolean }[] = [];
      const geometry = buildPreview(tree, resolution, relax, (text, warn = false) => lines.push({ text, warn }));
      statuses.set(ctx.nodeId, lines);
      state.mesh.geometry?.dispose();
      state.mesh.geometry = geometry;
      state.signature = signature;
      state.tree = tree;
    }

    const mesh = state.mesh;
    if (ctx.nodeId !== ctx.liveEditNodeId) {
      mesh.matrixAutoUpdate = false;
      mesh.matrix.copy(composeNativeMatrix(inputs.matrix, params.location, params.rotation, params.scale, params));
    }
    mesh.userData = { nodeId: ctx.nodeId, sdfTree: state.tree };
    return primitiveOutputs(mesh);
  },
};

// ============================================================ SDF CSG

interface CsgState {
  mesh?: THREE.Mesh;
  signature?: string;
  tree?: SdfTree;
}

const csgStates = createNodeCache<CsgState>((s) => {
  if (s.mesh) disposeObject3D(s.mesh);
});

const OTHER_INPUTS = ["b", "c", "d"] as const;

export const SDF_CSG_NODE: NodeDefinition = {
  type: "volume/sdf-csg",
  label: "SDF CSG",
  category: "volume",
  inputs: [
    { id: "geometry", label: "A", type: "geometry", owns: true },
    { id: "b", label: "B", type: "geometry", owns: true },
    { id: "c", label: "C", type: "geometry", owns: true },
    { id: "d", label: "D", type: "geometry", owns: true },
    { id: "blend", label: "Blend", type: "value" },
  ],
  outputs: [
    { id: "geometry", label: "SDF", type: "geometry" },
    { id: "matrix", label: "Matrix", type: "matrix" },
  ],
  defaultParams: { operation: "union", blend: 0.1, ...PREVIEW_DEFAULTS },
  paramFields: [],
  dynamicParamFields: (instance: NodeInstance) => [
    { id: "operation", label: "Operation", kind: "select", options: [...SDF_TREE_OPS], optionLabels: ["Union (A + B + …)", "Subtract (A − B − …)", "Intersect (A ∩ B ∩ …)"] },
    { id: "blend", label: "Blend", kind: "number", step: 0.01 },
    ...PREVIEW_FIELDS,
    ...statusFields(instance.id),
  ],
  evaluate: (inputs, params, ctx) => {
    const a = inputs.geometry;
    const aTree = readSdfTree(a);
    if (!(a instanceof THREE.Object3D)) {
      statuses.set(ctx.nodeId, [{ text: "Connect an SDF Shape (or another SDF CSG) to A", warn: false }]);
      return { geometry: null, matrix: new THREE.Matrix4() };
    }
    const aMesh = findFirstMesh(a);
    if (!aTree || !aMesh) {
      statuses.set(ctx.nodeId, [{ text: "A is not an SDF tree: wire an SDF Shape or SDF CSG (meshes go through SDF Combine)", warn: true }]);
      return primitiveOutputs(a);
    }

    const lines: { text: string; warn: boolean }[] = [];
    const note = (text: string, warn = false) => lines.push({ text, warn });
    const opRaw = String(params.operation ?? "union");
    const op = ((SDF_TREE_OPS as readonly string[]).includes(opRaw) ? opRaw : "union") as SdfTreeOp;
    const blend = Math.max(0, num(inputs.blend ?? params.blend, 0.1));

    // Every other input, brought into A's local frame.
    const toA = worldMatrixOf(aMesh).invert();
    const children: SdfTree[] = [aTree];
    for (const id of OTHER_INPUTS) {
      const value = inputs[id];
      if (!(value instanceof THREE.Object3D)) continue;
      const tree = readSdfTree(value);
      const mesh = findFirstMesh(value);
      if (!tree || !mesh) {
        note(`${id.toUpperCase()} is not an SDF tree: ignored`, true);
        continue;
      }
      const m = toA.clone().multiply(worldMatrixOf(mesh));
      children.push(transformSdfTree(tree, m.elements));
    }

    const resolution = previewResolution(params.resolution);
    const relax = previewRelax(params.relax);
    let state = csgStates.get(ctx.nodeId);
    if (!state) csgStates.set(ctx.nodeId, (state = {}));

    let tree: SdfTree = children.length > 1 ? { kind: "op", op, blend, children } : aTree;
    if (children.length === 1) note("Connect B to combine: passing A through");
    const signature = `${sdfTreeSignature(tree)}|r${resolution}|x${relax}`;
    let geometry: THREE.BufferGeometry | undefined;
    if (state.signature !== signature || !state.mesh) {
      geometry = buildPreview(tree, resolution, relax, note);
      statuses.set(ctx.nodeId, lines);
      state.signature = signature;
      state.tree = tree;
    } else {
      // Same content: hand back the tree downstream already holds.
      tree = state.tree!;
    }
    if (!state.mesh) state.mesh = createModifierMesh();
    const out = emitModifiedMesh(state.mesh, { inputObj: a, srcMesh: aMesh, geometry, nodeId: ctx.nodeId });
    // emitModifiedMesh copied A's userData, A's tree included: ours replaces it.
    state.mesh.userData.sdfTree = tree;
    delete state.mesh.userData.sdfGrid;
    return out;
  },
};

export const SDF_TREE_NODES: NodeDefinition[] = [SDF_SHAPE_NODE, SDF_CSG_NODE];
