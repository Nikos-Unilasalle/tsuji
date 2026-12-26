import * as THREE from "three";
import { NodeDefinition } from "../types";
import { createNodeCache } from "../nodeCaches";
import { asColor, numberInput } from "./object";
import { accumulateEffect } from "./postprocessing";
import { asAtmosphere } from "../../game/atmosphere";
import { setAirUniforms, AIR_PARS_GLSL, FRAGMENT_END, airUniforms } from "../../game/litShader";
import { PLUME_PRESETS, WEATHER_KINDS, burstPower, createPlumeGeometry, createPlumeMaterial, createWeatherMesh, type PlumePreset, type WeatherKind } from "../../game/plume";
import { birdVertexShader, createBirdGeometry } from "../../game/creature";
import type { PulseValue } from "../../game/pulse";
import { findStory } from "../../game/storyRuntime";
import { sampleHeight } from "../../game/landscapeField";
import { playSound } from "../../game/sfx";
import { SOUND_EFFECT_NAMES } from "../../game/soundNames";
import { isKeyPressed } from "./keyboard";
import { round } from "../../game/cards/cards";
import { placeHandleDefs } from "./gameHandles";
import { ATMOSPHERE_INPUT, LANDSCAPE_INPUT, gameDelta, isRunning, landscapeInput, playerInput, pushPlayer, vec, type GameClock } from "./gameShared";

const plumeCache = createNodeCache<{ mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>; count: number; clock: GameClock; launchedAt: number }>((s) => {
  s.mesh.geometry.dispose();
  s.mesh.material.dispose();
});

const PRESET_NAMES = Object.keys(PLUME_PRESETS);
const PRESET_LABELS: Record<string, string> = { steam: "Steam", geyser: "Geyser", smoke: "Smoke", spray: "Spray", lava: "Lava Fountain", embers: "Embers", fireflies: "Fireflies", fire: "Fire" };

export const PLUME_NODE: NodeDefinition = {
  type: "game/plume",
  label: "Plume",
  category: "game",
  description:
    "Steam, a geyser, smoke, spray, embers — puffs drawn entirely on the graphics card. Give it a Period and it erupts by itself; with a throwing speed, an eruption lifts whoever stands on it. Drag it in the view.",
  inputs: [
    ATMOSPHERE_INPUT,
    LANDSCAPE_INPUT,
    playerInput("body", "Body (Player)"),
    { id: "position", label: "Position", type: "vector" },
    { id: "power", label: "Power (0–1)", type: "value" },
    { id: "wind", label: "Wind", type: "vector" },
  ],
  outputs: [
    { id: "geometry", label: "Geometry", type: "geometry" },
    { id: "eruption", label: "Eruption (0–1)", type: "value" },
    { id: "launch", label: "Launch", type: "vector" },
    { id: "launched", label: "Launched", type: "value" },
  ],
  defaultParams: {
    preset: "steam", location: new THREE.Vector3(0, 0, 0), onGround: true, event: "", story: "main", power: 1, wind: new THREE.Vector3(0.4, 0, 0.1), size: 1, seed: 1, period: 0, burst: 2, phase: 0, launchSpeed: 0, launchRadius: 1.6,
    launchDirection: new THREE.Vector3(0, 0, 0), ...PLUME_PRESETS.steam,
  },
  paramFields: [
    { id: "preset", label: "Kind", kind: "select", options: PRESET_NAMES, optionLabels: PRESET_NAMES.map((n) => PRESET_LABELS[n]), presets: PLUME_PRESETS as unknown as Record<string, Record<string, unknown>> },
    { id: "location", label: "Location (Y: above the ground)", kind: "vector" },
    { id: "onGround", label: "On the Ground", kind: "boolean" },
    { id: "power", label: "Power (0–1)", kind: "number", step: 0.05 },
    { id: "size", label: "Overall Size", kind: "number", step: 0.1 },
    { id: "wind", label: "Wind", kind: "vector" },
    { id: "period", label: "Erupts Every (s, 0 = always)", kind: "number", step: 1, group: "Eruption" },
    { id: "burst", label: "Lasts (s)", kind: "number", step: 0.5, group: "Eruption" },
    { id: "phase", label: "Offset (s)", kind: "number", step: 0.5, group: "Eruption" },
    { id: "launchSpeed", label: "Throws a Body at (units/s)", kind: "number", step: 1, group: "Eruption" },
    { id: "launchRadius", label: "Within", kind: "number", step: 0.1, group: "Eruption" },
    { id: "launchDirection", label: "Sideways Push", kind: "vector", group: "Eruption" },
    { id: "event", label: "Tells the Story (event)", kind: "text", group: "Eruption" },
    { id: "count", label: "Puffs", kind: "number", step: 10, group: "Shape" },
    { id: "speed", label: "Rise Speed", kind: "number", step: 0.5, group: "Shape" },
    { id: "spread", label: "Spread", kind: "number", step: 0.05, group: "Shape" },
    { id: "gravity", label: "Gravity", kind: "number", step: 0.5, group: "Shape" },
    { id: "life", label: "Life (s)", kind: "number", step: 0.5, group: "Shape" },
    { id: "radius", label: "Source Radius", kind: "number", step: 0.1, group: "Shape" },
    { id: "size0", label: "Size at Birth", kind: "number", step: 0.1, group: "Shape" },
    { id: "size1", label: "Size at Death", kind: "number", step: 0.1, group: "Shape" },
    { id: "turbulence", label: "Turbulence", kind: "number", step: 0.1, group: "Shape" },
    { id: "stretch", label: "Stretch along Motion", kind: "number", step: 0.1, group: "Shape" },
    { id: "colorA", label: "Color at Birth", kind: "color", group: "Look" },
    { id: "colorB", label: "Color at Death", kind: "color", group: "Look" },
    { id: "opacity", label: "Opacity", kind: "number", step: 0.05, group: "Look" },
    { id: "glow", label: "Glow (0 = lit by the sky)", kind: "number", step: 0.5, group: "Look" },
    { id: "soft", label: "Softness", kind: "number", step: 0.05, group: "Look" },
    { id: "seed", label: "Seed", kind: "number", step: 1, group: "Look" },
  ],
  ...placeHandleDefs("location"),
  evaluate: (inputs, params, ctx) => {
    const preset: PlumePreset = PLUME_PRESETS[String(params.preset)] ?? PLUME_PRESETS.steam;
    // The panel writes a preset's numbers into the params; a hand-written file may only name it.
    const steam = PLUME_PRESETS.steam;
    const own = (id: keyof PlumePreset) => {
      const raw = params[id];
      const v = raw instanceof THREE.Color ? raw.getHex() : Number(raw);
      return Number.isFinite(v) && !(params.preset !== "steam" && v === steam[id]) ? v : preset[id];
    };
    const count = Math.max(1, Math.min(4000, Math.floor(own("count"))));
    let s = plumeCache.get(ctx.nodeId);
    if (!s || s.count !== count) {
      s?.mesh.geometry.dispose();
      const mesh = s?.mesh ?? new THREE.Mesh(new THREE.InstancedBufferGeometry(), createPlumeMaterial());
      mesh.geometry = createPlumeGeometry(count, numberInput(undefined, params.seed, 1));
      mesh.frustumCulled = false;
      mesh.raycast = () => {};
      mesh.renderOrder = 930;
      mesh.userData.nodeId = ctx.nodeId;
      s = { mesh, count, clock: {}, launchedAt: -99 };
      plumeCache.set(ctx.nodeId, s);
    }
    const n = (id: string, fallback: number) => numberInput(inputs[id], params[id], fallback);
    const size = Math.max(0.01, n("size", 1));
    const power = Math.max(0, Math.min(1, n("power", 1)));
    const time = ctx.time ?? 0;
    const period = Math.max(0, n("period", 0));
    const burst = Math.max(0.1, n("burst", 2));
    const phase = n("phase", 0);
    const position = vec(inputs.position, vec(params.location));
    const field = landscapeInput(inputs.landscape);
    if (params.onGround !== false && field && !(inputs.position instanceof THREE.Vector3)) position.y += sampleHeight(field, position.x, position.z);
    const u = s.mesh.material.uniforms;
    setAirUniforms(u, asAtmosphere(inputs.atmosphere), time);
    const glow = own("glow");
    u.uVelocity.value.set(0, own("speed") * Math.sqrt(size), 0);
    u.uSpread.value = own("spread");
    u.uGravity.value = own("gravity");
    u.uLife.value = Math.max(0.05, own("life"));
    u.uRadius.value = own("radius") * size;
    u.uSize0.value = own("size0") * size;
    u.uSize1.value = own("size1") * size;
    u.uTurb.value = own("turbulence");
    u.uWind.value.copy(vec(inputs.wind, vec(params.wind)));
    u.uPeriod.value = period;
    u.uBurst.value = burst;
    u.uPhase.value = phase;
    u.uPower.value = power;
    u.uStretch.value = own("stretch");
    u.uSoft.value = Math.max(0.05, Math.min(1, own("soft")));
    u.uGlow.value = glow;
    u.uOpacity.value = own("opacity");
    u.uColorA.value.set(own("colorA"));
    u.uColorB.value.set(own("colorB"));
    s.mesh.material.blending = glow > 1.5 ? THREE.AdditiveBlending : THREE.NormalBlending;
    s.mesh.matrixAutoUpdate = false;
    s.mesh.matrix.makeTranslation(position.x, position.y, position.z);
    s.mesh.visible = power > 0.004;

    const eruption = burstPower(time, period, burst, phase) * power;
    const { reset } = gameDelta(s.clock, ctx);
    if (reset) s.launchedAt = -99;
    const launch = new THREE.Vector3();
    const speed = n("launchSpeed", 0);
    let launched = 0;
    if (speed > 0 && eruption > 0.5 && inputs.body instanceof THREE.Vector3 && ctx.isPlaying !== false) {
      const b = inputs.body;
      const near = Math.hypot(b.x - position.x, b.z - position.z) < n("launchRadius", 1.6) && Math.abs(b.y - position.y) < 4;
      // Once per eruption: the jet lifts, it does not juggle.
      if (near && time - s.launchedAt > burst + 0.5) {
        s.launchedAt = time;
        launched = 1;
        launch.copy(vec(params.launchDirection)).setY(speed);
        pushPlayer(launch);
        if (params.event) findStory(String(params.story || "main"))?.emit(String(params.event));
      }
    }
    return { geometry: s.mesh, eruption, launch, launched, __controlPoints: [position.clone()] };
  },
};

const weatherCache = createNodeCache<{ mesh: ReturnType<typeof createWeatherMesh>; count: number; clock: GameClock; drift: THREE.Vector3 }>((s) => {
  s.mesh.geometry.dispose();
  s.mesh.material.dispose();
});
const WEATHER_NAMES = Object.keys(WEATHER_KINDS);

export const WEATHER_NODE: NodeDefinition = {
  type: "game/weather",
  label: "Rain, Snow & Ash",
  category: "game",
  description: "Weather falling all around the camera, wherever it goes. Amount takes it from nothing to a storm.",
  inputs: [ATMOSPHERE_INPUT, { id: "amount", label: "Amount (0–1)", type: "value" }, { id: "wind", label: "Wind", type: "vector" }],
  outputs: [{ id: "geometry", label: "Geometry", type: "geometry" }],
  defaultParams: { kind: "snow", amount: 0.5, count: 5000, wind: new THREE.Vector3(1, 0, 0.4), speed: 1, size: 1, seed: 1 },
  paramFields: [
    { id: "kind", label: "Kind", kind: "select", options: WEATHER_NAMES, optionLabels: ["Rain", "Snow", "Ash"] },
    { id: "amount", label: "Amount (0–1)", kind: "number", step: 0.05 },
    { id: "wind", label: "Wind", kind: "vector" },
    { id: "speed", label: "Fall Speed", kind: "number", step: 0.1 },
    { id: "size", label: "Size", kind: "number", step: 0.1 },
    { id: "count", label: "Flakes at Full Amount", kind: "number", step: 500 },
    { id: "seed", label: "Seed", kind: "number", step: 1 },
  ],
  evaluate: (inputs, params, ctx) => {
    const n = (id: string, fallback: number) => numberInput(inputs[id], params[id], fallback);
    const count = Math.max(1, Math.min(30000, Math.floor(n("count", 5000))));
    let s = weatherCache.get(ctx.nodeId);
    if (!s || s.count !== count) {
      s?.mesh.geometry.dispose();
      s?.mesh.material.dispose();
      s = { mesh: createWeatherMesh(count, n("seed", 1)), count, clock: {}, drift: new THREE.Vector3() };
      s.mesh.userData.nodeId = ctx.nodeId;
      weatherCache.set(ctx.nodeId, s);
    }
    const kind = WEATHER_KINDS[(WEATHER_NAMES.includes(String(params.kind)) ? params.kind : "snow") as WeatherKind];
    const wind = vec(inputs.wind, vec(params.wind));
    const { dt } = gameDelta(s.clock, ctx);
    // Summed rather than multiplied by the time, so a gust carries the flakes on instead of making them jump.
    s.drift.addScaledVector(wind, dt);
    const amount = Math.max(0, Math.min(1, n("amount", 0.5)));
    const u = s.mesh.material.uniforms;
    setAirUniforms(u, asAtmosphere(inputs.atmosphere), ctx.time ?? 0);
    u.uBox.value = kind.box;
    u.uFall.value = kind.fall * n("speed", 1);
    u.uWind.value.copy(wind);
    u.uDrift.value.copy(s.drift);
    u.uSize.value = kind.size * n("size", 1);
    u.uStreak.value = kind.streak;
    u.uSway.value = kind.sway;
    u.uAmount.value = amount;
    u.uColor.value.set(kind.color);
    u.uOpacity.value = kind.opacity;
    s.mesh.visible = amount > 0.002;
    s.mesh.geometry.instanceCount = Math.max(1, Math.ceil(count * Math.min(1, amount * 1.02)));
    // The shader also thins by seed; with the count already cut, every instance left is drawn.
    u.uAmount.value = 1;
    return { geometry: s.mesh };
  },
};

const pulseCache = createNodeCache<{ clock: GameClock; age: number; origin: THREE.Vector3; was: boolean; value: PulseValue }>();

export const ECHO_PULSE_NODE: NodeDefinition = {
  type: "game/pulse",
  label: "Echo Pulse",
  category: "game",
  description: "On a trigger, a ring of light spreads over the ground from a position, drawing the contour lines it passes. It shows where the objective is, and brings out what is hidden.",
  inputs: [{ id: "trigger", label: "Trigger", type: "value" }, playerInput("position", "Position (Player)")],
  outputs: [
    { id: "pulse", label: "Pulse", type: "any", provides: "pulse" },
    { id: "fired", label: "Fired", type: "value" },
    { id: "radius", label: "Radius", type: "value" },
    { id: "strength", label: "Strength", type: "value" },
  ],
  defaultParams: { key: "f", sound: "listen", volume: 0.8, event: "echo", story: "main", speed: 32, range: 130, cooldown: 1.5, strength: 1, color: new THREE.Color(0x7fe0ff) },
  paramFields: [
    { id: "key", label: "Key", kind: "text" },
    { id: "sound", label: "Sound", kind: "select", options: [...SOUND_EFFECT_NAMES] },
    { id: "volume", label: "Volume", kind: "number", step: 0.05 },
    { id: "event", label: "Tells the Story (event)", kind: "text" },
    { id: "speed", label: "Speed (units/s)", kind: "number", step: 1 },
    { id: "range", label: "Range", kind: "number", step: 5 },
    { id: "cooldown", label: "Rest Between Two (s)", kind: "number", step: 0.5 },
    { id: "strength", label: "Strength", kind: "number", step: 0.1 },
    { id: "color", label: "Color", kind: "color" },
  ],
  evaluate: (inputs, params, ctx) => {
    let s = pulseCache.get(ctx.nodeId);
    if (!s) {
      s = { clock: {}, age: 1e9, origin: new THREE.Vector3(), was: false, value: { isPulse: true, origin: new THREE.Vector3(), radius: 0, strength: 0, color: new THREE.Color() } };
      pulseCache.set(ctx.nodeId, s);
    }
    const { dt, reset } = gameDelta(s.clock, ctx);
    if (reset) s.age = 1e9;
    s.age += dt;
    const story = findStory(String(params.story || "main"));
    const down = Number(inputs.trigger) > 0.5 || (isRunning(ctx) && !story?.hud.locked && isKeyPressed(String(params.key ?? "")));
    let fired = 0;
    if (dt > 0) {
      if (down && !s.was && s.age > numberInput(undefined, params.cooldown, 1.5)) {
        s.age = 0;
        s.origin.copy(vec(inputs.position));
        fired = 1;
        story?.reveal(10);
        if (params.event) story?.emit(String(params.event));
        if (ctx.isPlaying === true) playSound(String(params.sound), 1, numberInput(undefined, params.volume, 0.8));
      }
      s.was = down;
    }
    const radius = Math.min(1e6, s.age * Math.max(0.1, numberInput(undefined, params.speed, 32)));
    const range = Math.max(1, numberInput(undefined, params.range, 130));
    const strength = radius < range ? Math.pow(1 - radius / range, 0.8) * numberInput(undefined, params.strength, 1) : 0;
    s.value.origin.copy(s.origin);
    s.value.radius = radius;
    s.value.strength = strength;
    s.value.color.copy(asColor(params.color));
    return { pulse: s.value, fired, radius: strength > 0 ? radius : 0, strength };
  },
};

const birdCache = createNodeCache<{ mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>; key: string }>((s) => {
  s.mesh.geometry.dispose();
  s.mesh.material.dispose();
});

const BIRD_FRAG = /* glsl */ `
varying float vShade; varying float vDepth; uniform vec3 uColor;
${AIR_PARS_GLSL}
void main(){
  gl_FragColor = vec4(airMix(uColor * airLight(0.6) * vShade, vDepth), 1.0);
  ${FRAGMENT_END}
}`;

export const BIRDS_NODE: NodeDefinition = {
  type: "game/birds",
  label: "Circling Birds",
  category: "game",
  description: "A colony of birds turning around a point, flapping and gliding. Cheap enough to put one on every cliff.",
  inputs: [ATMOSPHERE_INPUT, { id: "position", label: "Position", type: "vector" }, { id: "visible", label: "Visible", type: "value" }],
  outputs: [{ id: "geometry", label: "Geometry", type: "geometry" }],
  defaultParams: { position: new THREE.Vector3(0, 10, 0), visible: 1, count: 30, radius: 25, height: 8, speed: 7, size: 1, flap: 9, color: new THREE.Color(0xe9eef2), seed: 1 },
  paramFields: [
    { id: "position", label: "Position", kind: "vector" },
    { id: "visible", label: "Visible", kind: "boolean" },
    { id: "count", label: "Count", kind: "number", step: 1 },
    { id: "radius", label: "Radius", kind: "number", step: 1 },
    { id: "height", label: "Height Spread", kind: "number", step: 1 },
    { id: "speed", label: "Speed", kind: "number", step: 0.5 },
    { id: "size", label: "Size", kind: "number", step: 0.1 },
    { id: "flap", label: "Flapping", kind: "number", step: 0.5 },
    { id: "color", label: "Color", kind: "color" },
    { id: "seed", label: "Seed", kind: "number", step: 1 },
  ],
  paramHandleDots: true,
  paramHandles: (_i, position) => ({ position: new THREE.Vector3(round(position.x), round(position.y), round(position.z)) }),
  evaluate: (inputs, params, ctx) => {
    const n = (id: string, fallback: number) => numberInput(inputs[id], params[id], fallback);
    const count = Math.max(1, Math.min(2000, Math.floor(n("count", 30))));
    const key = `${count}|${n("seed", 1)}`;
    let s = birdCache.get(ctx.nodeId);
    if (!s || s.key !== key) {
      s?.mesh.geometry.dispose();
      const mesh = s?.mesh ?? new THREE.Mesh(new THREE.InstancedBufferGeometry(), new THREE.ShaderMaterial({
        vertexShader: birdVertexShader(), fragmentShader: BIRD_FRAG, side: THREE.DoubleSide, fog: true,
        uniforms: { ...airUniforms(), uRadius: { value: 1 }, uHeight: { value: 1 }, uSpeed: { value: 1 }, uScale: { value: 1 }, uFlap: { value: 1 }, uColor: { value: new THREE.Color() } },
      }));
      mesh.geometry = createBirdGeometry(count, n("seed", 1));
      mesh.frustumCulled = false;
      mesh.raycast = () => {};
      mesh.userData.nodeId = ctx.nodeId;
      s = { mesh, key };
      birdCache.set(ctx.nodeId, s);
    }
    const u = s.mesh.material.uniforms;
    setAirUniforms(u, asAtmosphere(inputs.atmosphere), ctx.time ?? 0);
    u.uRadius.value = Math.max(0.5, n("radius", 25));
    u.uHeight.value = n("height", 8);
    u.uSpeed.value = n("speed", 7);
    u.uScale.value = n("size", 1);
    u.uFlap.value = n("flap", 9);
    u.uColor.value.copy(asColor(params.color));
    const p = vec(inputs.position, vec(params.position));
    s.mesh.matrixAutoUpdate = false;
    s.mesh.matrix.makeTranslation(p.x, p.y, p.z);
    s.mesh.visible = n("visible", 1) > 0.5;
    return { geometry: s.mesh, __controlPoints: [p.clone()] };
  },
};

export const FILM_GRADE_NODE: NodeDefinition = {
  type: "postprocess/film-grade",
  label: "Film Grade",
  category: "postprocess",
  description: "The last look of the picture in one pass: exposure, a filmic roll-off, saturation (all the way to grey), warmth, vignette, frost creeping in from the edges, grain. Put it at the end of the chain.",
  inputs: [
    { id: "effect", label: "Post-Process", type: "postprocess" },
    { id: "exposure", label: "Exposure", type: "value" },
    { id: "saturation", label: "Saturation", type: "value" },
    { id: "warmth", label: "Warmth", type: "value" },
    { id: "vignette", label: "Vignette", type: "value" },
    { id: "frost", label: "Frost", type: "value" },
  ],
  outputs: [{ id: "effect", label: "Post-Process", type: "postprocess" }],
  defaultParams: { exposure: 1, contrast: 1.04, saturation: 1, warmth: 0, vignette: 0.35, frost: 0, grain: 0.025, filmic: true },
  paramFields: [
    { id: "exposure", label: "Exposure", kind: "number", step: 0.05 },
    { id: "filmic", label: "Filmic Roll-off", kind: "boolean" },
    { id: "contrast", label: "Contrast", kind: "number", step: 0.02 },
    { id: "saturation", label: "Saturation", kind: "number", step: 0.05 },
    { id: "warmth", label: "Warmth (−1…1)", kind: "number", step: 0.05 },
    { id: "vignette", label: "Vignette", kind: "number", step: 0.05 },
    { id: "frost", label: "Frost (0–1)", kind: "number", step: 0.05 },
    { id: "grain", label: "Grain", kind: "number", step: 0.005 },
  ],
  evaluate: (inputs, params, ctx) => {
    const n = (id: string, fallback: number) => numberInput(inputs[id], params[id], fallback);
    return {
      effect: accumulateEffect(inputs, {
        type: "film-grade",
        nodeId: ctx.nodeId,
        params: {
          exposure: Math.max(0, n("exposure", 1)), contrast: n("contrast", 1.04), saturation: Math.max(0, n("saturation", 1)), warmth: n("warmth", 0),
          vignette: Math.max(0, n("vignette", 0.35)), frost: Math.max(0, Math.min(1, n("frost", 0))), grain: Math.max(0, n("grain", 0.025)), filmic: Boolean(params.filmic ?? true),
        },
      }),
    };
  },
};

export const GAME_FX_NODES: NodeDefinition[] = [PLUME_NODE, WEATHER_NODE, ECHO_PULSE_NODE, BIRDS_NODE, FILM_GRADE_NODE];
