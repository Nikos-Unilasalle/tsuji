import * as THREE from "three";
import { fbm2, noise2, ridged2, smoothstep } from "./noise";

/**
 * A landscape written as a list of features, one per line, applied from top to bottom: an island, a mountain on it,
 * a valley carved through it, a trail levelled along the valley, moss painted over the lot. The text is the map — an
 * author reads it back, moves a mountain by changing two numbers, and the same text always gives the same world.
 */

export interface LandscapeField {
  /** World size of the square, centred on the origin. */
  size: number;
  /** Cells per side; there are (res + 1)² samples. */
  res: number;
  heights: Float32Array;
  /** Two colours per sample (the shader mixes them with noise), linear RGB. */
  colorA: Float32Array;
  colorB: Float32Array;
  /** Grass density, flower density, wetness, ambient occlusion — 0…1 each. */
  cover: Float32Array;
  /** How much a biome keeps its own ground on steep slopes instead of showing rock: 1 for ice. Below zero, warm ground: snow does not settle. */
  cling: Float32Array;
  /** Height, grass, flowers, wetness, for shaders that stand things on the ground. */
  texture: THREE.DataTexture;
  signature: string;
  errors: string[];
  /** Its lowest point, when it was read off an object: there the sea does not mark where the walking ends. */
  floor?: number;
}

/** A ground that was there first: its heights, where it exists, and where grass would grow on it. */
export interface LandscapeStart {
  heights: Float32Array;
  hit: Uint8Array;
  grass: Float32Array;
}

interface Biome {
  a: THREE.Color;
  b: THREE.Color;
  grass: number;
  flowers: number;
  wet: number;
  cling: number;
}

type Pt = { x: number; z: number; h: number | null };

const num = (v: string | undefined, fallback: number): number => {
  const n = Number(v);
  return v !== undefined && v !== "" && Number.isFinite(n) ? n : fallback;
};

function parsePoints(text: string): Pt[] {
  return text
    .split(",")
    .map((p) => p.trim().split(/\s+/))
    .filter((p) => p.length >= 2 && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1])))
    .map((p) => ({ x: Number(p[0]), z: Number(p[1]), h: p[2] !== undefined && Number.isFinite(Number(p[2])) ? Number(p[2]) : null }));
}

/** Nearest point of a polyline: its distance and the height interpolated along it. */
function nearestOnPath(pts: Pt[], x: number, z: number): { d: number; h: number } {
  let best = Infinity;
  let h = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const len2 = dx * dx + dz * dz || 1e-9;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / len2));
    const ex = x - (a.x + dx * t);
    const ez = z - (a.z + dz * t);
    const d = ex * ex + ez * ez;
    if (d < best) {
      best = d;
      const s = t * t * (3 - 2 * t);
      h = (a.h ?? 0) + ((b.h ?? 0) - (a.h ?? 0)) * s;
    }
  }
  return { d: Math.sqrt(best), h };
}

/** Signed distance to a polygon, negative inside. */
function polygonDistance(pts: Pt[], x: number, z: number): number {
  let d = Infinity;
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[i];
    const b = pts[j];
    const ex = b.x - a.x;
    const ez = b.z - a.z;
    const wx = x - a.x;
    const wz = z - a.z;
    const t = Math.max(0, Math.min(1, (wx * ex + wz * ez) / (ex * ex + ez * ez || 1e-9)));
    const bx = wx - ex * t;
    const bz = wz - ez * t;
    d = Math.min(d, bx * bx + bz * bz);
    if (a.z > z !== b.z > z && x < (ex * (z - a.z)) / (b.z - a.z || 1e-9) + a.x) inside = !inside;
  }
  return (inside ? -1 : 1) * Math.sqrt(d);
}

const DEFAULT_BIOMES: Record<string, [string, string, number, number, number, number?]> = {
  grass: ["#4b5a2c", "#6b6f38", 1, 0.08, 0],
  meadow: ["#4e5f2e", "#74773c", 1, 0.45, 0],
  moss: ["#5c6634", "#3b4229", 0.2, 0.04, 0],
  sand: ["#2f2e33", "#4a484e", 0, 0, 0.25],
  lava: ["#1d1b1d", "#33302e", 0, 0, 0],
  rock: ["#5b544c", "#3f3a36", 0, 0, 0],
  sulfur: ["#c98b3c", "#e2cf86", 0, 0, 0.3],
  rhyolite: ["#b9795a", "#8f8f7a", 0, 0, 0],
  snow: ["#eef4fb", "#d5e2f0", 0, 0, 0, 0.3],
  ice: ["#a9d3e6", "#e9f6fc", 0, 0, 0.8, 1],
  ash: ["#2b2829", "#464042", 0, 0, 0],
  path: ["#6a5a46", "#83715a", 0, 0, 0],
};

/** How far below its lowest point the ground drops where there is none: enough to stop a walker, not to lose one. */
export const GROUND_DROP = 3;

export function sampleHeight(field: LandscapeField, x: number, z: number): number {
  // An object has an edge; a Landscape goes on under its sea.
  if (field.floor !== undefined && Math.max(Math.abs(x), Math.abs(z)) > field.size / 2 + 1e-6) return field.floor - GROUND_DROP;
  return heightWithin(field, x, z);
}

function heightWithin(field: LandscapeField, x: number, z: number): number {
  const n = field.res + 1;
  const gx = Math.max(0, Math.min(field.res - 1e-4, (x / field.size + 0.5) * field.res));
  const gz = Math.max(0, Math.min(field.res - 1e-4, (z / field.size + 0.5) * field.res));
  const ix = Math.floor(gx);
  const iz = Math.floor(gz);
  const fx = gx - ix;
  const fz = gz - iz;
  const i = iz * n + ix;
  const h = field.heights;
  // The two triangles the mesh is really made of, so things stand on the surface that is drawn.
  if (fx + fz <= 1) return h[i] + (h[i + 1] - h[i]) * fx + (h[i + n] - h[i]) * fz;
  return h[i + n + 1] + (h[i + n] - h[i + n + 1]) * (1 - fx) + (h[i + 1] - h[i + n + 1]) * (1 - fz);
}

export function sampleNormal(field: LandscapeField, x: number, z: number, out = new THREE.Vector3()): THREE.Vector3 {
  const e = field.size / field.res;
  return out
    .set(
      heightWithin(field, x - e, z) - heightWithin(field, x + e, z),
      2 * e,
      heightWithin(field, x, z - e) - heightWithin(field, x, z + e),
    )
    .normalize();
}

/** Cover channel (0 grass, 1 flowers, 2 wetness, 3 occlusion) at a world position. */
export function sampleCover(field: LandscapeField, x: number, z: number, channel: 0 | 1 | 2 | 3): number {
  const n = field.res + 1;
  const ix = Math.round(Math.max(0, Math.min(field.res, (x / field.size + 0.5) * field.res)));
  const iz = Math.round(Math.max(0, Math.min(field.res, (z / field.size + 0.5) * field.res)));
  return field.cover[(iz * n + ix) * 4 + channel];
}

export function buildLandscape(script: string, size: number, res: number, seed = 1, from?: LandscapeStart): LandscapeField {
  const n = res + 1;
  const count = n * n;
  const heights = new Float32Array(count);
  const colorA = new Float32Array(count * 3);
  const colorB = new Float32Array(count * 3);
  const cover = new Float32Array(count * 4);
  const cling = new Float32Array(count);
  const errors: string[] = [];
  const cell = size / res;

  const biomes = new Map<string, Biome>();
  for (const [name, [a, b, grass, flowers, wet, cling = 0]] of Object.entries(DEFAULT_BIOMES)) {
    biomes.set(name, { a: new THREE.Color(a), b: new THREE.Color(b), grass, flowers, wet, cling });
  }

  /** Visits the samples inside a world-space box. */
  const each = (x0: number, z0: number, x1: number, z1: number, fn: (i: number, x: number, z: number) => void) => {
    const ix0 = Math.max(0, Math.floor((x0 / size + 0.5) * res));
    const ix1 = Math.min(res, Math.ceil((x1 / size + 0.5) * res));
    const iz0 = Math.max(0, Math.floor((z0 / size + 0.5) * res));
    const iz1 = Math.min(res, Math.ceil((z1 / size + 0.5) * res));
    for (let iz = iz0; iz <= iz1; iz++) {
      for (let ix = ix0; ix <= ix1; ix++) fn(iz * n + ix, (ix / res - 0.5) * size, (iz / res - 0.5) * size);
    }
  };
  const H = size / 2;
  const everywhere = (fn: (i: number, x: number, z: number) => void) => each(-H, -H, H, H, fn);
  const bounds = (pts: Pt[], margin: number): [number, number, number, number] => [
    Math.min(...pts.map((p) => p.x)) - margin,
    Math.min(...pts.map((p) => p.z)) - margin,
    Math.max(...pts.map((p) => p.x)) + margin,
    Math.max(...pts.map((p) => p.z)) + margin,
  ];
  const current = { size, res, heights } as LandscapeField;
  /** A path point without a height takes the ground's own, read when the line runs. */
  const grounded = (pts: Pt[]) => pts.map((p) => ({ ...p, h: p.h ?? sampleHeight(current, p.x, p.z) }));

  const blendBiome = (i: number, b: Biome, t: number) => {
    if (t <= 0) return;
    colorA[i * 3] += (b.a.r - colorA[i * 3]) * t;
    colorA[i * 3 + 1] += (b.a.g - colorA[i * 3 + 1]) * t;
    colorA[i * 3 + 2] += (b.a.b - colorA[i * 3 + 2]) * t;
    colorB[i * 3] += (b.b.r - colorB[i * 3]) * t;
    colorB[i * 3 + 1] += (b.b.g - colorB[i * 3 + 1]) * t;
    colorB[i * 3 + 2] += (b.b.b - colorB[i * 3 + 2]) * t;
    cover[i * 4] += (b.grass - cover[i * 4]) * t;
    cover[i * 4 + 1] += (b.flowers - cover[i * 4 + 1]) * t;
    cover[i * 4 + 2] += (b.wet - cover[i * 4 + 2]) * t;
    cling[i] += (b.cling - cling[i]) * t;
  };
  const start = biomes.get("grass")!;
  for (let i = 0; i < count; i++) blendBiome(i, start, 1);
  if (from) {
    heights.set(from.heights);
    for (let i = 0; i < count; i++) {
      cover[i * 4] *= from.grass[i];
      cover[i * 4 + 1] *= from.grass[i];
    }
  }

  const ranks = new Map<string, number>();
  const lines = script.split("\n");
  lines.forEach((raw, lineIndex) => {
    // A colour also starts with '#', so a comment is a '#' that opens the line or follows two spaces.
    const line = raw.replace(/(^\s*|\s{2,})#\s.*$/, "").trim();
    if (!line || line.startsWith("#")) return;
    const bar = line.indexOf("|");
    const args = (bar >= 0 ? line.slice(0, bar) : line).trim().split(/\s+/);
    const pts = bar >= 0 ? parsePoints(line.slice(bar + 1)) : [];
    const cmd = args.shift()!.toLowerCase();
    // Which of its kind it is, not which line it is on: adding a path must not reshape the mountains below it.
    const own = args.findIndex((w) => w.startsWith("shape="));
    const rank = ranks.get(cmd) ?? 0;
    ranks.set(cmd, rank + 1);
    const s = seed + (own >= 0 ? num(args.splice(own, 1)[0].slice(6), rank) : rank) * 7;
    const a = (i: number, fallback = 0) => num(args[i], fallback);
    const fail = (why: string) => errors.push(`line ${lineIndex + 1}: ${why}`);

    // They make land out of nothing: with a ground to start from, they would bury it.
    if (from && (cmd === "base" || cmd === "island")) return;
    switch (cmd) {
      case "base": {
        const h = a(0);
        heights.fill(h);
        break;
      }
      case "island": {
        // island x z rx rz height edge wobble
        const [x0, z0, rx, rz, h, edge, wobble] = [a(0), a(1), a(2, 100), a(3, 100), a(4, 5), a(5, 0.2), a(6, 0.15)];
        everywhere((i, x, z) => {
          const d = Math.hypot((x - x0) / rx, (z - z0) / rz) + fbm2(x * 0.012, z * 0.012, 4, s) * wobble * 2;
          heights[i] += (h - heights[i]) * (1 - smoothstep(1 - edge, 1 + edge * 0.4, d));
        });
        break;
      }
      case "noise": {
        // noise amplitude frequency octaves — only where there is land
        const [amp, freq, oct] = [a(0, 1), a(1, 0.02), a(2, 4)];
        everywhere((i, x, z) => {
          heights[i] += fbm2(x * freq, z * freq, oct, s) * amp * smoothstep(0.2, 4, heights[i]);
        });
        break;
      }
      case "mountain": {
        // mountain x z radius height rough
        const [x0, z0, r, h, rough] = [a(0), a(1), a(2, 50), a(3, 40), a(4, 0.4)];
        each(x0 - r * 1.6, z0 - r * 1.6, x0 + r * 1.6, z0 + r * 1.6, (i, x, z) => {
          const wob = 1 + fbm2(x * 0.02, z * 0.02, 3, s) * 0.5;
          const d = Math.hypot(x - x0, z - z0) / (r * wob);
          if (d >= 1) return;
          const k = 1 - d;
          const profile = k * k * (1.6 - 0.6 * k);
          const crest = ridged2(x * 0.022, z * 0.022, 5, s + 3);
          heights[i] += h * profile * (1 - rough + rough * 1.5 * crest);
        });
        break;
      }
      case "ridge": {
        // ridge width height rough | x z, x z…
        if (pts.length < 2) return fail("ridge needs at least two points after |");
        const [w, h, rough] = [a(0, 30), a(1, 30), a(2, 0.4)];
        each(...bounds(pts, w * 1.4), (i, x, z) => {
          const d = nearestOnPath(pts, x, z).d / (w * (1 + noise2(x * 0.03, z * 0.03, s) * 0.3));
          if (d >= 1) return;
          const k = 1 - d;
          heights[i] += h * k * k * (3 - 2 * k) * (1 - rough + rough * 1.5 * ridged2(x * 0.03, z * 0.03, 5, s));
        });
        break;
      }
      case "terrace": {
        // terrace height falloff wobble | polygon — raises the ground to a flat top behind a cliff
        if (pts.length < 3) return fail("terrace needs a polygon after |");
        const [h, fall, wobble] = [a(0, 20), a(1, 4), a(2, 6)];
        each(...bounds(pts, fall + wobble + 4), (i, x, z) => {
          const d = polygonDistance(pts, x, z) + noise2(x * 0.06, z * 0.06, s) * wobble + noise2(x * 0.21, z * 0.21, s + 5) * wobble * 0.3;
          const t = 1 - smoothstep(-fall, 0, d);
          if (t > 0) heights[i] = Math.max(heights[i], heights[i] + (h + fbm2(x * 0.03, z * 0.03, 3, s) * 2.5 - heights[i]) * t);
        });
        break;
      }
      case "flat": {
        // flat x z radius height falloff
        const [x0, z0, r, h, fall] = [a(0), a(1), a(2, 10), num(args[3], NaN), a(4, 6)];
        const level = Number.isFinite(h) ? h : sampleHeight(current, x0, z0);
        each(x0 - r - fall, z0 - r - fall, x0 + r + fall, z0 + r + fall, (i, x, z) => {
          heights[i] += (level - heights[i]) * (1 - smoothstep(r, r + fall, Math.hypot(x - x0, z - z0)));
        });
        break;
      }
      case "bowl": {
        // bowl x z radius depth — a pool, a caldera floor
        const [x0, z0, r, depth] = [a(0), a(1), a(2, 6), a(3, 1)];
        each(x0 - r, z0 - r, x0 + r, z0 + r, (i, x, z) => {
          const d = Math.hypot(x - x0, z - z0) / r;
          if (d < 1) heights[i] -= depth * (1 - smoothstep(0.35, 1, d));
        });
        break;
      }
      case "crater": {
        // crater x z radius floorHeight rimWidth
        const [x0, z0, r, floor, rim] = [a(0), a(1), a(2, 20), a(3, 50), a(4, 12)];
        each(x0 - r - rim, z0 - r - rim, x0 + r + rim, z0 + r + rim, (i, x, z) => {
          const d = Math.hypot(x - x0, z - z0) + noise2(x * 0.08, z * 0.08, s) * 2;
          const t = 1 - smoothstep(r - rim * 0.5, r + rim * 0.2, d);
          heights[i] = Math.min(heights[i], heights[i] + (floor - heights[i]) * t);
        });
        break;
      }
      case "carve": {
        // carve width depth softness | x z… — a river bed, relative to the ground
        if (pts.length < 2) return fail("carve needs at least two points after |");
        const [w, depth, soft] = [a(0, 4), a(1, 2), a(2, 4)];
        each(...bounds(pts, w + soft), (i, x, z) => {
          const { d } = nearestOnPath(pts, x, z);
          heights[i] -= depth * (1 - smoothstep(w * 0.4, w + soft, d));
        });
        break;
      }
      case "trail": {
        // trail width softness strength | x z [height]… — levels the ground along a line
        if (pts.length < 2) return fail("trail needs at least two points after |");
        const [w, soft, strength] = [a(0, 3), a(1, 6), a(2, 1)];
        const line3 = grounded(pts);
        each(...bounds(pts, w + soft), (i, x, z) => {
          const { d, h } = nearestOnPath(line3, x, z);
          heights[i] += (h - heights[i]) * (1 - smoothstep(w, w + soft, d)) * strength;
        });
        break;
      }
      case "rough": {
        // rough x z radius amplitude frequency — broken ground: lava, moraine
        const [x0, z0, r, amp, freq] = [a(0), a(1), a(2, 40), a(3, 2), a(4, 0.12)];
        each(x0 - r, z0 - r, x0 + r, z0 + r, (i, x, z) => {
          const t = 1 - smoothstep(r * 0.6, r, Math.hypot(x - x0, z - z0));
          heights[i] += (ridged2(x * freq, z * freq, 4, s) - 0.35) * amp * t;
        });
        break;
      }
      case "biome": {
        // biome name #colorA #colorB grass flowers wet cling
        const name = args[0];
        if (!name || !args[1] || !args[2]) return fail("biome needs a name and two colours");
        biomes.set(name, { a: new THREE.Color(args[1]), b: new THREE.Color(args[2]), grass: a(3), flowers: a(4), wet: a(5), cling: a(6) });
        break;
      }
      case "paint": {
        // paint biome x z radius softness strength
        const b = biomes.get(args[0] ?? "");
        if (!b) return fail(`no biome called "${args[0]}"`);
        const [x0, z0, r, soft, strength] = [a(1), a(2), a(3, 20), a(4, 10), a(5, 1)];
        each(x0 - r - soft * 1.6, z0 - r - soft * 1.6, x0 + r + soft * 1.6, z0 + r + soft * 1.6, (i, x, z) => {
          const d = Math.hypot(x - x0, z - z0) + noise2(x * 0.07, z * 0.07, s) * soft * 0.6;
          blendBiome(i, b, (1 - smoothstep(r, r + soft, d)) * strength);
        });
        break;
      }
      case "paintline": {
        // paintline biome width softness strength | x z…
        const b = biomes.get(args[0] ?? "");
        if (!b) return fail(`no biome called "${args[0]}"`);
        if (pts.length < 2) return fail("paintline needs at least two points after |");
        const [w, soft, strength] = [a(1, 2), a(2, 2), a(3, 1)];
        each(...bounds(pts, w + soft * 1.6), (i, x, z) => {
          const d = nearestOnPath(pts, x, z).d + noise2(x * 0.3, z * 0.3, s) * soft * 0.6;
          blendBiome(i, b, (1 - smoothstep(w, w + soft, d)) * strength);
        });
        break;
      }
      case "paintheight": {
        // paintheight biome from to softness — everything between two altitudes
        const b = biomes.get(args[0] ?? "");
        if (!b) return fail(`no biome called "${args[0]}"`);
        const [lo, hi, soft] = [a(1, -100), a(2, 2), a(3, 1)];
        everywhere((i, x, z) => {
          const h = heights[i] + noise2(x * 0.09, z * 0.09, s) * soft;
          blendBiome(i, b, smoothstep(lo - soft, lo, h) * (1 - smoothstep(hi, hi + soft, h)));
        });
        break;
      }
      default:
        fail(`unknown feature "${cmd}"`);
    }
  });

  for (let i = 0; i < count; i++) if (!Number.isFinite(heights[i])) heights[i] = 0;

  let floor: number | undefined;
  if (from) {
    floor = Infinity;
    for (let i = 0; i < count; i++) {
      if (from.hit[i]) floor = Math.min(floor, heights[i]);
      else cover[i * 4] = cover[i * 4 + 1] = 0;
    }
  }

  // Occlusion: how far a sample sits below the average of its surroundings. Two box blurs, a constant cost.
  const blurred = boxBlur(boxBlur(heights, n, 5), n, 5);
  for (let i = 0; i < count; i++) {
    cover[i * 4 + 3] = Math.max(0, Math.min(1, 1 - (blurred[i] - heights[i]) / (cell * 5)));
  }

  const data = new Float32Array(count * 4);
  for (let i = 0; i < count; i++) {
    data[i * 4] = heights[i];
    data[i * 4 + 1] = cover[i * 4];
    data[i * 4 + 2] = cover[i * 4 + 1];
    data[i * 4 + 3] = cover[i * 4 + 2];
  }
  const texture = new THREE.DataTexture(data, n, n, THREE.RGBAFormat, THREE.FloatType);
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;

  return { size, res, heights, colorA, colorB, cover, cling, texture, signature: "", errors, floor };
}

function boxBlur(src: Float32Array, n: number, r: number): Float32Array {
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  const w = 2 * r + 1;
  for (let y = 0; y < n; y++) {
    let sum = 0;
    for (let k = -r; k <= r; k++) sum += src[y * n + Math.max(0, Math.min(n - 1, k))];
    for (let x = 0; x < n; x++) {
      tmp[y * n + x] = sum / w;
      sum += src[y * n + Math.min(n - 1, x + r + 1)] - src[y * n + Math.max(0, x - r)];
    }
  }
  for (let x = 0; x < n; x++) {
    let sum = 0;
    for (let k = -r; k <= r; k++) sum += tmp[Math.max(0, Math.min(n - 1, k)) * n + x];
    for (let y = 0; y < n; y++) {
      out[y * n + x] = sum / w;
      sum += tmp[Math.min(n - 1, y + r + 1) * n + x] - tmp[Math.max(0, y - r) * n + x];
    }
  }
  return out;
}

/** The height to set something down at: on a Landscape, the surface of the sea rather than its bed. */
export function standHeight(field: LandscapeField | null, x: number, z: number): number {
  if (!field) return 0;
  const h = sampleHeight(field, x, z);
  return Math.max(field.floor ?? 0, h);
}

/** The landscape an upstream node handed on, whichever socket shape it came through. */
export function asLandscapeField(value: unknown): LandscapeField | null {
  if (value && typeof value === "object") {
    const direct = value as Partial<LandscapeField>;
    if (direct.heights instanceof Float32Array && direct.texture instanceof THREE.Texture) return value as LandscapeField;
    const held = fieldOfObject.get(value as object);
    if (held) return held;
  }
  return null;
}

/** Which landscape a mesh was built from. A WeakMap rather than userData, which three deep-copies through JSON on clone. */
export const fieldOfObject = new WeakMap<object, LandscapeField>();
