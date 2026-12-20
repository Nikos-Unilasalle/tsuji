import * as THREE from "three";
import { asVector3 } from "./nodes/transform";

/**
 * Editing operations on a curve node's `pointsList` param, used by the
 * viewport's control-point handles (see curveHandles.ts). Both return a new
 * array — params are never mutated in place, the graph is replaced.
 *
 * The stored list may hold real Vector3s or the plain `{x, y, z}` objects a
 * saved .ovm file (or the IPC bridge to the output window) hands back, so
 * everything goes through asVector3 on the way in and comes out as Vector3.
 */

/** Below this a curve has no shape left to draw — every curve type needs a start and an end. */
export const MIN_CURVE_POINTS = 2;

/** Where a new point lands past the end of the list: the last segment, continued. */
const EXTEND_FACTOR = 1;

export function toPointVectors(rawPoints: unknown): THREE.Vector3[] {
  if (!Array.isArray(rawPoints)) return [];
  return rawPoints.map((p) => asVector3(p, new THREE.Vector3()).clone());
}

/**
 * A new point after `index`: halfway to the next one, or — past the last —
 * one more step in the direction the curve was already heading, so adding to
 * the end of a path extends it instead of stacking points on the tip.
 */
export function insertCurvePointAfter(rawPoints: unknown, index: number): THREE.Vector3[] | null {
  const points = toPointVectors(rawPoints);
  if (index < 0 || index >= points.length) return null;

  const current = points[index];
  const next = points[index + 1];

  let inserted: THREE.Vector3;
  if (next) {
    inserted = current.clone().lerp(next, 0.5);
  } else {
    const previous = points[index - 1] ?? current;
    const direction = current.clone().sub(previous);
    if (direction.lengthSq() < 1e-12) direction.set(EXTEND_FACTOR, 0, 0);
    inserted = current.clone().add(direction.multiplyScalar(EXTEND_FACTOR));
  }

  return [...points.slice(0, index + 1), inserted, ...points.slice(index + 1)];
}

/** The list without `index`, or null when removing it would leave too few points to make a curve. */
export function removeCurvePoint(rawPoints: unknown, index: number): THREE.Vector3[] | null {
  const points = toPointVectors(rawPoints);
  if (index < 0 || index >= points.length) return null;
  if (points.length <= MIN_CURVE_POINTS) return null;
  return points.filter((_, idx) => idx !== index);
}

/**
 * Curve from Points with its Points input wired: the handles edit offsets
 * on top of the incoming points (`pointOffsets`, one per point, missing ones
 * zero) rather than `pointsList`, so whatever feeds the input — a Curve
 * Primitive whose radius changes, say — still drives the curve.
 */
export function offsetCurvePoints(base: THREE.Vector3[], rawOffsets: unknown): THREE.Vector3[] {
  const offsets = toPointVectors(rawOffsets);
  return base.map((p, i) => (offsets[i] ? p.clone().add(offsets[i]) : p.clone()));
}

/** The offsets that put each moved point where it was dropped, the others kept. */
export function offsetsForMovedPoints(
  base: THREE.Vector3[],
  rawOffsets: unknown,
  moves: Map<number, THREE.Vector3>,
): THREE.Vector3[] {
  const offsets = toPointVectors(rawOffsets);
  return base.map((p, i) => {
    const moved = moves.get(i);
    if (moved) return moved.clone().sub(p);
    return offsets[i] ?? new THREE.Vector3();
  });
}

/** A curve edit's result: the new list and which points are picked after it. */
export interface CurvePointsEdit {
  points: THREE.Vector3[];
  selection: number[];
}

function validSelection(selected: Iterable<number>, count: number): number[] {
  return [...new Set(selected)].filter((i) => Number.isInteger(i) && i >= 0 && i < count).sort((a, b) => a - b);
}

/**
 * Subdivide: a new point in the middle of every segment whose two ends are
 * picked (the closing segment too on a closed curve). With a single point, or
 * points with no picked neighbour, each splits the segment after it (before
 * it, for the last point of an open curve). `midpoint(i)` places the point
 * of segment i → i+1 — on the drawn curve when the caller can sample it — and
 * defaults to halfway along the straight segment.
 * The old picks stay picked and the new points join them.
 */
export function subdivideCurvePoints(
  rawPoints: unknown,
  selected: Iterable<number>,
  closed = false,
  midpoint?: (segment: number) => THREE.Vector3 | null,
): CurvePointsEdit | null {
  const points = toPointVectors(rawPoints);
  const n = points.length;
  const picked = validSelection(selected, n);
  if (picked.length === 0 || n < 2) return null;
  const isPicked = new Set(picked);
  const next = (i: number) => (i + 1 < n ? i + 1 : closed ? 0 : -1);

  const segments = new Set<number>();
  for (const i of picked) if (next(i) !== -1 && isPicked.has(next(i))) segments.add(i);
  if (segments.size === 0) {
    for (const i of picked) segments.add(next(i) !== -1 ? i : i - 1);
  }

  const out: THREE.Vector3[] = [];
  const selection: number[] = [];
  for (let i = 0; i < n; i++) {
    out.push(points[i]);
    if (isPicked.has(i)) selection.push(out.length - 1);
    if (segments.has(i)) {
      const j = next(i);
      out.push(midpoint?.(i)?.clone() ?? points[i].clone().lerp(points[j], 0.5));
      selection.push(out.length - 1);
    }
  }
  return { points: out, selection };
}

/**
 * Extrude the active point (the last picked): from an end of an open curve,
 * a new end one more step along the way the curve was heading there; from
 * anywhere else, a new point halfway to the next one. The new point alone is
 * picked, ready to be moved.
 */
export function extrudeCurvePoint(rawPoints: unknown, active: number, closed = false): CurvePointsEdit | null {
  const points = toPointVectors(rawPoints);
  const n = points.length;
  if (!Number.isInteger(active) || active < 0 || active >= n) return null;
  if (!closed && active === 0 && n > 1) {
    const step = points[0].clone().sub(points[1]);
    if (step.lengthSq() < 1e-12) step.set(-EXTEND_FACTOR, 0, 0);
    return { points: [points[0].clone().add(step), ...points], selection: [0] };
  }
  if (closed && active === n - 1) {
    return { points: [...points, points[n - 1].clone().lerp(points[0], 0.5)], selection: [n] };
  }
  const inserted = insertCurvePointAfter(points, active);
  return inserted ? { points: inserted, selection: [active + 1] } : null;
}

/** Every picked point removed, or null when that would leave too few to make a curve. The point after the first removed one is picked. */
export function deleteCurvePoints(rawPoints: unknown, selected: Iterable<number>): CurvePointsEdit | null {
  const points = toPointVectors(rawPoints);
  const picked = new Set(validSelection(selected, points.length));
  if (picked.size === 0) return null;
  const kept = points.filter((_, i) => !picked.has(i));
  if (kept.length < MIN_CURVE_POINTS) return null;
  const first = Math.min(...picked);
  return { points: kept, selection: [Math.min(first, kept.length - 1)] };
}
