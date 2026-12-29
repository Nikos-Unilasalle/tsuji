import * as THREE from "three";
import { AIR_PARS_GLSL, FRAGMENT_END, airUniforms } from "./litShader";
import { GAME_NOISE_GLSL } from "./noise";
import type { LandscapeField } from "./landscapeField";

/**
 * The edge of the sea, shared by the water and by the sand it wets. The ground is read smoothly (its own triangles would
 * draw a jagged shore), and two waves take turns: each breaks, runs up the beach and slides back, never as far twice.
 */
const SHORE_GLSL = /* glsl */ `
uniform sampler2D uField; uniform float uFieldSize; uniform float uFieldRes; uniform float uSwash;
float groundAt(vec2 xz){
  vec2 c = (xz / uFieldSize + 0.5) * uFieldRes; vec2 i = floor(c); vec2 f = c - i; vec2 n = 1.0 - f;
  vec2 w0 = n * n * n / 6.0; vec2 w1 = (4.0 - 3.0 * f * f * (2.0 - f)) / 6.0; vec2 w2 = (4.0 - 3.0 * n * n * (2.0 - n)) / 6.0; vec2 w3 = f * f * f / 6.0;
  vec2 g0 = w0 + w1; vec2 g1 = w2 + w3; float side = uFieldRes + 1.0;
  vec2 a = (i - 0.5 + w1 / g0) / side; vec2 b = (i + 1.5 + w3 / g1) / side;
  float soft = (texture2D(uField, a).r * g0.x + texture2D(uField, vec2(b.x, a.y)).r * g1.x) * g0.y + (texture2D(uField, vec2(a.x, b.y)).r * g0.x + texture2D(uField, b).r * g1.x) * g1.y;
  // A cliff is no beach: there, the ground as it is.
  float true_ = texture2D(uField, (c + 0.5) / side).r;
  return mix(soft, true_, smoothstep(0.2, 0.7, abs(soft - true_)));
}
float waveBeat(vec2 xz, float k){ return uTime / 9.0 + gNoise(xz * 0.03) * 2.4 + k * 0.5; }
// Threads of foam, and the holes between them.
float foamWeb(vec2 p){
  vec2 q = p + (vec2(gNoise(p * 0.9 + 3.0), gNoise(p * 0.9 + 17.0)) - 0.5) * 1.3;
  float a = 1.0 - abs(gNoise(q * 1.7) * 2.0 - 1.0); float b = 1.0 - abs(gNoise(q * 3.9 + 9.0) * 2.0 - 1.0);
  return smoothstep(0.62, 0.97, a * 0.62 + b * 0.42);
}
`;

const VERT = /* glsl */ `
varying vec3 vW; varying float vDepth; varying float vLevel; uniform float uTime; uniform float uWaves;
void main(){
  vec4 w = modelMatrix * vec4(position, 1.0);
  vLevel = w.y;
  w.y += (sin(w.x * 0.09 + uTime * 0.9) + sin(w.z * 0.13 - uTime * 0.7 + w.x * 0.05)) * 0.12 * uWaves;
  vW = w.xyz;
  vec4 mv = viewMatrix * w; vDepth = -mv.z;
  gl_Position = projectionMatrix * mv;
}`;

const FRAG = /* glsl */ `
varying vec3 vW; varying float vDepth; varying float vLevel;
uniform vec3 uShallow; uniform vec3 uDeep; uniform vec3 uFoam; uniform float uWaves; uniform float uClarity; uniform float uFoamWidth;
uniform float uHasField; uniform float uRadius; uniform vec2 uCenter; uniform float uGlow;
${AIR_PARS_GLSL}
${GAME_NOISE_GLSL}
${SHORE_GLSL}
float swell(vec2 p){
  float t = uTime;
  return gNoise(p * 0.22 + vec2(t * 0.22, t * 0.1)) * 0.9 + gNoise(p * 0.55 - vec2(t * 0.3, -t * 0.24)) * 0.5 + gNoise(p * 1.9 + vec2(-t * 0.5, t * 0.7)) * 0.16;
}
void main(){
  float r = distance(vW.xz, uCenter);
  if (uRadius > 0.0 && r > uRadius) discard;
  float depth = 6.0;
  if (uHasField > 0.5) {
    vec2 uv = vW.xz / uFieldSize + 0.5;
    float inside = step(0.0, min(min(uv.x, uv.y), min(1.0 - uv.x, 1.0 - uv.y)));
    depth = mix(12.0, vW.y - texture2D(uField, clamp(uv, 0.0, 1.0)).r, inside);
  }
  bool beach = uSwash > 0.0 && uHasField > 0.5 && uRadius <= 0.0;
  // Over sand that has a shore of its own, the water thins out before it reaches the edge.
  if (beach && depth < 6.0) depth = vLevel - groundAt(vW.xz);
  if (depth < -0.25) discard;
  float d = max(depth, 0.0);
  float far = exp(-vDepth * 0.012);
  float e = 0.35;
  float h = swell(vW.xz);
  vec2 g = vec2(swell(vW.xz + vec2(e, 0.0)) - h, swell(vW.xz + vec2(0.0, e)) - h) / e;
  vec3 n = normalize(vec3(-g.x * uWaves * 0.55 * mix(0.35, 1.0, far), 1.0, -g.y * uWaves * 0.55 * mix(0.35, 1.0, far)));
  vec3 v = normalize(cameraPosition - vW);
  float fres = 0.03 + 0.97 * pow(1.0 - max(dot(n, v), 0.0), 5.0);
  vec3 refl = reflect(-v, n);
  vec3 sky = mix(uHorizon, uZenith, pow(clamp(refl.y, 0.0, 1.0), 0.6));
  float glint = pow(max(dot(refl, uLightDir), 0.0), 260.0) * 5.0 + pow(max(dot(refl, uLightDir), 0.0), 28.0) * 0.16;
  float absorb = 1.0 - exp(-d * uClarity);
  vec3 body = mix(uShallow, uDeep, absorb) * airLight(max(uLightDir.y, 0.0));
  body += uShallow * uGlow;
  vec3 col = mix(body, sky, fres * 0.92) + uLightColor * 0.3183 * glint;

  // Waves walking up the beach: thin lines of foam that follow the depth, broken by noise.
  float shore = 1.0 - smoothstep(0.0, uFoamWidth, d);
  float wob = gFbm2(vW.xz * 0.35 + uTime * 0.05);
  float lines = smoothstep(0.55, 0.95, sin((d / max(uFoamWidth, 0.01)) * 9.0 + uTime * 0.85 + wob * 7.0) * 0.5 + 0.5 + shore * 0.25);
  float lace = smoothstep(0.35, 0.75, gNoise(vW.xz * 2.4 + wob * 4.0) * 0.6 + gNoise(vW.xz * 6.1 - uTime * 0.2) * 0.4);
  float foam = clamp(shore * lines * (0.35 + lace) + smoothstep(0.35, 0.0, d) * lace * step(0.001, uFoamWidth), 0.0, 1.0);
  float thin = 1.0;
  if (beach) {
    // The next wave on its way in: a crest that whitens as the bottom comes up, with its foam behind it.
    foam = 0.0;
    for (int k = 0; k < 2; k++) {
      float beat = waveBeat(vW.xz, float(k)); float c = fract(beat);
      float come = clamp((c - 0.35) / 0.65, 0.0, 1.0);
      float at = mix(5.0, 0.0, pow(come, 0.8)) * uSwash * (0.85 + 0.3 * gNoise(vW.xz * 0.16 + floor(beat) * 5.0));
      float behind = d - at;
      float front = smoothstep(-0.12, 0.03, behind) * (1.0 - smoothstep(0.0, 0.25 + 1.9 * uSwash * come, behind)) * smoothstep(0.1, 0.6, come);
      foam = max(foam, front * mix(foamWeb(vW.xz * 1.5 + uTime * 0.05), 0.35 + 0.65 * gNoise(vW.xz * 5.0), 0.9 * smoothstep(-0.12, 0.03, behind) * (1.0 - smoothstep(0.05, 0.3, behind))));
    }
    // What earlier waves left, drifting on the shallows.
    foam = max(foam, foamWeb(vW.xz * 0.55 + vec2(uTime * 0.03, 0.0)) * (1.0 - smoothstep(0.3, 1.5, d)) * 0.4);
    thin = smoothstep(0.06, 0.4, d);
  }
  float crest = smoothstep(1.12, 1.4, h) * uWaves * 0.35 * far;
  col = mix(col, uFoam * airLight(max(uLightDir.y, 0.0) * 0.9), clamp(foam + crest * lace, 0.0, 0.92));

  float alpha = clamp(max(1.0 - exp(-d * uClarity * 2.2), max(fres, foam)), 0.0, 1.0) * smoothstep(-0.02, 0.12, depth) * thin;
  if (uRadius > 0.0) alpha *= smoothstep(uRadius, uRadius * 0.93, r);
  gl_FragColor = vec4(airMix(col, vDepth), alpha);
  ${FRAGMENT_END}
}`;

export function createWaterMaterial(): THREE.ShaderMaterial {
  const material = new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: FRAG,
    transparent: true,
    depthWrite: false,
    fog: true,
    uniforms: {
      ...airUniforms(),
      uShallow: { value: new THREE.Color() }, uDeep: { value: new THREE.Color() }, uFoam: { value: new THREE.Color(1, 1, 1) },
      uWaves: { value: 1 }, uClarity: { value: 0.3 }, uFoamWidth: { value: 1.6 }, uField: { value: null }, uFieldSize: { value: 1 },
      uHasField: { value: 0 }, uRadius: { value: 0 }, uCenter: { value: new THREE.Vector2() }, uGlow: { value: 0 },
      uFieldRes: { value: 1 }, uSwash: { value: 0 },
    },
  });
  return material;
}

const SHORE_VERT = /* glsl */ `
varying vec3 vW; varying float vDepth;
void main(){ vW = position; vec4 mv = viewMatrix * vec4(position, 1.0); vDepth = -mv.z; gl_Position = projectionMatrix * mv; }`;

/** Everything a wave does to the sand: it darkens it, makes it shine, covers it with a film of water and leaves its foam. */
const SHORE_FRAG = /* glsl */ `
varying vec3 vW; varying float vDepth;
uniform vec3 uShallow; uniform vec3 uDeep; uniform vec3 uFoam; uniform float uLevel; uniform float uClarity;
${AIR_PARS_GLSL}
${GAME_NOISE_GLSL}
${SHORE_GLSL}
vec4 over(vec4 under, vec3 c, float a){ float o = a + under.a * (1.0 - a); return vec4((c * a + under.rgb * under.a * (1.0 - a)) / max(o, 1e-4), o); }
void main(){
  vec2 p = vW.xz;
  float h = groundAt(p) - uLevel;
  float film = -1.0; float wash = 0.0; float left = 0.0; float shine = 0.0;
  for (int k = 0; k < 2; k++) {
    float beat = waveBeat(p, float(k)); float c = fract(beat); float id = floor(beat) + float(k) * 31.0;
    float reach = uSwash * (0.55 + 0.45 * gHash(vec2(id, 3.0))) * (0.72 + 0.4 * gNoise(p * 0.3 + id * 3.1) + 0.16 * gNoise(p * 1.3 + id));
    // Up in a rush, back at leisure.
    float now = reach * (c < 0.24 ? 1.0 - pow(1.0 - c / 0.24, 2.0) : 1.0 - smoothstep(0.24, 0.95, c));
    float t = now - h;
    if (t > film) { film = t; wash = c; }
    if (c > 0.24) {
      float ago = (c - 0.24) / 0.76;
      shine = max(shine, (1.0 - smoothstep(reach - 0.02, reach, h)) * (1.0 - ago));
      left = max(left, smoothstep(0.018, 0.0, abs(h - reach + 0.008)) * smoothstep(0.35, 0.7, gNoise(p * 2.6 + id)) * (1.0 - ago) * 0.7);
    }
  }
  float wet = 1.0 - smoothstep(uSwash * 0.75, uSwash * 1.35, h + (gFbm2(p * 0.45) - 0.5) * uSwash * 0.6);
  if (wet < 0.004 && film < 0.0) discard;
  vec3 light = airLight(max(uLightDir.y, 0.0));
  vec3 v = normalize(cameraPosition - vW);
  float e = 0.2; float r0 = gNoise(p * 2.3 + uTime * 0.35);
  vec2 ripple = vec2(gNoise((p + vec2(e, 0.0)) * 2.3 + uTime * 0.35) - r0, gNoise((p + vec2(0.0, e)) * 2.3 + uTime * 0.35) - r0) * step(0.0, film);
  vec3 n = normalize(vec3(-ripple.x * 0.5, 1.0, -ripple.y * 0.5));
  float fres = 0.03 + 0.97 * pow(1.0 - max(dot(n, v), 0.0), 5.0);
  vec3 refl = reflect(-v, n);
  vec3 sky = mix(uHorizon, uZenith, pow(clamp(refl.y, 0.0, 1.0), 0.6)) + uLightColor * 0.3183 * (pow(max(dot(refl, uLightDir), 0.0), 220.0) * 3.0 + pow(max(dot(refl, uLightDir), 0.0), 24.0) * 0.12);
  // Deeper down the sea itself takes over, over sand that is no drier.
  float near = smoothstep(-0.72, -0.3, h);
  // Wet sand, then the shine on it, brightest where the water has only just gone.
  vec4 o = vec4(vec3(0.012, 0.012, 0.014) * light * 3.0, 0.62 * wet * smoothstep(-2.2, -0.9, h));
  o = over(o, sky, near * wet * (0.3 + 0.7 * shine) * min(1.0, 0.05 + fres * 1.6));
  float covered = smoothstep(0.0, 0.014, film) * near;
  o = over(o, mix(mix(uShallow, uDeep, 1.0 - exp(-max(film, 0.0) * uClarity)) * light, sky, fres * 0.92), covered * clamp(max(1.0 - exp(-film * uClarity * 2.2), fres), 0.05, 1.0));
  float web = foamWeb(p * 2.3) * (0.55 + 0.45 * gNoise(p * 9.0));
  float lip = covered * (1.0 - smoothstep(0.015, 0.05 + 0.1 * gNoise(p * 1.1), film));
  float white = lip * (0.62 + 0.38 * web) * (1.0 - 0.55 * smoothstep(0.24, 0.9, wash)) + covered * web * (1.0 - smoothstep(0.1, 0.85, wash)) * (1.0 - smoothstep(0.1, 0.5, film)) * 0.8;
  o = over(o, uFoam * airLight(max(uLightDir.y, 0.0) * 0.9), clamp(max(white, left * (0.4 + 0.6 * web)), 0.0, 0.93));
  gl_FragColor = vec4(airMix(o.rgb, vDepth), o.a);
  ${FRAGMENT_END}
}`;

/** Shares the water's own uniforms: what is set for one is set for both. */
export function createShoreMaterial(water: THREE.ShaderMaterial): THREE.ShaderMaterial {
  const material = new THREE.ShaderMaterial({ vertexShader: SHORE_VERT, fragmentShader: SHORE_FRAG, transparent: true, depthWrite: false, fog: true, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  material.uniforms = { ...water.uniforms, uLevel: { value: 0 } };
  return material;
}

/** The band of ground the waves come and go on, a hair above it: the same squares, cut the same way, so that it lies flat on it. */
export function createShoreGeometry(field: Pick<LandscapeField, "size" | "res" | "heights">, level: number, swash: number): THREE.BufferGeometry {
  const { size, res, heights } = field;
  const n = res + 1;
  const [low, high] = [level - 2.2, level + swash * 1.9 + 0.05];
  const steep = (size / res) * 0.8;
  const position: number[] = [];
  const index: number[] = [];
  const known = new Map<number, number>();
  const corner = (i: number) => {
    let at = known.get(i);
    if (at === undefined) {
      known.set(i, (at = position.length / 3));
      position.push(((i % n) / res - 0.5) * size, heights[i] + 0.012, (Math.floor(i / n) / res - 0.5) * size);
    }
    return at;
  };
  for (let z = 0; z < res; z++) {
    for (let x = 0; x < res; x++) {
      const i = z * n + x;
      const around = [heights[i], heights[i + 1], heights[i + n], heights[i + n + 1]];
      if (Math.min(...around) > high || Math.max(...around) < low) continue;
      // Nothing runs up a cliff.
      if (Math.max(...around) - Math.min(...around) > steep) continue;
      const [a, b, c, d] = [corner(i), corner(i + 1), corner(i + n), corner(i + n + 1)];
      index.push(a, c, b, c, d, b);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
  g.setIndex(index);
  return g;
}

/** Rings that widen outward: fine water underfoot, and a horizon for the price of a few triangles. */
export function createWaterGeometry(extent: number): THREE.BufferGeometry {
  const rings = 26;
  const segments = 64;
  const position: number[] = [0, 0, 0];
  const index: number[] = [];
  for (let r = 1; r <= rings; r++) {
    const radius = extent * Math.pow(r / rings, 2);
    for (let s = 0; s < segments; s++) {
      const a = (s / segments) * Math.PI * 2;
      position.push(Math.cos(a) * radius, 0, Math.sin(a) * radius);
    }
  }
  for (let s = 0; s < segments; s++) index.push(0, 1 + ((s + 1) % segments), 1 + s);
  for (let r = 0; r < rings - 1; r++) {
    for (let s = 0; s < segments; s++) {
      const a = 1 + r * segments + s;
      const b = 1 + r * segments + ((s + 1) % segments);
      index.push(a, b, a + segments, b, b + segments, a + segments);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}
