import * as THREE from "three";
import type { NodeDefinition, NodeInstance } from "../types";
import { createNodeCache } from "../nodeCaches";
import { readSkeleton, type SkeletonData } from "../ik/skeletonEdit";
import { SDF_IDENTITY, sdfTreeSignature, type SdfTree } from "../mesh/sdfTree";
import type { Vec3 } from "../mesh/sdfGrid";
import { createModifierMesh, primitiveOutputs } from "./object";
import { composeNativeMatrix } from "./transform";
import { asRgb } from "./blobElements";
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
 * other SDF nodes. The quad mesh and the rig come in later phases.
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

interface SkinGraphState {
  mesh: THREE.Mesh;
  material: THREE.MeshStandardMaterial;
  display: Display;
  signature?: string;
  tree?: SdfTree;
}

const states = createNodeCache<SkinGraphState>((s) => {
  s.material.dispose();
  disposeDisplay(s.display);
});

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
    { id: "blend", label: "Blend", kind: "number", step: 0.005 },
    { id: "symmetry", label: "Symmetry (mirror X)", kind: "boolean" },
    { id: "color", label: "Color", kind: "color", group: "Surface" },
    { id: "location", label: "Location", kind: "vector", group: "Transform" },
    { id: "rotation", label: "Rotation (°)", kind: "vector", step: 1, degrees: true, group: "Transform" },
    { id: "scale", label: "Scale", kind: "vector", group: "Transform" },
    ...PREVIEW_FIELDS,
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
    const blendRaw = inputs.blend !== undefined && inputs.blend !== null ? inputs.blend : params.blend;
    const colorRaw = inputs.color !== undefined && inputs.color !== null ? inputs.color : params.color;
    let tree = skinGraphTree(data, radii, {
      blend: num(blendRaw, 0.05),
      symmetry: Boolean(params.symmetry),
      color: asRgb(colorRaw) ?? [0.85, 0.83, 0.8],
    });

    let state = states.get(ctx.nodeId);
    if (!state) {
      const material = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.55, metalness: 0 });
      const mesh = createModifierMesh();
      mesh.geometry.dispose();
      mesh.material = material;
      state = { mesh, material, display: {} };
      states.set(ctx.nodeId, state);
    }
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
