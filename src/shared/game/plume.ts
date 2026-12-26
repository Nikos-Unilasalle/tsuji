import * as THREE from "three";
import { AIR_PARS_GLSL, FRAGMENT_END, airUniforms } from "./litShader";
import { GAME_NOISE_GLSL, mulberry } from "./noise";

/**
 * Puffs, drops and sparks that need no simulation: each one's whole life is a formula of its birth time, worked out
 * in the vertex shader. A geyser, a chimney or a field of embers costs one draw call and nothing on the CPU, and the
 * same instant always looks the same — so it exports, and it can be scrubbed.
 */

const VERT = /* glsl */ `
attribute vec4 aSeed; attribute vec2 aSeed2;
varying vec2 vUv2; varying float vAge; varying float vDepth; varying float vSeed; varying float vAlpha; varying vec3 vW;
uniform vec3 uVelocity; uniform float uSpread; uniform float uGravity; uniform float uLife; uniform float uRadius; uniform float uSize0; uniform float uSize1;
uniform float uTurb; uniform vec3 uWind; uniform float uPeriod; uniform float uBurst; uniform float uPower; uniform float uStretch; uniform float uPhase;
uniform float uTime;
float burst(float t){
  if (uPeriod <= 0.0) return 1.0;
  float p = mod(t + uPhase, uPeriod);
  return smoothstep(0.0, 0.12, p) * (1.0 - smoothstep(uBurst * 0.6, uBurst, p));
}
void main(){
  float life = uLife * (0.7 + 0.6 * aSeed.w);
  float cycle = uTime / life + aSeed.x;
  float age = fract(cycle);
  float n = floor(cycle);
  float t = age * life;
  float birth = uTime - t;
  float strength = burst(birth) * uPower;
  float r1 = fract(aSeed.y + n * 0.6180);
  float r2 = fract(aSeed.z + n * 0.7549);
  float ang = r1 * 6.2831853; float rad = sqrt(r2);
  vec3 origin = vec3(cos(ang), 0.0, sin(ang)) * rad * uRadius;
  vec3 dir = vec3(cos(ang) * rad * uSpread, 1.0, sin(ang) * rad * uSpread);
  float jet = 0.55 + 0.45 * fract(aSeed2.x + n * 0.41);
  vec3 v = uVelocity.y * dir * jet * mix(0.45, 1.0, strength);
  vec3 p = origin + v * t; p.y -= 0.5 * uGravity * t * t;
  p += uWind * t * (0.4 + age);
  float w = uTurb * age * 1.5;
  p += vec3(sin(t * 1.3 + aSeed.y * 40.0), sin(t * 0.9 + aSeed.z * 40.0) * 0.4, cos(t * 1.1 + aSeed.x * 40.0)) * w;
  vec4 world = modelMatrix * vec4(p, 1.0);
  float size = mix(uSize0, uSize1, pow(age, 0.7)) * (0.7 + 0.6 * aSeed2.y);
  vec4 mv = viewMatrix * world;
  vec2 q = position.xy * size;
  if (uStretch > 0.0) {
    // Drops lie along the way they are going.
    vec3 vel = v + vec3(0.0, -uGravity * t, 0.0) + uWind;
    vec2 s = (viewMatrix * vec4(vel, 0.0)).xy; float l = length(s);
    vec2 a = l > 0.01 ? s / l : vec2(0.0, 1.0);
    q = vec2(-a.y, a.x) * position.x * size + a * position.y * size * (1.0 + uStretch * l * 0.1);
  } else {
    float rot = aSeed2.x * 6.28 + t * (aSeed2.y - 0.5) * 0.7;
    q = mat2(cos(rot), sin(rot), -sin(rot), cos(rot)) * q;
  }
  mv.xy += q;
  vUv2 = position.xy * 2.0; vAge = age; vDepth = -mv.z; vSeed = aSeed.y; vW = world.xyz;
  vAlpha = strength * smoothstep(0.0, 0.08, age) * (1.0 - smoothstep(0.45, 1.0, age)) * smoothstep(0.4, 2.2 + size * 0.5, vDepth);
  gl_Position = vAlpha < 0.004 ? vec4(2.0, 2.0, 2.0, 1.0) : projectionMatrix * mv;
}`;

const FRAG = /* glsl */ `
varying vec2 vUv2; varying float vAge; varying float vDepth; varying float vSeed; varying float vAlpha; varying vec3 vW;
uniform vec3 uColorA; uniform vec3 uColorB; uniform float uOpacity; uniform float uGlow; uniform float uSoft;
${AIR_PARS_GLSL}
${GAME_NOISE_GLSL}
void main(){
  float r = length(vUv2);
  float a = 1.0 - smoothstep(1.0 - uSoft, 1.0, r);
  if (uSoft > 0.5) a *= smoothstep(0.12, 0.85, gFbm2(vUv2 * 1.4 + vSeed * 30.0 + vAge * 1.5) + (1.0 - r) * 0.55);
  vec3 c = mix(uColorA, uColorB, vAge);
  // Steam lets the sun through on the side it comes from.
  float through = pow(max(dot(normalize(vW - cameraPosition), uLightDir), 0.0), 4.0);
  vec3 lit = c * airLight(0.55 + through * 0.9 - vUv2.y * -0.15);
  vec3 col = mix(lit, c, min(uGlow, 1.0)) * max(1.0, uGlow);
  float alpha = a * vAlpha * uOpacity;
  if (alpha < 0.003) discard;
  col = uGlow > 0.0 ? col * (1.0 - airFog(vDepth * 0.7)) : airMix(col, vDepth);
  gl_FragColor = vec4(col, alpha * (uGlow > 0.0 ? 1.0 : 1.0 - airFog(vDepth) * 0.5));
  ${FRAGMENT_END}
}`;

export interface PlumePreset {
  count: number;
  speed: number;
  spread: number;
  gravity: number;
  life: number;
  radius: number;
  size0: number;
  size1: number;
  turbulence: number;
  stretch: number;
  soft: number;
  glow: number;
  opacity: number;
  colorA: number;
  colorB: number;
}

export const PLUME_PRESETS: Record<string, PlumePreset> = {
  steam: { count: 70, speed: 1.6, spread: 0.25, gravity: -0.1, life: 6, radius: 0.6, size0: 0.8, size1: 5, turbulence: 0.7, stretch: 0, soft: 0.9, glow: 0, opacity: 0.3, colorA: 0xffffff, colorB: 0xf2f6fa },
  geyser: { count: 420, speed: 19, spread: 0.07, gravity: 11, life: 3, radius: 0.35, size0: 0.5, size1: 2.4, turbulence: 0.3, stretch: 0.5, soft: 0.85, glow: 0, opacity: 0.55, colorA: 0xeaf7ff, colorB: 0xffffff },
  smoke: { count: 110, speed: 5, spread: 0.25, gravity: -0.3, life: 11, radius: 3, size0: 5, size1: 26, turbulence: 3, stretch: 0, soft: 0.9, glow: 0, opacity: 0.55, colorA: 0x4a4246, colorB: 0x6e6a70 },
  spray: { count: 130, speed: 2.2, spread: 1.3, gravity: 1.2, life: 2.8, radius: 4, size0: 1.2, size1: 5, turbulence: 0.7, stretch: 0, soft: 0.95, glow: 0, opacity: 0.22, colorA: 0xffffff, colorB: 0xffffff },
  lava: { count: 480, speed: 21, spread: 0.2, gravity: 12, life: 3, radius: 1.6, size0: 0.65, size1: 0.3, turbulence: 0.2, stretch: 1.2, soft: 0.45, glow: 4.5, opacity: 1, colorA: 0xffb347, colorB: 0xff2a00 },
  embers: { count: 160, speed: 1.6, spread: 0.6, gravity: -0.4, life: 5, radius: 6, size0: 0.09, size1: 0.03, turbulence: 1.6, stretch: 0.4, soft: 0.5, glow: 5, opacity: 1, colorA: 0xffa040, colorB: 0xff3a00 },
  fireflies: { count: 60, speed: 0.12, spread: 1, gravity: 0, life: 7, radius: 5, size0: 0.09, size1: 0.12, turbulence: 0.8, stretch: 0, soft: 0.6, glow: 4, opacity: 0.9, colorA: 0xfff2b0, colorB: 0x9fe8ff },
  fire: { count: 70, speed: 1.9, spread: 0.25, gravity: -0.8, life: 0.9, radius: 0.22, size0: 0.42, size1: 0.1, turbulence: 0.12, stretch: 0.5, soft: 0.8, glow: 2.6, opacity: 0.8, colorA: 0xffb347, colorB: 0xff3c00 },
};

export function createPlumeGeometry(count: number, seed: number): THREE.InstancedBufferGeometry {
  const base = new THREE.PlaneGeometry(1, 1);
  const g = new THREE.InstancedBufferGeometry();
  g.index = base.index;
  g.setAttribute("position", base.attributes.position);
  const random = mulberry(seed * 7919 + 13);
  const a = new Float32Array(count * 4);
  const b = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) {
    a.set([(i + random() * 0.8) / count, random(), random(), random()], i * 4);
    b.set([random(), random()], i * 2);
  }
  g.setAttribute("aSeed", new THREE.InstancedBufferAttribute(a, 4));
  g.setAttribute("aSeed2", new THREE.InstancedBufferAttribute(b, 2));
  g.instanceCount = count;
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);
  return g;
}

export function createPlumeMaterial(): THREE.ShaderMaterial {
  const f = (value: number) => ({ value });
  return new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: FRAG,
    transparent: true,
    depthWrite: false,
    // Laying a quad along its motion mirrors it: seen from the front, that is its back.
    side: THREE.DoubleSide,
    fog: true,
    uniforms: {
      ...airUniforms(),
      uVelocity: { value: new THREE.Vector3(0, 1, 0) }, uSpread: f(0), uGravity: f(0), uLife: f(1), uRadius: f(1), uSize0: f(1), uSize1: f(1),
      uTurb: f(0), uWind: { value: new THREE.Vector3() }, uPeriod: f(0), uBurst: f(1), uPower: f(1), uStretch: f(0), uPhase: f(0),
      uColorA: { value: new THREE.Color() }, uColorB: { value: new THREE.Color() }, uOpacity: f(1), uGlow: f(0), uSoft: f(0.8),
    },
  });
}

/** The same burst the shader draws, for the game to act on: 0 at rest, 1 at the height of an eruption. */
export function burstPower(time: number, period: number, duration: number, phase: number): number {
  if (period <= 0) return 1;
  const p = (((time + phase) % period) + period) % period;
  if (p > duration) return 0;
  const rise = Math.min(1, p / 0.12);
  const fall = 1 - Math.max(0, Math.min(1, (p - duration * 0.6) / (duration * 0.4)));
  return rise * fall;
}

/* Weather ------------------------------------------------------------------ */

const WEATHER_VERT = /* glsl */ `
attribute vec4 aSeed; varying vec2 vUv2; varying float vDepth; varying float vAlpha;
uniform float uTime; uniform float uBox; uniform float uFall; uniform vec3 uWind; uniform float uSize; uniform float uStreak; uniform float uAmount; uniform float uSway;
uniform vec3 uDrift;
void main(){
  vec3 p = aSeed.xyz * uBox;
  float speed = uFall * (0.75 + 0.5 * aSeed.w);
  p.y -= uTime * speed; p += uDrift;
  p.x += sin(uTime * (0.6 + aSeed.w) + aSeed.x * 50.0) * uSway; p.z += cos(uTime * (0.5 + aSeed.w) + aSeed.z * 50.0) * uSway;
  // Folded around the camera: a box of weather that is always where you are looking from.
  vec3 c = cameraPosition;
  p = mod(p - c + uBox * 0.5, uBox) - uBox * 0.5 + c;
  vec4 mv = viewMatrix * vec4(p, 1.0);
  vec3 vel = vec3(uWind.x, -speed, uWind.z);
  vec2 s = (viewMatrix * vec4(vel, 0.0)).xy; float l = max(length(s), 0.001); vec2 a = s / l;
  float size = uSize * (0.6 + 0.8 * aSeed.w);
  vec2 q = vec2(-a.y, a.x) * position.x * size + a * position.y * size * (1.0 + uStreak * l);
  mv.xy += q; vUv2 = position.xy * 2.0; vDepth = -mv.z;
  vAlpha = step(aSeed.w * 0.999, uAmount) * smoothstep(0.3, 1.6, vDepth) * (1.0 - smoothstep(uBox * 0.35, uBox * 0.5, vDepth));
  gl_Position = vAlpha < 0.004 ? vec4(2.0, 2.0, 2.0, 1.0) : projectionMatrix * mv;
}`;

const WEATHER_FRAG = /* glsl */ `
varying vec2 vUv2; varying float vDepth; varying float vAlpha; uniform vec3 uColor; uniform float uOpacity;
${AIR_PARS_GLSL}
void main(){
  float a = 1.0 - smoothstep(0.25, 1.0, length(vUv2));
  gl_FragColor = vec4(airMix(uColor * airLight(0.7), vDepth), a * vAlpha * uOpacity);
  ${FRAGMENT_END}
}`;

export const WEATHER_KINDS = {
  rain: { fall: 17, size: 0.022, streak: 1.6, sway: 0, color: 0xc9d8e6, opacity: 0.42, box: 26 },
  snow: { fall: 1.7, size: 0.075, streak: 0.06, sway: 0.5, color: 0xffffff, opacity: 0.95, box: 30 },
  ash: { fall: 0.7, size: 0.07, streak: 0, sway: 0.9, color: 0x3b3638, opacity: 0.8, box: 30 },
} as const;
export type WeatherKind = keyof typeof WEATHER_KINDS;

export function createWeatherMesh(count: number, seed: number): THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial> {
  const base = new THREE.PlaneGeometry(1, 1);
  const g = new THREE.InstancedBufferGeometry();
  g.index = base.index;
  g.setAttribute("position", base.attributes.position);
  const random = mulberry(seed * 104729 + 1);
  const a = new Float32Array(count * 4);
  for (let i = 0; i < a.length; i++) a[i] = random();
  g.setAttribute("aSeed", new THREE.InstancedBufferAttribute(a, 4));
  g.instanceCount = count;
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);
  const material = new THREE.ShaderMaterial({
    vertexShader: WEATHER_VERT,
    fragmentShader: WEATHER_FRAG,
    transparent: true,
    depthWrite: false,
    // Laying a quad along its motion mirrors it: seen from the front, that is its back.
    side: THREE.DoubleSide,
    fog: true,
    uniforms: {
      ...airUniforms(),
      uBox: { value: 30 }, uFall: { value: 1 }, uWind: { value: new THREE.Vector3() }, uDrift: { value: new THREE.Vector3() }, uSize: { value: 0.1 },
      uStreak: { value: 0 }, uAmount: { value: 1 }, uSway: { value: 0 }, uColor: { value: new THREE.Color() }, uOpacity: { value: 1 },
    },
  });
  const mesh = new THREE.Mesh(g, material);
  mesh.frustumCulled = false;
  mesh.raycast = () => {};
  mesh.renderOrder = 950;
  return mesh;
}
