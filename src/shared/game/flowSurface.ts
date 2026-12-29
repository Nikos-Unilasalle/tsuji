import * as THREE from "three";
import { LandscapeField, sampleHeight } from "./landscapeField";
import { AIR_PARS_GLSL, FRAGMENT_END, airUniforms } from "./litShader";
import { GAME_NOISE_GLSL } from "./noise";

/**
 * Something running downhill along a line: a river, the fall it drops into, a tongue of lava. One ribbon, whose
 * shader reads how steep it is — calm where it lies flat, white where it falls.
 */

export interface FlowPoint {
  x: number;
  z: number;
  y: number | null;
  width: number;
}

/** "x z", "x z width" or "x y z width", points separated by commas or lines. */
export function parseFlowPoints(text: string, width: number): FlowPoint[] {
  return text
    .split(/[,\n]/)
    .map((p) => p.trim().split(/\s+/).map(Number))
    .filter((p) => p.length >= 2 && p.every(Number.isFinite))
    .map((p) => (p.length >= 4 ? { x: p[0], y: p[1], z: p[2], width: p[3] } : { x: p[0], y: null, z: p[1], width: p[2] ?? width }));
}

export function buildFlowGeometry(points: FlowPoint[], field: LandscapeField | null, offset: number): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  if (points.length < 2) return g;
  const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(p.x, p.y ?? 0, p.z)), false, "centripetal");
  const length = curve.getLength();
  const steps = Math.max(8, Math.min(400, Math.round(length / 1.2)));
  const across = 8;
  const position: number[] = [];
  const uv: number[] = [];
  const index: number[] = [];
  const p = new THREE.Vector3();
  const t = new THREE.Vector3();
  const side = new THREE.Vector3();
  let along = 0;
  let previous: THREE.Vector3 | null = null;
  let level = Infinity;

  for (let i = 0; i <= steps; i++) {
    const f = i / steps;
    curve.getPoint(f, p);
    curve.getTangent(f, t);
    const k = f * (points.length - 1);
    const a = points[Math.floor(k)];
    const b = points[Math.min(points.length - 1, Math.floor(k) + 1)];
    const blend = k - Math.floor(k);
    const width = a.width + (b.width - a.width) * blend;
    if (field && a.y === null && b.y === null) {
      // Water never climbs: a bump in the bed is drowned, not followed.
      level = Math.min(level, sampleHeight(field, p.x, p.z) + offset);
      p.y = level;
    }
    side.set(-t.z, 0, t.x);
    if (side.lengthSq() < 1e-6) side.set(1, 0, 0);
    side.normalize();
    if (previous) along += previous.distanceTo(p);
    previous = p.clone();
    for (let j = 0; j <= across; j++) {
      const s = (j / across) * 2 - 1;
      position.push(p.x + side.x * s * width * 0.5, p.y - (1 - Math.cos(s * 1.2)) * 0.12 * Math.min(1, width * 0.2), p.z + side.z * s * width * 0.5);
      uv.push(s, along);
    }
  }
  for (let i = 0; i < steps; i++) {
    for (let j = 0; j < across; j++) {
      const a = i * (across + 1) + j;
      index.push(a, a + 1, a + across + 1, a + 1, a + across + 2, a + across + 1);
    }
  }
  g.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  g.computeVertexNormals();
  return g;
}

const VERT = /* glsl */ `
varying vec3 vW; varying vec2 vUv2; varying float vDepth; varying vec3 vN;
void main(){
  vUv2 = uv; vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; vN = normalize(mat3(modelMatrix) * normal);
  vec4 mv = viewMatrix * w; vDepth = -mv.z; gl_Position = projectionMatrix * mv;
}`;

const FRAG = /* glsl */ `
varying vec3 vW; varying vec2 vUv2; varying float vDepth; varying vec3 vN;
uniform vec3 uColor; uniform vec3 uFoam; uniform float uSpeed; uniform float uAmount; uniform float uLava; uniform float uHeat;
${AIR_PARS_GLSL}
${GAME_NOISE_GLSL}
float threadsOf(vec2 p){ return gNoise(p * vec2(1.7, 0.8) + 2.0); }
void main(){
  float steep = 1.0 - abs(vN.y);
  float edge = 1.0 - smoothstep(0.72, 1.0, abs(vUv2.x) + (gNoise(vec2(vUv2.y * 0.7, 3.0)) - 0.5) * 0.35);
  if (uLava > 0.5) {
    float t = uTime * uSpeed;
    vec2 p = vec2(vUv2.x * 2.2, vUv2.y * 0.32 - t * 0.22);
    float warp = gFbm(p * 0.8 + t * 0.03);
    float crust = gFbm(p * 1.5 + warp * 1.6);
    float cracks = 1.0 - smoothstep(0.0, 0.13, abs(crust - 0.47));
    float molten = smoothstep(0.46, 0.28, crust) * 0.5 + cracks * 0.9;
    molten = clamp(molten * uHeat + smoothstep(0.4, 0.0, abs(vUv2.x)) * 0.22 * uHeat, 0.0, 1.6);
    vec3 rock = vec3(0.032, 0.027, 0.03) * airLight(0.7) * 2.2;
    vec3 fire = mix(vec3(0.75, 0.045, 0.0), vec3(1.0, 0.36, 0.03), smoothstep(0.15, 0.8, molten));
    fire = mix(fire, vec3(1.0, 0.82, 0.38), smoothstep(0.85, 1.5, molten));
    vec3 col = rock + fire * molten * (1.45 + 0.25 * sin(uTime * 1.3 + vW.x));
    gl_FragColor = vec4(airMix(col, vDepth * 0.72), edge * uAmount);
  } else {
    float fall = smoothstep(0.12, 0.6, steep);
    float t = uTime * uSpeed * mix(1.0, 3.4, fall);
    vec2 p = vec2(vUv2.x * mix(3.0, 7.0, fall), vUv2.y * mix(0.5, 0.16, fall) - t);
    float streak = gNoise(p) * 0.55 + gNoise(p * vec2(2.6, 1.7) + 5.0) * 0.45;
    float white = clamp(fall * (0.4 + streak * 0.95) + smoothstep(0.66, 0.85, streak + steep * 1.4 + abs(vUv2.x) * 0.16) * 0.7, 0.0, 1.0);
    vec3 v = normalize(cameraPosition - vW);
    vec3 n = normalize(vN + vec3(streak - 0.5, 0.0, gNoise(p * 1.7) - 0.5) * 0.5);
    float fres = 0.04 + 0.9 * pow(1.0 - abs(dot(n, v)), 5.0);
    vec3 refl = reflect(-v, n);
    vec3 col = uColor * airLight(max(uLightDir.y, 0.0));
    col = mix(col, mix(uHorizon, uZenith, clamp(refl.y, 0.0, 1.0)), fres);
    col += uLightColor * 0.3183 * pow(max(dot(refl, uLightDir), 0.0), 90.0) * 1.6;
    float threads = gNoise(p * vec2(3.3, 2.2) + 9.0) * 0.6 + gNoise(p * vec2(7.0, 3.0)) * 0.4;
    col = mix(col, uFoam * airLight(0.75) * mix(1.0, 0.5 + 0.75 * threads, fall), white);
    gl_FragColor = vec4(airMix(col, vDepth), edge * mix(0.8, 0.96, white) * mix(1.0, 0.5 + 0.7 * smoothstep(0.2, 0.55, threadsOf(p)), fall) * uAmount);
  }
  ${FRAGMENT_END}
}`;

export function createFlowMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: FRAG,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    fog: true,
    uniforms: {
      ...airUniforms(),
      uColor: { value: new THREE.Color() }, uFoam: { value: new THREE.Color(1, 1, 1) }, uSpeed: { value: 1 }, uAmount: { value: 1 },
      uLava: { value: 0 }, uHeat: { value: 1 },
    },
  });
}
