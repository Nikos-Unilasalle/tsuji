import * as THREE from "three";
import type { NodeDefinition, NodeInstance } from "../types";
import { createNodeCache } from "../nodeCaches";
import type { Vec3 } from "../mesh/sdfGrid";
import { UV_DENSITY } from "../mesh/uv";
import { compileSdfTree, sdfEvaluator, sdfTreeBounds, sdfTreeSignature, SDF_SHAPES, SDF_TREE_OPS, type Mat4, type SdfShapeKind, type SdfTree, type SdfTreeOp } from "../mesh/sdfTree";
import { polygonizeSdfTree, sdfTreeJobFor } from "../offthread/sdfTreeMesh";
import { setBakeSource } from "../bakeGeometry";
import { createModifierMesh, primitiveOutputs } from "./object";
import { asVector3, composeNativeMatrix } from "./transform";
import { asRgb } from "./blobElements";
import { disposeSdfMaterialSlot, SDF_MATERIAL_DEFAULTS, SDF_MATERIAL_FIELDS, SDF_MATERIAL_INPUT, type SdfMaterialSlot } from "./sdfMaterial";
import {
  applyLook,
  disposeDisplay,
  NEW_NODE_PARAMS,
  num,
  PREVIEW_DEFAULTS,
  PREVIEW_FIELDS,
  previewResolution,
  sdfLook,
  setTreeBakeSource,
  treeOnly,
  shapeCount,
  shapeTree,
  showTree,
  statuses,
  statusFields,
  wantsRaymarch,
  type Display,
  type Line,
} from "./sdfTreeNodes";

/*
 * SDF Stack (phase 4 of docs/sdf-csg-plan.md): MagicaCSG's way of working in
 * one node. An ordered list of layers, each a primitive with its own
 * operation, blend, colour and placement, folded left to right into one
 * analytic tree — the same SdfTree the SDF Shape / SDF Combine chain produces,
 * so a stack can feed a chain and the other way round.
 *
 * Editing happens without touching the graph: the panel's layer list
 * (windows/SdfLayersEditor.tsx), a gizmo per layer (each layer's origin is a
 * param handle: drag to move it, rotate mode to turn it), and a click in the
 * viewport, which sphere-traces the tree and makes the layer whose surface
 * was hit the active one. The active layer is drawn as a wire ghost when it
 * does not show on its own (subtract, intersect, hidden).
 */

export const SDF_STACK_TYPE = "volume/sdf-stack";

/** One layer as stored in params: plain JSON (vectors as arrays, colour as hex). */
export interface SdfLayer {
  id: string;
  name: string;
  shape: SdfShapeKind;
  op: SdfTreeOp;
  blend: number;
  radius: number;
  radius2: number;
  height: number;
  size: Vec3;
  round: number;
  color: string;
  /** Off: the layer carves or blends without colouring. */
  paint: boolean;
  location: Vec3;
  /** Euler XYZ, radians. */
  rotation: Vec3;
  visible: boolean;
}

const SHAPE_NAMES: Record<SdfShapeKind, string> = {
  sphere: "Sphere",
  box: "Box",
  cylinder: "Cylinder",
  capsule: "Capsule",
  torus: "Torus",
  cone: "Cone",
  ellipsoid: "Ellipsoid",
  roundCone: "Round Cone",
};

/** A fresh id for a layer (React keys, nothing else depends on it). */
export function newLayerId(): string {
  return `l${Math.random().toString(36).slice(2, 9)}`;
}

/** A new layer of `shape`, with sizes that read well next to a unit sphere. */
export function makeLayer(shape: SdfShapeKind, overrides: Partial<SdfLayer> = {}): SdfLayer {
  return {
    id: newLayerId(),
    name: SHAPE_NAMES[shape],
    shape,
    op: "union",
    blend: 0.1,
    radius: 0.5,
    radius2: 0.15,
    height: 1,
    size: [1, 1, 1],
    round: 0.05,
    color: "#d9d4cc",
    paint: true,
    location: [0, 0, 0],
    rotation: [0, 0, 0],
    visible: true,
    ...overrides,
  };
}

function vec3(raw: unknown, fallback: Vec3): Vec3 {
  const v = asVector3(raw, new THREE.Vector3(...fallback));
  return [v.x, v.y, v.z];
}

/** The stored layers, each brought to the full current shape (old or hand-edited files included). */
export function readLayers(raw: unknown): SdfLayer[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((l): l is Record<string, unknown> => !!l && typeof l === "object")
    .map((l, i) => {
      const shape = ((SDF_SHAPES as readonly string[]).includes(String(l.shape)) ? l.shape : "sphere") as SdfShapeKind;
      const base = makeLayer(shape);
      return {
        id: typeof l.id === "string" && l.id ? l.id : `layer${i}`,
        name: typeof l.name === "string" ? l.name : base.name,
        shape,
        op: ((SDF_TREE_OPS as readonly string[]).includes(String(l.op)) ? l.op : "union") as SdfTreeOp,
        blend: Math.max(0, num(l.blend, base.blend)),
        radius: num(l.radius, base.radius),
        radius2: num(l.radius2, base.radius2),
        height: num(l.height, base.height),
        size: vec3(l.size, base.size),
        round: num(l.round, base.round),
        color: typeof l.color === "string" ? l.color : base.color,
        paint: l.paint === undefined ? true : Boolean(l.paint),
        location: vec3(l.location, base.location),
        rotation: vec3(l.rotation, base.rotation),
        visible: l.visible === undefined ? true : Boolean(l.visible),
      };
    });
}

// ---------------------------------------------------------------- list edits (the panel's)

export function addLayer(layers: SdfLayer[], layer: SdfLayer, after: number): { layers: SdfLayer[]; active: number } {
  const at = Math.max(0, Math.min(layers.length, after + 1));
  return { layers: [...layers.slice(0, at), layer, ...layers.slice(at)], active: at };
}

export function removeLayer(layers: SdfLayer[], index: number, active: number, solo: number): { layers: SdfLayer[]; active: number; solo: number } {
  if (index < 0 || index >= layers.length) return { layers, active, solo };
  const next = layers.filter((_, i) => i !== index);
  const shift = (i: number) => (i > index ? i - 1 : i === index ? -1 : i);
  return { layers: next, active: Math.min(next.length - 1, Math.max(0, active > index ? active - 1 : active === index ? index - 1 : active)), solo: shift(solo) };
}

/** Moves layer `index` by `delta` places; active and solo follow the layers they point at. */
export function moveLayer(layers: SdfLayer[], index: number, delta: number, active: number, solo: number): { layers: SdfLayer[]; active: number; solo: number } {
  const to = index + delta;
  if (index < 0 || index >= layers.length || to < 0 || to >= layers.length) return { layers, active, solo };
  const next = [...layers];
  const [moved] = next.splice(index, 1);
  next.splice(to, 0, moved);
  const follow = (i: number) => (i === index ? to : i === to ? index : i);
  return { layers: next, active: follow(active), solo: follow(solo) };
}

export function updateLayer(layers: SdfLayer[], index: number, patch: Partial<SdfLayer>): SdfLayer[] {
  return layers.map((l, i) => (i === index ? { ...l, ...patch } : l));
}

export function duplicateLayer(layers: SdfLayer[], index: number): { layers: SdfLayer[]; active: number } {
  const source = layers[index];
  if (!source) return { layers, active: index };
  const copy: SdfLayer = { ...source, id: newLayerId(), name: `${source.name} copy`, location: [source.location[0] + 0.25, source.location[1], source.location[2]] };
  return addLayer(layers, copy, index);
}

// ---------------------------------------------------------------- tree

/** The layer's turn: Euler XYZ in three's order, the same one paramHandles writes back. */
export function layerQuaternion(layer: SdfLayer): THREE.Quaternion {
  return new THREE.Quaternion().setFromEuler(new THREE.Euler(layer.rotation[0], layer.rotation[1], layer.rotation[2], "XYZ"));
}

/** The layer's placement in the stack's frame. */
export function layerMatrix(layer: SdfLayer): Mat4 {
  return new THREE.Matrix4().compose(new THREE.Vector3(...layer.location), layerQuaternion(layer), new THREE.Vector3(1, 1, 1)).elements;
}

/** One layer as a placed shape. */
export function layerTree(layer: SdfLayer): SdfTree {
  const t = shapeTree(layer.shape, {
    radius: layer.radius,
    radius2: layer.radius2,
    height: layer.height,
    size: layer.size,
    round: layer.round,
    color: layer.paint ? asRgb(layer.color) ?? [0.85, 0.83, 0.8] : null,
  });
  return t.kind === "shape" ? { ...t, matrix: layerMatrix(layer) } : t;
}

/** Layers that take part: the solo one alone, else the visible ones. Indices into `layers`. */
export function shownLayers(layers: SdfLayer[], solo: number): number[] {
  if (solo >= 0 && solo < layers.length) return [solo];
  return layers.flatMap((l, i) => (l.visible ? [i] : []));
}

/**
 * The stack folded left to right: each layer combined with everything above
 * it by its own operation and blend. Layers before the first union have
 * nothing to carve or intersect and are skipped (the first shown layer is the
 * base whatever its operation, when soloed). Null when nothing is shown.
 */
export function stackTree(layers: SdfLayer[], solo = -1): SdfTree | null {
  const shown = shownLayers(layers, solo);
  if (shown.length === 1 && solo >= 0) return layerTree(layers[shown[0]]);
  let acc: SdfTree | null = null;
  for (const i of shown) {
    const layer = layers[i];
    if (!acc) {
      if (layer.op !== "union") continue;
      acc = layerTree(layer);
      continue;
    }
    acc = { kind: "op", op: layer.op, blend: layer.blend, children: [acc, layerTree(layer)] };
  }
  return acc;
}

// ---------------------------------------------------------------- picking

/** Where `ray` (in the tree's frame) first meets the tree's surface, or null. */
export function traceTree(tree: SdfTree, ray: THREE.Ray): THREE.Vector3 | null {
  const bounds = sdfTreeBounds(tree);
  if (!bounds) return null;
  const box = new THREE.Box3(new THREE.Vector3(...bounds.min), new THREE.Vector3(...bounds.max)).expandByScalar(1e-3);
  const entry = box.containsPoint(ray.origin) ? ray.origin.clone() : ray.intersectBox(box, new THREE.Vector3());
  if (!entry) return null;
  const f = sdfEvaluator(compileSdfTree(tree));
  const diag = box.getSize(new THREE.Vector3()).length();
  const eps = diag * 1e-5;
  const dir = ray.direction.clone().normalize();
  let t = entry.distanceTo(ray.origin);
  const tMax = t + diag * 1.5;
  const p = new THREE.Vector3();
  for (let i = 0; i < 256 && t < tMax; i++) {
    p.copy(dir).multiplyScalar(t).add(ray.origin);
    const d = f(p.x, p.y, p.z);
    if (d < eps) return p.clone();
    t += Math.max(d, eps);
  }
  return null;
}

/** The shown layer whose own surface passes closest to `point`: the one that makes the surface there. */
export function layerAt(layers: SdfLayer[], solo: number, point: THREE.Vector3): number {
  let best = -1;
  let bestD = Infinity;
  for (const i of shownLayers(layers, solo)) {
    const d = Math.abs(sdfEvaluator(compileSdfTree(layerTree(layers[i])))(point.x, point.y, point.z));
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
}

// ---------------------------------------------------------------- node

interface StackState {
  mesh: THREE.Mesh;
  material: THREE.MeshStandardMaterial;
  /** The node's copy of a wired Material, drawn instead of `material`. */
  wired: SdfMaterialSlot;
  display: Display;
  empty: THREE.BufferGeometry;
  signature?: string;
  tree?: SdfTree | null;
  ghost?: THREE.LineSegments;
  ghostKey?: string;
}

const stackStates = createNodeCache<StackState>((s) => {
  s.material.dispose();
  disposeSdfMaterialSlot(s.wired);
  s.empty.dispose();
  disposeDisplay(s.display);
  s.ghost?.geometry.dispose();
  (s.ghost?.material as THREE.Material | undefined)?.dispose();
});

const DEFAULT_LAYERS: SdfLayer[] = [makeLayer("sphere", { id: "base", name: "Base" })];

function activeOf(params: Record<string, unknown>, layers: SdfLayer[]): number {
  const a = Math.round(num(params.active, 0));
  return layers.length === 0 ? -1 : Math.max(0, Math.min(layers.length - 1, a));
}

function soloOf(params: Record<string, unknown>, layers: SdfLayer[]): number {
  const s = Math.round(num(params.solo, -1));
  return s >= 0 && s < layers.length ? s : -1;
}

/**
 * The active layer as a wire ghost, when it does not show by itself: it
 * carves or intersects, or it is hidden. Meshed coarsely, drawn through the
 * surface. A LineSegments, so Freeze (meshes only) leaves it out.
 */
function updateGhost(state: StackState, layer: SdfLayer | undefined, show: boolean): void {
  const wanted = show && layer && (layer.op !== "union" || !layer.visible);
  if (!wanted) {
    if (state.ghost) state.ghost.visible = false;
    return;
  }
  const key = sdfTreeSignature(layerTree(layer));
  if (!state.ghost) {
    state.ghost = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({ color: 0x9fd3ff, transparent: true, opacity: 0.45, depthTest: false }));
    state.ghost.renderOrder = 10;
    state.ghost.userData.sdfGhost = true;
    state.mesh.add(state.ghost);
  }
  if (state.ghostKey !== key) {
    const buffers = polygonizeSdfTree(sdfTreeJobFor(layerTree(layer), 20, UV_DENSITY));
    const triangles = new THREE.BufferGeometry();
    triangles.setAttribute("position", new THREE.BufferAttribute(buffers.position, 3));
    if (buffers.index) triangles.setIndex(new THREE.BufferAttribute(buffers.index, 1));
    state.ghost.geometry.dispose();
    state.ghost.geometry = new THREE.WireframeGeometry(triangles);
    triangles.dispose();
    state.ghostKey = key;
  }
  state.ghost.visible = true;
}

export const SDF_STACK_NODE: NodeDefinition = {
  type: SDF_STACK_TYPE,
  label: "SDF Stack",
  category: "volume",
  pure: true,
  sdfSource: true,
  inputs: [{ id: "matrix", label: "Matrix", type: "matrix" }, SDF_MATERIAL_INPUT],
  outputs: [
    { id: "geometry", label: "SDF", type: "geometry" },
    { id: "matrix", label: "Matrix", type: "matrix" },
  ],
  defaultParams: {
    layers: DEFAULT_LAYERS,
    active: 0,
    solo: -1,
    location: new THREE.Vector3(0, 0, 0),
    rotation: new THREE.Vector3(0, 0, 0),
    scale: new THREE.Vector3(1, 1, 1),
    ...SDF_MATERIAL_DEFAULTS,
    ...PREVIEW_DEFAULTS,
  },
  newNodeParams: NEW_NODE_PARAMS,
  paramFields: [],
  dynamicParamFields: (instance: NodeInstance) => [
    { id: "layers", label: "Layers", kind: "sdf_layers" },
    ...SDF_MATERIAL_FIELDS,
    { id: "location", label: "Location", kind: "vector", group: "Transform" },
    { id: "rotation", label: "Rotation (°)", kind: "vector", step: 1, degrees: true, group: "Transform" },
    { id: "scale", label: "Scale", kind: "vector", group: "Transform" },
    ...PREVIEW_FIELDS,
    ...statusFields(instance.id),
  ],
  // Each layer's origin is a handle: dragging it moves the layer, rotate mode turns it.
  paramHandleRotates: () => true,
  paramHandles: (index, position, params, _nodeId, rotation) => {
    const layers = readLayers(params.layers);
    const layer = layers[index];
    if (!layer) return null;
    let patch: Partial<SdfLayer>;
    if (rotation) {
      const start = layerQuaternion(layer);
      const e = new THREE.Euler().setFromQuaternion(rotation.clone().multiply(start), "XYZ");
      patch = { rotation: [e.x, e.y, e.z] };
    } else {
      patch = { location: [position.x, position.y, position.z] };
    }
    return { layers: updateLayer(layers, index, patch), active: index };
  },
  pickParams: (ray, object, params) => {
    const layers = readLayers(params.layers);
    const solo = soloOf(params, layers);
    const tree = stackTree(layers, solo);
    if (!tree) return null;
    object.updateWorldMatrix(true, false);
    const local = ray.clone().applyMatrix4(object.matrixWorld.clone().invert());
    const hit = traceTree(tree, local);
    if (!hit) return null;
    const index = layerAt(layers, solo, hit);
    return index >= 0 && index !== activeOf(params, layers) ? { active: index } : null;
  },
  evaluate: (inputs, params, ctx) => {
    const layers = readLayers(params.layers ?? DEFAULT_LAYERS);
    const active = activeOf(params, layers);
    const solo = soloOf(params, layers);

    let state = stackStates.get(ctx.nodeId);
    if (!state) {
      const material = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.55, metalness: 0 });
      const mesh = createModifierMesh();
      const empty = mesh.geometry;
      mesh.material = material;
      state = { mesh, material, wired: {}, display: {}, empty };
      stackStates.set(ctx.nodeId, state);
    }
    const mesh = state.mesh;

    let tree = stackTree(layers, solo);
    const signature = tree ? sdfTreeSignature(tree) : "empty";
    if (state.signature === signature) tree = state.tree ?? null;
    else {
      state.signature = signature;
      state.tree = tree;
    }

    const lines: Line[] = [];
    const resolution = previewResolution(params.resolution);
    if (tree) {
      const look = sdfLook(state.wired, inputs.material, params, tree);
      const shown = showTree(state.display, look.tree, { raymarch: look.raymarch ? wantsRaymarch(params, ctx) : false, resolution, nodeId: ctx.nodeId, capturing: ctx.capturing === true, treeOnly: treeOnly(ctx) });
      const count = shapeCount(tree);
      lines.push({ text: `${layers.length} layer${layers.length === 1 ? "" : "s"}, ${count} shown${solo >= 0 ? " (solo)" : ""}`, warn: false });
      lines.push(...look.lines, ...shown.lines);
      mesh.geometry = shown.geometry;
      const material = look.material ?? state.material;
      mesh.material = material;
      applyLook(mesh, material, state.display, shown.raymarched);
      setTreeBakeSource(mesh, look.tree, resolution, shown.standIn);
    } else {
      lines.push({ text: layers.length ? "Nothing shown: every layer is hidden, or none adds to the shape" : "Add a layer", warn: layers.length > 0 });
      mesh.geometry = state.empty;
      mesh.material = state.material;
      applyLook(mesh, state.material, state.display, false);
      setBakeSource(mesh, null);
    }
    statuses.set(ctx.nodeId, lines);

    if (ctx.nodeId !== ctx.liveEditNodeId) {
      mesh.matrixAutoUpdate = false;
      mesh.matrix.copy(composeNativeMatrix(inputs.matrix, params.location, params.rotation, params.scale, params));
    }
    // Ghosts and handles are editing aids: only while nothing downstream takes the shape.
    const editing = !ctx.connectedOutputs?.has("geometry");
    updateGhost(state, layers[active], editing);
    mesh.userData = { nodeId: ctx.nodeId, sdfTree: tree ?? undefined };
    return {
      ...primitiveOutputs(mesh),
      __controlPoints: layers.map((l) => new THREE.Vector3(...l.location)),
    };
  },
};
