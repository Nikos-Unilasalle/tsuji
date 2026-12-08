import * as THREE from "three";
import type { NodeDefinition, NodeInstance } from "../types";
import { createNodeCache } from "../nodeCaches";
import { readSkeleton, type SkeletonData } from "../ik/skeletonEdit";
import { SDF_IDENTITY, sdfTreeSignature, type SdfTree } from "../mesh/sdfTree";
import type { Vec3 } from "../mesh/sdfGrid";
import { createModifierMesh, primitiveOutputs } from "./object";
import { composeNativeMatrix } from "./transform";
import { asRgb } from "./blobElements";
import { setBakeSource } from "../bakeGeometry";
import { quadMeshToBufferGeometry, type PolyMesh } from "../quadMesh";
import { catmullClarkQuadMesh } from "../mesh/subdivide";
import { mirrorSkeletonX, skinQuadCage, type SkinCap } from "../mesh/skinQuads";
import {
  applyLook,
  disposeDisplay,
  NEW_NODE_PARAMS,
  num,
  PREVIEW_DEFAULTS,
  PREVIEW_FIELDS,
  previewResolution,
  setTreeBakeSource,
  showTree,
  statuses,
  statusFields,
  wantsRaymarch,
  type Display,
} from "./sdfTreeNodes";

/*
 * Skin Graph — phase 1 of docs/skin-graph-plan.md.
 *
 * Modelling by skeleton, Dust3D / Blender Skin modifier style: joints (the
 * Skeleton node's own data — pointsList, parents, names — edited with the
 * same viewport tools) each carry a radius, and the surface is what those
 * balls sweep along the bones. Phase 1 builds it as an SDF tree: one round
 * cone per bone (a ball at each end and the cone tangent to both), a ball
 * for a joint with no bone, all in one smooth union. It travels like any
 * SDF node's output, so it raymarches while edited and combines with the
 * other SDF nodes. Phase 2 adds the Mesh output: a quad cage built from the
 * same joints (mesh/skinQuads.ts), Catmull-Clark subdivided. The rig comes
 * in a later phase.
 */

export const SKIN_GRAPH_NODE_TYPE = "volume/skin-graph";

/** Smallest radius a joint may have: a zero ball would leave a hole in the chain. */
const MIN_RADIUS = 1e-3;
const DEFAULT_RADIUS = 0.1;

/** Radius per joint: the stored list, padded with the last value (or the default), never below MIN_RADIUS. */
export function readRadii(raw: unknown, count: number): number[] {
  const list = Array.isArray(raw) ? raw.map((v) => Number(v)) : [];
  const out: number[] = [];
  let last = DEFAULT_RADIUS;
  for (let i = 0; i < count; i++) {
    const v = list[i];
    if (Number.isFinite(v)) last = v;
    out.push(Math.max(MIN_RADIUS, Number.isFinite(v) ? v : last));
  }
  return out;
}

const UP = new THREE.Vector3(0, 1, 0);

/** The round cone from ball (a, ra) to ball (b, rb): its own +Y runs from a to b. */
function boneShape(a: THREE.Vector3, ra: number, b: THREE.Vector3, rb: number, color: Vec3 | null): SdfTree {
  const along = b.clone().sub(a);
  const length = along.length();
  const turn = length > 1e-9 ? new THREE.Quaternion().setFromUnitVectors(UP, along.divideScalar(length)) : new THREE.Quaternion();
  const m = new THREE.Matrix4().compose(a.clone().add(b).multiplyScalar(0.5), turn, new THREE.Vector3(1, 1, 1));
  return { kind: "shape", shape: "roundCone", size: [ra, length / 2, rb], round: 0, matrix: [...m.elements], color };
}

function ballShape(at: THREE.Vector3, r: number, color: Vec3 | null): SdfTree {
  const m = new THREE.Matrix4().makeTranslation(at.x, at.y, at.z);
  return { kind: "shape", shape: "sphere", size: [r, 0, 0], round: 0, matrix: [...m.elements], color };
}

export interface SkinGraphOptions {
  /** Smooth-min radius between bones, in the node's units. */
  blend: number;
  /** Mirror across the node's X = 0 plane, keeping the side the joints are on. */
  symmetry: boolean;
  color: Vec3 | null;
}

/** The surface of a skeleton with radii, as an SDF tree in the skeleton's frame. */
export function skinGraphTree(data: SkeletonData, radii: readonly number[], opts: SkinGraphOptions): SdfTree {
  const parts: SdfTree[] = [];
  const boned = new Set<number>();
  data.parents.forEach((parent, i) => {
    if (parent < 0) return;
    parts.push(boneShape(data.points[parent], radii[parent], data.points[i], radii[i], opts.color));
    boned.add(parent).add(i);
  });
  // A joint no bone reaches (a lone root) is still a ball.
  data.points.forEach((p, i) => {
    if (!boned.has(i)) parts.push(ballShape(p, radii[i], opts.color));
  });
  const body: SdfTree = parts.length === 1 ? parts[0] : { kind: "op", op: "union", blend: Math.max(0, opts.blend), children: parts };
  return opts.symmetry ? { kind: "domain", domain: "mirror", params: [0, 0], matrix: SDF_IDENTITY, child: body } : body;
}

// ---------------------------------------------------------------- node

export const SKIN_OUTPUTS = ["mesh", "sdf"] as const;
export type SkinOutput = (typeof SKIN_OUTPUTS)[number];

interface SkinGraphState {
  mesh: THREE.Mesh;
  material: THREE.MeshStandardMaterial;
  display: Display;
  signature?: string;
  tree?: SdfTree;
  /** Mesh output: its own plain material (no vertex colours) and the geometry built for `quadKey`. */
  quadMaterial?: THREE.MeshStandardMaterial;
  quadGeometry?: THREE.BufferGeometry;
  quadKey?: string;
  quadLines?: { text: string; warn: boolean }[];
}

const states = createNodeCache<SkinGraphState>((s) => {
  s.material.dispose();
  s.quadMaterial?.dispose();
  s.quadGeometry?.dispose();
  disposeDisplay(s.display);
});

export interface SkinMeshOptions {
  sides: number;
  subdiv: number;
  cap: SkinCap;
  symmetry: boolean;
}

/** The Mesh output: the quad cage of the joints (mirrored first when symmetric), subdivided. */
export function skinGraphMesh(data: SkeletonData, radii: readonly number[], opts: SkinMeshOptions): { mesh: PolyMesh; cageFaces: number; warnings: string[] } {
  const src = opts.symmetry ? mirrorSkeletonX(data.points, data.parents, radii) : { points: data.points, parents: data.parents, radii: [...radii] };
  const subdiv = Math.max(0, Math.min(4, Math.round(opts.subdiv)));
  const { mesh: cage, warnings } = skinQuadCage(src.points, src.parents, src.radii, { sides: opts.sides, cap: opts.cap, fitLimit: subdiv > 0 });
  const mesh = subdiv > 0 ? catmullClarkQuadMesh(cage, subdiv) : cage;
  mesh.shading = "smooth";
  return { mesh, cageFaces: cage.faces.length, warnings };
}

export const SKIN_GRAPH_NODE: NodeDefinition = {
  type: SKIN_GRAPH_NODE_TYPE,
  label: "Skin Graph",
  category: "volume",
  pure: true,
  sdfSource: true,
  inputs: [
    { id: "matrix", label: "Matrix", type: "matrix" },
    { id: "blend", label: "Blend", type: "value" },
    { id: "color", label: "Color", type: "color" },
  ],
  outputs: [
    { id: "geometry", label: "SDF", type: "geometry" },
    { id: "matrix", label: "Matrix", type: "matrix" },
  ],
  defaultParams: {
    // A short limb to start from; the viewport grows it (A adds a joint, D deletes).
    output: "mesh",
    sides: 4,
    subdiv: 2,
    cap: "round",
    pointsList: [new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0.5, 0)],
    parents: [-1, 0],
    names: ["Joint 1", "Joint 2"],
    radii: [0.2, 0.12],
    blend: 0.05,
    symmetry: false,
    color: "#d9d4cc",
    location: new THREE.Vector3(0, 0, 0),
    rotation: new THREE.Vector3(0, 0, 0),
    scale: new THREE.Vector3(1, 1, 1),
    ...PREVIEW_DEFAULTS,
  },
  newNodeParams: NEW_NODE_PARAMS,
  paramFields: [],
  dynamicParamFields: (instance: NodeInstance) => [
    { id: "output", label: "Output", kind: "select", options: [...SKIN_OUTPUTS], optionLabels: ["Mesh (quads, subdivided)", "SDF"] },
    { id: "sides", label: "Sides", kind: "number", step: 1, showIf: { output: ["mesh"] } },
    { id: "subdiv", label: "Subdivisions", kind: "number", step: 1, showIf: { output: ["mesh"] } },
    { id: "cap", label: "Ends", kind: "select", options: ["round", "flat"], optionLabels: ["Round", "Flat"], showIf: { output: ["mesh"] } },
    { id: "blend", label: "Blend", kind: "number", step: 0.005, showIf: { output: ["sdf"] } },
    { id: "symmetry", label: "Symmetry (mirror X)", kind: "boolean" },
    { id: "color", label: "Color", kind: "color", group: "Surface" },
    { id: "location", label: "Location", kind: "vector", group: "Transform" },
    { id: "rotation", label: "Rotation (°)", kind: "vector", step: 1, degrees: true, group: "Transform" },
    { id: "scale", label: "Scale", kind: "vector", group: "Transform" },
    ...(instance.params.output === "sdf" ? PREVIEW_FIELDS : []),
    ...statusFields(instance.id),
  ],
  evaluate: (inputs, params, ctx) => {
    const data = readSkeleton(params);
    if (data.points.length === 0) {
      data.points.push(new THREE.Vector3());
      data.parents.push(-1);
      data.names.push("Joint 1");
    }
    const radii = readRadii(params.radii, data.points.length);
    if (params.output !== "sdf") return evaluateMesh(data, radii, inputs, params, ctx);
    const blendRaw = inputs.blend !== undefined && inputs.blend !== null ? inputs.blend : params.blend;
    const colorRaw = inputs.color !== undefined && inputs.color !== null ? inputs.color : params.color;
    let tree = skinGraphTree(data, radii, {
      blend: num(blendRaw, 0.05),
      symmetry: Boolean(params.symmetry),
      color: asRgb(colorRaw) ?? [0.85, 0.83, 0.8],
    });

    const state = stateFor(ctx.nodeId);
    // Same content: keep handing out the tree downstream already holds.
    const signature = sdfTreeSignature(tree);
    if (state.signature === signature) tree = state.tree!;
    else {
      state.signature = signature;
      state.tree = tree;
    }

    const resolution = previewResolution(params.resolution);
    const shown = showTree(state.display, tree, {
      raymarch: wantsRaymarch(params, ctx),
      resolution,
      nodeId: ctx.nodeId,
      capturing: ctx.capturing === true,
      treeOnly: ctx.sdfOnlyOutputs?.has("geometry") === true,
    });
    statuses.set(ctx.nodeId, shown.lines);
    const mesh = state.mesh;
    mesh.material = state.material;
    mesh.geometry = shown.geometry;
    applyLook(mesh, state.material, state.display, shown.raymarched);
    setTreeBakeSource(mesh, tree, resolution, shown.standIn);
    if (ctx.nodeId !== ctx.liveEditNodeId) {
      mesh.matrixAutoUpdate = false;
      mesh.matrix.copy(composeNativeMatrix(inputs.matrix, params.location, params.rotation, params.scale, params));
    }
    mesh.userData = { nodeId: ctx.nodeId, sdfTree: tree };
    return primitiveOutputs(mesh);
  },
};

function stateFor(nodeId: string): SkinGraphState {
  let state = states.get(nodeId);
  if (!state) {
    const material = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.55, metalness: 0 });
    const mesh = createModifierMesh();
    mesh.geometry.dispose();
    mesh.material = material;
    state = { mesh, material, display: {} };
    states.set(nodeId, state);
  }
  return state;
}

function evaluateMesh(
  data: SkeletonData,
  radii: number[],
  inputs: Record<string, unknown>,
  params: Record<string, unknown>,
  ctx: Parameters<NodeDefinition["evaluate"]>[2],
): Record<string, unknown> {
  const state = stateFor(ctx.nodeId);
  const opts: SkinMeshOptions = {
    sides: Math.round(num(params.sides, 4)),
    subdiv: Math.round(num(params.subdiv, 2)),
    cap: params.cap === "flat" ? "flat" : "round",
    symmetry: Boolean(params.symmetry),
  };
  const key = JSON.stringify([data.points.map((p) => [p.x, p.y, p.z]), data.parents, radii, opts]);
  if (state.quadKey !== key || !state.quadGeometry) {
    const built = skinGraphMesh(data, radii, opts);
    state.quadGeometry?.dispose();
    state.quadGeometry = quadMeshToBufferGeometry(built.mesh, "smooth");
    state.quadKey = key;
    state.quadLines = [
      { text: `${built.cageFaces} cage faces · ${built.mesh.faces.length} after subdivision`, warn: false },
      ...built.warnings.map((text) => ({ text: `${text} — the SDF output handles it`, warn: true })),
    ];
  }
  statuses.set(ctx.nodeId, state.quadLines ?? []);
  // The SDF display may have held a raymarch; drop it for the plain mesh.
  disposeDisplay(state.display);
  state.display = {};
  state.signature = undefined;
  state.tree = undefined;

  const colorRaw = inputs.color !== undefined && inputs.color !== null ? inputs.color : params.color;
  const rgb = asRgb(colorRaw) ?? [0.85, 0.83, 0.8];
  state.quadMaterial ??= new THREE.MeshStandardMaterial({ roughness: 0.55, metalness: 0 });
  state.quadMaterial.color.setRGB(rgb[0], rgb[1], rgb[2]);

  const mesh = state.mesh;
  mesh.geometry = state.quadGeometry;
  mesh.material = state.quadMaterial;
  mesh.customDepthMaterial = undefined;
  mesh.customDistanceMaterial = undefined;
  setBakeSource(mesh, null);
  if (ctx.nodeId !== ctx.liveEditNodeId) {
    mesh.matrixAutoUpdate = false;
    mesh.matrix.copy(composeNativeMatrix(inputs.matrix, params.location, params.rotation, params.scale, params));
  }
  mesh.userData = { nodeId: ctx.nodeId };
  return primitiveOutputs(mesh);
}
