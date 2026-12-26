import * as THREE from "three";
import { AIR_PARS_GLSL, FRAGMENT_END, airUniforms } from "./litShader";
import { GAME_NOISE_GLSL } from "./noise";

const VERT = /* glsl */ `
varying vec3 vW; varying float vDepth; uniform float uTime; uniform float uWaves;
void main(){
  vec4 w = modelMatrix * vec4(position, 1.0);
  w.y += (sin(w.x * 0.09 + uTime * 0.9) + sin(w.z * 0.13 - uTime * 0.7 + w.x * 0.05)) * 0.12 * uWaves;
  vW = w.xyz;
  vec4 mv = viewMatrix * w; vDepth = -mv.z;
  gl_Position = projectionMatrix * mv;
}`;

const FRAG = /* glsl */ `
varying vec3 vW; varying float vDepth;
uniform vec3 uShallow; uniform vec3 uDeep; uniform vec3 uFoam; uniform float uWaves; uniform float uClarity; uniform float uFoamWidth;
uniform sampler2D uField; uniform float uFieldSize; uniform float uHasField; uniform float uRadius; uniform vec2 uCenter; uniform float uGlow;
${AIR_PARS_GLSL}
${GAME_NOISE_GLSL}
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
  float crest = smoothstep(1.12, 1.4, h) * uWaves * 0.35 * far;
  col = mix(col, uFoam * airLight(max(uLightDir.y, 0.0) * 0.9), clamp(foam + crest * lace, 0.0, 0.92));

  float alpha = clamp(max(1.0 - exp(-d * uClarity * 2.2), max(fres, foam)), 0.0, 1.0) * smoothstep(-0.02, 0.12, depth);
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
    },
  });
  return material;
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
