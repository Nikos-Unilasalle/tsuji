import * as THREE from "three";
import type { EvalContext, NodeDefinition, NodeInstance, ParamFieldDef } from "../types";
import { createNodeCache } from "../nodeCaches";
import { invalidateNode } from "../nodeInvalidation";
import { worldMatrixOf } from "../objectPosition";
import { findFirstMesh } from "../meshRequired";
import { isSdfGrid, type SdfGrid, type Vec3 } from "../mesh/sdfGrid";
import { UV_DENSITY } from "../mesh/uv";
import { requestJob } from "../offthread/jobs";
import type { MeshBuffers } from "../offthread/marchingCubes";
import { applyMeshBuffers, emptyMeshBuffersGeometry } from "../offthread/meshBuffersGeometry";
import { polygonizeSdfTree, SDF_MAX_RESOLUTION, sdfTreeGrid, sdfTreeJobFor } from "../offthread/sdfTreeMesh";
import { setBakeSource } from "../bakeGeometry";
import {
  compileSdfTree,
  isSdfTree,
  rasterizeSdfTree,
  sdfTreeSignature,
  SDF_IDENTITY,
  SDF_SHAPES,
  SDF_TREE_OPS,
  transformSdfTree,
  withoutSdfColors,
  type SdfShapeKind,
  type SdfTree,
  type SdfTreeOp,
} from "../mesh/sdfTree";
import { createModifierMesh, emitModifiedMesh, primitiveOutputs } from "./object";
import { asVector3, composeNativeMatrix } from "./transform";
import { asRgb } from "./blobElements";
import { bindRaymarch, writeProxyBox } from "../../three/raymarchMaterial";
import { disposeSdfMaterialSlot, sdfMaterialTints, SDF_MATERIAL_DEFAULTS, SDF_MATERIAL_FIELDS, SDF_MATERIAL_INPUT, wiredSdfMaterial, type SdfMaterialSlot, type WiredSdfMaterial } from "./sdfMaterial";
import { createSdfRaymarchState, disposeSdfRaymarchState, MAX_RAYMARCH_RECORDS, uploadSdfTree, type SdfRaymarchState } from "../../three/sdfRaymarch";

/*
 * Analytic SDF nodes (phase 1 of docs/sdf-csg-plan.md): SDF Shape makes a
 * primitive, SDF Combine combines trees with smooth booleans. The result is a
 * mesh of the surface carrying the tree in `userData.sdfTree`, in the mesh's
 * local frame — the grid-based Volume nodes read it too (volumeNodes.ts
 * rasterises it on the fly), so "SDF Shape → SDF Offset" just works.
 *
 * SDF Shape keeps its transform on the object, not in the tree: dragging the
 * gizmo moves the mesh without re-meshing it. SDF Combine brings every input into
 * A's frame and hands the result back with A's pose, like any modifier.
 *
 * Display (phase 2): a node whose output is not wired on is drawn by the GPU
 * while it is being edited, raymarching the exact tree inside a proxy box
 * (three/sdfRaymarch.ts) — no meshing, so every edit is immediate. Once the
 * tree has not changed for SETTLE_MS the mesh is computed in the background
 * and, when it lands, replaces the raymarch: a finished shape costs what a
 * plain mesh costs, shadows included, instead of a per-pixel trace every
 * frame. As soon as something reads its geometry it meshes, since downstream
 * nodes need real triangles — unless every reader only reads the SDF
 * (an input marked `readsSdf`, EvalContext.sdfOnlyOutputs): the inner nodes
 * of a chain hand on the tree and mesh nothing. Saved scenes and the
 * defaults keep the mesh; nodes made in the editor raymarch.
 *
 * The nodes are `pure`: an unchanged chain is not evaluated again each
 * frame. A mesh landing from the worker, or the settle delay running out,
 * invalidates the node (nodeInvalidation.ts) so it picks that up.
 *
 * Meshing (phase 3) runs in the geometry worker (job "sdfTree",
 * offthread/sdfTreeMesh.ts, WASM when available): Surface Nets over bricks,
 * skipping those the distance bound proves empty, vertices projected onto
 * the exact surface. Until a new mesh lands the previous one stays shown.
 */

// ---------------------------------------------------------------- transport

/** The tree an object carries, or null. Looks at the first mesh, as readSdfGrid does. */
export function readSdfTree(object: unknown): SdfTree | null {
  if (!(object instanceof THREE.Object3D)) return null;
  const mesh = findFirstMesh(object);
  const carried = mesh?.userData?.sdfTree ?? object.userData?.sdfTree;
  return isSdfTree(carried) ? carried : null;
}

const gridLeaves = new WeakMap<SdfGrid, Map<string, SdfTree>>();

/**
 * What an SDF node can take as a tree: a carried tree, or else a carried
 * grid (Mesh to SDF and the other grid-based Volume nodes) as a grid leaf —
 * coloured by the mesh's material (except as the base, `base`: see below)
 * — so an imported mesh blends with analytic shapes. Same grid and colour,
 * same leaf object.
 */
export function readSdfTreeOrGrid(object: unknown, opts: { base?: boolean } = {}): SdfTree | null {
  const tree = readSdfTree(object);
  if (tree || !(object instanceof THREE.Object3D)) return tree;
  const mesh = findFirstMesh(object);
  const grid = mesh?.userData?.sdfGrid ?? object.userData?.sdfGrid ?? mesh?.geometry?.userData?.sdfGrid;
  if (!isSdfGrid(grid)) return null;
  const material = mesh ? (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) : undefined;
  const c = (material as THREE.MeshStandardMaterial | undefined)?.color;
  // As the base (A) its material is the result's: it already tints everything, so the leaf paints nothing.
  const color: Vec3 | null = !opts.base && c instanceof THREE.Color ? [c.r, c.g, c.b] : null;
  const key = color ? color.join(",") : "none";
  let byColor = gridLeaves.get(grid);
  if (!byColor) gridLeaves.set(grid, (byColor = new Map()));
  let leaf = byColor.get(key);
  if (!leaf) byColor.set(key, (leaf = { kind: "grid", grid, matrix: SDF_IDENTITY, color }));
  return leaf;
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

export function num(raw: unknown, fallback: number): number {
  if (typeof raw === "boolean") return raw ? 1 : 0;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

export const statuses = new Map<string, { text: string; warn: boolean }[]>();

/** Status lines of a node's last build (tests, panel). */
export function sdfTreeNodeStatus(nodeId: string): { text: string; warn: boolean }[] | undefined {
  return statuses.get(nodeId);
}

export function statusFields(nodeId: string): ParamFieldDef[] {
  return (statuses.get(nodeId) ?? []).map((line, i) => ({
    id: `_status${i}`,
    label: (line.warn ? "⚠ " : "") + line.text,
    kind: "note" as const,
    ...(line.warn ? { tone: "warn" as const } : {}),
    group: "Status",
  }));
}

const DISPLAYS = ["raymarch", "raymarchAlways", "mesh"] as const;

export const PREVIEW_FIELDS: ParamFieldDef[] = [
  { id: "display", label: "Display", kind: "select", options: [...DISPLAYS], optionLabels: ["Raymarched while editing, mesh once settled", "Raymarched (always)", "Mesh"], group: "Preview" },
  { id: "resolution", label: "Mesh Resolution", kind: "number", step: 1, group: "Preview" },
];
export const PREVIEW_DEFAULTS = { display: "mesh", resolution: 64 };
/** What a node made in the editor starts with (saved scenes keep their mesh and its resolution). */
export const NEW_NODE_PARAMS = { display: "raymarch", resolution: 192 };

/** Cells along the longest side; the brick-pruned mesher makes high values affordable (offthread/sdfTreeMesh.ts). */
export function previewResolution(raw: unknown): number {
  return Math.max(8, Math.min(SDF_MAX_RESOLUTION, Math.round(num(raw, 64))));
}

export function shapeCount(tree: SdfTree): number {
  if (tree.kind === "op") return tree.children.reduce((n, c) => n + shapeCount(c), 0);
  return tree.kind === "domain" ? shapeCount(tree.child) : 1;
}

export type Line = { text: string; warn: boolean };

/** What the status says about a finished mesh. */
function meshLines(tree: SdfTree, resolution: number, mesh: MeshBuffers): Line[] {
  const shapes = shapeCount(tree);
  if (mesh.count === 0) return [{ text: "The shape is empty", warn: true }];
  const grid = sdfTreeGrid(sdfTreeJobFor(tree, resolution, UV_DENSITY));
  const dims = grid ? ` · grid ${grid.nx} × ${grid.ny} × ${grid.nz}` : "";
  return [
    { text: `${shapes} shape${shapes === 1 ? "" : "s"}${dims}`, warn: false },
    { text: `${mesh.count} vertices, ${(mesh.index?.length ?? 0) / 3} triangles`, warn: false },
  ];
}

/**
 * How the tree is raymarched: "settle" while edited (the mesh replaces it once
 * the tree holds still), "always" (never meshed for display), false not at
 * all. Only when asked and when nothing downstream needs triangles.
 */
export type RaymarchMode = false | "settle" | "always";
export function wantsRaymarch(params: Record<string, unknown>, ctx: { connectedOutputs?: ReadonlySet<string> }): RaymarchMode {
  if (ctx.connectedOutputs?.has("geometry")) return false;
  return params.display === "raymarch" ? "settle" : params.display === "raymarchAlways" ? "always" : false;
}

/**
 * A node's two ways of showing its tree, each cached on what it depends on:
 * the preview mesh on the tree and the mesh settings, the raymarch upload on
 * the tree alone.
 */
export interface Display {
  meshGeometry?: THREE.BufferGeometry;
  /** Signature of the job result written into meshGeometry. */
  meshKey?: string;
  meshLines?: Line[];
  proxy?: THREE.BufferGeometry;
  rm?: SdfRaymarchState;
  rmKey?: string;
  rmOk?: boolean;
  rmLines?: Line[];
  /** When the raymarched tree last changed (performance.now()). */
  changedAt?: number;
  settleTimer?: ReturnType<typeof setTimeout>;
  /** Drawn when nothing is to be shown or meshed (sdfOnlyOutputs). */
  empty?: THREE.BufferGeometry;
}

export function disposeDisplay(d: Display): void {
  d.meshGeometry?.dispose();
  d.proxy?.dispose();
  d.empty?.dispose();
  if (d.settleTimer !== undefined) clearTimeout(d.settleTimer);
  if (d.rm) disposeSdfRaymarchState(d.rm);
}

/** How long a raymarched tree stays unchanged before its mesh replaces the raymarch. */
export const SETTLE_MS = 400;

interface ShowOptions {
  raymarch: RaymarchMode;
  resolution: number;
  nodeId: string;
  /** Export capture: mesh synchronously so the frame is exact. */
  capturing: boolean;
  /** Nothing downstream reads the geometry, only the tree (EvalContext.sdfOnlyOutputs): mesh nothing. */
  treeOnly?: boolean;
}

/** Whether every wire leaving the node's geometry output only reads the SDF it carries. */
export function treeOnly(ctx: EvalContext): boolean {
  return ctx.sdfOnlyOutputs?.has("geometry") === true;
}

export interface Shown {
  geometry: THREE.BufferGeometry;
  /** `geometry` is the raymarch proxy box. */
  raymarched: boolean;
  /** `geometry` is not the tree's mesh (the proxy, or nothing): baking meshes the tree on the spot. */
  standIn: boolean;
  lines: Line[];
}

/**
 * The geometry to draw for `tree`, and whether it is the raymarch proxy.
 * The mesh is computed off the main thread (job "sdfTree"): until the job
 * for the current tree lands, the previous mesh stays on screen — or, in
 * raymarch display, the raymarch does, which the mesh replaces once the tree
 * has settled (SETTLE_MS) and the mesh for it has landed.
 */
export function showTree(d: Display, tree: SdfTree, opts: ShowOptions): Shown {
  const { raymarch, resolution } = opts;
  if (opts.treeOnly) {
    // An inner node of a chain: its geometry is never drawn nor read. Drop the mesh it may hold.
    d.meshGeometry?.dispose();
    d.meshGeometry = undefined;
    d.meshKey = undefined;
    d.meshLines = undefined;
    d.empty ??= emptyMeshBuffersGeometry();
    return { geometry: d.empty, raymarched: false, standIn: true, lines: [{ text: `${shapeCount(tree)} shape${shapeCount(tree) === 1 ? "" : "s"} · passed on as an SDF (not meshed)`, warn: false }] };
  }
  const treeKey = sdfTreeSignature(tree);
  let settled = true;
  if (raymarch) {
    if (d.rmKey !== treeKey) {
      const count = compileSdfTree(tree).count;
      const shapes = shapeCount(tree);
      d.rmOk = count <= MAX_RAYMARCH_RECORDS;
      if (d.rmOk) {
        d.rm ??= createSdfRaymarchState();
        d.proxy ??= new THREE.BufferGeometry();
        const box = uploadSdfTree(d.rm, tree);
        writeProxyBox(d.proxy, box);
        d.rmLines = [{ text: `${shapes} shape${shapes === 1 ? "" : "s"} · raymarched on the GPU`, warn: false }];
        if (!box) d.rmLines.push({ text: "The shape is empty", warn: true });
      } else {
        d.rmLines = [{ text: `Too many shapes to raymarch (${shapes}): showing the mesh`, warn: true }];
      }
      d.rmKey = treeKey;
      d.changedAt = performance.now();
      // Come back once the tree has held still, to start its mesh.
      if (d.settleTimer !== undefined) clearTimeout(d.settleTimer);
      const nodeId = opts.nodeId;
      d.settleTimer = setTimeout(() => {
        d.settleTimer = undefined;
        invalidateNode(nodeId);
      }, SETTLE_MS);
    }
    // "always" never hands over to the mesh (unless the tree is too big to raymarch).
    settled = !d.rmOk || (raymarch === "settle" && performance.now() - (d.changedAt ?? 0) >= SETTLE_MS);
    if (!settled) return { geometry: d.proxy!, raymarched: true, standIn: true, lines: d.rmLines! };
  }
  const signature = `${treeKey}|r${resolution}`;
  // While raymarching, the worker computes the first mesh too: the raymarch stays on screen meanwhile.
  const job = requestJob(opts.nodeId, "sdfTree", signature, () => sdfTreeJobFor(tree, resolution, UV_DENSITY), { sync: opts.capturing, defer: raymarch && d.rmOk === true });
  // A new resolution for the same tree (the slider being dragged) keeps the mesh it had until the new one lands, so the drag shows meshes, not the raymarch.
  const sameTreeMesh = d.meshKey !== undefined && d.meshKey.startsWith(`${treeKey}|`);
  if (raymarch && d.rmOk && !job.fresh && !sameTreeMesh) return { geometry: d.proxy!, raymarched: true, standIn: true, lines: [...d.rmLines!, { text: "Meshing…", warn: false }] };
  d.meshGeometry ??= emptyMeshBuffersGeometry();
  if (job.result && d.meshKey !== job.signature) {
    applyMeshBuffers(d.meshGeometry, job.result);
    d.meshKey = job.signature ?? undefined;
    d.meshLines = meshLines(tree, resolution, job.result);
  }
  const lines = [...(raymarch && d.rmOk ? [{ text: "Settled: showing the mesh (edits raymarch)", warn: false }] : raymarch ? d.rmLines ?? [] : []), ...(d.meshLines ?? [])];
  if (!job.fresh) lines.push({ text: "Meshing…", warn: false });
  return { geometry: d.meshGeometry, raymarched: false, standIn: false, lines };
}

/**
 * While the drawn geometry stands in for the mesh (the raymarch proxy box,
 * or nothing for a node read as an SDF), Freeze (and anything else that
 * bakes the object) gets the tree meshed on the spot instead, at the node's
 * mesh resolution.
 */
export function setTreeBakeSource(mesh: THREE.Mesh, tree: SdfTree, resolution: number, standIn: boolean): void {
  setBakeSource(
    mesh,
    standIn
      ? () => {
          const geometry = emptyMeshBuffersGeometry();
          applyMeshBuffers(geometry, polygonizeSdfTree(sdfTreeJobFor(tree, resolution, UV_DENSITY)));
          return geometry;
        }
      : null,
  );
}

/**
 * Puts `material` in the right state for what the mesh draws: patched and
 * drawn from inside the proxy box when raymarching; untouched, vertex colours
 * on when the mesh has them, otherwise. Once a node has raymarched its state
 * stays bound, carrying its uniforms (see bindRaymarch for why).
 */
export function applyLook(mesh: THREE.Mesh, material: THREE.Material, d: Display, raymarched: boolean): void {
  if (d.rm) bindRaymarch(material, d.rm, raymarched);
  const side = raymarched ? THREE.BackSide : THREE.FrontSide;
  const vertexColors = !raymarched && mesh.geometry.getAttribute("color") !== undefined;
  if (material.side !== side || material.vertexColors !== vertexColors) {
    material.side = side;
    material.vertexColors = vertexColors;
    material.needsUpdate = true;
  }
  material.shadowSide = raymarched ? THREE.BackSide : null;
  setShadowMaterials(mesh, d, raymarched);
}

function setShadowMaterials(mesh: THREE.Mesh, d: Display, raymarched: boolean): void {
  mesh.customDepthMaterial = raymarched && d.rm ? d.rm.depthMaterial : undefined;
  mesh.customDistanceMaterial = raymarched && d.rm ? d.rm.distanceMaterial : undefined;
}

/**
 * What a node shows given its Material input: the material to draw with
 * (null: the node's own), the tree to show (uncoloured when the material
 * should not be tinted by the shapes), and whether it may raymarch at all.
 */
export function sdfLook(
  slot: SdfMaterialSlot,
  value: unknown,
  params: Record<string, unknown>,
  tree: SdfTree,
): { material: THREE.Material | null; tree: SdfTree; raymarch: boolean; lines: Line[] } {
  const wired: WiredSdfMaterial | null = wiredSdfMaterial(slot, value);
  if (!wired) return { material: null, tree, raymarch: true, lines: [] };
  return {
    material: wired.material,
    tree: sdfMaterialTints(params) ? tree : withoutSdfColors(tree),
    raymarch: wired.raymarch,
    lines: wired.raymarch ? [] : [{ text: "Shader material: shown as a mesh (it can't be raymarched)", warn: false }],
  };
}

// ============================================================ SDF Shape

interface ShapeState {
  mesh: THREE.Mesh;
  material: THREE.MeshStandardMaterial;
  /** The node's copy of a wired Material, drawn instead of `material`. */
  wired: SdfMaterialSlot;
  display: Display;
  signature?: string;
  tree?: SdfTree;
}

const shapeStates = createNodeCache<ShapeState>((s) => {
  s.material.dispose();
  disposeSdfMaterialSlot(s.wired);
  disposeDisplay(s.display);
});

export const SHAPE_LABELS: Record<SdfShapeKind, string> = {
  sphere: "Sphere",
  box: "Box",
  cylinder: "Cylinder",
  capsule: "Capsule",
  torus: "Torus",
  cone: "Cone",
  ellipsoid: "Ellipsoid",
  roundCone: "Round Cone",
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
      case "roundCone":
        // Height runs centre to centre of the two end spheres.
        return [r, half, Math.max(0, p.radius2)];
    }
  })();
  return { kind: "shape", shape, size, round: Math.max(0, p.round), matrix: SDF_IDENTITY, color: p.color };
}

export const SDF_SHAPE_NODE: NodeDefinition = {
  type: "volume/sdf-shape",
  label: "SDF Shape",
  category: "volume",
  pure: true,
  sdfSource: true,
  inputs: [
    { id: "matrix", label: "Matrix", type: "matrix" },
    { id: "radius", label: "Radius", type: "value" },
    { id: "size", label: "Size", type: "vector" },
    { id: "round", label: "Rounding", type: "value" },
    { id: "color", label: "Color", type: "color" },
    SDF_MATERIAL_INPUT,
  ],
  outputs: [
    { id: "geometry", label: "SDF", type: "geometry" },
    { id: "matrix", label: "Matrix", type: "matrix" },
  ],
  defaultParams: {
    ...SDF_MATERIAL_DEFAULTS,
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
  newNodeParams: NEW_NODE_PARAMS,
  paramFields: [],
  dynamicParamFields: (instance: NodeInstance) => [
    { id: "shape", label: "Shape", kind: "select", options: [...SDF_SHAPES], optionLabels: SDF_SHAPES.map((s) => SHAPE_LABELS[s]) },
    { id: "radius", label: "Radius", kind: "number", step: 0.01, showIf: { shape: ["sphere", "cylinder", "capsule", "torus", "cone", "roundCone"] } },
    { id: "radius2", label: "Tube / Top Radius", kind: "number", step: 0.01, showIf: { shape: ["torus", "cone", "roundCone"] } },
    { id: "height", label: "Height", kind: "number", step: 0.01, showIf: { shape: ["cylinder", "capsule", "cone", "roundCone"] } },
    { id: "size", label: "Size", kind: "vector", step: 0.01, showIf: { shape: ["box", "ellipsoid"] } },
    { id: "round", label: "Rounding", kind: "number", step: 0.005, showIf: { shape: ["box", "cylinder", "cone"] } },
    { id: "color", label: "Color", kind: "color", group: "Surface" },
    { id: "paint", label: "Paint (off: carve without colouring)", kind: "boolean", group: "Surface" },
    ...SDF_MATERIAL_FIELDS,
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
    let tree = shapeTree(shape, {
      radius: num(param("radius"), 0.5),
      radius2: num(param("radius2"), 0.15),
      height: num(param("height"), 1),
      size: [sizeVec.x, sizeVec.y, sizeVec.z],
      round: num(param("round"), 0.05),
      color,
    });

    let state = shapeStates.get(ctx.nodeId);
    if (!state) {
      const material = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.55, metalness: 0 });
      const mesh = createModifierMesh();
      mesh.geometry.dispose();
      mesh.material = material;
      state = { mesh, material, wired: {}, display: {} };
      shapeStates.set(ctx.nodeId, state);
    }
    // Same content: keep handing out the tree downstream already holds.
    const signature = sdfTreeSignature(tree);
    if (state.signature === signature) tree = state.tree!;
    else {
      state.signature = signature;
      state.tree = tree;
    }

    // The transform lives on the object: moving the shape never re-meshes or re-uploads it.
    const look = sdfLook(state.wired, inputs.material, params, tree);
    const shown = showTree(state.display, look.tree, { raymarch: look.raymarch ? wantsRaymarch(params, ctx) : false, resolution: previewResolution(params.resolution), nodeId: ctx.nodeId, capturing: ctx.capturing === true, treeOnly: treeOnly(ctx) });
    statuses.set(ctx.nodeId, [...look.lines, ...shown.lines]);
    const mesh = state.mesh;
    mesh.geometry = shown.geometry;
    const material = look.material ?? state.material;
    mesh.material = material;
    applyLook(mesh, material, state.display, shown.raymarched);
    setTreeBakeSource(mesh, look.tree, previewResolution(params.resolution), shown.standIn);
    if (ctx.nodeId !== ctx.liveEditNodeId) {
      mesh.matrixAutoUpdate = false;
      mesh.matrix.copy(composeNativeMatrix(inputs.matrix, params.location, params.rotation, params.scale, params));
    }
    mesh.userData = { nodeId: ctx.nodeId, sdfTree: tree };
    return primitiveOutputs(mesh);
  },
};

// ============================================================ SDF Combine (volume/sdf-csg)

export interface CsgState {
  mesh?: THREE.Mesh;
  display: Display;
  signature?: string;
  tree?: SdfTree;
  /**
   * The material drawn while raymarching: a copy of A's, since A's own is
   * A's node's business (it may be bound to that node's raymarch state).
   */
  rmMaterial?: THREE.Material;
  rmSource?: THREE.Material;
  /**
   * In mesh display, a copy of A's material with vertex colours switched to
   * match our mesh, when A's says otherwise (A's flag follows A's own mesh,
   * and an inner A meshes nothing: see sdfOnlyOutputs).
   */
  colorMaterial?: THREE.Material;
  colorSource?: THREE.Material;
  /** The node's copy of a wired Material (SDF Combine), drawn instead of A's. */
  wired?: SdfMaterialSlot;
}

const csgStates = createNodeCache<CsgState>((s) => {
  disposeDisplay(s.display);
  s.rmMaterial?.dispose();
  s.colorMaterial?.dispose();
  if (s.wired) disposeSdfMaterialSlot(s.wired);
});

const OTHER_INPUTS = ["b", "c", "d"] as const;

export const SDF_CSG_NODE: NodeDefinition = {
  type: "volume/sdf-csg",
  label: "SDF Combine",
  category: "volume",
  pure: true,
  sdfSource: true,
  inputs: [
    { id: "geometry", label: "A", type: "geometry", owns: true, readsSdf: true },
    { id: "b", label: "B", type: "geometry", owns: true, readsSdf: true },
    { id: "c", label: "C", type: "geometry", owns: true, readsSdf: true },
    { id: "d", label: "D", type: "geometry", owns: true, readsSdf: true },
    { id: "blend", label: "Blend", type: "value" },
    SDF_MATERIAL_INPUT,
  ],
  outputs: [
    { id: "geometry", label: "SDF", type: "geometry" },
    { id: "matrix", label: "Matrix", type: "matrix" },
  ],
  defaultParams: { operation: "union", blend: 0.1, ...SDF_MATERIAL_DEFAULTS, ...PREVIEW_DEFAULTS },
  newNodeParams: NEW_NODE_PARAMS,
  paramFields: [],
  dynamicParamFields: (instance: NodeInstance) => [
    { id: "operation", label: "Operation", kind: "select", options: [...SDF_TREE_OPS], optionLabels: ["Union (A + B + …)", "Subtract (A − B − …)", "Intersect (A ∩ B ∩ …)"] },
    { id: "blend", label: "Blend", kind: "number", step: 0.01 },
    ...SDF_MATERIAL_FIELDS,
    ...PREVIEW_FIELDS,
    ...statusFields(instance.id),
  ],
  evaluate: (inputs, params, ctx) => {
    const a = inputs.geometry;
    const aTree = readSdfTreeOrGrid(a, { base: true });
    if (!(a instanceof THREE.Object3D)) {
      statuses.set(ctx.nodeId, [{ text: "Connect an SDF Shape (or another SDF Combine) to A", warn: false }]);
      return { geometry: null, matrix: new THREE.Matrix4() };
    }
    const aMesh = findFirstMesh(a);
    if (!aTree || !aMesh) {
      statuses.set(ctx.nodeId, [{ text: "A is not an SDF: wire an SDF node, or a mesh through Mesh to SDF", warn: true }]);
      return primitiveOutputs(a);
    }

    const notes: Line[] = [];
    const opRaw = String(params.operation ?? "union");
    const op = ((SDF_TREE_OPS as readonly string[]).includes(opRaw) ? opRaw : "union") as SdfTreeOp;
    const blend = Math.max(0, num(inputs.blend ?? params.blend, 0.1));

    // Every other input, brought into A's local frame.
    const toA = worldMatrixOf(aMesh).invert();
    const children: SdfTree[] = [aTree];
    for (const id of OTHER_INPUTS) {
      const value = inputs[id];
      if (!(value instanceof THREE.Object3D)) continue;
      const tree = readSdfTreeOrGrid(value);
      const mesh = findFirstMesh(value);
      if (!tree || !mesh) {
        notes.push({ text: `${id.toUpperCase()} is not an SDF: ignored (meshes go through Mesh to SDF)`, warn: true });
        continue;
      }
      const m = toA.clone().multiply(worldMatrixOf(mesh));
      children.push(transformSdfTree(tree, m.elements));
    }
    if (children.length === 1) notes.push({ text: "Connect B to combine: passing A through", warn: false });

    const tree: SdfTree = children.length > 1 ? { kind: "op", op, blend, children } : aTree;
    return emitTree(csgStates, ctx, params, a, aMesh, tree, notes, inputs.material);
  },
};

/**
 * Hands `tree` back on A's object, the way every SDF node that takes an input
 * does (SDF Combine, the domain nodes): the tree's own identity kept while its
 * content is unchanged, shown as a mesh or raymarched (with a copy of A's
 * material, so A's own is never patched), A's pose kept.
 */
export function emitTree(
  states: ReturnType<typeof createNodeCache<CsgState>>,
  ctx: EvalContext,
  params: Record<string, unknown>,
  a: THREE.Object3D,
  aMesh: THREE.Mesh,
  fresh: SdfTree,
  notes: Line[],
  /** A Material wired into the node: drawn instead of A's (SDF Combine). */
  materialInput?: unknown,
): Record<string, unknown> {
  let state = states.get(ctx.nodeId);
  if (!state) states.set(ctx.nodeId, (state = { display: {} }));
  let tree = fresh;
  const signature = sdfTreeSignature(tree);
  // Same content: hand back the tree downstream already holds.
  if (state.signature === signature) tree = state.tree!;
  else {
    state.signature = signature;
    state.tree = tree;
  }

  const look = sdfLook((state.wired ??= {}), materialInput, params, tree);
  const shown = showTree(state.display, look.tree, { raymarch: look.raymarch ? wantsRaymarch(params, ctx) : false, resolution: previewResolution(params.resolution), nodeId: ctx.nodeId, capturing: ctx.capturing === true, treeOnly: treeOnly(ctx) });
  statuses.set(ctx.nodeId, [...notes, ...look.lines, ...shown.lines]);
  if (!state.mesh) state.mesh = createModifierMesh(shown.geometry);

  // Our own material only when A's can't be passed on as it is: a wired
  // Material, a raymarch patch, or vertex colours that disagree with our mesh.
  let material: THREE.Material | undefined;
  const source = Array.isArray(aMesh.material) ? aMesh.material[0] : aMesh.material;
  if (look.material) {
    material = look.material;
  } else if (shown.raymarched) {
    if (!state.rmMaterial || state.rmSource !== source) {
      state.rmMaterial?.dispose();
      state.rmMaterial = source ? source.clone() : new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.55 });
      state.rmSource = source;
    }
    material = state.rmMaterial;
  } else if (source && source.vertexColors !== (shown.geometry.getAttribute("color") !== undefined)) {
    if (!state.colorMaterial || state.colorSource !== source) {
      state.colorMaterial?.dispose();
      state.colorMaterial = source.clone();
      state.colorSource = source;
    }
    material = state.colorMaterial;
  }
  const out = emitModifiedMesh(state.mesh, { inputObj: a, srcMesh: aMesh, geometry: shown.geometry, nodeId: ctx.nodeId, material });
  // applyLook sets the vertex colours from our mesh.
  if (material) applyLook(state.mesh, material, state.display, shown.raymarched);
  // A's material is passed on untouched; only the shadow passes are ours to reset.
  else setShadowMaterials(state.mesh, state.display, false);
  // emitModifiedMesh copied A's userData, A's tree included: ours replaces it.
  state.mesh.userData.sdfTree = tree;
  delete state.mesh.userData.sdfGrid;
  setTreeBakeSource(state.mesh, look.tree, previewResolution(params.resolution), shown.standIn);
  return out;
}

/** Per-node state of a node that emits through emitTree. */
export function createTreeStates() {
  return createNodeCache<CsgState>((s) => {
    disposeDisplay(s.display);
    s.rmMaterial?.dispose();
    s.colorMaterial?.dispose();
    if (s.wired) disposeSdfMaterialSlot(s.wired);
  });
}

export const SDF_TREE_NODES: NodeDefinition[] = [SDF_SHAPE_NODE, SDF_CSG_NODE];
