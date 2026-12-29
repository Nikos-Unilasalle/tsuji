import * as THREE from "three";
import { Atmosphere } from "./atmosphere";
import { GAME_NOISE_GLSL } from "./noise";

const VERT = /* glsl */ `
varying vec3 vDir;
void main(){
  vDir = position;
  // Rotation only: the sky is infinitely far, whatever the camera does. z = w puts it on the far plane.
  vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
  gl_Position = p.xyww;
}`;

const FRAG = /* glsl */ `
varying vec3 vDir;
uniform vec3 uZenith; uniform vec3 uHorizon; uniform vec3 uFog; uniform vec3 uSunDir; uniform vec3 uMoonDir;
uniform vec3 uLight; uniform float uNight; uniform float uOvercast; uniform float uClouds; uniform float uAurora;
uniform float uTime; uniform float uMist; uniform float uRainbow; uniform vec3 uAuroraA; uniform vec3 uAuroraB; uniform float uGlow;
uniform vec3 uGlowColor; uniform vec3 uGlowDir; uniform float uWind;
${GAME_NOISE_GLSL}

float tri(float x){ return clamp(abs(fract(x) - 0.5), 0.01, 0.49); }
vec2 tri2(vec2 p){ return vec2(tri(p.x) + tri(p.y), tri(p.y + tri(p.x))); }
// Folded triangle noise turning on itself: long curtains rather than puffs.
float curtain(vec2 p){
  float z = 1.8; float z2 = 2.5; float rz = 0.0;
  float a = p.x * 0.06; p = mat2(cos(a), sin(a), -sin(a), cos(a)) * p;
  vec2 bp = p;
  for (int i = 0; i < 4; i++) {
    vec2 dg = tri2(bp * 1.85) * 0.75;
    float r = uTime * 0.055; dg = mat2(cos(r), sin(r), -sin(r), cos(r)) * dg;
    p -= dg / z2;
    bp *= 1.3; z2 *= 0.45; z *= 0.42;
    p *= 1.21 + (rz - 1.0) * 0.02;
    rz += tri(p.x + tri(p.y)) * z;
    p = -(mat2(0.955, 0.296, -0.296, 0.955) * p);
  }
  return clamp(1.0 / pow(rz * 29.0, 1.3), 0.0, 0.55);
}

vec3 aurora(vec3 d, float dither){
  vec3 sum = vec3(0.0); vec4 avg = vec4(0.0);
  for (int k = 0; k < 18; k++) {
    float i = float(k) * 2.0 + dither * 2.0;
    float h = (0.8 + pow(i, 1.4) * 0.002) / (d.y * 2.0 + 0.4);
    vec2 q = (d * h).zx * 1.0;
    float c = curtain(q);
    vec3 col = mix(uAuroraA, uAuroraB, smoothstep(2.0, 26.0, i)) * c;
    avg = mix(avg, vec4(col, c), 0.5);
    sum += avg.rgb * exp2(-i * 0.065 - 2.0) * smoothstep(0.0, 5.0, i);
  }
  return pow(sum * 1.9, vec3(1.25)) * clamp(d.y * 9.0 - 0.3, 0.0, 1.0);
}

void main(){
  vec3 d = normalize(vDir);
  float h = max(d.y, 0.0);
  float dither = gHash(gl_FragCoord.xy);
  vec3 col = mix(uHorizon, uZenith, pow(smoothstep(0.0, 0.75, h), 0.62));

  float sd = max(dot(d, uSunDir), 0.0);
  float clear = 1.0 - uOvercast;
  col += uLight * (pow(sd, 6.0) * 0.22 + pow(sd, 48.0) * 0.35) * clear * (1.0 - uNight);
  float glow = max(dot(normalize(vec3(d.x, d.y * 1.6, d.z)), uGlowDir), 0.0);
  col += uGlowColor * uGlow * pow(glow, 7.0);

  if (uNight > 0.02) {
    vec3 a = abs(d); vec2 uv = a.y > max(a.x, a.z) ? d.xz / d.y : (a.x > a.z ? d.yz / d.x + 3.0 : d.xy / d.z + 7.0);
    vec2 g = uv * 95.0; vec2 id = floor(g); float r = gHash(id);
    vec2 o = vec2(gHash(id + 3.1), gHash(id + 8.7)) * 0.7 + 0.15;
    float star = smoothstep(0.13, 0.0, length(fract(g) - o)) * step(0.93, r);
    star *= 0.55 + 0.45 * sin(uTime * (1.0 + r * 3.0) + r * 60.0);
    float band = smoothstep(0.35, 0.0, abs(dot(d, normalize(vec3(0.5, 0.35, -0.8))))) * gFbm(uv * 3.0 + 5.0);
    col += (vec3(0.85, 0.92, 1.0) * star * (0.7 + fract(r * 91.0) * 1.8) + vec3(0.16, 0.2, 0.32) * band * 0.55) * uNight * clear * smoothstep(0.0, 0.25, h);
    float md = dot(d, uMoonDir);
    col += vec3(0.9, 0.95, 1.0) * (smoothstep(0.99972, 0.99982, md) * (0.75 + 0.35 * gNoise(d.xy * 140.0)) * 1.5 + pow(max(md, 0.0), 420.0) * 0.22) * uNight * clear;
  }
  if (uAurora > 0.01 && d.y > 0.01) col += aurora(d, dither) * uAurora * (1.0 - uOvercast * 0.7);

  col += uLight * smoothstep(0.99962, 0.99985, sd) * 6.0 * clear * (1.0 - uNight);

  if (uClouds > 0.01 && d.y > 0.0) {
    vec2 p = d.xz / (d.y + 0.16);
    vec2 w = vec2(uTime * 0.006, uTime * 0.0025) * uWind;
    float n = gFbm(p * 1.15 + w); n = 0.68 * n + 0.32 * gFbm(p * 3.4 - w * 1.7 + n);
    float cover = mix(0.66, 0.2, uClouds);
    float c = smoothstep(cover, cover + 0.26, n);
    float lit = gFbm(p * 1.15 + w + uSunDir.xz * 0.22);
    float shade = clamp(0.55 + (n - lit) * 2.6, 0.0, 1.0);
    vec3 dark = mix(uHorizon, uZenith, 0.55) * mix(0.82, 0.5, uOvercast);
    vec3 bright = mix(uHorizon * 1.12, uLight, 0.45 * clear * (1.0 - uNight)) * mix(1.12, 0.92, uOvercast);
    vec3 cc = mix(dark, bright, shade) + uLight * pow(sd, 10.0) * 0.5 * clear * (1.0 - c * 0.6) * (1.0 - uNight);
    col = mix(col, cc, c * smoothstep(0.0, 0.16, d.y) * mix(0.88, 0.97, uOvercast));
  }

  if (uRainbow > 0.01) {
    float ang = degrees(acos(clamp(dot(d, -uSunDir), -1.0, 1.0)));
    float t = (ang - 40.2) / 2.4;
    vec3 bow = clamp(vec3(1.5) - abs(vec3(t) - vec3(1.0, 0.55, 0.1)) * vec3(2.6, 3.0, 3.0), 0.0, 1.0);
    bow *= smoothstep(-0.25, 0.1, t) * smoothstep(1.25, 0.9, t);
    col += bow * uRainbow * 0.32 * smoothstep(0.0, 0.12, d.y + 0.05);
    col += uLight * uRainbow * 0.03 * smoothstep(41.0, 36.0, ang);
  }

  // The thicker the mist, the higher up the sky it swallows.
  float veil = 1.0 - smoothstep(0.0, 0.05 + uMist * 1.3, d.y);
  col = mix(col, uFog, max(veil, uMist * uMist * 0.93));
  col += (dither - 0.5) / 255.0;
  gl_FragColor = vec4(max(col, 0.0), 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export interface SkyLook {
  time: number;
  clouds: number;
  aurora: number;
  auroraA: THREE.Color;
  auroraB: THREE.Color;
  mist: number;
  rainbow: number;
  wind: number;
  glow: number;
  glowColor: THREE.Color;
  glowDir: THREE.Vector3;
}

export function createSkyDome(): THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial> {
  const u = (value: unknown) => ({ value });
  const material = new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: FRAG,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
    uniforms: {
      uZenith: u(new THREE.Color()), uHorizon: u(new THREE.Color()), uFog: u(new THREE.Color()),
      uSunDir: u(new THREE.Vector3(0, 1, 0)), uMoonDir: u(new THREE.Vector3(0, 1, 0)), uLight: u(new THREE.Color()),
      uNight: u(0), uOvercast: u(0), uClouds: u(0), uAurora: u(0), uTime: u(0), uMist: u(0), uRainbow: u(0),
      uAuroraA: u(new THREE.Color()), uAuroraB: u(new THREE.Color()), uWind: u(1),
      uGlow: u(0), uGlowColor: u(new THREE.Color()), uGlowDir: u(new THREE.Vector3(0, 0, -1)),
    },
  });
  const mesh = new THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>(new THREE.SphereGeometry(1, 32, 20), material);
  mesh.frustumCulled = false;
  // After the opaque things, so the pixels they cover are never shaded twice.
  mesh.renderOrder = 900;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  // Never picked by a ray: the inside of the sky is not a surface.
  mesh.raycast = () => {};
  return mesh;
}

export function updateSkyDome(mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>, atm: Atmosphere, look: SkyLook): void {
  const u = mesh.material.uniforms;
  u.uZenith.value.copy(atm.zenith);
  u.uHorizon.value.copy(atm.horizon);
  u.uFog.value.copy(atm.fog);
  u.uSunDir.value.copy(atm.sunDir);
  u.uMoonDir.value.set(-atm.sunDir.x, 0.62, -atm.sunDir.z).normalize();
  u.uLight.value.copy(atm.lightColor);
  u.uNight.value = atm.night;
  u.uOvercast.value = atm.overcast;
  u.uClouds.value = look.clouds;
  u.uAurora.value = look.aurora;
  u.uAuroraA.value.copy(look.auroraA);
  u.uAuroraB.value.copy(look.auroraB);
  u.uTime.value = look.time;
  u.uMist.value = look.mist;
  u.uRainbow.value = look.rainbow;
  u.uWind.value = look.wind;
  u.uGlow.value = look.glow;
  u.uGlowColor.value.copy(look.glowColor);
  u.uGlowDir.value.copy(look.glowDir).normalize();
}
