import * as THREE from "three";
import { AIR_PARS_GLSL, FRAGMENT_END, airUniforms } from "./litShader";
import { GAME_NOISE_GLSL, mulberry } from "./noise";
import { MAP_UV_GLSL } from "../three/vegetation/interactionMap";

/**
 * Grass and wild flowers standing on a Landscape. Blades are laid once in a square and folded around the viewer in
 * the vertex shader (the trick the Grass Field node uses), but here the landscape itself says what grows where:
 * its grass and flower densities, and its height, come as one texture.
 */

const VERT = /* glsl */ `
attribute float aCorner; attribute vec3 aRandom;
varying float vTip; varying float vFlower; varying float vDepth; varying float vRnd; varying float vLight; varying vec2 vXZ; varying vec3 vLamps;
uniform sampler2D uField; uniform float uFieldSize; uniform vec2 uCenter; uniform float uSize; uniform float uHeight; uniform float uWidth; uniform float uTime; uniform float uWind;
uniform vec3 uPush; uniform float uFlowers; uniform vec3 uLightDir;
uniform sampler2D uGrassMap; uniform vec3 uGrassPlace; uniform sampler2D uFlowerMap; uniform vec3 uFlowerPlace;
${GAME_NOISE_GLSL}
${MAP_UV_GLSL}
#include <common>
#include <lights_pars_begin>
// A map wired in: how much grows at a place, nothing beyond its edge. Its place is its centre and its size (0: none).
float mapAt(sampler2D map, vec3 place, vec2 w){
  vec2 uv = mapUv(w, place.xy, place.z);
  return texture2D(map, clamp(uv, 0.0, 1.0)).r * mapInside(uv);
}
void main(){
  vec2 local = mod(position.xz - uCenter + uSize * 0.5, uSize) - uSize * 0.5;
  vec2 w = local + uCenter;
  vec4 f = texture2D(uField, clamp(w / uFieldSize + 0.5, 0.0, 1.0));
  if (uGrassPlace.z > 0.0) f.g = mapAt(uGrassMap, uGrassPlace, w);
  if (uFlowerPlace.z > 0.0) f.b = mapAt(uFlowerMap, uFlowerPlace, w);
  float edge = 1.0 - smoothstep(uSize * 0.36, uSize * 0.5, length(local));
  float patchy = gNoise(w * 0.23) * 0.6 + gNoise(w * 0.9) * 0.4;
  float density = smoothstep(0.12, 0.6, f.g * (0.45 + patchy)) * edge;
  float alive = step(aRandom.x, density);
  // Flowers gather in drifts, never evenly.
  float drift = smoothstep(0.48, 0.66, gNoise(w * 0.085 + 40.0));
  vFlower = step(aRandom.z, f.b * drift * uFlowers * 0.34);
  float h = uHeight * (0.45 + 0.9 * aRandom.y) * (0.55 + 0.7 * patchy) * alive * mix(1.0, 1.6, vFlower);
  float wide = uWidth * mix(0.7 + aRandom.y * 0.6, 1.9, vFlower);

  float tip = aCorner > 2.5 ? 1.0 : (aCorner > 0.5 ? mix(0.28, 0.62, vFlower) : 0.0);
  float side = aCorner > 0.5 && aCorner < 1.5 ? -1.0 : (aCorner > 1.5 && aCorner < 2.5 ? 1.0 : 0.0);
  vec4 base = vec4(w.x, f.r - 0.03, w.y, 1.0);
  vec3 toCam = normalize(cameraPosition - base.xyz); vec2 right = normalize(vec2(toCam.z, -toCam.x) + (aRandom.xy - 0.5) * 0.8);
  vec3 p = base.xyz; p.xz += right * side * wide * 0.5; p.y += tip * h;
  float gust = gNoise(w * 0.07 + vec2(uTime * 0.7, uTime * 0.25));
  vec2 lean = (aRandom.yz - 0.5) * 0.55 + vec2(0.9, 0.35) * uWind * (gust * 0.9 - 0.1 + 0.12 * sin(uTime * 4.0 + aRandom.y * 30.0));
  // Blades part around whoever walks through.
  vec2 away = w - uPush.xz; float close = 1.0 - smoothstep(0.25, 1.0, length(away));
  lean += normalize(away + 0.001) * close * 1.6;
  p.xz += lean * tip * tip * h; p.y -= dot(lean, lean) * tip * h * 0.16 + close * tip * h * 0.35;
  vec4 mv = viewMatrix * vec4(p, 1.0);
  vTip = tip; vDepth = -mv.z; vRnd = aRandom.y; vXZ = w; vLight = 0.7 + 0.45 * gust;
  // Lamps, a lantern going by: what falls on a thing as thin as a blade falls through it too.
  vLamps = vec3(0.0);
  #if NUM_POINT_LIGHTS > 0
  for (int i = 0; i < NUM_POINT_LIGHTS; i++) vLamps += pointLights[i].color * getDistanceAttenuation(length(pointLights[i].position - mv.xyz), pointLights[i].distance, pointLights[i].decay);
  #endif
  gl_Position = alive < 0.5 ? vec4(2.0, 2.0, 2.0, 1.0) : projectionMatrix * mv;
}`;

const FRAG = /* glsl */ `
varying float vTip; varying float vFlower; varying float vDepth; varying float vRnd; varying float vLight; varying vec2 vXZ; varying vec3 vLamps;
uniform vec3 uBase; uniform vec3 uTipColor; uniform vec3 uDry; uniform vec3 uFlowerA; uniform vec3 uFlowerB;
${AIR_PARS_GLSL}
${GAME_NOISE_GLSL}
void main(){
  vec3 c = mix(uBase, uTipColor, vTip);
  c = mix(c, uDry, smoothstep(0.45, 0.8, gNoise(vXZ * 0.12) * 0.7 + vRnd * 0.3) * 0.7 * vTip);
  if (vFlower > 0.5) c = mix(c, mix(uFlowerA, uFlowerB, smoothstep(0.35, 1.0, vTip) * 0.7 + vRnd * 0.3), smoothstep(0.22, 0.4, vTip));
  vec3 v = normalize(vec3(0.0, 0.0, 1.0));
  vec3 col = c * (airLight(max(uLightDir.y, 0.15) * 0.8 * vLight) + vLamps * 0.3183 * 0.6) * mix(0.55, 1.12, vTip);
  gl_FragColor = vec4(airMix(col, vDepth), 1.0);
  ${FRAGMENT_END}
}`;

export function buildCoverGeometry(perSide: number, size: number, seed: number): THREE.BufferGeometry {
  const count = perSide * perSide;
  const random = mulberry(seed);
  const position = new Float32Array(count * 4 * 3);
  const corner = new Float32Array(count * 4);
  const rnd = new Float32Array(count * 4 * 3);
  const index = new Uint32Array(count * 6);
  for (let i = 0; i < count; i++) {
    const x = (((i % perSide) + random()) / perSide - 0.5) * size;
    const z = ((Math.floor(i / perSide) + random()) / perSide - 0.5) * size;
    const r = [random(), random(), random()];
    for (let c = 0; c < 4; c++) {
      const v = i * 4 + c;
      position.set([x, 0, z], v * 3);
      corner[v] = c;
      rnd.set(r, v * 3);
    }
    // A kite: root, two shoulders, tip.
    index.set([i * 4, i * 4 + 2, i * 4 + 1, i * 4 + 1, i * 4 + 2, i * 4 + 3], i * 6);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.BufferAttribute(position, 3));
  g.setAttribute("aCorner", new THREE.BufferAttribute(corner, 1));
  g.setAttribute("aRandom", new THREE.BufferAttribute(rnd, 3));
  g.setIndex(new THREE.BufferAttribute(index, 1));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);
  return g;
}

export function createCoverMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: FRAG,
    side: THREE.DoubleSide,
    fog: true,
    lights: true,
    uniforms: {
      ...THREE.UniformsUtils.clone(THREE.UniformsLib.lights),
      ...airUniforms(),
      uField: { value: null }, uFieldSize: { value: 1 }, uCenter: { value: new THREE.Vector2() }, uSize: { value: 60 }, uHeight: { value: 0.5 },
      uWidth: { value: 0.07 }, uWind: { value: 0.4 }, uPush: { value: new THREE.Vector3(0, -999, 0) }, uFlowers: { value: 1 },
      uBase: { value: new THREE.Color() }, uTipColor: { value: new THREE.Color() }, uDry: { value: new THREE.Color() },
      uGrassMap: { value: null }, uGrassPlace: { value: new THREE.Vector3() }, uFlowerMap: { value: null }, uFlowerPlace: { value: new THREE.Vector3() },
      uFlowerA: { value: new THREE.Color() }, uFlowerB: { value: new THREE.Color() },
    },
  });
}
