import * as THREE from "three";

/**
 * The ground of a game, read as heights on a square grid: what a body stands on, what the sea and the grass follow.
 * It is read off an object by groundField.ts.
 */

export interface LandscapeField {
  /** World size of the square, centred on the origin. */
  size: number;
  /** Cells per side; there are (res + 1)² samples. */
  res: number;
  heights: Float32Array;
  /** Height, and how much grass and how many flowers grow there, for shaders that stand things on the ground. */
  texture: THREE.DataTexture;
  signature: string;
  /** Its lowest point, when it was read off an object: there the sea does not mark where the walking ends. */
  floor?: number;
}

/** Its heights, where it exists, and where grass would grow on it. */
export interface LandscapeStart {
  heights: Float32Array;
  hit: Uint8Array;
  grass: Float32Array;
}

/** How far below its lowest point the ground drops where there is none: enough to stop a walker, not to lose one. */
export const GROUND_DROP = 3;

export function sampleHeight(field: LandscapeField, x: number, z: number): number {
  // An object has an edge; level ground goes on.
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

/** A few flowers wherever there is grass, until a flower map says better. */
const WILD_FLOWERS = 0.08;

/** Level at `level`, or the ground that is given. */
export function buildField(size: number, res: number, from: LandscapeStart | { level: number }): LandscapeField {
  const n = res + 1;
  const read = "heights" in from ? from : null;
  const heights = read ? Float32Array.from(read.heights, (h) => (Number.isFinite(h) ? h : 0)) : new Float32Array(n * n).fill((from as { level: number }).level);
  let floor: number | undefined;
  const data = new Float32Array(n * n * 4);
  for (let i = 0; i < n * n; i++) {
    data[i * 4] = heights[i];
    data[i * 4 + 1] = read ? (read.hit[i] ? read.grass[i] : 0) : 1;
    data[i * 4 + 2] = data[i * 4 + 1] * WILD_FLOWERS;
    if (read?.hit[i]) floor = Math.min(floor ?? Infinity, heights[i]);
  }
  const texture = new THREE.DataTexture(data, n, n, THREE.RGBAFormat, THREE.FloatType);
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return { size, res, heights, texture, signature: "", floor };
}

/** The height to set something down at: on level ground, never below zero. */
export function standHeight(field: LandscapeField | null, x: number, z: number): number {
  if (!field) return 0;
  const h = sampleHeight(field, x, z);
  return Math.max(field.floor ?? 0, h);
}

/** A field handed on as it is, rather than the object it was read from. */
export function asLandscapeField(value: unknown): LandscapeField | null {
  const field = value as Partial<LandscapeField> | null | undefined;
  return field && typeof field === "object" && field.heights instanceof Float32Array && field.texture instanceof THREE.Texture ? (value as LandscapeField) : null;
}
