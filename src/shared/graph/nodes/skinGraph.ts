import * as THREE from "three";
import type { NodeDefinition, NodeInstance } from "../types";
import { createNodeCache } from "../nodeCaches";
import { readSkeleton, type SkeletonData } from "../ik/skeletonEdit";
import { SDF_IDENTITY, sdfTreeSignature, type SdfTree } from "../mesh/sdfTree";
import type { Vec3 } from "../mesh/sdfGrid";
import { ballShape, boneShape } from "../mesh/sdfBones";
import { createModifierMesh, primitiveOutputs } from "./object";
import { composeNativeMatrix } from "./transform";
import { asRgb } from "./blobElements";
import { setBakeSource } from "../bakeGeometry";
import { quadMeshToBufferGeometry, type PolyMesh } from "../quadMesh";
import { catmullClarkQuadMesh } from "../mesh/subdivide";
import { mirrorPoseX, mirrorSkeletonX, packSkinWeights, skinQuadCage, subdivideWeights, type BoneWeights, type SkinCap } from "../mesh/skinQuads";
import { publishRig, type CarriedSkinWeights } from "../ik/skinning";
import { asVector3 } from "./transform";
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
 * same joints (mesh/skinQuads.ts), Catmull-Clark subdivided. Phase 3 makes
 * it a rig: the Rig output publishes the joints (RigData) and the mesh
 * carries skin weights made with it (geometry.userData.skinWeights), which a
 * Skin wired to both takes instead of weighing by distance. Pose mode is the
 * Skeleton node's: the rest is kept in `restPoints` and the body is always
 * built from it, while the joints pose the rig.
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
  /** Rig output: draws nothing, carries userData.rig. */
  rig: THREE.Group;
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

/** The joints the rig publishes: the node's own, or with symmetry the mirrored set the body is built on. */
export function skinGraphRig(
  data: SkeletonData,
  rest: readonly THREE.Vector3[],
  radii: readonly number[],
  symmetry: boolean,
): { parents: number[]; rest: THREE.Vector3[]; pose: THREE.Vector3[]; names: string[] } {
  if (!symmetry) return { parents: [...data.parents], rest: rest.map((p) => p.clone()), pose: data.points.map((p) => p.clone()), names: [...data.names] };
  const m = mirrorSkeletonX(rest, data.parents, radii);
  return {
    parents: m.parents,
    rest: m.points,
    pose: mirrorPoseX(data.points, m.layout),
    names: m.layout.source.map((i, k) => (k < rest.length ? data.names[i] : `${data.names[i]} (mirror)`)),
  };
}

/**
 * The Mesh output: the quad cage of the joints (mirrored first when
 * symmetric), subdivided, with its skin weights per mesh vertex for the rig
 * skinGraphRig publishes (same joint order).
 */
export function skinGraphMesh(
  data: SkeletonData,
  radii: readonly number[],
  opts: SkinMeshOptions,
): { mesh: PolyMesh; cageFaces: number; warnings: string[]; weights: BoneWeights[]; parents: number[] } {
  const src = opts.symmetry ? mirrorSkeletonX(data.points, data.parents, radii) : { points: data.points, parents: data.parents, radii: [...radii] };
  const subdiv = Math.max(0, Math.min(4, Math.round(opts.subdiv)));
  const { mesh: cage, warnings, weights: cageWeights } = skinQuadCage(src.points, src.parents, src.radii, { sides: opts.sides, cap: opts.cap, fitLimit: subdiv > 0 });
  const mesh = subdiv > 0 ? catmullClarkQuadMesh(cage, subdiv) : cage;
  mesh.shading = "smooth";
  return { mesh, cageFaces: cage.faces.length, warnings, weights: subdivideWeights(cage, cageWeights, subdiv), parents: [...src.parents] };
}

// ---------------------------------------------------------------- templates

interface SkinTemplate {
  label: string;
  joints: { name: string; at: [number, number, number]; radius: number; parent: number }[];
  symmetry: boolean;
  color: string;
}

/**
 * Bodies to start from (the Template field). Joints off X = 0 are one side
 * only: symmetry makes the other. Stored as plain {x, y, z} so the preset a
 * pick writes shares no Vector3 with anything else.
 */
export const SKIN_TEMPLATES: Record<string, SkinTemplate> = {
  limb: {
    label: "Limb",
    joints: [
      { name: "Joint 1", at: [0, 0, 0], radius: 0.2, parent: -1 },
      { name: "Joint 2", at: [0, 0.5, 0], radius: 0.12, parent: 0 },
    ],
    symmetry: false,
    color: "#d9d4cc",
  },
  trex: {
    // Big round head, chubby body, stubby legs, tiny arms, a tail to balance.
    label: "Cute T-rex",
    joints: [
      { name: "Hips", at: [0, 0.75, 0], radius: 0.34, parent: -1 },
      { name: "Chest", at: [0, 0.98, 0.38], radius: 0.32, parent: 0 },
      { name: "Neck", at: [0, 1.3, 0.6], radius: 0.19, parent: 1 },
      { name: "Head", at: [0, 1.58, 0.72], radius: 0.36, parent: 2 },
      { name: "Snout", at: [0, 1.48, 1.08], radius: 0.24, parent: 3 },
      { name: "Tail 1", at: [0, 0.72, -0.5], radius: 0.24, parent: 0 },
      { name: "Tail 2", at: [0, 0.6, -0.92], radius: 0.14, parent: 5 },
      { name: "Tail Tip", at: [0, 0.52, -1.28], radius: 0.05, parent: 6 },
      { name: "Knee", at: [0.36, 0.42, 0.18], radius: 0.17, parent: 0 },
      { name: "Ankle", at: [0.38, 0.12, 0.06], radius: 0.1, parent: 8 },
      { name: "Toes", at: [0.38, 0.07, 0.32], radius: 0.09, parent: 9 },
      { name: "Elbow", at: [0.36, 0.92, 0.68], radius: 0.06, parent: 1 },
      { name: "Hand", at: [0.36, 0.84, 0.86], radius: 0.045, parent: 11 },
    ],
    symmetry: true,
    color: "#8fd18a",
  },
  elephant: {
    // A body fatter than its legs are long, four straight legs side by side, a trunk.
    label: "Elephant",
    joints: [
      { name: "Hips", at: [0, 1.6, -0.55], radius: 0.5, parent: -1 },
      { name: "Belly", at: [0, 1.6, 0.05], radius: 0.58, parent: 0 },
      { name: "Chest", at: [0, 1.7, 0.6], radius: 0.52, parent: 1 },
      { name: "Head", at: [0, 2.05, 1.1], radius: 0.36, parent: 2 },
      { name: "Trunk 1", at: [0, 1.75, 1.47], radius: 0.15, parent: 3 },
      { name: "Trunk 2", at: [0, 1.25, 1.6], radius: 0.1, parent: 4 },
      { name: "Trunk Tip", at: [0, 0.75, 1.55], radius: 0.07, parent: 5 },
      { name: "Tail", at: [0, 1.3, -1.15], radius: 0.05, parent: 0 },
      { name: "Hind Thigh", at: [0.3, 1.2, -0.55], radius: 0.23, parent: 0 },
      { name: "Hind Knee", at: [0.31, 0.6, -0.5], radius: 0.19, parent: 8 },
      { name: "Hind Foot", at: [0.31, 0.12, -0.5], radius: 0.2, parent: 9 },
      { name: "Shoulder", at: [0.3, 1.25, 0.6], radius: 0.23, parent: 2 },
      { name: "Fore Knee", at: [0.31, 0.6, 0.62], radius: 0.19, parent: 11 },
      { name: "Fore Foot", at: [0.31, 0.12, 0.62], radius: 0.2, parent: 12 },
    ],
    symmetry: true,
    color: "#a8a29e",
  },
};

function templatePreset(t: SkinTemplate): Record<string, unknown> {
  return {
    pointsList: t.joints.map(({ at }) => ({ x: at[0], y: at[1], z: at[2] })),
    parents: t.joints.map((j) => j.parent),
    names: t.joints.map((j) => j.name),
    radii: t.joints.map((j) => j.radius),
    symmetry: t.symmetry,
    color: t.color,
    mode: "Edit",
    restPoints: [],
  };
}

const TEMPLATE_IDS = Object.keys(SKIN_TEMPLATES);
const TEMPLATE_PRESETS = Object.fromEntries(TEMPLATE_IDS.map((id) => [id, templatePreset(SKIN_TEMPLATES[id])]));

/** Influences stored on the mesh; Skin repacks them to its own Max Influences. */
const CARRIED_INFLUENCES = 4;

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
    { id: "rig", label: "Rig", type: "geometry" },
  ],
  defaultParams: {
    // A short limb to start from; the viewport grows it (E extrudes a joint, D deletes).
    template: "custom",
    output: "mesh",
    sides: 4,
    subdiv: 2,
    cap: "round",
    pointsList: [new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0.5, 0)],
    parents: [-1, 0],
    names: ["Joint 1", "Joint 2"],
    radii: [0.2, 0.12],
    mode: "Edit",
    restPoints: [],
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
    {
      id: "template",
      label: "Template",
      kind: "select",
      options: ["custom", ...TEMPLATE_IDS],
      optionLabels: ["Custom", ...TEMPLATE_IDS.map((id) => SKIN_TEMPLATES[id].label)],
      presets: TEMPLATE_PRESETS,
    },
    { id: "output", label: "Output", kind: "select", options: [...SKIN_OUTPUTS], optionLabels: ["Mesh (quads, subdivided)", "SDF"] },
    { id: "sides", label: "Sides", kind: "number", step: 1, showIf: { output: ["mesh"] } },
    { id: "subdiv", label: "Subdivisions", kind: "number", step: 1, showIf: { output: ["mesh"] } },
    { id: "cap", label: "Ends", kind: "select", options: ["round", "flat"], optionLabels: ["Round", "Flat"], showIf: { output: ["mesh"] } },
    { id: "blend", label: "Blend", kind: "number", step: 0.005, showIf: { output: ["sdf"] } },
    { id: "symmetry", label: "Symmetry (mirror X)", kind: "boolean" },
    { id: "mode", label: "Mode", kind: "select", options: ["Edit", "Pose"], group: "Rig" },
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
    // Pose mode: the joints are the pose; the body is built at the rest kept on entering it.
    const n = data.points.length;
    const stored = Array.isArray(params.restPoints) ? params.restPoints : [];
    const posing = String(params.mode ?? "Edit") === "Pose" && stored.length === n;
    const rest = posing ? stored.map((p) => asVector3(p, new THREE.Vector3()).clone()) : data.points;
    const restData: SkeletonData = { ...data, points: rest };
    const state = stateFor(ctx.nodeId);
    const outputs = params.output !== "sdf" ? evaluateMesh(restData, radii, inputs, params, ctx) : evaluateSdf(restData, radii, inputs, params, ctx);
    // The rig, in the body's frame.
    const rig = skinGraphRig(data, rest, radii, Boolean(params.symmetry));
    state.rig.matrix.copy(state.mesh.matrix);
    publishRig(state.rig, rig.parents, rig.rest, rig.pose, state.mesh.matrix, rig.names);
    if (posing) {
      const lines = statuses.get(ctx.nodeId) ?? [];
      statuses.set(ctx.nodeId, [...lines, { text: "Pose mode: wire Mesh and Rig into a Skin to see the body follow", warn: false }]);
    }
    return { ...outputs, rig: state.rig };
  },
};

function evaluateSdf(
  data: SkeletonData,
  radii: number[],
  inputs: Record<string, unknown>,
  params: Record<string, unknown>,
  ctx: Parameters<NodeDefinition["evaluate"]>[2],
): Record<string, unknown> {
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
}

function stateFor(nodeId: string): SkinGraphState {
  let state = states.get(nodeId);
  if (!state) {
    const material = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.55, metalness: 0 });
    const mesh = createModifierMesh();
    mesh.geometry.dispose();
    mesh.material = material;
    const rig = new THREE.Group();
    rig.matrixAutoUpdate = false;
    state = { mesh, material, display: {}, rig };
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
    const geometry = quadMeshToBufferGeometry(built.mesh, "smooth");
    const vertexOf = geometry.userData.polyVertexOf as ArrayLike<number> | undefined;
    if (vertexOf && vertexOf.length === geometry.attributes.position.count) {
      const carried: CarriedSkinWeights = { ...packSkinWeights(built.weights, vertexOf, CARRIED_INFLUENCES), parents: built.parents };
      geometry.userData.skinWeights = carried;
    }
    state.quadGeometry = geometry;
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
