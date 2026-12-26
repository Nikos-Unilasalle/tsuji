import * as THREE from "three";
import { LandscapeField, fieldOfObject, sampleNormal } from "./landscapeField";
import { GAME_NOISE_GLSL } from "./noise";
import { PulseValue } from "./pulse";

/** Cells per tile side. */
const TILE = 64;
const LOD_STEPS = [1, 2, 4];

export interface LandscapeLook {
  rockA: THREE.Color;
  rockB: THREE.Color;
  /** Ground steeper than this (0 flat … 1 vertical) shows bare rock. */
  rockSlope: number;
  strata: number;
  snowLine: number;
  snowSoftness: number;
  snowfall: number;
  seaLevel: number;
  detail: number;
}

export interface LandscapeMesh {
  group: THREE.Group;
  material: THREE.MeshLambertMaterial;
  uniforms: Record<string, { value: unknown }>;
  tiles: { mesh: THREE.Mesh; geometries: THREE.BufferGeometry[]; cx: number; cz: number; half: number }[];
}

function createLandscapeMaterial(uniforms: Record<string, { value: unknown }>): THREE.MeshLambertMaterial {
  const material = new THREE.MeshLambertMaterial({ color: 0xffffff });
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        `#include <common>
attribute vec3 aColorA; attribute vec3 aColorB; attribute vec3 aGround;
varying vec3 vColA; varying vec3 vColB; varying vec3 vGround; varying vec3 vWPos; varying vec3 vWNormal;`,
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
vColA = aColorA; vColB = aColorB; vGround = aGround;
vWPos = (modelMatrix * vec4(position, 1.0)).xyz; vWNormal = normalize(mat3(modelMatrix) * normal);`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
varying vec3 vColA; varying vec3 vColB; varying vec3 vGround; varying vec3 vWPos; varying vec3 vWNormal;
uniform vec3 uRockA; uniform vec3 uRockB; uniform float uRockSlope; uniform float uStrata; uniform float uSnowLine; uniform float uSnowSoft;
uniform float uSnowfall; uniform float uSea; uniform float uDetail; uniform vec3 uPulseOrigin; uniform float uPulseRadius; uniform float uPulseStrength; uniform vec3 uPulseColor;
${GAME_NOISE_GLSL}
float gSnow; float gRock;`,
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
{
  vec3 wn = normalize(vWNormal);
  float dist = length(vViewPosition);
  float near = exp(-dist * 0.022);
  float n1 = gFbm2(vWPos.xz * 0.31);
  float n2 = mix(0.5, gNoise(vWPos.xz * 2.7 + n1 * 3.0), near);
  float big = gNoise(vWPos.xz * 0.045);
  vec3 c = mix(vColA, vColB, smoothstep(0.28, 0.72, n1 * 0.7 + big * 0.3));
  c *= 0.8 + 0.42 * n2;
  // Grit and turf underfoot, gone before it can shimmer.
  float close = exp(-dist * 0.11);
  if (close > 0.02) c *= 1.0 + close * ((gNoise(vWPos.xz * 11.0) + gNoise(vWPos.xz * 27.0 + 4.0)) - 1.0) * 0.62;
  gRock = 1.0 - smoothstep(uRockSlope - 0.09, uRockSlope + 0.09, wn.y + (n1 - 0.5) * 0.16);
  gRock *= 1.0 - max(vGround.z, 0.0);
  // Lava flows stacked one on the other: the horizontal bands every Icelandic cliff shows.
  float band = vWPos.y * 0.62 + n1 * 1.6 + big * 2.0;
  float strata = smoothstep(0.35, 0.65, gNoise(vec2(band, big * 3.0)));
  vec3 rock = mix(uRockA, uRockB, mix(n1, strata, uStrata));
  rock *= 0.62 + 0.75 * gNoise(vec2(dot(vWPos.xz, vec2(0.7, 0.7)) * 0.9, vWPos.y * 0.45)) * mix(1.0, 0.75 + 0.5 * n2, near);
  c = mix(c, rock, gRock);
  float wet = max(vGround.x, 1.0 - smoothstep(uSea + 0.15, uSea + 1.3, vWPos.y + (n1 - 0.5) * 0.7));
  c *= 1.0 - 0.45 * wet;
  float line = smoothstep(uSnowLine - uSnowSoft, uSnowLine + uSnowSoft, vWPos.y + (n1 + big - 1.0) * uSnowSoft * 1.6);
  gSnow = max(line, uSnowfall * smoothstep(0.25, 0.6, n1 * 0.55 + uSnowfall * 0.6)) * smoothstep(0.52, 0.78, wn.y + (n1 - 0.5) * 0.2);
  gSnow *= 1.0 - clamp(-vGround.z, 0.0, 1.0);
  c = mix(c, vec3(0.86, 0.91, 0.98) * (0.9 + 0.14 * n2), gSnow);
  c *= mix(1.0, vGround.y, 0.85);
  diffuseColor.rgb = c;
}`,
      )
      .replace(
        "#include <normal_fragment_maps>",
        `#include <normal_fragment_maps>
{
  float vd = length(vViewPosition);
  float fade = exp(-vd * 0.03) * uDetail * (1.0 - gSnow * 0.75);
  if (fade > 0.02) {
    vec2 p = vWPos.xz * mix(2.3, 1.1, gRock) + vWPos.y * gRock;
    float e = 0.18; float a = gFbm2(p);
    vec2 g = vec2(gFbm2(p + vec2(e, 0.0)) - a, gFbm2(p + vec2(0.0, e)) - a) / e;
    vec3 bump = (viewMatrix * vec4(g.x, 0.0, g.y, 0.0)).xyz;
    normal = normalize(normal - bump * fade * mix(0.5, 0.95, gRock));
    float fine = exp(-vd * 0.12) * uDetail;
    if (fine > 0.03) {
      vec2 f = vWPos.xz * 8.5; float b = gNoise(f);
      normal = normalize(normal - (viewMatrix * vec4(gNoise(f + vec2(0.35, 0.0)) - b, 0.0, gNoise(f + vec2(0.0, 0.35)) - b, 0.0)).xyz * fine * 1.1);
    }
  }
}`,
      )
      .replace(
        "#include <emissivemap_fragment>",
        `#include <emissivemap_fragment>
if (uPulseStrength > 0.001) {
  float d = distance(vWPos.xz, uPulseOrigin.xz);
  float behind = uPulseRadius - d;
  float ring = exp(-behind * behind * 0.9);
  float trail = step(0.0, behind) * exp(-max(behind, 0.0) * 0.07);
  // Contour lines, one every 1.5 m: the way a geologist sees a slope.
  float y = vWPos.y / 1.5; float w = fwidth(y) * 1.1 + 0.001;
  float contour = 1.0 - smoothstep(w, w * 2.2, abs(fract(y - 0.5) - 0.5));
  contour *= 1.0 - smoothstep(0.25, 0.6, w);
  totalEmissiveRadiance += uPulseColor * uPulseStrength * (ring * 0.55 + trail * (contour * 0.8 + 0.035));
}`,
      );
  };
  return material;
}

function tileGeometries(field: LandscapeField, tx: number, tz: number, tile: number): THREE.BufferGeometry[] {
  const { res, size } = field;
  const n = res + 1;
  const side = tile + 1;
  const grid = side * side;
  const total = grid + side * 4;
  const position = new Float32Array(total * 3);
  const normal = new Float32Array(total * 3);
  const colorA = new Float32Array(total * 3);
  const colorB = new Float32Array(total * 3);
  const ground = new Float32Array(total * 3);
  const v = new THREE.Vector3();

  const put = (to: number, ix: number, iz: number, drop: number) => {
    const i = iz * n + ix;
    const x = (ix / res - 0.5) * size;
    const z = (iz / res - 0.5) * size;
    position.set([x, field.heights[i] - drop, z], to * 3);
    sampleNormal(field, x, z, v);
    normal.set([v.x, v.y, v.z], to * 3);
    colorA.set(field.colorA.subarray(i * 3, i * 3 + 3), to * 3);
    colorB.set(field.colorB.subarray(i * 3, i * 3 + 3), to * 3);
    ground.set([field.cover[i * 4 + 2], field.cover[i * 4 + 3], field.cling[i]], to * 3);
  };
  for (let z = 0; z <= tile; z++) for (let x = 0; x <= tile; x++) put(z * side + x, tx * tile + x, tz * tile + z, 0);
  // A skirt hanging from the border hides the cracks where two levels of detail meet.
  const drop = (size / res) * 3;
  for (let k = 0; k <= tile; k++) {
    put(grid + k, tx * tile + k, tz * tile, drop);
    put(grid + side + k, tx * tile + k, tz * tile + tile, drop);
    put(grid + side * 2 + k, tx * tile, tz * tile + k, drop);
    put(grid + side * 3 + k, tx * tile + tile, tz * tile + k, drop);
  }

  const attributes = {
    position: new THREE.BufferAttribute(position, 3),
    normal: new THREE.BufferAttribute(normal, 3),
    aColorA: new THREE.BufferAttribute(colorA, 3),
    aColorB: new THREE.BufferAttribute(colorB, 3),
    aGround: new THREE.BufferAttribute(ground, 3),
  };
  return LOD_STEPS.map((step) => {
    const index: number[] = [];
    for (let z = 0; z < tile; z += step) {
      for (let x = 0; x < tile; x += step) {
        const i = z * side + x;
        index.push(i, i + side * step, i + step, i + step, i + side * step, i + side * step + step);
      }
    }
    for (let k = 0; k < tile; k += step) {
      const s = step;
      const north = [k, k + s, grid + k, grid + k + s];
      const south = [tile * side + k, tile * side + k + s, grid + side + k, grid + side + k + s];
      const west = [k * side, (k + s) * side, grid + side * 2 + k, grid + side * 2 + k + s];
      const east = [k * side + tile, (k + s) * side + tile, grid + side * 3 + k, grid + side * 3 + k + s];
      index.push(north[0], north[1], north[2], north[1], north[3], north[2]);
      index.push(south[0], south[2], south[1], south[1], south[2], south[3]);
      index.push(west[0], west[2], west[1], west[1], west[2], west[3]);
      index.push(east[0], east[1], east[2], east[1], east[3], east[2]);
    }
    const g = new THREE.BufferGeometry();
    for (const [name, attribute] of Object.entries(attributes)) g.setAttribute(name, attribute);
    g.setIndex(new THREE.BufferAttribute(new Uint32Array(index), 1));
    g.computeBoundingSphere();
    g.computeBoundingBox();
    return g;
  });
}

export function createLandscapeMesh(field: LandscapeField, nodeId: string): LandscapeMesh {
  const u = (value: unknown) => ({ value });
  const uniforms = {
    uRockA: u(new THREE.Color()), uRockB: u(new THREE.Color()), uRockSlope: u(0.75), uStrata: u(0.6), uSnowLine: u(999), uSnowSoft: u(6),
    uSnowfall: u(0), uSea: u(0), uDetail: u(1),
    uPulseOrigin: u(new THREE.Vector3()), uPulseRadius: u(0), uPulseStrength: u(0), uPulseColor: u(new THREE.Color()),
  };
  const material = createLandscapeMaterial(uniforms);
  const group = new THREE.Group();
  group.userData.nodeId = nodeId;
  fieldOfObject.set(group, field);
  const tile = Math.min(TILE, field.res);
  const across = Math.ceil(field.res / tile);
  const tiles: LandscapeMesh["tiles"] = [];
  for (let tz = 0; tz < across; tz++) {
    for (let tx = 0; tx < across; tx++) {
      const geometries = tileGeometries(field, tx, tz, tile);
      const mesh = new THREE.Mesh(geometries[0], material);
      mesh.receiveShadow = true;
      mesh.castShadow = false;
      mesh.userData.nodeId = nodeId;
      fieldOfObject.set(mesh, field);
      group.add(mesh);
      const half = ((tile / field.res) * field.size) / 2;
      tiles.push({ mesh, geometries, cx: -field.size / 2 + half * (2 * tx + 1), cz: -field.size / 2 + half * (2 * tz + 1), half });
    }
  }
  return { group, material, uniforms, tiles };
}

export function updateLandscapeMesh(land: LandscapeMesh, look: LandscapeLook, pulse: PulseValue, viewer: THREE.Vector3 | null, lodDistance: number): void {
  const u = land.uniforms;
  (u.uRockA.value as THREE.Color).copy(look.rockA);
  (u.uRockB.value as THREE.Color).copy(look.rockB);
  u.uRockSlope.value = look.rockSlope;
  u.uStrata.value = look.strata;
  u.uSnowLine.value = look.snowLine;
  u.uSnowSoft.value = Math.max(0.1, look.snowSoftness);
  u.uSnowfall.value = look.snowfall;
  u.uSea.value = look.seaLevel;
  u.uDetail.value = look.detail;
  (u.uPulseOrigin.value as THREE.Vector3).copy(pulse.origin);
  (u.uPulseColor.value as THREE.Color).copy(pulse.color);
  u.uPulseRadius.value = pulse.radius;
  u.uPulseStrength.value = pulse.strength;
  for (const t of land.tiles) {
    let level = 0;
    if (viewer) {
      const d = Math.hypot(Math.max(0, Math.abs(viewer.x - t.cx) - t.half), Math.max(0, Math.abs(viewer.z - t.cz) - t.half));
      level = d < lodDistance ? 0 : d < lodDistance * 2.2 ? 1 : 2;
    }
    if (t.mesh.geometry !== t.geometries[level]) t.mesh.geometry = t.geometries[level];
  }
}

export function disposeLandscapeMesh(land: LandscapeMesh): void {
  for (const t of land.tiles) t.geometries.forEach((g) => g.dispose());
  land.material.dispose();
}
