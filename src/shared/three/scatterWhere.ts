import * as THREE from "three";
import { sampleSurfacePoints } from "./bvh";
import { getTexturePixels } from "./terrainEngine";

/** Where scattered points may land. */
export interface ScatterRules {
  /** The whiter, the more of them. */
  mask: THREE.Texture | null;
  spacing: number;
  /** Degrees from flat, lowest and highest. */
  slope: [number, number];
  height: [number, number];
}

type Pixels = NonNullable<ReturnType<typeof getTexturePixels>>;
const pixelsOf = new WeakMap<THREE.Texture, { version: number; pixels: Pixels | null }>();
function readPixels(texture: THREE.Texture): Pixels | null {
  let known = pixelsOf.get(texture);
  if (!known || known.version !== texture.version || !known.pixels) pixelsOf.set(texture, (known = { version: texture.version, pixels: getTexturePixels(texture) }));
  return known.pixels;
}

/** Reads a map laid over the world from above: by its own placement where it carries one (a terrain's mask), else over the surface. */
export function maskReader(texture: THREE.Texture, over: THREE.Box3): (x: number, z: number) => number {
  const pixels = readPixels(texture);
  if (!pixels) return () => 0;
  const { data, width, height } = pixels;
  const placed = texture.userData.mapPlacement as { center: THREE.Vector2; size: number } | undefined;
  const center = placed?.center ?? new THREE.Vector2((over.min.x + over.max.x) / 2, (over.min.z + over.max.z) / 2);
  const [w, d] = placed ? [placed.size, placed.size] : [Math.max(1e-6, over.max.x - over.min.x), Math.max(1e-6, over.max.z - over.min.z)];
  const channels = Math.max(1, Math.round(data.length / (width * height)));
  const full = data instanceof Float32Array ? 1 : 255;
  return (x, z) => {
    const u = (x - center.x) / w + 0.5;
    const v = 0.5 - (z - center.y) / d;
    if (u < 0 || v < 0 || u > 1 || v > 1) return 0;
    // A picture's first row is its top; that of a map made of numbers, its bottom.
    const row = texture.flipY ? 1 - v : v;
    const at = (Math.min(height - 1, Math.floor(row * height)) * width + Math.min(width - 1, Math.floor(u * width))) * channels;
    return (data[at] ?? 0) / full;
  };
}

/** Points on the surface that keep to the rules: fewer than asked for where there is not enough room. */
export function scatterWhere(object: THREE.Object3D, count: number, prng: () => number, where: ScatterRules): { positions: THREE.Vector3[]; normals: THREE.Vector3[] } {
  const positions: THREE.Vector3[] = [];
  const normals: THREE.Vector3[] = [];
  object.updateWorldMatrix(true, true);
  const whiteness = where.mask ? maskReader(where.mask, new THREE.Box3().setFromObject(object)) : null;
  const cell = where.spacing > 0 ? where.spacing : 1;
  const taken = new Map<string, THREE.Vector3[]>();
  const cellOf = (p: THREE.Vector3) => [Math.floor(p.x / cell), Math.floor(p.y / cell), Math.floor(p.z / cell)];
  const crowded = (p: THREE.Vector3) => {
    const [i, j, k] = cellOf(p);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) if (taken.get(`${i + a},${j + b},${k + c}`)?.some((q) => q.distanceTo(p) < where.spacing)) return true;
    return false;
  };
  // Tried many times over, but not for ever: a mask may be almost black.
  for (let round = 0; round < 40 && positions.length < count; round++) {
    const batch = sampleSurfacePoints(object, Math.max(64, count), prng);
    if (batch.positions.length === 0) break;
    for (let i = 0; i < batch.positions.length && positions.length < count; i++) {
      const [p, n] = [batch.positions[i], batch.normals[i]];
      const chance = prng();
      if (p.y < where.height[0] || p.y > where.height[1]) continue;
      const slope = THREE.MathUtils.radToDeg(Math.acos(THREE.MathUtils.clamp(n.y, -1, 1)));
      if (slope < where.slope[0] || slope > where.slope[1]) continue;
      if (whiteness && whiteness(p.x, p.z) <= chance) continue;
      if (where.spacing > 0) {
        if (crowded(p)) continue;
        const key = cellOf(p).join();
        const there = taken.get(key);
        if (there) there.push(p);
        else taken.set(key, [p]);
      }
      positions.push(p);
      normals.push(n);
    }
  }
  return { positions, normals };
}
