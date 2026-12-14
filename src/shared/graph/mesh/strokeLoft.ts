import * as THREE from "three";
import type { PolyMesh } from "../quadMesh";
import { meshToSdf, type Vec3 } from "./sdfGrid";
import type { Mat4, SdfGridNode } from "./sdfTree";
import type { GreaseStroke, StrokePoint } from "../nodes/greasePencil";
import { resamplePolyline } from "../nodes/greasePencilInbetween";

/*
 * Loft strokes (docs/claypencil-plan.md, « Plus tard »): consecutive strokes
 * drawn as sections, skinned in drawing order.
 *
 * - Closed sections (rings) loft into a solid, capped at both ends: rings
 *   drawn round a torso make the torso.
 * - Open sections loft into a sheet, thickened by the strokes' mean radius
 *   (width × pressure, as a tube would be): a wing, a cape, a leaf.
 *
 * Every section is resampled to the same count along its length, then
 * turned (and for rings, rotated) to match the one before, so the skin does
 * not twist. The skin is turned into a grid leaf by meshToSdf, in the
 * strokes' own frame.
 */

const STROKE_RADIUS_PER_WIDTH = 0.02;
const MIN_SECTION = 8;
const MAX_SECTION = 48;
/** Cells along the longest side, at least; more when the sheet is thin. */
const BASE_RESOLUTION = 64;
const MAX_RESOLUTION = 128;

export interface LoftSkin {
  mesh: PolyMesh;
  /** Closed sections: a capped solid. Else a sheet `thickness` thick (half each side). */
  solid: boolean;
  thickness: number;
}

const finite = (points: readonly StrokePoint[] | undefined) =>
  (points ?? []).filter((p) => p && [p.x, p.y, p.z, p.pressure].every(Number.isFinite));

const isRing = (s: GreaseStroke) => Boolean(s.closed || s.fill);

/** `n` points evenly round a closed loop (the closing segment included). */
function resampleRing(points: StrokePoint[], n: number): StrokePoint[] {
  return resamplePolyline([...points, points[0]], n + 1).slice(0, n);
}

const dist2 = (a: StrokePoint, b: StrokePoint) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2 + (a.z - b.z) ** 2;

/** `cur` turned to follow `prev`: reversed if that lines up better, and for rings also rotated. */
export function alignSection(prev: StrokePoint[], cur: StrokePoint[], ring: boolean): StrokePoint[] {
  const n = cur.length;
  let best = cur;
  let bestCost = Infinity;
  for (const candidate of [cur, [...cur].reverse()]) {
    for (let shift = 0; shift < (ring ? n : 1); shift++) {
      let cost = 0;
      for (let j = 0; j < n && cost < bestCost; j++) cost += dist2(prev[j], candidate[(j + shift) % n]);
      if (cost < bestCost) {
        bestCost = cost;
        best = shift === 0 ? candidate : candidate.map((_, j) => candidate[(j + shift) % n]);
      }
    }
  }
  return best;
}

/** The skin through the sections, or null when fewer than two have points enough. */
export function loftSkin(strokes: readonly GreaseStroke[], radiusScale: number): LoftSkin | null {
  const solid = strokes.every(isRing);
  const sections = strokes.map((s) => finite(s.points)).filter((p) => p.length >= (solid ? 3 : 2));
  if (sections.length < 2) return null;
  const n = Math.max(MIN_SECTION, Math.min(MAX_SECTION, Math.max(...sections.map((p) => p.length))));
  const rings: StrokePoint[][] = [];
  for (const pts of sections) {
    const resampled = solid ? resampleRing(pts, n) : resamplePolyline(pts, n);
    rings.push(rings.length === 0 ? resampled : alignSection(rings[rings.length - 1], resampled, solid));
  }

  const positions: [number, number, number][] = [];
  for (const ring of rings) for (const p of ring) positions.push([p.x, p.y, p.z]);
  const faces: number[][] = [];
  const spans = solid ? n : n - 1;
  for (let r = 0; r + 1 < rings.length; r++) {
    const a = r * n, b = (r + 1) * n;
    for (let j = 0; j < spans; j++) {
      const k = (j + 1) % n;
      faces.push([a + j, a + k, b + k, b + j]);
    }
  }
  if (solid) {
    // Caps as fans round each end ring's centre: robust where a drawn ring
    // is not quite flat.
    for (const [r, flip] of [[0, true], [rings.length - 1, false]] as const) {
      const c = new THREE.Vector3();
      for (const p of rings[r]) c.add(new THREE.Vector3(p.x, p.y, p.z));
      c.divideScalar(n);
      const centre = positions.push([c.x, c.y, c.z]) - 1;
      for (let j = 0; j < n; j++) {
        const a = r * n + j, b = r * n + ((j + 1) % n);
        faces.push(flip ? [centre, b, a] : [centre, a, b]);
      }
    }
  }

  let radii = 0, count = 0;
  strokes.forEach((s) => {
    for (const p of finite(s.points)) {
      radii += (s.width ?? 4) * STROKE_RADIUS_PER_WIDTH * Math.max(0, p.pressure) * radiusScale;
      count++;
    }
  });
  const thickness = Math.max(1e-3, (2 * radii) / Math.max(1, count));
  return { mesh: { positions, faces }, solid, thickness };
}

/** The loft as a grid leaf in the strokes' frame, or null when there is nothing to skin. */
export function loftLeaf(strokes: readonly GreaseStroke[], radiusScale: number, color: Vec3 | null, draft = false): SdfGridNode | null {
  const skin = loftSkin(strokes, radiusScale);
  if (!skin) return null;
  const box = new THREE.Box3();
  for (const p of skin.mesh.positions) box.expandByPoint(new THREE.Vector3(...p));
  const extent = Math.max(box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z, skin.thickness);
  // A sheet thinner than two voxels would fall between the mesher's samples.
  // Draft (playback) halves the resolution: an eighth of the voxels.
  const scale = draft ? 0.5 : 1;
  const voxel = Math.max(extent / (MAX_RESOLUTION * scale), Math.min(extent / (BASE_RESOLUTION * scale), skin.solid ? Infinity : skin.thickness / 2));
  const out = meshToSdf(skin.mesh, {
    voxel,
    padding: 2 * voxel,
    band: 2,
    sign: skin.solid ? "solid" : "shell",
    thickness: skin.solid ? 0 : skin.thickness / 2,
  });
  if (!out) return null;
  return { kind: "grid", grid: out.grid, matrix: new THREE.Matrix4().toArray() as Mat4, color };
}
