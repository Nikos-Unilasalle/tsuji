import * as THREE from "three";

/**
 * What a curve does to the ground it is drawn over: it digs the bed of a river, levels a path, or brings the ground to
 * its own height, a dyke or a ramp. The relief is not replaced but bent, each time it is worked out: sculpt a hill
 * under a path and the path climbs it.
 */

export type CurveWork = "path" | "river" | "height";
export const CURVE_WORKS: CurveWork[] = ["path", "river", "height"];
/** How many curve inputs a terrain has. */
export const MAX_TERRAIN_CURVES = 6;

export interface TerrainCurve {
  /** In the terrain's own space. */
  lines: { points: THREE.Vector3[]; closed: boolean }[];
  work: CurveWork;
  /** Metres, from edge to edge. */
  width: number;
  /** Metres: how far below its banks a river runs, how far a path is worn in. */
  depth: number;
  /** Metres over which the ground comes back to what it was, on each side. */
  banks: number;
  /** Metres along the curve over which bumps are evened out. */
  even: number;
  /** Never climbs again, from its first point on. */
  downhill: boolean;
  /** The layer laid along it, or −1. */
  layer: number;
  /** Metres of that layer beyond its edge. */
  spill: number;
}

/** A curve once laid: where its middle runs, at the height of its banks. */
export type LaidCurve = THREE.Vector3[];

interface Grid {
  cols: number;
  rows: number;
  /** Of the first sample, and from one to the next. */
  x0: number;
  z0: number;
  dx: number;
  dz: number;
}

/** For every sample within reach of a line: how far it is, and the height the line has at the nearest place. */
function reachOf(grid: Grid, line: readonly THREE.Vector3[], reach: number): { distance: Float32Array; height: Float32Array; near: number[] } {
  const { cols, rows, x0, z0, dx, dz } = grid;
  const distance = new Float32Array(cols * rows).fill(Infinity);
  const height = new Float32Array(cols * rows);
  const near: number[] = [];
  for (let s = 0; s + 1 < line.length; s++) {
    const [a, b] = [line[s], line[s + 1]];
    const [ex, ez] = [b.x - a.x, b.z - a.z];
    const long = ex * ex + ez * ez;
    const i0 = Math.max(0, Math.ceil((Math.min(a.x, b.x) - reach - x0) / dx));
    const i1 = Math.min(cols - 1, Math.floor((Math.max(a.x, b.x) + reach - x0) / dx));
    const j0 = Math.max(0, Math.ceil((Math.min(a.z, b.z) - reach - z0) / dz));
    const j1 = Math.min(rows - 1, Math.floor((Math.max(a.z, b.z) + reach - z0) / dz));
    for (let j = j0; j <= j1; j++) {
      const z = z0 + j * dz;
      for (let i = i0; i <= i1; i++) {
        const x = x0 + i * dx;
        const t = long > 0 ? Math.max(0, Math.min(1, ((x - a.x) * ex + (z - a.z) * ez) / long)) : 0;
        const d = Math.hypot(x - a.x - ex * t, z - a.z - ez * t);
        const at = j * cols + i;
        if (d > reach || d >= distance[at]) continue;
        if (distance[at] === Infinity) near.push(at);
        distance[at] = d;
        height[at] = a.y + (b.y - a.y) * t;
      }
    }
  }
  return { distance, height, near };
}

const smooth = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));

/** The same line cut in even steps, short enough for the grid. */
function evenSteps(points: readonly THREE.Vector3[], closed: boolean, step: number): THREE.Vector3[] {
  const all = closed && points.length > 2 ? [...points, points[0]] : [...points];
  const out: THREE.Vector3[] = [all[0].clone()];
  for (let i = 0; i + 1 < all.length; i++) {
    const [a, b] = [all[i], all[i + 1]];
    const n = Math.max(1, Math.min(400, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / step)));
    for (let k = 1; k <= n; k++) out.push(a.clone().lerp(b, k / n));
  }
  return out;
}

/** Heights along a line, evened out over `span` metres. */
function evenedOut(line: readonly THREE.Vector3[], closed: boolean, span: number): number[] {
  const n = line.length;
  const heights = line.map((p) => p.y);
  if (span <= 0 || n < 3) return heights;
  let length = 0;
  for (let i = 1; i < n; i++) length += Math.hypot(line[i].x - line[i - 1].x, line[i].z - line[i - 1].z);
  const half = Math.min(Math.floor((n - 1) / 2), Math.round((span / 2 / Math.max(1e-6, length)) * (n - 1)));
  if (half < 1) return heights;
  return heights.map((_, i) => {
    // The window closes towards the ends, which stay where they are.
    const h = closed ? half : Math.min(half, i, n - 1 - i);
    let sum = 0;
    for (let k = -h; k <= h; k++) sum += heights[closed ? (i + k + (n - 1) * 2) % (n - 1) : i + k];
    return sum / (2 * h + 1);
  });
}

/** Bends `heights` along a curve, in place. Returns where the curve lies now. */
export function layCurve(heights: Float32Array, curve: TerrainCurve, grid: Grid): LaidCurve[] {
  const { cols, rows, x0, z0, dx, dz } = grid;
  const ground = (x: number, z: number) => {
    const gx = Math.max(0, Math.min(cols - 1, (x - x0) / dx));
    const gz = Math.max(0, Math.min(rows - 1, (z - z0) / dz));
    const [i, j] = [Math.min(cols - 2, Math.floor(gx)), Math.min(rows - 2, Math.floor(gz))];
    const [u, v] = [gx - i, gz - j];
    const at = j * cols + i;
    return (heights[at] * (1 - u) + heights[at + 1] * u) * (1 - v) + (heights[at + cols] * (1 - u) + heights[at + cols + 1] * u) * v;
  };
  const half = Math.max(0, curve.width / 2);
  // Every line is read off the ground as it was, then all are dug: two streams that meet do not dig each other's banks.
  const laid = curve.lines.flatMap(({ points, closed }) => {
    if (points.length < 2) return [];
    const line = evenSteps(points, closed, Math.min(Math.abs(dx), Math.abs(dz)));
    if (curve.work !== "height") {
      const level = line.map((p, i) => {
        const here = ground(p.x, p.z);
        if (curve.work !== "river") return here;
        // Along a hillside water stands no higher than its lower bank.
        const [a, b] = [line[Math.max(0, i - 1)], line[Math.min(line.length - 1, i + 1)]];
        const long = Math.hypot(b.x - a.x, b.z - a.z) || 1;
        const [sx, sz] = [(-(b.z - a.z) / long) * half, ((b.x - a.x) / long) * half];
        return Math.min(here, ground(p.x + sx, p.z + sz), ground(p.x - sx, p.z - sz));
      });
      line.forEach((p, i) => (p.y = level[i]));
      const even = evenedOut(line, closed, curve.even);
      // A river that goes round has no upstream.
      if (curve.work === "river" && curve.downhill && !closed) for (let i = 1; i < even.length; i++) even[i] = Math.min(even[i], even[i - 1]);
      line.forEach((p, i) => (p.y = even[i]));
    }
    return [line];
  });
  const before = heights.slice();
  for (const line of laid) {
    const { distance, height, near } = reachOf(grid, line, half + Math.max(curve.banks, 1e-6));
    for (const at of near) {
      const d = distance[at];
      const top = height[at];
      const back = smooth((d - half) / Math.max(1e-6, curve.banks));
      let to: number;
      if (curve.work === "river") {
        // A round bed; on its banks it only takes away, so that it cuts through a rise and leaves a hollow alone.
        const r = half > 0 ? Math.min(1, d / half) : 1;
        to = d <= half ? top - curve.depth * (1 - r * r) : Math.min(before[at], top + (before[at] - top) * back);
        to = Math.min(to, heights[at]);
        if (d <= half) to = Math.max(to, top - curve.depth);
      } else to = top - curve.depth + (before[at] - top + curve.depth) * back;
      heights[at] = to;
    }
  }
  return laid;
}

/**
 * Lays the layers of the curves over what the rules laid: `rules` holds `count` weights for each of res × res texels,
 * rows from −Z. `breakUp` ruffles the borders.
 */
export function layCurveLayers(rules: Float32Array, count: number, res: number, size: { width: number; depth: number }, curves: readonly TerrainCurve[], laid: readonly LaidCurve[][], breakUp: number): void {
  const [dx, dz] = [size.width / res, size.depth / res];
  const grid: Grid = { cols: res, rows: res, x0: -size.width / 2 + dx / 2, z0: -size.depth / 2 + dz / 2, dx, dz };
  curves.forEach((curve, c) => {
    if (curve.layer < 0 || curve.layer >= count) return;
    const edge = curve.width / 2 + curve.spill;
    // At least a texel and a half of fading: a hard border would show its steps.
    const fade = Math.max(1.5 * Math.max(dx, dz), Math.min(1.2, curve.width * 0.2));
    for (const line of laid[c] ?? []) {
      const { distance, near } = reachOf(grid, line, edge + fade * 2);
      for (const at of near) {
        const [x, z] = [grid.x0 + (at % res) * dx, grid.z0 + Math.floor(at / res) * dz];
        const ruffle = (Math.sin(x * 1.7 + Math.sin(z * 1.3) * 1.5) + Math.sin(z * 2.1 + Math.sin(x * 0.9) * 1.8)) * 0.5 * breakUp * fade * 0.7;
        const w = 1 - smooth((distance[at] + ruffle - edge + fade / 2) / fade);
        if (w <= 0) continue;
        for (let l = 0; l < count; l++) rules[at * count + l] *= 1 - w;
        rules[at * count + curve.layer] += w;
      }
    }
  });
}
