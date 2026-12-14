import * as THREE from "three";
import type { NodeDefinition, NodeInstance } from "../types";
import { createNodeCache } from "../nodeCaches";
import { sdfTreeSignature, type SdfTree } from "../mesh/sdfTree";
import { strokesToSdfTree } from "../mesh/strokeSdf";
import { strokesRig } from "../mesh/strokeRig";
import { publishRig } from "../ik/skinning";
import { MAX_RAYMARCH_GRIDS, MAX_RAYMARCH_RECORDS } from "../../three/sdfRaymarch";
import type { GreaseStroke } from "./greasePencil";
import { createModifierMesh, primitiveOutputs } from "./object";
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
 * Strokes to SDF — phase 1 of docs/claypencil-plan.md.
 *
 * Reads the strokes a Grease Pencil node draws at the current frame
 * (geometry.userData.greaseStrokes, pressure included) and turns each into
 * a tube of clay (mesh/strokeSdf.ts). The output is an SDF like any other:
 * raymarched while drawing, meshed once settled, and wired on into SDF
 * Combine, the domains, a mesh. It sits where the Grease Pencil object is,
 * so the clay grows under the pen. Redraw on another keyframe and the clay
 * follows: animation without a rig.
 */

export const STROKES_TO_SDF_NODE_TYPE = "volume/strokes-to-sdf";

/** Simplification tolerance (× the local radius): loose enough to halve the cones of a curvy stroke, the blend hides the facets. */
const QUALITY_DEFAULT = 0.4;
/** Above this many shapes, raymarching a drawing stalls the GPU (measured: ~0.5 s a frame at 80 cones, full screen). */
const RAYMARCH_SHAPES_WARN = 40;

interface StrokesToSdfState {
  mesh: THREE.Mesh;
  material: THREE.MeshStandardMaterial;
  display: Display;
  signature?: string;
  tree?: SdfTree;
  /** Rig output: draws nothing, carries userData.rig (the strokes' skeleton, at rest). */
  rig: THREE.Group;
}

/** The action of the Make Skeleton button (handled in App: it adds a Skeleton and a Skin, wired). */
export const STROKES_MAKE_SKELETON_ACTION = "strokes-to-sdf/make-skeleton";

const states = createNodeCache<StrokesToSdfState>((s) => {
  s.material.dispose();
  disposeDisplay(s.display);
});

function stateFor(nodeId: string): StrokesToSdfState {
  let state = states.get(nodeId);
  if (!state) {
    const material = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, roughness: 0.6, metalness: 0 });
    const mesh = createModifierMesh();
    mesh.geometry.dispose();
    mesh.material = material;
    mesh.matrixAutoUpdate = false;
    const rig = new THREE.Group();
    rig.matrixAutoUpdate = false;
    state = { mesh, material, display: {}, rig };
    states.set(nodeId, state);
  }
  return state;
}

/** The strokes a Grease Pencil node's geometry carries, and the object they sit on. */
function readStrokes(value: unknown): { strokes: GreaseStroke[]; frame: THREE.Object3D } | null {
  if (!(value instanceof THREE.Object3D)) return null;
  const strokes = value.userData?.greaseStrokes;
  return Array.isArray(strokes) ? { strokes: strokes as GreaseStroke[], frame: value } : null;
}

export const STROKES_TO_SDF_NODE: NodeDefinition = {
  type: STROKES_TO_SDF_NODE_TYPE,
  label: "Strokes to SDF",
  category: "volume",
  pure: true,
  sdfSource: true,
  inputs: [
    { id: "geometry", label: "Grease Pencil", type: "geometry" },
    { id: "blend", label: "Blend", type: "value" },
    { id: "color", label: "Color", type: "color" },
  ],
  outputs: [
    { id: "geometry", label: "SDF", type: "geometry" },
    { id: "matrix", label: "Matrix", type: "matrix" },
    { id: "rig", label: "Rig", type: "geometry" },
  ],
  defaultParams: {
    blend: 0.04,
    carveBlend: 0.02,
    radiusScale: 1,
    fillDepth: 0.8,
    fillMethod: "pillow",
    quality: QUALITY_DEFAULT,
    useStrokeColor: true,
    color: "#d9d4cc",
    ...PREVIEW_DEFAULTS,
  },
  // Meshed off the main thread, not raymarched: strokes land one at a time,
  // and every new stroke would recompile the unrolled raymarch shader (whole
  // seconds at ~100 shapes) and then cost far more per frame than the mesh.
  newNodeParams: { ...NEW_NODE_PARAMS, display: "mesh", resolution: 128 },
  paramFields: [],
  dynamicParamFields: (instance: NodeInstance) => [
    { id: "blend", label: "Blend", kind: "number", step: 0.005 },
    { id: "carveBlend", label: "Carve Blend", kind: "number", step: 0.005 },
    { id: "radiusScale", label: "Thickness (tubes)", kind: "number", step: 0.05 },
    { id: "fillDepth", label: "Fill Depth (1 = round)", kind: "number", step: 0.05 },
    {
      id: "fillMethod",
      label: "Fill Method",
      kind: "select",
      options: ["pillow", "teddy"],
      optionLabels: ["Pillow (grid, any depth)", "Teddy (round, along the shape's spine, no grid)"],
    },
    { id: "quality", label: "Simplify (× radius)", kind: "number", step: 0.05 },
    { id: "useStrokeColor", label: "Stroke Colors", kind: "boolean", group: "Surface" },
    { id: "color", label: "Color", kind: "color", group: "Surface" },
    { id: "makeSkeleton", label: "Make Skeleton (pose with a Skin)", kind: "button", action: STROKES_MAKE_SKELETON_ACTION, group: "Rig" },
    ...PREVIEW_FIELDS,
    ...statusFields(instance.id),
  ],
  evaluate: (inputs, params, ctx) => {
    const source = readStrokes(inputs.geometry);
    if (!source) {
      statuses.set(ctx.nodeId, [{ text: "Connect a Grease Pencil node's Geometry", warn: false }]);
      return { geometry: null, matrix: new THREE.Matrix4() };
    }
    const colorRaw = inputs.color !== undefined && inputs.color !== null ? inputs.color : params.color;
    const result = strokesToSdfTree(source.strokes, {
      blend: num(inputs.blend ?? params.blend, 0.04),
      carveBlend: num(params.carveBlend, 0.02),
      radiusScale: Math.max(0.01, num(params.radiusScale, 1)),
      tolerance: Math.max(0, num(params.quality, QUALITY_DEFAULT)),
      budget: MAX_RAYMARCH_RECORDS,
      fillDepth: Math.max(0.05, num(params.fillDepth, 0.8)),
      fillMethod: params.fillMethod === "teddy" ? "teddy" : "pillow",
      // Playing (not exporting): interpolated frames rebuild their lofts, so coarser.
      draft: ctx.isPlaying === true && ctx.capturing !== true,
      useStrokeColor: params.useStrokeColor !== false,
      color: asRgb(colorRaw) ?? [0.85, 0.83, 0.8],
    });

    const notes: { text: string; warn: boolean }[] = [];
    if (result.idleCarves > 0) notes.push({ text: `${result.idleCarves} carve stroke(s) before any clay: nothing to carve`, warn: true });
    if (!result.tree) {
      statuses.set(ctx.nodeId, [...notes, { text: "Draw in the Grease Pencil node: each stroke becomes clay", warn: false }]);
      return { geometry: null, matrix: new THREE.Matrix4() };
    }
    const plural = (n: number, word: string) => (n ? ` · ${n} ${word}${n === 1 ? "" : "s"}` : "");
    notes.push({ text: `${result.records} / ${MAX_RAYMARCH_RECORDS} records · ${result.samples} points kept${plural(result.fills, "fill")}${plural(result.lofts, "loft")}`, warn: false });
    if (result.fills + result.lofts > MAX_RAYMARCH_GRIDS && wantsRaymarch(params, ctx)) {
      notes.push({ text: `More than ${MAX_RAYMARCH_GRIDS} fills and lofts can't be raymarched: shown as a mesh`, warn: true });
    }
    const shapes = (result.records + 1) / 2;
    if (wantsRaymarch(params, ctx) && shapes > RAYMARCH_SHAPES_WARN) notes.push({ text: "Raymarching this many strokes is slow: set Display to Mesh", warn: true });
    if (result.overBudget) notes.push({ text: "Too many strokes to raymarch: shown as a mesh", warn: true });
    else if (result.tolerance > num(params.quality, QUALITY_DEFAULT) + 1e-9) notes.push({ text: `Simplified to ${result.tolerance.toFixed(2)} × radius to fit`, warn: false });

    const state = stateFor(ctx.nodeId);
    let tree = result.tree;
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
    statuses.set(ctx.nodeId, [...notes, ...shown.lines]);
    const mesh = state.mesh;
    mesh.material = state.material;
    mesh.geometry = shown.geometry;
    applyLook(mesh, state.material, state.display, shown.raymarched);
    setTreeBakeSource(mesh, tree, resolution, shown.standIn);
    // Where the Grease Pencil object is: the strokes are in its frame.
    mesh.matrix.copy(source.frame.matrix);
    mesh.userData = { nodeId: ctx.nodeId, sdfTree: tree };
    // The strokes' skeleton, at rest, in the clay's own coordinates. Its
    // matrix is the identity: a Skin in its default Rig space takes the
    // clay's vertices as rig coordinates and places the result by the
    // rig's matrix times the clay's, so the clay's alone must place it.
    const skeleton = strokesRig(source.strokes, Math.max(0.01, num(params.radiusScale, 1)), { fillMethod: params.fillMethod === "teddy" ? "teddy" : "pillow" });
    publishRig(state.rig, skeleton.parents, skeleton.points, skeleton.points.map((p) => p.clone()), new THREE.Matrix4(), skeleton.names);
    return { ...primitiveOutputs(mesh), rig: state.rig };
  },
};
