import * as THREE from "three";
import { Connection, NodeDefinition, NodeInstance, ParamFieldDef } from "../types";
import type { SocketDef } from "../sockets";
import { createNodeCache, disposeObject3D } from "../nodeCaches";
import {
  COMMON_MATERIAL_PARAM_FIELDS,
  COMMON_PRIMITIVE_OUTPUTS,
  applyMaterialParams,
  extractMaterialParams,
  extractTextureParams,
  primitiveOutputs,
} from "./object";
import { composeNativeMatrix } from "./transform";
import {
  TerrainGridConfig,
  TerrainResolution,
  createTerrainGeometry,
  getTexturePixels,
  hasAnyMaskWeight,
  parseResolution,
  updateTerrainHeightsAndNormals,
} from "../../three/terrainEngine";
import { CURVE_WORKS, layCurveLayers, MAX_TERRAIN_CURVES, type CurveWork, type TerrainCurve } from "../../three/terrainCurves";
import { growingSockets } from "../dynamicInputs";
import { flattenCurves } from "../curveLists";
import { curveToPolyline, makePolylineCurve } from "../curveKernel";
import { TerrainBrushFalloff, TerrainBrushTool } from "../../three/terrainSculpt";
import {
  blankPaint, createLayeredGround, decodePaint, disposeLayeredGround, encodePaint, LAYER_DEFAULTS, LAYER_RULES, layByRules, maskTexture, MAX_TERRAIN_LAYERS, mixWeights, PAINT_TOOLS, paintStroke, refitPaint,
  syncLayeredGround, weightTexture, type LayeredGround, type LayerRule, type PaintStroke, type TerrainLayer, type TerrainPaint,
} from "../../three/terrainLayers";

interface TerrainNodeState {
  mesh: THREE.Mesh;
  geometry: THREE.PlaneGeometry;
  material: THREE.MeshStandardMaterial;
  configSignature: string;
  textureVersion: number;
  heightmapTexture: THREE.Texture | null;
  heightmapPixels: { data: Uint8ClampedArray | Uint8Array | Float32Array; width: number; height: number } | null;
  sculptOffsets: Record<number, number>;
  maskWeights: Record<number, number>;
  outputTexture: THREE.DataTexture | null;
  /** Moves on each time the heights do. */
  relief: number;
  /** The curves as given out, kept for as long as neither the ground nor the terrain moves. */
  laid: Map<number, { key: string; value: unknown }>;
  layers?: LayerState;
}

interface LayerState {
  ground: LayeredGround;
  paint: TerrainPaint;
  /** The painting as last read from, or written to, the node's params. */
  saved: string;
  strokes: number;
  rules: Float32Array;
  rulesKey: string;
  mixKey: string;
  images: THREE.DataTexture[];
  masks: Map<number, { texture: THREE.DataTexture; key: string }>;
}

function disposeLayers(layers: LayerState | undefined): void {
  if (!layers) return;
  disposeLayeredGround(layers.ground);
  layers.images.forEach((t) => t.dispose());
  layers.masks.forEach((m) => m.texture.dispose());
}

const LAYER = "layer";
const CURVE = "curve";
const LAID = "laid";
const MASK = "mask";
/** How many layers a terrain has. With `sockets`, how many it shows: one taken away keeps its socket while a wire holds it. */
export function terrainLayerCount(params: Record<string, unknown> | undefined, sockets: Iterable<string> = []): number {
  let count = Math.max(0, Math.min(MAX_TERRAIN_LAYERS, Math.round(Number(params?.layerCount) || 0)));
  for (const id of sockets) {
    const m = /^(?:layer|mask)(\d+)$/.exec(id);
    if (m) count = Math.max(count, Math.min(MAX_TERRAIN_LAYERS, Number(m[1]) + 1));
  }
  return count;
}
export const layerName = (params: Record<string, unknown> | undefined, i: number): string => String(params?.[`layerName${i}`] || LAYER_DEFAULTS[i].name);

/** What a brush needs from outside: one stretch of paint, shown at the next frame. */
export function paintTerrain(nodeId: string, stroke: PaintStroke): boolean {
  const state = terrainCache.get(nodeId);
  if (!state?.layers || stroke.layer >= state.layers.paint.count) return false;
  paintStroke(state.layers.paint, state.mesh.userData.terrainConfig as TerrainGridConfig, stroke);
  state.layers.strokes++;
  return true;
}
/** The painting, to be kept in the node's `layerPaint`. */
export function savedTerrainPaint(nodeId: string): string | null {
  const layers = terrainCache.get(nodeId)?.layers;
  return layers ? (layers.saved = encodePaint(layers.paint)) : null;
}

const terrainCache = createNodeCache<TerrainNodeState>((s) => {
  disposeLayers(s.layers);
  if (s.outputTexture) s.outputTexture.dispose();
  if (s.geometry) s.geometry.dispose();
  if (s.material) s.material.dispose();
  if (s.mesh) disposeObject3D(s.mesh);
});

function syncOutputHeightmap(
  state: TerrainNodeState,
  cols: number,
  rows: number,
  heights: Float32Array,
): THREE.DataTexture {
  const vertexCount = cols * rows;
  if (!state.outputTexture || state.outputTexture.image.width !== cols || state.outputTexture.image.height !== rows) {
    if (state.outputTexture) state.outputTexture.dispose();
    const data = new Float32Array(vertexCount * 4);
    state.outputTexture = new THREE.DataTexture(data, cols, rows, THREE.RGBAFormat, THREE.FloatType);
    state.outputTexture.minFilter = THREE.NearestFilter;
    state.outputTexture.magFilter = THREE.NearestFilter;
    state.outputTexture.wrapS = THREE.ClampToEdgeWrapping;
    state.outputTexture.wrapT = THREE.ClampToEdgeWrapping;
  }
  const data = state.outputTexture.image.data as Float32Array;
  for (let i = 0; i < vertexCount; i++) {
    data[i * 4] = heights[i];
    data[i * 4 + 1] = 0;
    data[i * 4 + 2] = 0;
    data[i * 4 + 3] = 1.0;
  }
  state.outputTexture.needsUpdate = true;
  return state.outputTexture;
}

export const TERRAIN_RESOLUTION_OPTIONS: TerrainResolution[] = ["32x32", "64x64", "128x128", "256x256"];
export const TERRAIN_BRUSH_TOOLS: TerrainBrushTool[] = [
  "sculpt",
  "clayStrip",
  "smooth",
  "pinch",
  "crease",
  "flatten",
  "noise",
  "erode",
  "mask",
];
export const TERRAIN_BRUSH_FALLOFFS: TerrainBrushFalloff[] = ["smooth", "linear", "sphere", "flat"];

const TERRAIN_PARAM_FIELDS: ParamFieldDef[] = [
  { id: "width", label: "Width (X)", kind: "number", step: 1, group: "Dimensions" },
  { id: "depth", label: "Depth (Z)", kind: "number", step: 1, group: "Dimensions" },
  {
    id: "resolution",
    label: "Resolution",
    kind: "select",
    options: [...TERRAIN_RESOLUTION_OPTIONS],
    group: "Dimensions",
  },
  { id: "heightScale", label: "Height Amplitude", kind: "number", step: 0.5, group: "Relief" },
  { id: "heightOffset", label: "Height Offset (Y)", kind: "number", step: 0.5, group: "Relief" },
  { id: "slopeShading", label: "Auto Slope Shading (Grass/Rock/Snow)", kind: "boolean", group: "Shading" },
  { id: "flatShading", label: "Flat Shading (Low-Poly)", kind: "boolean", group: "Shading" },
  {
    id: "brushTool",
    label: "Brush Tool",
    kind: "select",
    options: [...TERRAIN_BRUSH_TOOLS],
    group: "Sculpt Palette",
  },
  { id: "brushSize", label: "Brush Radius", kind: "number", step: 0.5, group: "Sculpt Palette" },
  { id: "brushStrength", label: "Brush Strength", kind: "number", step: 0.05, group: "Sculpt Palette" },
  {
    id: "brushFalloff",
    label: "Brush Falloff",
    kind: "select",
    options: [...TERRAIN_BRUSH_FALLOFFS],
    group: "Sculpt Palette",
  },
  { id: "symmetryX", label: "Symmetry X", kind: "boolean", group: "Sculpt Palette" },
  { id: "symmetryZ", label: "Symmetry Z", kind: "boolean", group: "Sculpt Palette" },
  { id: "visible", label: "Visible", kind: "boolean", group: "Transform" },
  { id: "location", label: "Location", kind: "vector", group: "Transform" },
  { id: "rotation", label: "Rotation (°)", kind: "vector", step: 1, degrees: true, group: "Transform" },
  { id: "scale", label: "Scale", kind: "vector", group: "Transform" },
  ...COMMON_MATERIAL_PARAM_FIELDS,
];

const RULE_LABELS: Record<LayerRule, string> = { everywhere: "Everywhere", steep: "On Steep Ground", high: "Above a Height", low: "Below a Height", hand: "Only Where Painted" };

const CURVE_DEFAULTS = { work: "path", width: 3, depth: 1.2, worn: 0, banks: 3, even: 10, downhill: true, layer: "none", spill: 0 };
const curveParam = (key: keyof typeof CURVE_DEFAULTS, i: number) => `${CURVE}${key[0].toUpperCase()}${key.slice(1)}${i}`;
const curveIndex = (id: string, prefix: string) => {
  const m = new RegExp(`^${prefix}(\\d+)$`).exec(id);
  return m && Number(m[1]) < MAX_TERRAIN_CURVES ? Number(m[1]) : -1;
};

/** What each curve wired in does, for as many as are wired. */
function curveFields(params: Record<string, unknown>, connections: Connection[], layers: string[]): ParamFieldDef[] {
  const wired = [...new Set(connections.map((c) => curveIndex(c.toSocket, CURVE)).filter((i) => i >= 0))].sort((a, b) => a - b);
  return wired.flatMap((i): ParamFieldDef[] => {
    const work = params[curveParam("work", i)] ?? CURVE_DEFAULTS.work;
    const group = `Curve ${i + 1}`;
    const f = (key: keyof typeof CURVE_DEFAULTS, label: string, step: number): ParamFieldDef => ({ id: curveParam(key, i), label, kind: "number", step, group });
    return [
      { id: curveParam("work", i), label: "What It Does", kind: "select", options: [...CURVE_WORKS], optionLabels: ["Levels a Path", "Digs a River Bed", "Brings the Ground to Its Height (dyke, ramp)"], group },
      f("width", "Width (m)", 0.5),
      work === "river" ? f("depth", "Depth (m)", 0.1) : f("worn", "Worn in by (m)", 0.05),
      f("banks", "Banks: Back to the Relief over (m)", 0.5),
      ...(work === "height" ? [] : [f("even", "Evens out Bumps over (m)", 1)]),
      ...(work === "river" ? [{ id: curveParam("downhill", i), label: "Always Downhill, from Its First Point", kind: "boolean" as const, group }] : []),
      ...(layers.length === 0 ? [] : [
        { id: curveParam("layer", i), label: "Lays a Layer", kind: "select" as const, options: ["none", ...layers.map((_, l) => String(l))], optionLabels: ["None", ...layers], group },
        f("spill", "Layer Spills over by (m)", 0.25),
      ]),
    ];
  });
}

/** The curves wired in, in the terrain's own space. */
function readCurves(inputs: Record<string, unknown>, params: Record<string, unknown>, matrix: THREE.Matrix4): TerrainCurve[] {
  const back = matrix.clone().invert();
  if (!back.elements.every(Number.isFinite) || matrix.determinant() === 0) return [];
  return Array.from({ length: MAX_TERRAIN_CURVES }, (_, i) => i).flatMap((i): TerrainCurve[] => {
    const curves = flattenCurves(inputs[`${CURVE}${i}`]);
    if (curves.length === 0) return [];
    const n = (key: "width" | "depth" | "worn" | "banks" | "even" | "spill") => {
      const v = Number(params[curveParam(key, i)] ?? CURVE_DEFAULTS[key]);
      return Number.isFinite(v) ? v : CURVE_DEFAULTS[key];
    };
    const work = params[curveParam("work", i)] as CurveWork;
    return [{
      lines: curves.map((curve) => {
        const { points, closed } = curveToPolyline(curve);
        return { points: points.map((p) => p.clone().applyMatrix4(back)), closed };
      }),
      work: CURVE_WORKS.includes(work) ? work : (CURVE_DEFAULTS.work as CurveWork),
      width: Math.max(0, n("width")), depth: n(work === "river" ? "depth" : "worn"), banks: Math.max(0, n("banks")), even: Math.max(0, n("even")),
      downhill: Boolean(params[curveParam("downhill", i)] ?? CURVE_DEFAULTS.downhill),
      layer: Number.isInteger(Number(params[curveParam("layer", i)] ?? NaN)) ? Number(params[curveParam("layer", i)]) : -1,
      spill: Math.max(0, n("spill")),
    }];
  });
}
const curvesKey = (curves: TerrainCurve[]) => curves.map(({ lines, ...rest }) => `${Object.values(rest).join()}:${lines.map((l) => `${l.closed}${l.points.map((p) => `${p.x.toFixed(3)} ${p.y.toFixed(3)} ${p.z.toFixed(3)}`).join()}`).join("/")}`).join(";");

/** The panel of a terrain with layers: they come first, each with what lays it. */
function terrainFields(instance: NodeInstance, connections: Connection[] = []): ParamFieldDef[] {
  const params = instance.params ?? {};
  const count = terrainLayerCount(params);
  const names = Array.from({ length: count }, (_, i) => layerName(params, i));
  const layers = names.flatMap((name, i): ParamFieldDef[] => {
    const rule = (params[`layerRule${i}`] ?? LAYER_DEFAULTS[i].rule) as LayerRule;
    const unit = rule === "steep" ? "°" : "m";
    const group = `${i + 1}. ${name}`;
    return [
      { id: `layerName${i}`, label: "Name", kind: "text", group },
      { id: `layerColor${i}`, label: "Color (tints the texture)", kind: "color", group },
      { id: `layerTiling${i}`, label: "Texture Repeats Every (m)", kind: "number", step: 0.5, group },
      { id: `layerRule${i}`, label: "Lays Itself", kind: "select", options: [...LAYER_RULES], optionLabels: LAYER_RULES.map((r) => RULE_LABELS[r]), group },
      ...(rule === "everywhere" || rule === "hand" ? [] : [
        { id: `layerFrom${i}`, label: `${rule === "low" ? "Below" : "From"} (${unit})`, kind: "number" as const, step: rule === "steep" ? 1 : 0.5, group },
        { id: `layerBlend${i}`, label: `Fades Over (${unit})`, kind: "number" as const, step: rule === "steep" ? 1 : 0.25, group },
      ]),
    ];
  });
  const general: ParamFieldDef[] = [
    { id: "layerCount", label: `Layers (0–${MAX_TERRAIN_LAYERS})`, kind: "number", step: 1, group: "Layers" },
    ...(count === 0 ? [] : [
      { id: "brushOn", label: "The Brush Works On", kind: "select" as const, options: ["relief", ...names.map((_, i) => String(i))], optionLabels: ["The Relief", ...names], group: "Layers" },
      { id: "paintTool", label: "Paint Tool", kind: "select" as const, options: [...PAINT_TOOLS], optionLabels: ["Paint", "Give Back to the Rules", "Soften", "Fill"], group: "Layers" },
      { id: "edgeBreak", label: "Ruffled Borders", kind: "number" as const, step: 0.05, group: "Layers" },
      { id: "grain", label: "Uneven Tone", kind: "number" as const, step: 0.02, group: "Layers" },
      { id: "paintResolution", label: "Painting Sharpness (px)", kind: "select" as const, options: ["256", "512", "1024"], group: "Layers" },
    ]),
  ];
  return [...general, ...layers, ...curveFields(params, connections.filter((c) => c.toNode === instance.id), names), ...TERRAIN_PARAM_FIELDS.filter((f) => count === 0 || f.id !== "slopeShading")];
}

/** Lays, paints and shows the layers. Null without any. */
function dressTerrain(state: TerrainNodeState, inputs: Record<string, unknown>, params: Record<string, unknown>, config: TerrainGridConfig, count: number): LayerState {
  const layers = Array.from({ length: count }, (_, i): TerrainLayer => {
    const d = LAYER_DEFAULTS[i];
    const n = (id: string, fallback: number) => (Number.isFinite(Number(params[id] ?? NaN)) ? Number(params[id]) : fallback);
    const color = params[`layerColor${i}`];
    return {
      name: layerName(params, i), color: color instanceof THREE.Color ? color : new THREE.Color((color as number) ?? d.color), texture: inputs[`${LAYER}${i}`] instanceof THREE.Texture ? (inputs[`${LAYER}${i}`] as THREE.Texture) : null,
      tiling: n(`layerTiling${i}`, d.tiling), rule: (LAYER_RULES as unknown[]).includes(params[`layerRule${i}`]) ? (params[`layerRule${i}`] as LayerRule) : d.rule, from: n(`layerFrom${i}`, d.from), blend: n(`layerBlend${i}`, d.blend),
    };
  });
  const res = [256, 512, 1024].includes(Number(params.paintResolution)) ? Number(params.paintResolution) : 512;
  const saved = String(params.layerPaint ?? "");
  let s = state.layers;
  if (!s) s = state.layers = { ground: createLayeredGround(), paint: blankPaint(res, count), saved: "", strokes: 0, rules: new Float32Array(0), rulesKey: "", mixKey: "", images: [], masks: new Map() };
  // Another painting than the one in hand: a file opened, a step undone.
  if (s.saved !== saved) {
    s.saved = saved;
    s.paint = (saved && decodePaint(saved)) || blankPaint(res, count);
    s.strokes++;
  }
  if (s.paint.res !== res || s.paint.count !== count) {
    s.paint = refitPaint(s.paint, res, count);
    s.strokes++;
  }
  const images = Math.ceil(count / 4);
  if (s.images.length !== images || s.images[0].image.width !== res) {
    s.images.forEach((t) => t.dispose());
    s.images = Array.from({ length: images }, () => weightTexture(res));
    s.mixKey = "";
  }
  const breakUp = Math.max(0, Number(params.edgeBreak ?? 0.5) || 0);
  const rulesKey = `${state.relief}|${res}|${breakUp}|${layers.map((l) => `${l.rule},${l.from},${l.blend}`).join(";")}`;
  if (s.rulesKey !== rulesKey) {
    s.rulesKey = rulesKey;
    s.rules = layByRules(state.geometry, config, layers, res, breakUp);
    layCurveLayers(s.rules, count, res, config, config.curves ?? [], config.laid ?? [], breakUp);
  }
  const mixKey = `${rulesKey}|${s.strokes}`;
  if (s.mixKey !== mixKey) {
    s.mixKey = mixKey;
    mixWeights(s.rules, s.paint, s.images);
  }
  syncLayeredGround(s.ground, layers, s.images, config, Math.max(0, Number(params.grain ?? 0.12) || 0));
  return s;
}

const layerInputs = (params: Record<string, unknown> | undefined, connections: Connection[]): SocketDef[] =>
  Array.from({ length: terrainLayerCount(params, connections.map((c) => c.toSocket)) }, (_, i) => ({ id: `${LAYER}${i}`, label: `${layerName(params, i)} (Texture)`, type: "texture" as const }));
const layerOutputs = (params: Record<string, unknown> | undefined, connections: Connection[]): SocketDef[] =>
  Array.from({ length: terrainLayerCount(params, connections.map((c) => c.fromSocket)) }, (_, i) => ({ id: `${MASK}${i}`, label: `${layerName(params, i)} Mask`, type: "texture" as const }));

const curveInputs = (connections: Connection[]): SocketDef[] =>
  growingSockets(connections, CURVE, (i) => ({ id: `${CURVE}${i}`, label: i === 0 ? "Curve 1 (path, river)" : `Curve ${i + 1}`, type: "any" as const })).slice(0, MAX_TERRAIN_CURVES);
/** One for each curve wired in. An output still in use keeps its socket. */
const curveOutputs = (connections: Connection[]): SocketDef[] => {
  const count = Math.max(0, ...connections.map((c) => Math.max(curveIndex(c.toSocket, CURVE), curveIndex(c.fromSocket, LAID)) + 1));
  return Array.from({ length: count }, (_, i) => ({ id: `${LAID}${i}`, label: `Curve ${i + 1}, on the Ground`, type: "any" as const }));
};

export const TERRAIN_NODE: NodeDefinition = {
  type: "object/terrain",
  label: "Terrain",
  category: "generators",
  inputs: [
    { id: "heightmap", label: "Height Map", type: "texture" },
    { id: "material", label: "Material", type: "material" },
    { id: "texture", label: "Texture Map", type: "texture" },
    { id: "normal", label: "Normal Map", type: "texture" },
    { id: "roughnessMap", label: "Roughness Map", type: "texture" },
    { id: "matrix", label: "Matrix", type: "matrix" },
    { id: "visible", label: "Visible", type: "value" },
  ],
  outputs: [
    { ...COMMON_PRIMITIVE_OUTPUTS[0], provides: "landscape", providesLast: true },
    COMMON_PRIMITIVE_OUTPUTS[1],
    { id: "heightmap", label: "Heightmap", type: "texture" },
  ],
  dynamicInputs: (connections, _types, params) => [TERRAIN_NODE.inputs[0], ...curveInputs(connections), ...layerInputs(params, connections), ...TERRAIN_NODE.inputs.slice(1)],
  dynamicOutputs: (connections, _types, params) => [...TERRAIN_NODE.outputs, ...curveOutputs(connections), ...layerOutputs(params, connections)],
  reset: { params: ["layerPaint"] },
  // A file from before the layers has none, and looks as it did.
  newNodeParams: { layerCount: 3 },
  defaultParams: {
    layerCount: 0,
    layerPaint: "",
    brushOn: "relief",
    paintTool: "paint",
    edgeBreak: 0.5,
    grain: 0.12,
    paintResolution: "512",
    ...Object.fromEntries(LAYER_DEFAULTS.flatMap((l, i) => [[`layerName${i}`, l.name], [`layerColor${i}`, new THREE.Color(l.color)], [`layerTiling${i}`, l.tiling], [`layerRule${i}`, l.rule], [`layerFrom${i}`, l.from], [`layerBlend${i}`, l.blend]])),
    ...Object.fromEntries(Array.from({ length: MAX_TERRAIN_CURVES }, (_, i) => Object.entries(CURVE_DEFAULTS).map(([key, value]) => [curveParam(key as keyof typeof CURVE_DEFAULTS, i), value])).flat()),
    width: 40,
    depth: 40,
    resolution: "128x128",
    heightScale: 6,
    heightOffset: 0,
    slopeShading: true,
    flatShading: false,
    wireframe: false,
    brushTool: "sculpt",
    brushSize: 4,
    brushStrength: 0.5,
    brushFalloff: "smooth",
    sculptOffsets: {},
    maskWeights: {},
    symmetryX: false,
    symmetryZ: false,
    visible: 1,
    location: new THREE.Vector3(0, 0, 0),
    rotation: new THREE.Vector3(0, 0, 0),
    scale: new THREE.Vector3(1, 1, 1),
    color: new THREE.Color(0x3a7d44),
    emissive: new THREE.Color(0x000000),
    emissiveIntensity: 1.0,
    shadeless: false,
    roughness: 0.8,
    metalness: 0.1,
    opacity: 1.0,
  },
  paramFields: TERRAIN_PARAM_FIELDS,
  dynamicParamFields: terrainFields,
  evaluate: (inputs, params, ctx) => {
    const width = Math.max(1, Number(params.width ?? 40));
    const depth = Math.max(1, Number(params.depth ?? 40));
    const resolutionStr = String(params.resolution ?? "128x128");
    const { segmentsX, segmentsZ } = parseResolution(resolutionStr);
    const heightScale = Math.max(0, Number(params.heightScale ?? 6));
    const heightOffset = Number(params.heightOffset ?? 0);
    const layerCount = terrainLayerCount(params);
    // The layers are its colours, when it has any.
    const slopeShading = layerCount === 0 && Boolean(params.slopeShading ?? true);
    const flatShading = Boolean(params.flatShading ?? false);
    const wireframe = Boolean(params.wireframe ?? false);

    // Where it stands decides where the curves, drawn in the world, cross it.
    const curves = readCurves(inputs, params, composeNativeMatrix(inputs.matrix, params.location, params.rotation, params.scale, params));

    const config: TerrainGridConfig = {
      curves,
      width,
      depth,
      segmentsX,
      segmentsZ,
      heightScale,
      heightOffset,
      slopeShading,
      flatShading,
    };

    const inputHeightmap = inputs.heightmap instanceof THREE.Texture ? inputs.heightmap : null;
    const currentTexVersion = inputHeightmap ? inputHeightmap.version ?? 0 : 0;

    let sculptOffsets: Record<number, number> = {};
    if (params.sculptOffsets && typeof params.sculptOffsets === "object") {
      sculptOffsets = params.sculptOffsets as Record<number, number>;
    }
    let maskWeights: Record<number, number> = {};
    if (params.maskWeights && typeof params.maskWeights === "object") {
      maskWeights = params.maskWeights as Record<number, number>;
    }

    const configSignature = `${width}|${depth}|${segmentsX}x${segmentsZ}|${heightScale}|${heightOffset}|${slopeShading}|${flatShading}|${wireframe}|${inputHeightmap?.uuid ?? "none"}|${curvesKey(curves)}`;

    let state = terrainCache.get(ctx.nodeId);

    if (!state) {
      const geometry = createTerrainGeometry(width, depth, segmentsX, segmentsZ);
      const material = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.8,
        metalness: 0.1,
        flatShading,
        wireframe,
        vertexColors: slopeShading || hasAnyMaskWeight(maskWeights),
      });
      const mesh = new THREE.Mesh(geometry, material);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData.nodeId = ctx.nodeId;
      mesh.userData.isTerrain = true;

      const heightmapPixels = inputHeightmap ? getTexturePixels(inputHeightmap) : null;
      const initialHeights = updateTerrainHeightsAndNormals(geometry, config, heightmapPixels, sculptOffsets, maskWeights);

      state = {
        mesh,
        geometry,
        material,
        configSignature,
        textureVersion: currentTexVersion,
        heightmapTexture: inputHeightmap,
        heightmapPixels,
        sculptOffsets,
        maskWeights,
        outputTexture: null,
        relief: 0,
        laid: new Map(),
      };
      syncOutputHeightmap(state, segmentsX + 1, segmentsZ + 1, initialHeights);
      terrainCache.set(ctx.nodeId, state);
    } else {
      // Re-create geometry if grid dimensions or segment counts changed
      const currentGridSig = `${width}|${depth}|${segmentsX}x${segmentsZ}`;
      const prevGridSig = state.configSignature.split("|").slice(0, 3).join("|");

      if (currentGridSig !== prevGridSig) {
        state.geometry.dispose();
        state.geometry = createTerrainGeometry(width, depth, segmentsX, segmentsZ);
        state.mesh.geometry = state.geometry;
      }

      // Check if heightmap pixels need refresh. An image file's texture exists
      // before its pixels do: they arrive later in the same texture (same uuid,
      // higher version), and the heights have to be rebuilt from them then.
      const pixelsChanged = state.heightmapTexture !== inputHeightmap || state.textureVersion !== currentTexVersion;
      if (pixelsChanged) {
        state.heightmapTexture = inputHeightmap;
        state.textureVersion = currentTexVersion;
        state.heightmapPixels = inputHeightmap ? getTexturePixels(inputHeightmap) : null;
      }

      const prevMaskWeights = state.maskWeights;
      const prevSculpt = state.sculptOffsets;
      state.sculptOffsets = sculptOffsets;
      state.maskWeights = maskWeights;

      // Update heights and normals if config, pixels, offsets or mask changed
      if (
        state.configSignature !== configSignature ||
        pixelsChanged ||
        prevMaskWeights !== maskWeights ||
        prevSculpt !== sculptOffsets
      ) {
        state.configSignature = configSignature;
        state.material.flatShading = flatShading;
        state.material.wireframe = wireframe;
        state.material.vertexColors = slopeShading || hasAnyMaskWeight(maskWeights);
        state.material.needsUpdate = true;
        const updatedHeights = updateTerrainHeightsAndNormals(state.geometry, config, state.heightmapPixels, sculptOffsets, maskWeights);
        syncOutputHeightmap(state, segmentsX + 1, segmentsZ + 1, updatedHeights);
        state.relief++;
      } else {
        // Nothing moved: the curves lie where they did.
        config.laid = (state.mesh.userData.terrainConfig as TerrainGridConfig | undefined)?.laid;
      }
    }

    // Attach terrain metadata to mesh.userData for interactive Viewport raycast & sculpt
    state.mesh.userData.terrainConfig = config;
    state.mesh.userData.heightmapPixels = state.heightmapPixels;
    state.mesh.userData.sculptOffsets = state.sculptOffsets;
    state.mesh.userData.maskWeights = state.maskWeights;

    // Apply materials and textures
    const matParams = extractMaterialParams(inputs, params);
    const texParams = extractTextureParams(inputs, params, ctx.nodeId);
    let layers: LayerState | undefined;
    if (layerCount > 0) {
      layers = dressTerrain(state, inputs, params, config, layerCount);
      const { material } = layers.ground;
      const colors = hasAnyMaskWeight(maskWeights);
      if (material.flatShading !== flatShading || material.vertexColors !== colors) {
        material.flatShading = flatShading;
        material.vertexColors = colors;
        material.needsUpdate = true;
      }
      material.wireframe = wireframe;
      material.roughness = matParams.roughness;
      material.metalness = matParams.metalness;
      // A material wired in is what is asked for; the masks are there all the same.
      if (!matParams.customMaterial && !ctx.connectedInputs?.has("material")) matParams.customMaterial = material;
    } else if (state.layers) {
      disposeLayers(state.layers);
      state.layers = undefined;
    }
    applyMaterialParams(state.mesh, matParams, THREE.FrontSide, texParams);

    // Apply native transform
    if (ctx.nodeId !== ctx.liveEditNodeId) {
      state.mesh.matrixAutoUpdate = false;
      state.mesh.matrix.copy(
        composeNativeMatrix(inputs.matrix, params.location, params.rotation, params.scale, params),
      );
    }

    const outputs = primitiveOutputs(state.mesh, params);
    const masks: Record<string, THREE.Texture> = {};
    if (layers) {
      const { matrix } = state.mesh;
      const scale = new THREE.Vector3().setFromMatrixScale(matrix);
      const at = new THREE.Vector3().setFromMatrixPosition(matrix);
      for (let i = 0; i < layerCount; i++) {
        // Only those somebody reads: each is a picture to make again at every stroke.
        if (ctx.connectedOutputs && !ctx.connectedOutputs.has(`${MASK}${i}`)) continue;
        let mask = layers.masks.get(i);
        const key = `${layers.mixKey}|${width}x${depth}`;
        if (mask?.key !== key) {
          const texture = maskTexture(layers.images, i, config, mask?.texture);
          if (mask && mask.texture !== texture) mask.texture.dispose();
          layers.masks.set(i, (mask = { texture, key }));
        }
        // Where it lies in the world, for whoever grows or scatters something by it.
        mask.texture.userData.mapPlacement = { center: new THREE.Vector2(at.x, at.z), size: Math.max(width, depth) * Math.max(scale.x, scale.z) };
        masks[`${MASK}${i}`] = mask.texture;
      }
    }
    const laid: Record<string, unknown> = {};
    if (config.laid?.length) {
      let next = 0;
      for (let i = 0; i < MAX_TERRAIN_CURVES; i++) {
        const wired = flattenCurves(inputs[`${CURVE}${i}`]);
        if (wired.length === 0) continue;
        const lines = config.laid[next++] ?? [];
        const key = `${state.relief}|${state.mesh.matrix.elements.join()}|${i}`;
        let made = state.laid.get(i);
        if (made?.key !== key) {
          const onGround = lines.map((line) => makePolylineCurve(line.map((p) => p.clone().applyMatrix4(state!.mesh.matrix)), false));
          state.laid.set(i, (made = { key, value: onGround.length === 1 ? onGround[0] : onGround }));
        }
        laid[`${LAID}${i}`] = made.value;
      }
    }
    return {
      ...outputs,
      ...laid,
      heightmap: state.outputTexture ?? state.heightmapTexture ?? null,
      ...masks,
    };
  },
};
