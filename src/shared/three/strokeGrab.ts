/**
 * Grab brush on Grease Pencil strokes, and the Clay Role setter the lasso
 * selection offers — the two ways to rework a drawing without redrawing it.
 *
 * Grab: on press, every point (outline and holes) within a screen radius of
 * the cursor gets a weight, 1 at the centre falling smoothly to 0 at the rim;
 * each move then offsets the points from where they were on press by
 * weight × the drag. Pure, like strokeLasso.ts: the caller owns the camera
 * and hands in a projector and the drag in drawing space.
 */

import type { ClayMode, ClayOp, GreaseStroke, KeyframeDrawing, StrokePoint } from "../graph/nodes/greasePencil";
import { resolveActiveDrawing } from "../graph/nodes/greasePencil";
import type { LassoPoint, PointProjector } from "./strokeLasso";

/** Per grabbed stroke, one weight per outline point and per hole point. */
export type GrabWeights = Map<string, { points: Float32Array; holes: Float32Array[] }>;

/** 1 at the centre, 0 at the rim and beyond, flat at both ends: (1 − t²)². */
export function grabFalloff(t: number): number {
  if (t >= 1) return 0;
  const s = 1 - t * t;
  return s * s;
}

/** Weights of the points within `radius` px of `center`; strokes left untouched are not in the map. */
export function grabWeights(strokes: GreaseStroke[], center: LassoPoint, radius: number, project: PointProjector): GrabWeights {
  const out: GrabWeights = new Map();
  if (!(radius > 0)) return out;
  const weigh = (pts: StrokePoint[]) => {
    const w = new Float32Array(pts.length);
    let any = false;
    for (let i = 0; i < pts.length; i++) {
      const s = project(pts[i]);
      if (!s) continue;
      w[i] = grabFalloff(Math.hypot(s.x - center.x, s.y - center.y) / radius);
      if (w[i] > 0) any = true;
    }
    return { w, any };
  };
  for (const stroke of strokes) {
    if (!stroke.points?.length) continue;
    const outline = weigh(stroke.points);
    const holes = (stroke.holes ?? []).map((h) => weigh(h ?? []));
    if (outline.any || holes.some((h) => h.any)) {
      out.set(stroke.id, { points: outline.w, holes: holes.map((h) => h.w) });
    }
  }
  return out;
}

/** The weighted centre of the grabbed points (drawing space), or null if nothing was grabbed. */
export function grabCentroid(strokes: GreaseStroke[], weights: GrabWeights): { x: number; y: number; z: number } | null {
  let x = 0, y = 0, z = 0, sum = 0;
  const add = (pts: StrokePoint[], w: Float32Array) => {
    for (let i = 0; i < pts.length; i++) {
      x += pts[i].x * w[i];
      y += pts[i].y * w[i];
      z += pts[i].z * w[i];
      sum += w[i];
    }
  };
  for (const stroke of strokes) {
    const w = weights.get(stroke.id);
    if (!w) continue;
    add(stroke.points, w.points);
    (stroke.holes ?? []).forEach((h, i) => w.holes[i] && add(h ?? [], w.holes[i]));
  }
  return sum > 0 ? { x: x / sum, y: y / sum, z: z / sum } : null;
}

/**
 * The drawing with the grabbed points offset by weight × `delta` (drawing
 * space). Call it with the frames as they were on press and the whole drag
 * so far, not move by move, so the brush never drifts. Strokes it does not
 * touch keep their identity (Strokes to SDF's fill cache relies on it).
 */
export function applyGrab(
  frames: KeyframeDrawing[],
  frameIndex: number,
  weights: GrabWeights,
  delta: { x: number; y: number; z: number },
): KeyframeDrawing[] {
  if (weights.size === 0) return frames;
  const drawing = resolveActiveDrawing(frames, frameIndex);
  if (!drawing) return frames;
  const move = (pts: StrokePoint[], w: Float32Array | undefined) =>
    w ? pts.map((p, i) => (w[i] > 0 ? { ...p, x: p.x + delta.x * w[i], y: p.y + delta.y * w[i], z: p.z + delta.z * w[i] } : p)) : pts;
  const strokes = drawing.strokes.map((stroke) => {
    const w = weights.get(stroke.id);
    if (!w) return stroke;
    const moved: GreaseStroke = { ...stroke, points: move(stroke.points, w.points) };
    if (stroke.holes) moved.holes = stroke.holes.map((h, i) => move(h, w.holes[i]));
    return moved;
  });
  return frames.map((f) => (f.frame === drawing.frame ? { ...f, strokes } : f));
}

/**
 * Sets the clay role of the given strokes: `op` (add / carve) and `mode`
 * (tube / fill; null = back to auto, Fill if the stroke is closed). Strokes
 * already in that role keep their identity, and so does the drawing.
 */
export function setStrokesClay(
  frames: KeyframeDrawing[],
  frameIndex: number,
  strokeIds: Iterable<string>,
  patch: { op?: ClayOp; mode?: ClayMode | null },
): KeyframeDrawing[] {
  const ids = new Set(strokeIds);
  const drawing = resolveActiveDrawing(frames, frameIndex);
  if (!drawing || ids.size === 0) return frames;
  let changed = false;
  const strokes = drawing.strokes.map((stroke) => {
    if (!ids.has(stroke.id)) return stroke;
    const clay = { ...stroke.clay };
    if (patch.op === "add") delete clay.op; // the default, as new strokes store it
    else if (patch.op !== undefined) clay.op = patch.op;
    if (patch.mode === null) delete clay.mode;
    else if (patch.mode !== undefined) clay.mode = patch.mode;
    const before = stroke.clay ?? {};
    if ((before.op ?? "add") === (clay.op ?? "add") && before.mode === clay.mode) return stroke;
    changed = true;
    const { clay: _, ...rest } = stroke;
    return Object.keys(clay).length > 0 ? { ...rest, clay } : rest;
  });
  return changed ? frames.map((f) => (f.frame === drawing.frame ? { ...f, strokes } : f)) : frames;
}
