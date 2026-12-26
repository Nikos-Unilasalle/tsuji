/** Deterministic value noise for the game nodes: the same seed gives the same world on every machine and every export. */

export function hash2(x: number, y: number, seed = 0): number {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(seed | 0, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export function mulberry(seed: number): () => number {
  let a = Math.floor(seed) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const GRADIENTS = Array.from({ length: 16 }, (_, i) => [Math.cos((i / 16) * Math.PI * 2 + 0.2), Math.sin((i / 16) * Math.PI * 2 + 0.2)]);

/** Smooth 2D gradient noise, −1…1. Gradients rather than values: a value lattice shows through as right angles in ridges. */
export function noise2(x: number, y: number, seed = 0): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const fx = x - xi;
  const fy = y - yi;
  const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const v = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const corner = (dx: number, dy: number) => {
    const g = GRADIENTS[Math.floor(hash2(xi + dx, yi + dy, seed) * 16) & 15];
    return g[0] * (fx - dx) + g[1] * (fy - dy);
  };
  const a = corner(0, 0);
  const b = corner(1, 0);
  const c = corner(0, 1);
  const d = corner(1, 1);
  return Math.max(-1, Math.min(1, (a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v) * 1.5));
}

/** Fractal noise, roughly −1…1; each octave is turned so the lattice never lines up into a grid. */
export function fbm2(x: number, y: number, octaves = 4, seed = 0): number {
  let sum = 0;
  let amp = 0.5;
  let px = x;
  let py = y;
  for (let i = 0; i < octaves; i++) {
    sum += amp * noise2(px, py, seed + i * 17);
    const nx = px * 1.62 - py * 1.18;
    py = px * 1.18 + py * 1.62;
    px = nx;
    amp *= 0.5;
  }
  return sum;
}

/** Ridged fractal noise, 0…1: crests and gullies rather than bumps. */
export function ridged2(x: number, y: number, octaves = 5, seed = 0): number {
  let sum = 0;
  let amp = 0.5;
  let prev = 1;
  let px = x;
  let py = y;
  for (let i = 0; i < octaves; i++) {
    const r = 1 - Math.abs(noise2(px, py, seed + i * 31));
    const n = r * r * prev;
    sum += n * amp;
    prev = n;
    const nx = px * 1.7 - py * 1.05;
    py = px * 1.05 + py * 1.7;
    px = nx;
    amp *= 0.5;
  }
  return Math.min(1, sum * 1.2);
}

export function smoothstep(a: number, b: number, x: number): number {
  if (a === b) return x < a ? 0 : 1;
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

/** The same family of noise for shaders: value noise and fbm, prefixed so it can be pasted into any material. */
export const GAME_NOISE_GLSL = /* glsl */ `
float gHash(vec2 p){ vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float gNoise(vec2 p){
  vec2 i = floor(p); vec2 f = fract(p);
  vec2 u = f*f*f*(f*(f*6.0-15.0)+10.0);
  return mix(mix(gHash(i), gHash(i+vec2(1.0,0.0)), u.x), mix(gHash(i+vec2(0.0,1.0)), gHash(i+vec2(1.0,1.0)), u.x), u.y);
}
float gFbm(vec2 p){
  float s = 0.0; float a = 0.5; mat2 m = mat2(1.62, 1.18, -1.18, 1.62);
  for (int i = 0; i < 4; i++) { s += a * gNoise(p); p = m * p; a *= 0.5; }
  return s;
}
float gFbm2(vec2 p){ return 0.62 * gNoise(p) + 0.38 * gNoise(p * 2.17 + 7.3); }
`;
