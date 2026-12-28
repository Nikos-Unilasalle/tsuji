import * as THREE from "three";
import { NodeDefinition } from "../types";
import { createNodeCache } from "../nodeCaches";
import { asColor, numberInput } from "./object";
import { asVector3 } from "./transform";
import { readMapPlacement } from "./vegetation";
import { asAtmosphere, createAtmosphere, updateAtmosphere, type Atmosphere } from "../../game/atmosphere";
import { buildLandscape, sampleCover, sampleHeight, sampleNormal, type LandscapeField } from "../../game/landscapeField";
import { createLandscapeMesh, disposeLandscapeMesh, updateLandscapeMesh, type LandscapeMesh } from "../../game/landscapeMesh";
import { GroundReader } from "../../game/groundField";
import { createSkyDome, updateSkyDome } from "../../game/skyDome";
import { asPulse } from "../../game/pulse";
import { createShoreGeometry, createShoreMaterial, createWaterGeometry, createWaterMaterial } from "../../game/waterSurface";
import { buildFlowGeometry, createFlowMaterial, parseFlowPoints } from "../../game/flowSurface";
import { buildCoverGeometry, createCoverMaterial } from "../../game/groundCover";
import { setAirUniforms } from "../../game/litShader";
import { mulberry } from "../../game/noise";
import type { PostProcessConfig } from "./postprocessing";
import { INSTANCE_ON_POINTS_NODE } from "./instanceOnPoints";
import { disposeNodeCaches } from "../nodeCaches";
import { setNodeIssues } from "../nodeIssues";
import { LANDSCAPE_PRESETS } from "../../game/landscapePresets";
import { LANDSCAPE_CARDS } from "../../game/cards/worldCards";
import { handlePoints, pathHandleDefs, pathPoints, placeHandleDefs, scriptHandleDefs } from "./gameHandles";
import { ATMOSPHERE_INPUT, CURVE_INPUT, LANDSCAPE_INPUT, PULSE_INPUT, curvePath, landscapeInput, pathKey, playerInput, vec } from "./gameShared";

const landCache = createNodeCache<{ field: LandscapeField; land: LandscapeMesh; key: string; wanted: string; movedAt: number }>((s) => {
  disposeLandscapeMesh(s.land);
  s.field.texture.dispose();
});
interface WiredGround {
  reader: GroundReader;
  land: LandscapeMesh | null;
  field: LandscapeField | null;
}
const disposeGround = (g: WiredGround) => {
  if (g.land) disposeLandscapeMesh(g.land);
  g.reader.dispose();
};
const groundCache = createNodeCache<WiredGround>(disposeGround);

export const LANDSCAPE_NODE: NodeDefinition = {
  type: "game/landscape",
  label: "Landscape",
  category: "game",
  description:
    "The ground of the game, made of features you add one by one: islands, mountains, cliffs, river beds, paths, painted ground. Start from a ready-made island, then drag the handles in the view — or wire in a Terrain, or any object, to play on that. Everything else stands on it by itself.",
  inputs: [
    { id: "ground", label: "Ground (any object)", type: "geometry", owns: true },
    PULSE_INPUT,
    { id: "snowfall", label: "Snow Cover", type: "value" },
    { id: "snowLine", label: "Snow Line (Y)", type: "value" },
  ],
  outputs: [
    { id: "geometry", label: "Geometry", type: "geometry" },
    { id: "landscape", label: "Landscape", type: "any", provides: "landscape" },
  ],
  defaultParams: {
    preset: "meadow",
    active: -1,
    features: LANDSCAPE_PRESETS.meadow.features,
    size: 260,
    resolution: 256,
    seed: 1,
    groundLook: "own",
    rockA: new THREE.Color(0x6e655c),
    rockB: new THREE.Color(0x3f3a38),
    rockSlope: 0.72,
    strata: 0.6,
    snowLine: 999,
    snowSoftness: 6,
    snowfall: 0,
    seaLevel: 0,
    detail: 1,
    lodDistance: 90,
  },
  paramFields: [
    { id: "preset", label: "Start From", kind: "select", options: Object.keys(LANDSCAPE_PRESETS), optionLabels: ["Green Island", "Volcano", "Sea Cliffs", "Winter", "Flat Field"], presets: LANDSCAPE_PRESETS },
    { id: "features", label: "Features", kind: "cards", schema: "landscape" },
    { id: "size", label: "World Size", kind: "number", step: 10 },
    { id: "resolution", label: "Cells per Side", kind: "number", step: 64 },
    { id: "seed", label: "Seed", kind: "number", step: 1 },
    { id: "groundLook", label: "A Wired Ground", kind: "select", options: ["own", "landscape"], optionLabels: ["Stays as It Is", "Takes the Features and the Look"] },
    { id: "rockA", label: "Rock A", kind: "color", group: "Look" },
    { id: "rockB", label: "Rock B", kind: "color", group: "Look" },
    { id: "rockSlope", label: "Rock Below (1 flat, 0 vertical)", kind: "number", step: 0.02, group: "Look" },
    { id: "strata", label: "Rock Layers", kind: "number", step: 0.05, group: "Look" },
    { id: "snowLine", label: "Snow Line (Y)", kind: "number", step: 1, group: "Look" },
    { id: "snowSoftness", label: "Snow Line Softness", kind: "number", step: 1, group: "Look" },
    { id: "snowfall", label: "Snow Cover (0–1)", kind: "number", step: 0.05, group: "Look" },
    { id: "seaLevel", label: "Sea Level (wet shore)", kind: "number", step: 0.5, group: "Look" },
    { id: "detail", label: "Surface Relief", kind: "number", step: 0.1, group: "Look" },
    { id: "lodDistance", label: "Full Detail Within", kind: "number", step: 10, group: "Performance" },
  ],
  ...scriptHandleDefs(LANDSCAPE_CARDS, "features"),
  evaluate: (inputs, params, ctx) => {
    const size = Math.max(10, numberInput(undefined, params.size, 200));
    const resolution = Math.max(16, Math.min(1024, Math.round(numberInput(undefined, params.resolution, 256) / 16) * 16));
    const seed = Math.floor(numberInput(undefined, params.seed, 1));
    const script = String(params.features ?? "");
    const look = {
      rockA: asColor(params.rockA),
      rockB: asColor(params.rockB),
      rockSlope: numberInput(undefined, params.rockSlope, 0.72),
      strata: numberInput(undefined, params.strata, 0.6),
      snowLine: numberInput(inputs.snowLine, params.snowLine, 999),
      snowSoftness: numberInput(undefined, params.snowSoftness, 6),
      snowfall: Math.max(0, Math.min(1, numberInput(inputs.snowfall, params.snowfall, 0))),
      seaLevel: numberInput(undefined, params.seaLevel, 0),
      detail: numberInput(undefined, params.detail, 1),
    };
    const camera = ctx.activeCameraPose ? new THREE.Vector3().setFromMatrixPosition(ctx.activeCameraPose.matrix) : null;
    const lodDistance = Math.max(1, numberInput(undefined, params.lodDistance, 90));

    if (inputs.ground instanceof THREE.Object3D) {
      const own = params.groundLook !== "landscape";
      let g = groundCache.get(ctx.nodeId);
      if (!g) groundCache.set(ctx.nodeId, (g = { reader: new GroundReader(), land: null, field: null }));
      const field = g.reader.read(inputs.ground, resolution, own ? "" : script, seed);
      setNodeIssues(ctx.nodeId, field ? field.errors : ["Ground: nothing to walk on in the wired object"]);
      if (g.land && (own || g.field !== field)) {
        disposeLandscapeMesh(g.land);
        g.land = null;
      }
      g.field = field;
      if (own || !field) return { geometry: inputs.ground, landscape: field, __controlPoints: [] };
      g.land ??= createLandscapeMesh(field, ctx.nodeId);
      updateLandscapeMesh(g.land, look, asPulse(inputs.pulse), camera, lodDistance);
      return { geometry: g.land.group, landscape: field, __controlPoints: handlePoints(LANDSCAPE_CARDS, script, params.active, field) };
    }
    if (groundCache.has(ctx.nodeId)) {
      disposeGround(groundCache.get(ctx.nodeId)!);
      groundCache.delete(ctx.nodeId);
      setNodeIssues(ctx.nodeId, landCache.get(ctx.nodeId)?.field.errors ?? []);
    }

    const wanted = `${size}|${resolution}|${seed}|${script}`;
    let state = landCache.get(ctx.nodeId);
    // While a handle is being dragged the ground follows in a coarse version; the fine one comes when the hand rests.
    const now = typeof performance === "undefined" ? 0 : performance.now();
    const moving = state !== undefined && state.wanted !== wanted;
    if (state && moving) state.movedAt = now;
    if (state) state.wanted = wanted;
    const drafting = state !== undefined && resolution > 160 && now - state.movedAt < 260 && ctx.isPlaying !== true && !ctx.capturing;
    const res = drafting ? 128 : resolution;
    const key = `${wanted}|${res}`;
    if (!state || (state.key !== key && !(drafting && !moving))) {
      const field = buildLandscape(script, size, res, seed);
      field.signature = key;
      setNodeIssues(ctx.nodeId, field.errors);
      if (state) {
        disposeLandscapeMesh(state.land);
        state.field.texture.dispose();
      }
      state = { field, land: createLandscapeMesh(field, ctx.nodeId), key, wanted, movedAt: state?.movedAt ?? -1e9 };
      landCache.set(ctx.nodeId, state);
    }
    updateLandscapeMesh(state.land, look, asPulse(inputs.pulse), camera, lodDistance);
    return { geometry: state.land.group, landscape: state.field, __controlPoints: handlePoints(LANDSCAPE_CARDS, script, params.active, state.field) };
  },
};

/** "x z radius, x z radius" — nothing scattered there. */
function parseCircles(text: string): number[][] {
  return text.split(/[,\n]/).map((c) => c.trim().split(/\s+/).map(Number)).filter((c) => c.length >= 3 && c.every(Number.isFinite));
}

const scatterCache = createNodeCache<{ id: string; key: string; field: LandscapeField; result: { points: THREE.Vector3[]; ups: THREE.Vector3[]; scales: number[]; count: number } }>((s) => disposeNodeCaches([`${s.id}#copies`]));

export const LANDSCAPE_SCATTER_NODE: NodeDefinition = {
  type: "game/landscape-scatter",
  label: "Scatter on Landscape",
  category: "game",
  description: "Copies of an object — rocks, trees, tufts — spread over the Landscape where its slope, height and grass allow. Wire the object in; or leave it out and use the points.",
  inputs: [{ id: "geometry", label: "Object", type: "geometry", owns: true }, LANDSCAPE_INPUT, { id: "count", label: "Count", type: "value" }, { id: "seed", label: "Seed", type: "value" }],
  outputs: [
    { id: "geometry", label: "Geometry", type: "geometry", provides: "solid", providesIf: "solid" },
    { id: "points", label: "Points", type: "list" },
    { id: "ups", label: "Normals", type: "list" },
    { id: "scales", label: "Scales", type: "list" },
    { id: "count", label: "Count", type: "value" },
  ],
  defaultParams: {
    count: 200, seed: 1, center: new THREE.Vector3(0, 0, 0), radius: 100, minHeight: 0.5, maxHeight: 999, minSlope: 0, maxSlope: 35, minGrass: 0, maxGrass: 1,
    spacing: 1.5, scaleMin: 0.6, scaleMax: 1.6, sink: 0, avoid: "", solid: true, visible: 1,
  },
  paramFields: [
    { id: "count", label: "Count", kind: "number", step: 10 },
    { id: "seed", label: "Seed", kind: "number", step: 1 },
    { id: "center", label: "Centre", kind: "vector", group: "Where" },
    { id: "radius", label: "Radius", kind: "number", step: 5, group: "Where" },
    { id: "minHeight", label: "Height From", kind: "number", step: 1, group: "Where" },
    { id: "maxHeight", label: "Height To", kind: "number", step: 1, group: "Where" },
    { id: "minSlope", label: "Slope From (°)", kind: "number", step: 1, group: "Where" },
    { id: "maxSlope", label: "Slope To (°)", kind: "number", step: 1, group: "Where" },
    { id: "minGrass", label: "Grass From (0–1)", kind: "number", step: 0.05, group: "Where" },
    { id: "maxGrass", label: "Grass To (0–1)", kind: "number", step: 0.05, group: "Where" },
    { id: "spacing", label: "Spacing", kind: "number", step: 0.5, group: "Where" },
    { id: "avoid", label: "Keep Clear (x z radius, …)", kind: "text", multiline: true, group: "Where" },
    { id: "scaleMin", label: "Scale From", kind: "number", step: 0.1, group: "Size" },
    { id: "scaleMax", label: "Scale To", kind: "number", step: 0.1, group: "Size" },
    { id: "sink", label: "Sink into the Ground", kind: "number", step: 0.05, group: "Size" },
    { id: "solid", label: "Solid (stops the Player)", kind: "boolean", group: "Size" },
  ],
  ...placeHandleDefs("center"),
  evaluate: (inputs, params, ctx) => {
    const field = landscapeInput(inputs.landscape);
    if (!field) return { geometry: inputs.geometry ?? null, points: [], ups: [], scales: [], count: 0 };
    const draw = (r: { points: THREE.Vector3[]; ups: THREE.Vector3[]; scales: number[]; count: number }) => {
      const at = asVector3(params.center, new THREE.Vector3());
      const geometry = inputs.geometry instanceof THREE.Object3D
        ? INSTANCE_ON_POINTS_NODE.evaluate({ geometry: inputs.geometry, points: r.points, scales: r.scales }, { ...INSTANCE_ON_POINTS_NODE.defaultParams, rotationJitter: 180, axis: "Y", seed: params.seed, visible: params.visible }, { ...ctx, nodeId: `${ctx.nodeId}#copies` }).geometry
        : null;
      if (geometry instanceof THREE.Object3D) geometry.traverse((o) => (o.userData.nodeId = ctx.nodeId));
      return { ...r, geometry, __controlPoints: [new THREE.Vector3(at.x, sampleHeight(field, at.x, at.z), at.z)] };
    };
    const p = (id: string, fallback: number) => numberInput(undefined, params[id], fallback);
    const wanted = Math.max(0, Math.min(20000, Math.floor(numberInput(inputs.count, params.count, 200))));
    const seed = Math.floor(numberInput(inputs.seed, params.seed, 1));
    const center = asVector3(params.center, new THREE.Vector3());
    const key = JSON.stringify([wanted, seed, center, params.radius, params.minHeight, params.maxHeight, params.minSlope, params.maxSlope, params.minGrass, params.maxGrass, params.spacing, params.scaleMin, params.scaleMax, params.sink, params.avoid]);
    const known = scatterCache.get(ctx.nodeId);
    if (known && known.key === key && known.field === field) return draw(known.result);

    const random = mulberry(seed * 7001 + 3);
    const radius = p("radius", 100);
    const spacing = Math.max(0, p("spacing", 1.5));
    // The default keeps clear of the beach; a ground read off an object has none, only an edge.
    const lowest = field.floor !== undefined && p("minHeight", 0.5) <= 0.5 ? field.floor - 0.01 : p("minHeight", 0.5);
    const avoid = parseCircles(String(params.avoid ?? ""));
    const cosLo = Math.cos(THREE.MathUtils.degToRad(p("maxSlope", 35)));
    const cosHi = Math.cos(THREE.MathUtils.degToRad(p("minSlope", 0)));
    const points: THREE.Vector3[] = [];
    const ups: THREE.Vector3[] = [];
    const scales: number[] = [];
    const grid = new Map<string, THREE.Vector3[]>();
    const cell = Math.max(spacing, 0.5);
    for (let tries = 0; tries < wanted * 14 && points.length < wanted; tries++) {
      const a = random() * Math.PI * 2;
      const r = Math.sqrt(random()) * radius;
      const x = center.x + Math.cos(a) * r;
      const z = center.z + Math.sin(a) * r;
      if (Math.abs(x) > field.size / 2 || Math.abs(z) > field.size / 2) continue;
      const y = sampleHeight(field, x, z);
      if (y < lowest || y > p("maxHeight", 999)) continue;
      const n = sampleNormal(field, x, z);
      if (n.y < cosLo || n.y > cosHi + 1e-6) continue;
      const g = sampleCover(field, x, z, 0);
      if (g < p("minGrass", 0) || g > p("maxGrass", 1)) continue;
      if (avoid.some((c) => Math.hypot(x - c[0], z - c[1]) < c[2])) continue;
      if (spacing > 0) {
        const gx = Math.floor(x / cell);
        const gz = Math.floor(z / cell);
        let clash = false;
        for (let i = -1; i <= 1 && !clash; i++) for (let j = -1; j <= 1 && !clash; j++) clash = (grid.get(`${gx + i},${gz + j}`) ?? []).some((q) => Math.hypot(q.x - x, q.z - z) < spacing);
        if (clash) continue;
        const list = grid.get(`${gx},${gz}`) ?? [];
        list.push(new THREE.Vector3(x, 0, z));
        grid.set(`${gx},${gz}`, list);
      }
      const s = p("scaleMin", 0.6) + (p("scaleMax", 1.6) - p("scaleMin", 0.6)) * Math.pow(random(), 1.8);
      points.push(new THREE.Vector3(x, y - p("sink", 0) * s, z));
      ups.push(n);
      scales.push(s);
    }
    const result = { points, ups, scales, count: points.length };
    scatterCache.set(ctx.nodeId, { id: ctx.nodeId, key, field, result });
    return draw(result);
  },
};

export const GROUND_POINT_NODE: NodeDefinition = {
  type: "game/ground-point",
  label: "Place on Ground",
  category: "game",
  description: "Stands something on a Landscape: give it an x and a z, get back the matrix and position at ground height.",
  pure: true,
  inputs: [LANDSCAPE_INPUT, { id: "position", label: "Position (X, Z)", type: "vector" }, { id: "rotation", label: "Turn (°)", type: "value" }],
  outputs: [
    { id: "matrix", label: "Matrix", type: "matrix" },
    { id: "position", label: "Position", type: "vector" },
    { id: "height", label: "Height", type: "value" },
  ],
  defaultParams: { position: new THREE.Vector3(0, 0, 0), rotation: 0, scale: 1, tilt: 0 },
  paramFields: [
    { id: "position", label: "Position (Y = above the ground)", kind: "vector" },
    { id: "rotation", label: "Turn (°)", kind: "number", step: 5 },
    { id: "scale", label: "Scale", kind: "number", step: 0.1 },
    { id: "tilt", label: "Follow the Slope (0–1)", kind: "number", step: 0.1 },
  ],
  evaluate: (inputs, params) => {
    const field = landscapeInput(inputs.landscape);
    const at = asVector3(inputs.position, asVector3(params.position, new THREE.Vector3()));
    const height = field ? sampleHeight(field, at.x, at.z) : 0;
    const position = new THREE.Vector3(at.x, height + at.y, at.z);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(numberInput(inputs.rotation, params.rotation, 0)));
    const tilt = Math.max(0, Math.min(1, numberInput(undefined, params.tilt, 0)));
    if (field && tilt > 0) {
      const lean = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), sampleNormal(field, at.x, at.z));
      q.premultiply(new THREE.Quaternion().slerp(lean, tilt));
    }
    const s = numberInput(undefined, params.scale, 1);
    return { matrix: new THREE.Matrix4().compose(position, q, new THREE.Vector3(s, s, s)), position, height };
  },
};

/** What the Sky asks of the renderer: its haze always, its look unless the Render node has effects of its own. */
export interface SkyPicture {
  fog: PostProcessConfig;
  effects: PostProcessConfig[];
}

const CLEAR = { overcast: 0, mist: 0, aurora: 0, rainbow: 0, glow: 0, warmth: 0, saturation: 1 };
const MOODS: Record<string, Record<string, unknown>> = {
  day: { ...CLEAR, hour: 14, clouds: 0.45 },
  golden: { ...CLEAR, hour: 18.7, clouds: 0.5, warmth: 0.2 },
  grey: { ...CLEAR, hour: 11, clouds: 0.9, overcast: 0.92, mist: 0.25, saturation: 0.55 },
  fog: { ...CLEAR, hour: 10, clouds: 0.8, overcast: 0.9, mist: 0.85, saturation: 0.5 },
  dawn: { ...CLEAR, hour: 5, clouds: 0.45, warmth: 0.1 },
  night: { ...CLEAR, hour: 23.5, clouds: 0.25 },
  aurora: { ...CLEAR, hour: 23.5, clouds: 0.15, aurora: 1, saturation: 1.05 },
};
const MOOD_LABELS = ["Clear Day", "Golden Evening", "Grey Morning", "Thick Fog", "Dawn", "Night", "Northern Lights"];

interface SkyState {
  group: THREE.Group;
  dome: ReturnType<typeof createSkyDome>;
  sun: THREE.DirectionalLight;
  hemi: THREE.HemisphereLight;
  atmosphere: Atmosphere;
}
const skyCache = createNodeCache<SkyState>((s) => {
  s.dome.geometry.dispose();
  s.dome.material.dispose();
  s.sun.dispose();
});

export const SKY_NODE: NodeDefinition = {
  type: "game/sky",
  label: "Living Sky",
  category: "game",
  description:
    "Sky, sun or moon, clouds and aurora for any hour, with the light, the haze and the look of the picture that go with them. Pick a mood, then turn the hour. A Story can change any of it as it goes.",
  inputs: [
    { id: "hour", label: "Hour (0–24)", type: "value" },
    { id: "overcast", label: "Overcast", type: "value" },
    { id: "clouds", label: "Clouds", type: "value" },
    { id: "mist", label: "Mist", type: "value" },
    { id: "aurora", label: "Aurora", type: "value" },
    { id: "rainbow", label: "Rainbow", type: "value" },
    { id: "glow", label: "Horizon Glow", type: "value" },
    { id: "tintAmount", label: "Tint Amount", type: "value" },
    playerInput("focus", "Shadow Centre"),
  ],
  outputs: [
    { id: "geometry", label: "Geometry", type: "geometry" },
    { id: "atmosphere", label: "Atmosphere", type: "any", provides: "atmosphere" },
    { id: "fogColor", label: "Fog Color", type: "color" },
    { id: "fogDensity", label: "Fog Density", type: "value" },
    { id: "night", label: "Night (0–1)", type: "value" },
    { id: "sunDirection", label: "Light Direction", type: "vector" },
  ],
  defaultParams: {
    mood: "day", exposure: 1, saturation: 1, warmth: 0, contrast: 1, bloom: 0.32, vignette: 0.3, frost: 0, grain: 0.02, picture: true,
    hour: 14, overcast: 0, clouds: 0.45, mist: 0, aurora: 0, rainbow: 0, glow: 0, tintAmount: 0,
    noonElevation: 38, azimuth: 0, clearDensity: 0.0028, mistDensity: 0.05, wind: 1,
    auroraA: new THREE.Color(0x2bff9a), auroraB: new THREE.Color(0x9a4dff), glowColor: new THREE.Color(0xff4a12), glowDirection: new THREE.Vector3(1, 0.1, 0),
    tint: new THREE.Color(0xffc080), sunStrength: 1, skyStrength: 1, shadows: true, shadowRange: 34, focus: new THREE.Vector3(0, 0, 0),
  },
  paramFields: [
    { id: "mood", label: "Mood", kind: "select", options: Object.keys(MOODS), optionLabels: MOOD_LABELS, presets: MOODS },
    { id: "hour", label: "Hour (0–24)", kind: "number", step: 0.25 },
    { id: "overcast", label: "Overcast (0–1)", kind: "number", step: 0.05 },
    { id: "clouds", label: "Clouds (0–1)", kind: "number", step: 0.05 },
    { id: "mist", label: "Mist (0–1)", kind: "number", step: 0.05 },
    { id: "aurora", label: "Aurora (0–1)", kind: "number", step: 0.05 },
    { id: "rainbow", label: "Rainbow (0–1)", kind: "number", step: 0.05 },
    { id: "noonElevation", label: "Sun Height at Noon (°)", kind: "number", step: 1, group: "Sun" },
    { id: "azimuth", label: "Turn (°)", kind: "number", step: 5, group: "Sun" },
    { id: "sunStrength", label: "Sun Strength", kind: "number", step: 0.1, group: "Sun" },
    { id: "skyStrength", label: "Sky Light Strength", kind: "number", step: 0.1, group: "Sun" },
    { id: "shadows", label: "Cast Shadows", kind: "boolean", group: "Sun" },
    { id: "shadowRange", label: "Shadow Range", kind: "number", step: 5, group: "Sun" },
    { id: "clearDensity", label: "Fog Density, Clear", kind: "number", step: 0.0005, group: "Air" },
    { id: "mistDensity", label: "Fog Density, Full Mist", kind: "number", step: 0.005, group: "Air" },
    { id: "wind", label: "Cloud Speed", kind: "number", step: 0.1, group: "Air" },
    { id: "tint", label: "Tint", kind: "color", group: "Air" },
    { id: "tintAmount", label: "Tint Amount", kind: "number", step: 0.05, group: "Air" },
    { id: "auroraA", label: "Aurora, Low", kind: "color", group: "Aurora & Glow" },
    { id: "auroraB", label: "Aurora, High", kind: "color", group: "Aurora & Glow" },
    { id: "glow", label: "Horizon Glow (a far fire)", kind: "number", step: 0.1, group: "Aurora & Glow" },
    { id: "glowColor", label: "Glow Color", kind: "color", group: "Aurora & Glow" },
    { id: "glowDirection", label: "Glow Direction", kind: "vector", group: "Aurora & Glow" },
    { id: "picture", label: "Grade the Picture (unless Render has effects of its own)", kind: "boolean", group: "Picture" },
    { id: "exposure", label: "Exposure", kind: "number", step: 0.05, group: "Picture" },
    { id: "saturation", label: "Colour (0 grey, 1 natural)", kind: "number", step: 0.05, group: "Picture" },
    { id: "warmth", label: "Warmth (−1…1)", kind: "number", step: 0.05, group: "Picture" },
    { id: "contrast", label: "Contrast", kind: "number", step: 0.02, group: "Picture" },
    { id: "bloom", label: "Light Bleeding", kind: "number", step: 0.05, group: "Picture" },
    { id: "vignette", label: "Dark Corners", kind: "number", step: 0.05, group: "Picture" },
    { id: "frost", label: "Frost (0–1)", kind: "number", step: 0.05, group: "Picture" },
    { id: "grain", label: "Grain", kind: "number", step: 0.005, group: "Picture" },
  ],
  evaluate: (inputs, params, ctx) => {
    let s = skyCache.get(ctx.nodeId);
    if (!s) {
      const sun = new THREE.DirectionalLight(0xffffff, 3);
      sun.shadow.mapSize.set(2048, 2048);
      sun.shadow.bias = -0.0004;
      sun.shadow.normalBias = 0.06;
      sun.shadow.radius = 1.6;
      const hemi = new THREE.HemisphereLight(0xffffff, 0x444444, 1.5);
      const dome = createSkyDome();
      const group = new THREE.Group();
      group.add(dome, sun, sun.target, hemi);
      group.traverse((o) => (o.userData.nodeId = ctx.nodeId));
      s = { group, dome, sun, hemi, atmosphere: createAtmosphere() };
      skyCache.set(ctx.nodeId, s);
    }
    const n = (id: string, fallback: number) => numberInput(inputs[id], params[id], fallback);
    const mist = Math.max(0, Math.min(1, n("mist", 0)));
    const atm = updateAtmosphere(s.atmosphere, {
      hour: n("hour", 14),
      noonElevation: n("noonElevation", 38),
      azimuth: THREE.MathUtils.degToRad(n("azimuth", 0)),
      overcast: n("overcast", 0),
      mist,
      clearDensity: Math.max(1e-5, n("clearDensity", 0.0028)),
      mistDensity: Math.max(1e-5, n("mistDensity", 0.05)),
      tint: asColor(params.tint),
      tintAmount: Math.max(0, Math.min(1, n("tintAmount", 0))),
    });
    updateSkyDome(s.dome, atm, {
      time: ctx.time ?? 0,
      clouds: Math.max(0, Math.min(1, n("clouds", 0.45))),
      aurora: Math.max(0, n("aurora", 0)),
      auroraA: asColor(params.auroraA),
      auroraB: asColor(params.auroraB),
      mist,
      rainbow: Math.max(0, n("rainbow", 0)),
      wind: n("wind", 1),
      glow: Math.max(0, n("glow", 0)),
      glowColor: asColor(params.glowColor),
      glowDir: vec(params.glowDirection, new THREE.Vector3(1, 0, 0)),
    });

    const range = Math.max(4, n("shadowRange", 34));
    const camera = s.sun.shadow.camera;
    if (camera.right !== range) {
      camera.left = camera.bottom = -range;
      camera.right = camera.top = range;
      camera.near = 1;
      camera.far = range * 6;
      camera.updateProjectionMatrix();
    }
    const focus = vec(inputs.focus, vec(params.focus));
    // Moved in whole shadow texels, or every edge would crawl as the player walks.
    const texel = (range * 2) / s.sun.shadow.mapSize.x;
    const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), atm.lightDir).normalize();
    const up = new THREE.Vector3().crossVectors(atm.lightDir, right);
    const a = Math.round(focus.dot(right) / texel) * texel;
    const b = Math.round(focus.dot(up) / texel) * texel;
    const c = focus.dot(atm.lightDir);
    s.sun.target.position.copy(right).multiplyScalar(a).addScaledVector(up, b).addScaledVector(atm.lightDir, c);
    s.sun.position.copy(s.sun.target.position).addScaledVector(atm.lightDir, range * 3);
    s.sun.color.copy(atm.lightColor);
    s.sun.intensity = atm.lightIntensity * Math.max(0, n("sunStrength", 1));
    s.sun.castShadow = Boolean(params.shadows ?? true) && atm.lightIntensity > 0.3;
    s.hemi.color.copy(atm.hemiSky);
    s.hemi.groundColor.copy(atm.hemiGround);
    s.hemi.intensity = atm.hemiIntensity * Math.max(0, n("skyStrength", 1));
    return { geometry: s.group, atmosphere: atm, fogColor: atm.fog, fogDensity: atm.fogDensity, night: atm.night, sunDirection: atm.lightDir.clone(),
      __picture: {
        fog: { type: "fog", nodeId: `${ctx.nodeId}#fog`, params: { mode: "exponential", color: atm.fog, density: atm.fogDensity } },
        effects: params.picture === false ? [] : [
          ...(n("bloom", 0.32) > 0 ? [{ type: "bloom", nodeId: `${ctx.nodeId}#bloom`, params: { strength: n("bloom", 0.32), radius: 0.6, threshold: 0.92 } }] : []),
          { type: "film-grade", nodeId: `${ctx.nodeId}#grade`, params: { exposure: Math.max(0, n("exposure", 1)), contrast: n("contrast", 1), saturation: Math.max(0, n("saturation", 1)), warmth: n("warmth", 0), vignette: Math.max(0, n("vignette", 0.3)), frost: Math.max(0, Math.min(1, n("frost", 0))), grain: Math.max(0, n("grain", 0.02)), filmic: true } },
        ],
      } satisfies SkyPicture,
    };
  },
};

type ShaderMesh = THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
const waterCache = createNodeCache<{ mesh: ShaderMesh; extent: number; shore?: { mesh: ShaderMesh; key: string } }>((s) => {
  s.shore?.mesh.geometry.dispose();
  s.shore?.mesh.material.dispose();
  s.mesh.geometry.dispose();
  s.mesh.material.dispose();
});

export const WATER_NODE: NodeDefinition = {
  type: "game/water",
  label: "Water Surface",
  category: "game",
  description: "A sea, a lake or a pool that knows how deep it is: clear at the edge, dark offshore, foam walking up the beach. Wire the Landscape and the sky's Atmosphere.",
  // A sea from before it had a shore looks as it did.
  newNodeParams: { swash: 0.24 },
  inputs: [LANDSCAPE_INPUT, ATMOSPHERE_INPUT, playerInput("viewer", "Viewer"), { id: "center", label: "Centre", type: "vector" }, { id: "level", label: "Level (Y)", type: "value" }],
  outputs: [{ id: "geometry", label: "Geometry", type: "geometry" }],
  defaultParams: {
    level: 0, onGround: false, center: new THREE.Vector3(0, 0, 0), extent: 900, radius: 0, shallow: new THREE.Color(0x2f7f86), deep: new THREE.Color(0x0b2a3c), foam: new THREE.Color(0xf4f8fb),
    waves: 1, clarity: 0.35, foamWidth: 1.6, glow: 0, swash: 0,
  },
  paramFields: [
    { id: "level", label: "Level (Y)", kind: "number", step: 0.1 },
    { id: "onGround", label: "Level from the Ground at its Centre", kind: "boolean" },
    { id: "center", label: "Centre", kind: "vector" },
    { id: "extent", label: "Extent", kind: "number", step: 10 },
    { id: "radius", label: "Round Pool Radius (0 = open)", kind: "number", step: 0.5 },
    { id: "shallow", label: "Shallow", kind: "color", group: "Look" },
    { id: "deep", label: "Deep", kind: "color", group: "Look" },
    { id: "foam", label: "Foam", kind: "color", group: "Look" },
    { id: "waves", label: "Waves", kind: "number", step: 0.1, group: "Look" },
    { id: "clarity", label: "Murkiness", kind: "number", step: 0.05, group: "Look" },
    { id: "foamWidth", label: "Foam Depth", kind: "number", step: 0.1, group: "Look" },
    { id: "swash", label: "Waves Run up the Beach (m, 0 = still edge)", kind: "number", step: 0.02, group: "Look" },
    { id: "glow", label: "Inner Glow", kind: "number", step: 0.05, group: "Look" },
  ],
  evaluate: (inputs, params, ctx) => {
    const n = (id: string, fallback: number) => numberInput(inputs[id], params[id], fallback);
    const extent = Math.max(1, n("extent", 900));
    let s = waterCache.get(ctx.nodeId);
    if (!s || s.extent !== extent) {
      s?.mesh.geometry.dispose();
      const mesh = s?.mesh ?? new THREE.Mesh(new THREE.BufferGeometry(), createWaterMaterial());
      mesh.geometry = createWaterGeometry(extent);
      mesh.renderOrder = 910;
      mesh.frustumCulled = false;
      mesh.userData.nodeId = ctx.nodeId;
      s = { mesh, extent };
      waterCache.set(ctx.nodeId, s);
    }
    const u = s.mesh.material.uniforms;
    const field = landscapeInput(inputs.landscape);
    const radius = Math.max(0, n("radius", 0));
    const center = vec(inputs.center, vec(params.center));
    // An open sea keeps its fine ripples under whoever is looking; a pool stays where it was dug.
    if (radius === 0 && inputs.viewer instanceof THREE.Vector3) center.copy(inputs.viewer);
    // A pool's level is said from the ground it sits in, when asked: easier than knowing how high the hill is.
    const level = n("level", 0) + (params.onGround && field ? sampleHeight(field, center.x, center.z) : 0);
    setAirUniforms(u, asAtmosphere(inputs.atmosphere), ctx.time ?? 0);
    u.uShallow.value.copy(asColor(params.shallow));
    u.uDeep.value.copy(asColor(params.deep));
    u.uFoam.value.copy(asColor(params.foam));
    u.uWaves.value = n("waves", 1);
    u.uClarity.value = Math.max(0.001, n("clarity", 0.35));
    u.uFoamWidth.value = Math.max(0, n("foamWidth", 1.6));
    u.uGlow.value = n("glow", 0);
    u.uField.value = field?.texture ?? null;
    u.uFieldSize.value = field?.size ?? 1;
    u.uHasField.value = field ? 1 : 0;
    u.uRadius.value = radius;
    u.uCenter.value.set(center.x, center.z);
    u.uFieldRes.value = field?.res ?? 1;
    const swash = radius === 0 ? Math.max(0, Math.min(2, n("swash", 0))) : 0;
    u.uSwash.value = swash;
    if (field && swash > 0) {
      const key = `${field.texture.uuid}|${level.toFixed(3)}|${swash}`;
      if (!s.shore) {
        const mesh: ShaderMesh = new THREE.Mesh(new THREE.BufferGeometry(), createShoreMaterial(s.mesh.material));
        mesh.renderOrder = 909;
        mesh.frustumCulled = false;
        mesh.raycast = () => {};
        mesh.userData.nodeId = ctx.nodeId;
        s.mesh.add(mesh);
        s.shore = { mesh, key: "" };
      }
      if (s.shore.key !== key) {
        s.shore.key = key;
        s.shore.mesh.geometry.dispose();
        s.shore.mesh.geometry = createShoreGeometry(field, level, swash);
        s.shore.mesh.material.uniforms.uLevel.value = level;
      }
    }
    if (s.shore) s.shore.mesh.visible = field !== null && swash > 0;
    s.mesh.matrixAutoUpdate = false;
    s.mesh.matrix.makeTranslation(center.x, level, center.z);
    return { geometry: s.mesh };
  },
};

const flowCache = createNodeCache<{ mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>; key: string; field: LandscapeField | null }>((s) => {
  s.mesh.geometry.dispose();
  s.mesh.material.dispose();
});

export const FLOW_NODE: NodeDefinition = {
  type: "game/flow",
  label: "River, Fall & Lava",
  category: "game",
  description: "A ribbon of water or lava running along a list of points, or a curve you drew, laid on the Landscape. Calm where it lies flat, white where it falls.",
  inputs: [CURVE_INPUT, LANDSCAPE_INPUT, ATMOSPHERE_INPUT, { id: "amount", label: "Amount (0–1)", type: "value" }, { id: "heat", label: "Heat", type: "value" }],
  outputs: [{ id: "geometry", label: "Geometry", type: "geometry" }],
  defaultParams: {
    points: "-10 0 3, 0 5 4, 10 20 5", width: 4, offset: 0.7, kind: "water", speed: 1, amount: 1, heat: 1, color: new THREE.Color(0x35707a), foam: new THREE.Color(0xf4fafc),
  },
  paramFields: [
    { id: "points", label: "Points (x z width, … or x y z width)", kind: "text", multiline: true },
    { id: "kind", label: "Kind", kind: "select", options: ["water", "lava"], optionLabels: ["Water", "Lava"] },
    { id: "width", label: "Width", kind: "number", step: 0.5 },
    { id: "offset", label: "Height above the Bed", kind: "number", step: 0.1 },
    { id: "speed", label: "Speed", kind: "number", step: 0.1 },
    { id: "amount", label: "Amount (0–1)", kind: "number", step: 0.05 },
    { id: "color", label: "Water Color", kind: "color", showIf: { kind: ["water"] } },
    { id: "foam", label: "Foam", kind: "color", showIf: { kind: ["water"] } },
    { id: "heat", label: "Heat", kind: "number", step: 0.1, showIf: { kind: ["lava"] } },
  ],
  ...pathHandleDefs("points"),
  evaluate: (inputs, params, ctx) => {
    const n = (id: string, fallback: number) => numberInput(inputs[id], params[id], fallback);
    const field = landscapeInput(inputs.landscape);
    const path = curvePath(inputs.curve);
    const key = `${path ? pathKey(path) : params.points}|${n("width", 4)}|${n("offset", 0.7)}`;
    let s = flowCache.get(ctx.nodeId);
    if (!s || s.key !== key || s.field !== field) {
      s?.mesh.geometry.dispose();
      const mesh = s?.mesh ?? new THREE.Mesh(new THREE.BufferGeometry(), createFlowMaterial());
      mesh.geometry = buildFlowGeometry(path ? path.map((p) => ({ x: p.x, z: p.z, y: field ? null : p.y, width: n("width", 4) })) : parseFlowPoints(String(params.points ?? ""), n("width", 4)), field, n("offset", 0.7));
      mesh.renderOrder = 905;
      mesh.userData.nodeId = ctx.nodeId;
      s = { mesh, key, field };
      flowCache.set(ctx.nodeId, s);
    }
    const u = s.mesh.material.uniforms;
    setAirUniforms(u, asAtmosphere(inputs.atmosphere), ctx.time ?? 0);
    u.uColor.value.copy(asColor(params.color));
    u.uFoam.value.copy(asColor(params.foam));
    u.uSpeed.value = n("speed", 1);
    u.uLava.value = params.kind === "lava" ? 1 : 0;
    u.uHeat.value = Math.max(0, n("heat", 1));
    const amount = Math.max(0, Math.min(1, n("amount", 1)));
    u.uAmount.value = amount;
    s.mesh.visible = amount > 0.004;
    return { geometry: s.mesh, __controlPoints: path ? [] : pathPoints(String(params.points ?? ""), field) };
  },
};

const coverCache = createNodeCache<{ mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>; key: string }>((s) => {
  s.mesh.geometry.dispose();
  s.mesh.material.dispose();
});

export const GROUND_COVER_NODE: NodeDefinition = {
  type: "game/ground-cover",
  label: "Wild Grass & Flowers",
  category: "game",
  description: "Grass and drifts of flowers, folded endlessly around a centre, parting where it walks (wire the player's position). They grow where the Landscape's painted ground says so, or where a map is white: wire a Terrain into Landscape, and the masks of its layers into the maps.",
  inputs: [LANDSCAPE_INPUT, ATMOSPHERE_INPUT, playerInput("center", "Centre"), { id: "grassMap", label: "Grass Map (where white)", type: "texture" }, { id: "flowerMap", label: "Flower Map (where white)", type: "texture" }, { id: "wind", label: "Wind", type: "value" }, { id: "flowers", label: "Flowers", type: "value" }],
  outputs: [{ id: "geometry", label: "Geometry", type: "geometry" }],
  defaultParams: {
    perSide: 260, area: 62, height: 0.36, width: 0.055, wind: 0.4, flowers: 1, seed: 1, center: new THREE.Vector3(0, 0, 0),
    baseColor: new THREE.Color(0x3b4a24), tipColor: new THREE.Color(0x7e8a46), dryColor: new THREE.Color(0xa8955a), flowerA: new THREE.Color(0x6a4fc0), flowerB: new THREE.Color(0xb79af0),
  },
  paramFields: [
    { id: "perSide", label: "Blades per Side", kind: "number", step: 10 },
    { id: "area", label: "Area (world units)", kind: "number", step: 5 },
    { id: "height", label: "Height", kind: "number", step: 0.05 },
    { id: "width", label: "Blade Width", kind: "number", step: 0.01 },
    { id: "wind", label: "Wind", kind: "number", step: 0.05 },
    { id: "flowers", label: "Flowers (0–1)", kind: "number", step: 0.05 },
    { id: "seed", label: "Seed", kind: "number", step: 1 },
    { id: "baseColor", label: "Root", kind: "color", group: "Colors" },
    { id: "tipColor", label: "Tip", kind: "color", group: "Colors" },
    { id: "dryColor", label: "Dry Tip", kind: "color", group: "Colors" },
    { id: "flowerA", label: "Flower, Low", kind: "color", group: "Colors" },
    { id: "flowerB", label: "Flower, High", kind: "color", group: "Colors" },
  ],
  evaluate: (inputs, params, ctx) => {
    const n = (id: string, fallback: number) => numberInput(inputs[id], params[id], fallback);
    const perSide = Math.max(4, Math.min(500, Math.floor(n("perSide", 210))));
    const area = Math.max(4, n("area", 64));
    const key = `${perSide}|${area}|${n("seed", 1)}`;
    let s = coverCache.get(ctx.nodeId);
    if (!s || s.key !== key) {
      s?.mesh.geometry.dispose();
      const mesh = s?.mesh ?? new THREE.Mesh(new THREE.BufferGeometry(), createCoverMaterial());
      mesh.geometry = buildCoverGeometry(perSide, area, n("seed", 1));
      mesh.frustumCulled = false;
      mesh.raycast = () => {};
      mesh.userData.nodeId = ctx.nodeId;
      s = { mesh, key };
      coverCache.set(ctx.nodeId, s);
    }
    const field = landscapeInput(inputs.landscape);
    s.mesh.visible = field !== null;
    const u = s.mesh.material.uniforms;
    const center = vec(inputs.center, vec(params.center));
    setAirUniforms(u, asAtmosphere(inputs.atmosphere), ctx.time ?? 0);
    u.uField.value = field?.texture ?? null;
    u.uFieldSize.value = field?.size ?? 1;
    // A mask says itself where it lies; a plain picture covers the ground.
    for (const [id, map, place] of [["grassMap", u.uGrassMap, u.uGrassPlace], ["flowerMap", u.uFlowerMap, u.uFlowerPlace]] as const) {
      const texture = inputs[id] instanceof THREE.Texture ? (inputs[id] as THREE.Texture) : null;
      const at = readMapPlacement(texture, new THREE.Vector2(), field?.size ?? 1);
      map.value = texture;
      place.value.set(at.center.x, at.center.y, texture ? at.size : 0);
    }
    u.uCenter.value.set(center.x, center.z);
    u.uPush.value.copy(center);
    u.uSize.value = area;
    u.uHeight.value = n("height", 0.5);
    u.uWidth.value = n("width", 0.085);
    u.uWind.value = n("wind", 0.4);
    u.uFlowers.value = Math.max(0, n("flowers", 1));
    u.uBase.value.copy(asColor(params.baseColor));
    u.uTipColor.value.copy(asColor(params.tipColor));
    u.uDry.value.copy(asColor(params.dryColor));
    u.uFlowerA.value.copy(asColor(params.flowerA));
    u.uFlowerB.value.copy(asColor(params.flowerB));
    return { geometry: s.mesh };
  },
};

export const GAME_WORLD_NODES: NodeDefinition[] = [LANDSCAPE_NODE, LANDSCAPE_SCATTER_NODE, GROUND_POINT_NODE, SKY_NODE, WATER_NODE, FLOW_NODE, GROUND_COVER_NODE];
