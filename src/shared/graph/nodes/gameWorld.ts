import * as THREE from "three";
import { NodeDefinition } from "../types";
import { createNodeCache } from "../nodeCaches";
import { asColor, numberInput } from "./object";
import { readMapPlacement } from "./vegetation";
import { asAtmosphere, createAtmosphere, updateAtmosphere, type Atmosphere } from "../../game/atmosphere";
import { sampleHeight, type LandscapeField } from "../../game/landscapeField";
import { createSkyDome, updateSkyDome } from "../../game/skyDome";
import { createShoreGeometry, createShoreMaterial, createWaterGeometry, createWaterMaterial } from "../../game/waterSurface";
import { buildFlowGeometry, createFlowMaterial, parseFlowPoints } from "../../game/flowSurface";
import { buildCoverGeometry, createCoverMaterial } from "../../game/groundCover";
import { setAirUniforms } from "../../game/litShader";
import type { PostProcessConfig } from "./postprocessing";
import { pathHandleDefs, pathPoints } from "./gameHandles";
import { ATMOSPHERE_INPUT, CURVE_INPUT, LANDSCAPE_INPUT, curvePath, landscapeInput, pathKey, playerInput, vec } from "./gameShared";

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
  category: "lighting",
  description:
    "Sky, sun or moon, clouds and aurora for any hour, with the light, the haze and the look of the picture that go with them. Pick a mood, then turn the hour, by a key or by a wire. No other light is needed.",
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
  description: "A sea, a lake or a pool that knows how deep it is: clear at the edge, dark offshore, foam walking up the beach. Wire the ground and the sky's Atmosphere.",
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
  description: "A ribbon of water or lava running along a list of points, or a curve you drew, laid on the ground. Calm where it lies flat, white where it falls.",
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
  description: "Grass and drifts of flowers, folded endlessly around a centre, parting where it walks (wire the player's position). They grow where the painted ground says so, or where a map is white: wire a Terrain into Landscape, and the masks of its layers into the maps.",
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

export const GAME_WORLD_NODES: NodeDefinition[] = [SKY_NODE, WATER_NODE, FLOW_NODE, GROUND_COVER_NODE];
