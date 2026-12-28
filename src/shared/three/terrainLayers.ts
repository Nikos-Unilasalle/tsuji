import * as THREE from "three";
import { unzlibSync, zlibSync } from "three/examples/jsm/libs/fflate.module.js";
import type { TerrainGridConfig } from "./terrainEngine";
import { applyMixStroke, type TextureMixStrokeParams } from "./textureMixEngine";

/**
 * What covers a terrain: grass, rock, a path… Each layer has a rule that lays it by itself (everywhere, on steep
 * ground, above or below a height), and a brush lays it where the author wants it.
 *
 * The painting never replaces the rules, it goes over them. Its buffer has one slot more than there are layers: slot 0
 * is "left to the rules", full to begin with. Painting a layer takes from it, erasing gives back, so a hill sculpted
 * later still gets its rock wherever nobody painted.
 *
 * The layers are mixed in the material, at the screen's own sharpness; only the weights are images.
 */

export const MAX_TERRAIN_LAYERS = 6;
export type LayerRule = "everywhere" | "steep" | "high" | "low" | "hand";
export const LAYER_RULES: LayerRule[] = ["everywhere", "steep", "high", "low", "hand"];

export interface TerrainLayer {
  name: string;
  color: THREE.Color;
  texture: THREE.Texture | null;
  /** Metres one repeat of the texture covers. */
  tiling: number;
  rule: LayerRule;
  /** Degrees for "steep", metres for "high" and "low". */
  from: number;
  /** How gradually it comes in, in the same unit. */
  blend: number;
}

export const LAYER_DEFAULTS: { name: string; color: number; rule: LayerRule; from: number; blend: number; tiling: number }[] = [
  { name: "Grass", color: 0x5f8a3e, rule: "everywhere", from: 0, blend: 1, tiling: 4 },
  { name: "Rock", color: 0x7d7772, rule: "steep", from: 32, blend: 10, tiling: 6 },
  { name: "Path", color: 0xab8a63, rule: "hand", from: 0, blend: 1, tiling: 3 },
  { name: "Snow", color: 0xf2f6fa, rule: "high", from: 8, blend: 2, tiling: 6 },
  { name: "Sand", color: 0xdcc48f, rule: "low", from: 0.5, blend: 0.5, tiling: 3 },
  { name: "Wood", color: 0x4a6a34, rule: "hand", from: 0, blend: 1, tiling: 4 },
];

const clamp01 = (x: number) => (x < 0 ? 0 : x > 1 ? 1 : x);
const smooth = (x: number) => x * x * (3 - 2 * x);

/** How much of a layer its rule asks for on ground this high and this steep. */
export function ruleAmount(layer: Pick<TerrainLayer, "rule" | "from" | "blend">, height: number, slope: number): number {
  const blend = Math.max(1e-3, layer.blend);
  switch (layer.rule) {
    case "everywhere": return 1;
    case "steep": return smooth(clamp01((slope - layer.from) / blend + 0.5));
    case "high": return smooth(clamp01((height - layer.from) / blend + 0.5));
    case "low": return smooth(clamp01((layer.from - height) / blend + 0.5));
    default: return 0;
  }
}

function hash(x: number, z: number): number {
  const h = Math.imul(x, 374761393) ^ Math.imul(z, 668265263);
  const k = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((k ^ (k >>> 16)) >>> 0) / 4294967296;
}
/** −1..1, one bump every unit or so. */
function bumps(x: number, z: number): number {
  const [ix, iz] = [Math.floor(x), Math.floor(z)];
  const [u, v] = [smooth(x - ix), smooth(z - iz)];
  const a = hash(ix, iz) + (hash(ix + 1, iz) - hash(ix, iz)) * u;
  const b = hash(ix, iz + 1) + (hash(ix + 1, iz + 1) - hash(ix, iz + 1)) * u;
  return (a + (b - a) * v) * 2 - 1;
}

/**
 * What the rules lay, texel by texel: `count` weights each, adding up to 1. A layer goes over the ones before it.
 * Rows go from −Z to +Z, as the terrain's own vertices do. `breakUp` ruffles the borders.
 */
export function layByRules(geometry: THREE.BufferGeometry, config: TerrainGridConfig, layers: readonly Pick<TerrainLayer, "rule" | "from" | "blend">[], res: number, breakUp: number): Float32Array {
  const count = layers.length;
  const out = new Float32Array(res * res * count);
  const position = geometry.attributes.position.array as ArrayLike<number>;
  const normal = geometry.attributes.normal.array as ArrayLike<number>;
  const cols = config.segmentsX + 1;
  const ruled = layers.map((l) => l.rule !== "everywhere" && l.rule !== "hand");
  const plain = !ruled.some(Boolean);
  for (let y = 0; y < res; y++) {
    const gz = ((y + 0.5) / res) * config.segmentsZ;
    const j = Math.min(config.segmentsZ - 1, Math.floor(gz));
    const tz = gz - j;
    for (let x = 0; x < res; x++) {
      const at = (y * res + x) * count;
      let height = 0;
      let slope = 0;
      if (!plain) {
        const gx = ((x + 0.5) / res) * config.segmentsX;
        const i = Math.min(config.segmentsX - 1, Math.floor(gx));
        const tx = gx - i;
        const [a, b, c, d] = [j * cols + i, j * cols + i + 1, (j + 1) * cols + i, (j + 1) * cols + i + 1];
        const mix = (s: ArrayLike<number>) => (s[a * 3 + 1] * (1 - tx) + s[b * 3 + 1] * tx) * (1 - tz) + (s[c * 3 + 1] * (1 - tx) + s[d * 3 + 1] * tx) * tz;
        height = mix(position);
        slope = (Math.acos(clamp01(mix(normal))) * 180) / Math.PI;
        if (breakUp > 0) {
          const [wx, wz] = [((x + 0.5) / res) * config.width, ((y + 0.5) / res) * config.depth];
          const n = (bumps(wx * 0.6, wz * 0.6) * 0.65 + bumps(wx * 1.9 + 40, wz * 1.9) * 0.35) * breakUp;
          slope += n * 14;
          height += n * Math.max(0.4, config.heightScale * 0.12);
        }
      }
      for (let l = 0; l < count; l++) {
        const w = ruleAmount(layers[l], height, slope);
        if (w <= 0) continue;
        for (let k = 0; k < l; k++) out[at + k] *= 1 - w;
        out[at + l] = w;
      }
      let sum = 0;
      for (let l = 0; l < count; l++) sum += out[at + l];
      // Where no rule has a say, the first layer is the ground.
      if (sum < 1) out[at] += 1 - sum;
    }
  }
  return out;
}

/* Painting ------------------------------------------------------------------ */

export interface TerrainPaint {
  res: number;
  count: number;
  /** res² × (count + 1), adding up to 1: slot 0 is what is left to the rules. */
  weights: Float32Array;
}

export function blankPaint(res: number, count: number): TerrainPaint {
  const weights = new Float32Array(res * res * (count + 1));
  for (let i = 0; i < res * res; i++) weights[i * (count + 1)] = 1;
  return { res, count, weights };
}

/** The same painting at another sharpness, or with layers more or fewer. What a layer taken away covered goes back to the rules. */
export function refitPaint(from: TerrainPaint, res: number, count: number): TerrainPaint {
  if (from.res === res && from.count === count) return from;
  const to = blankPaint(res, count);
  const [a, b] = [from.count + 1, count + 1];
  const kept = Math.min(from.count, count);
  const scale = from.res / res;
  for (let y = 0; y < res; y++) {
    const sy = Math.max(0, Math.min(from.res - 1, (y + 0.5) * scale - 0.5));
    const [y0, ty] = [Math.floor(sy), sy - Math.floor(sy)];
    const y1 = Math.min(from.res - 1, y0 + 1);
    for (let x = 0; x < res; x++) {
      const sx = Math.max(0, Math.min(from.res - 1, (x + 0.5) * scale - 0.5));
      const [x0, tx] = [Math.floor(sx), sx - Math.floor(sx)];
      const x1 = Math.min(from.res - 1, x0 + 1);
      let sum = 0;
      for (let l = 1; l <= kept; l++) {
        const at = (px: number, py: number) => from.weights[(py * from.res + px) * a + l];
        const w = (at(x0, y0) * (1 - tx) + at(x1, y0) * tx) * (1 - ty) + (at(x0, y1) * (1 - tx) + at(x1, y1) * tx) * ty;
        to.weights[(y * res + x) * b + l] = w;
        sum += w;
      }
      to.weights[(y * res + x) * b] = Math.max(0, 1 - sum);
    }
  }
  return to;
}

export type PaintTool = "paint" | "erase" | "smooth" | "fill";
export const PAINT_TOOLS: PaintTool[] = ["paint", "erase", "smooth", "fill"];

export interface PaintStroke {
  tool: PaintTool;
  layer: number;
  /** Metres, on the terrain. */
  radius: number;
  strength: number;
  falloff: string;
  at: { x: number; z: number };
  from?: { x: number; z: number } | null;
}

/** One stretch of the brush, in the terrain's own space. */
export function paintStroke(paint: TerrainPaint, config: Pick<TerrainGridConfig, "width" | "depth">, stroke: PaintStroke): void {
  const uv = (p: { x: number; z: number }) => ({ x: Math.max(0, Math.min(0.999999, p.x / config.width + 0.5)), y: Math.max(0.000001, Math.min(1 - 1e-6, 0.5 - p.z / config.depth)) });
  const { res, count, weights } = paint;
  applyMixStroke(weights, res, res, count + 1, {
    tool: stroke.tool,
    activeLayer: stroke.layer + 1,
    radius: Math.max(1, (stroke.radius / Math.max(config.width, config.depth)) * res),
    strength: stroke.strength,
    falloff: (stroke.falloff === "sphere" ? "smooth" : stroke.falloff) as TextureMixStrokeParams["falloff"],
    uv: uv(stroke.at),
    prevUv: stroke.from ? uv(stroke.from) : null,
  });
}

const HEAD = "layers1";
/** Bytes of the painted slots, layer after layer, each as its difference from the texel before: what zlib packs best. */
export function encodePaint(paint: TerrainPaint): string {
  const { res, count, weights } = paint;
  const bytes = new Uint8Array(res * res * count);
  let any = false;
  for (let l = 0; l < count; l++) {
    let before = 0;
    for (let i = 0; i < res * res; i++) {
      const v = Math.round(clamp01(weights[i * (count + 1) + l + 1]) * 255);
      any ||= v > 0;
      bytes[l * res * res + i] = v - before;
      before = v;
    }
  }
  if (!any) return "";
  const packed = zlibSync(bytes, { level: 6 });
  let binary = "";
  for (let i = 0; i < packed.length; i += 0x8000) binary += String.fromCharCode(...packed.subarray(i, i + 0x8000));
  return `${HEAD}:${res}:${count}:${btoa(binary)}`;
}

export function decodePaint(text: string): TerrainPaint | null {
  const [head, r, c, data] = text.split(":");
  const [res, count] = [Number(r), Number(c)];
  if (head !== HEAD || !(res > 0 && res <= 4096) || !(count > 0 && count <= 32) || !data) return null;
  try {
    const bytes = unzlibSync(Uint8Array.from(atob(data), (ch) => ch.charCodeAt(0)));
    if (bytes.length !== res * res * count) return null;
    const paint = blankPaint(res, count);
    for (let l = 0; l < count; l++) {
      let v = 0;
      for (let i = 0; i < res * res; i++) {
        v = (v + bytes[l * res * res + i]) & 255;
        paint.weights[i * (count + 1) + l + 1] = v / 255;
        paint.weights[i * (count + 1)] -= v / 255;
      }
    }
    for (let i = 0; i < res * res; i++) paint.weights[i * (count + 1)] = Math.max(0, paint.weights[i * (count + 1)]);
    return paint;
  } catch {
    return null;
  }
}

/* Weights as images --------------------------------------------------------- */

export function weightTexture(res: number): THREE.DataTexture {
  const t = new THREE.DataTexture(new Uint8Array(res * res * 4), res, res, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.minFilter = t.magFilter = THREE.LinearFilter;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

/** Rules and painting together, four layers to an image, the first row at +Z as a texture has it. */
export function mixWeights(rules: Float32Array, paint: TerrainPaint, images: THREE.DataTexture[]): void {
  const { res, count, weights } = paint;
  for (let y = 0; y < res; y++) {
    for (let x = 0; x < res; x++) {
      const i = y * res + x;
      const left = weights[i * (count + 1)];
      const to = ((res - 1 - y) * res + x) * 4;
      for (let l = 0; l < count; l++) (images[l >> 2].image.data as Uint8Array)[to + (l & 3)] = Math.round(clamp01(weights[i * (count + 1) + l + 1] + left * rules[i * count + l]) * 255);
    }
  }
  for (const t of images) t.needsUpdate = true;
}

/**
 * One layer's weight as a picture of its own, black to white, over a square of the world: a terrain longer than it is
 * wide has bare margins. `size` metres a side.
 */
export function maskTexture(images: THREE.DataTexture[], layer: number, config: Pick<TerrainGridConfig, "width" | "depth">, into?: THREE.DataTexture): THREE.DataTexture {
  const res = images[0].image.width;
  const t = into && into.image.width === res ? into : weightTexture(res);
  const from = images[layer >> 2].image.data as Uint8Array;
  const data = t.image.data as Uint8Array;
  const side = Math.max(config.width, config.depth);
  const [kx, kz] = [side / config.width, side / config.depth];
  for (let y = 0; y < res; y++) {
    const sy = Math.floor(((y + 0.5 - res / 2) * kz + res / 2));
    for (let x = 0; x < res; x++) {
      const sx = Math.floor(((x + 0.5 - res / 2) * kx + res / 2));
      const v = sx < 0 || sy < 0 || sx >= res || sy >= res ? 0 : from[(sy * res + sx) * 4 + (layer & 3)];
      const at = (y * res + x) * 4;
      data[at] = data[at + 1] = data[at + 2] = v;
      data[at + 3] = 255;
    }
  }
  t.needsUpdate = true;
  return t;
}

/* The material -------------------------------------------------------------- */

interface LayerUniforms { [name: string]: { value: unknown } }

/** A copy that repeats: the picture wired in may be used elsewhere, stretched once over something. */
interface Tiled { source: THREE.Texture; version: number; copy: THREE.Texture }

export interface LayeredGround {
  material: THREE.MeshStandardMaterial;
  uniforms: LayerUniforms;
  tiled: Map<number, Tiled>;
  key: string;
}

export function createLayeredGround(): LayeredGround {
  const material = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, metalness: 0 });
  const uniforms: LayerUniforms = { uGroundSize: { value: new THREE.Vector2(1, 1) }, uGrain: { value: 0.12 } };
  const ground: LayeredGround = { material, uniforms, tiled: new Map(), key: "" };
  return ground;
}

const VARYINGS = "varying vec3 vGroundAt;\nvarying vec3 vGroundUp;";
const NOISE = `
float groundHash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float groundNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(groundHash(i), groundHash(i + vec2(1.0, 0.0)), f.x), mix(groundHash(i + vec2(0.0, 1.0)), groundHash(i + vec2(1.0, 1.0)), f.x), f.y);
}`;

/** The shader for these layers: a picture only where one is wired, seen from three sides only where the ground is steep. */
function groundShader(textured: boolean[], steep: boolean[]): { head: string; body: string } {
  const images = Math.max(1, Math.ceil(textured.length / 4));
  const head = [
    VARYINGS, "uniform vec2 uGroundSize;", "uniform float uGrain;",
    ...Array.from({ length: images }, (_, i) => `uniform sampler2D uWeights${i};`),
    ...textured.map((t, i) => `uniform vec3 uLayerColor${i};${t ? ` uniform sampler2D uLayerMap${i}; uniform float uLayerTile${i};` : ""}`),
    NOISE,
  ].join("\n");
  const body = [
    "vec2 groundUv = vec2(vGroundAt.x / uGroundSize.x + 0.5, 0.5 - vGroundAt.z / uGroundSize.y);",
    "vec3 groundSides = pow(abs(normalize(vGroundUp)), vec3(4.0)); groundSides /= dot(groundSides, vec3(1.0));",
    ...Array.from({ length: images }, (_, i) => `vec4 weights${i} = texture2D(uWeights${i}, groundUv);`),
    "vec3 groundColor = vec3(0.0); float groundTotal = 0.0;",
    ...textured.map((t, i) => {
      const w = `weights${i >> 2}.${"xyzw"[i & 3]}`;
      const flat = `texture2D(uLayerMap${i}, vGroundAt.xz / uLayerTile${i}).rgb`;
      const map = !t ? "vec3(1.0)" : steep[i] ? `(${flat} * groundSides.y + texture2D(uLayerMap${i}, vGroundAt.zy / uLayerTile${i}).rgb * groundSides.x + texture2D(uLayerMap${i}, vGroundAt.xy / uLayerTile${i}).rgb * groundSides.z)` : flat;
      return `{ float w = ${w}; if (w > 0.002) { groundColor += uLayerColor${i} * ${map} * w; groundTotal += w; } }`;
    }),
    // Bare colours are never quite even outdoors.
    "float groundTone = groundNoise(vGroundAt.xz * 0.35) * 0.6 + groundNoise(vGroundAt.xz * 2.3) * 0.4;",
    "diffuseColor.rgb *= groundColor / max(groundTotal, 0.001) * (1.0 + (groundTone - 0.5) * 2.0 * uGrain);",
  ].join("\n");
  return { head, body };
}

export function syncLayeredGround(ground: LayeredGround, layers: readonly TerrainLayer[], images: THREE.DataTexture[], config: TerrainGridConfig, grain: number): void {
  const { uniforms, material, tiled } = ground;
  (uniforms.uGroundSize.value as THREE.Vector2).set(config.width, config.depth);
  uniforms.uGrain.value = grain;
  images.forEach((t, i) => ((uniforms[`uWeights${i}`] ??= { value: t }).value = t));
  layers.forEach((layer, i) => {
    (uniforms[`uLayerColor${i}`] ??= { value: new THREE.Color() }).value = layer.color;
    const picture = layer.texture?.image ? layer.texture : null;
    let copy = tiled.get(i);
    if (copy && copy.source !== picture) {
      copy.copy.dispose();
      tiled.delete(i);
      copy = undefined;
    }
    if (!picture) return;
    if (!copy) {
      const own = picture.clone();
      // Mirrored: most pictures do not meet themselves at the edges, and a grid of seams shows from any hill.
      own.wrapS = own.wrapT = THREE.MirroredRepeatWrapping;
      own.anisotropy = 8;
      copy = { source: picture, version: -1, copy: own };
      tiled.set(i, copy);
    }
    if (copy.version !== picture.version) {
      copy.version = picture.version;
      copy.copy.image = picture.image;
      copy.copy.needsUpdate = true;
    }
    (uniforms[`uLayerMap${i}`] ??= { value: null }).value = copy.copy;
    (uniforms[`uLayerTile${i}`] ??= { value: 1 }).value = Math.max(0.01, layer.tiling);
  });

  const textured = layers.map((_, i) => tiled.has(i));
  const steep = layers.map((l) => l.rule === "steep");
  const key = `ground|${textured.map((t, i) => (t ? (steep[i] ? "s" : "t") : "c")).join("")}`;
  if (ground.key === key) return;
  ground.key = key;
  const { head, body } = groundShader(textured, steep);
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.vertexShader = shader.vertexShader.replace("#include <common>", `#include <common>\n${VARYINGS}`).replace("#include <begin_vertex>", "#include <begin_vertex>\nvGroundAt = position; vGroundUp = normal;");
    shader.fragmentShader = shader.fragmentShader.replace("#include <common>", `#include <common>\n${head}`).replace("#include <map_fragment>", `#include <map_fragment>\n${body}`);
  };
  material.customProgramCacheKey = () => key;
  material.needsUpdate = true;
}

export function disposeLayeredGround(ground: LayeredGround): void {
  ground.tiled.forEach((t) => t.copy.dispose());
  ground.tiled.clear();
  ground.material.dispose();
}
