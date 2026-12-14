import * as THREE from "three";
import type { SdfGrid, Vec3 } from "./sdfGrid";
import type { Mat4, SdfGridNode } from "./sdfTree";
import type { GreaseStroke, StrokePoint } from "../nodes/greasePencil";

/*
 * Fill strokes — phase 3 of docs/claypencil-plan.md: a closed outline
 * inflated into a solid, like a pillow of clay.
 *
 * In the outline's own plane (u, v, its normal w), d₂ is the signed 2D
 * distance to the outline (holes from the Carver included), smoothed a
 * little so the medial ridge of a long shape does not leave a crease on
 * top. With R the deepest point's distance to the edge and λ the depth:
 *
 *   f(u, v, w) = ( √( (R + d₂)² + (w / λ)² ) − R ) / max(1, 1 / λ)
 *
 * For a disc and λ = 1 that is exactly a sphere's distance; any outline
 * gets the same round rim and a height of λ·R at its deepest. Its gradient
 * is at most max(1, 1/λ) (d₂ is 1-Lipschitz), hence the division: the field
 * stays a distance bound, safe for marching and for the mesher's pruning.
 * It is sampled into a grid leaf in that plane's frame.
 */

/** Samples along the outline's longest side (the grid adds a margin and the depth). */
const CELLS = 64;
const MARGIN = 2;
const MIN_DEPTH = 0.05;
const MAX_DEPTH = 4;
const TRILINEAR_MARGIN = 1.1;

export interface FillOptions {
  /** Height at the deepest point, relative to its distance to the edge (1: round, like a ball). */
  depth: number;
}

export interface FillLeaf {
  node: SdfGridNode;
  /** Deepest point's distance to the outline (R). */
  inradius: number;
}

/** The outline's plane: centroid, Newell normal and an in-plane basis (right-handed u, v, w). */
function planeOf(points: readonly StrokePoint[]): { origin: THREE.Vector3; u: THREE.Vector3; v: THREE.Vector3; w: THREE.Vector3 } {
  const origin = new THREE.Vector3();
  for (const p of points) origin.add(new THREE.Vector3(p.x, p.y, p.z));
  origin.divideScalar(points.length);
  const w = new THREE.Vector3();
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    w.x += (a.y - b.y) * (a.z + b.z);
    w.y += (a.z - b.z) * (a.x + b.x);
    w.z += (a.x - b.x) * (a.y + b.y);
  }
  if (w.lengthSq() < 1e-18) w.set(0, 0, 1);
  else w.normalize();
  const u = new THREE.Vector3().crossVectors(w, Math.abs(w.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0)).normalize();
  const v = new THREE.Vector3().crossVectors(w, u).normalize();
  return { origin, u, v, w };
}

function finite(points: readonly StrokePoint[] | undefined): StrokePoint[] {
  return (points ?? []).filter((p) => p && [p.x, p.y, p.z].every(Number.isFinite));
}

/** Signed distance to closed polylines (even-odd inside), sampled on an n × m grid. */
function signedDistance2D(rings: readonly Float64Array[], u0: number, v0: number, step: number, nu: number, nv: number): Float32Array {
  const out = new Float32Array(nu * nv);
  for (let j = 0; j < nv; j++) {
    const y = v0 + j * step;
    for (let i = 0; i < nu; i++) {
      const x = u0 + i * step;
      let best = Infinity;
      let inside = false;
      for (const ring of rings) {
        const n = ring.length / 2;
        for (let k = 0, l = n - 1; k < n; l = k++) {
          const ax = ring[l * 2], ay = ring[l * 2 + 1], bx = ring[k * 2], by = ring[k * 2 + 1];
          if (ay > y !== by > y && x < ax + ((y - ay) * (bx - ax)) / (by - ay)) inside = !inside;
          const ex = bx - ax, ey = by - ay;
          const len2 = ex * ex + ey * ey;
          const t = len2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * ex + (y - ay) * ey) / len2)) : 0;
          const dx = x - ax - ex * t, dy = y - ay - ey * t;
          const d2 = dx * dx + dy * dy;
          if (d2 < best) best = d2;
        }
      }
      out[i + nu * j] = inside ? -Math.sqrt(best) : Math.sqrt(best);
    }
  }
  return out;
}

/** Separable box blur of radius r cells, twice (near-Gaussian). Averages of 1-Lipschitz samples stay 1-Lipschitz. */
function blur2D(src: Float32Array, nu: number, nv: number, r: number): Float32Array {
  if (r < 1) return src;
  let a = src;
  let b = new Float32Array(src.length);
  for (let pass = 0; pass < 2; pass++) {
    for (let j = 0; j < nv; j++)
      for (let i = 0; i < nu; i++) {
        let s = 0;
        for (let k = -r; k <= r; k++) s += a[Math.min(nu - 1, Math.max(0, i + k)) + nu * j];
        b[i + nu * j] = s / (2 * r + 1);
      }
    [a, b] = [b, a];
    for (let j = 0; j < nv; j++)
      for (let i = 0; i < nu; i++) {
        let s = 0;
        for (let k = -r; k <= r; k++) s += a[i + nu * Math.min(nv - 1, Math.max(0, j + k))];
        b[i + nu * j] = s / (2 * r + 1);
      }
    [a, b] = [b, a];
  }
  return a;
}

/**
 * A closed stroke as an inflated solid: a grid leaf in the outline's plane,
 * or null when there is nothing to fill (fewer than 3 points, no area).
 */
export function fillLeaf(stroke: GreaseStroke, opts: FillOptions, color: Vec3 | null): FillLeaf | null {
  const field = outlineField(stroke);
  if (!field) return null;
  const { origin, u, v, w, u0, v0, step, nu, nv, raw } = field;
  let rawDeep = 0;
  for (const d of raw) rawDeep = Math.max(rawDeep, -d);
  if (rawDeep < step) return null; // a sliver: no inside to inflate
  // R from the raw distance: the blur only rounds the medial ridge, it must
  // not lower the top. (The blurred d₂ never goes below −R, so R + d₂ ≥ 0.)
  const d2 = blur2D(raw, nu, nv, Math.max(1, Math.round((0.15 * rawDeep) / step)));
  const R = rawDeep;
  return inflate(d2, R, { origin, u, v, w, u0, v0, step, nu, nv }, opts, color);
}

/** A closed outline's plane and its signed 2D distance (holes included), sampled on a grid in that plane. */
export interface OutlineField {
  origin: THREE.Vector3;
  u: THREE.Vector3;
  v: THREE.Vector3;
  w: THREE.Vector3;
  /** Grid sample (0, 0) in (u, v), the spacing, the sample counts. */
  u0: number;
  v0: number;
  step: number;
  nu: number;
  nv: number;
  /** Signed distance to the outline, negative inside, x fastest. */
  raw: Float32Array;
}

/** The outline's plane and distance field, `cells` samples along its longest side (plus a margin), or null with no area. */
export function outlineField(stroke: GreaseStroke, cells = CELLS): OutlineField | null {
  const outline = finite(stroke.points);
  if (outline.length < 3) return null;
  const { origin, u, v, w } = planeOf(outline);
  const toRing = (pts: readonly StrokePoint[]) => {
    const ring = new Float64Array(pts.length * 2);
    pts.forEach((p, i) => {
      const d = new THREE.Vector3(p.x, p.y, p.z).sub(origin);
      ring[i * 2] = d.dot(u);
      ring[i * 2 + 1] = d.dot(v);
    });
    return ring;
  };
  const rings = [toRing(outline), ...(stroke.holes ?? []).map(finite).filter((h) => h.length >= 3).map(toRing)];
  const outer = rings[0];
  let umin = Infinity, umax = -Infinity, vmin = Infinity, vmax = -Infinity;
  for (let i = 0; i < outer.length; i += 2) {
    umin = Math.min(umin, outer[i]);
    umax = Math.max(umax, outer[i]);
    vmin = Math.min(vmin, outer[i + 1]);
    vmax = Math.max(vmax, outer[i + 1]);
  }
  const extent = Math.max(umax - umin, vmax - vmin);
  if (!(extent > 1e-6)) return null;
  const step = extent / cells;
  const u0 = umin - MARGIN * step, v0 = vmin - MARGIN * step;
  const nu = Math.ceil((umax - umin) / step) + 2 * MARGIN + 1;
  const nv = Math.ceil((vmax - vmin) / step) + 2 * MARGIN + 1;
  return { origin, u, v, w, u0, v0, step, nu, nv, raw: signedDistance2D(rings, u0, v0, step, nu, nv) };
}

/** The pillow over smoothed d₂ with ridge height R, as a grid leaf in the outline's frame. */
function inflate(
  d2: Float32Array,
  R: number,
  { origin, u, v, w, u0, v0, step, nu, nv }: Omit<OutlineField, "raw">,
  opts: FillOptions,
  color: Vec3 | null,
): FillLeaf {

  const depth = Math.min(MAX_DEPTH, Math.max(MIN_DEPTH, opts.depth));
  // The field's slope bound, and a margin for trilinear sampling between grid
  // points, which can run a few percent steeper than the samples' own slope.
  const scale = Math.max(1, 1 / depth) * TRILINEAR_MARGIN;
  const half = depth * R + MARGIN * step;
  const nw = Math.ceil((2 * half) / step) + 1;
  const w0 = -((nw - 1) * step) / 2;
  const values = new Float32Array(nu * nv * nw);
  for (let k = 0; k < nw; k++) {
    const ww = (w0 + k * step) / depth;
    const ww2 = ww * ww;
    const layer = nu * nv * k;
    for (let c = 0; c < nu * nv; c++) {
      const rho = Math.max(0, R + d2[c]);
      values[layer + c] = (Math.sqrt(rho * rho + ww2) - R) / scale;
    }
  }
  const grid: SdfGrid = { dims: [nu, nv, nw], origin: [u0, v0, w0], voxel: step, values };
  const m = new THREE.Matrix4().makeBasis(u, v, w).setPosition(origin);
  return { node: { kind: "grid", grid, matrix: [...m.elements] as Mat4, color }, inradius: R };
}
