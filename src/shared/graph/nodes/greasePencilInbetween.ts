import type { GreaseStroke, KeyframeDrawing, StrokePoint } from "./greasePencil";

/*
 * Inbetweens for Grease Pencil (docs/claypencil-plan.md, phase 5): between
 * two keyframes holding the same number of strokes, stroke i of one drawing
 * morphs into stroke i of the next. Strokes with different point counts are
 * first resampled to the same count along their length. Two keyframes that
 * do not match (a stroke added or erased) hold, as without interpolation.
 *
 * Type-only imports: greasePencil.ts imports this module.
 */

export const INBETWEEN_EASINGS = ["linear", "ease"] as const;
export type InbetweenEasing = (typeof INBETWEEN_EASINGS)[number];

export interface InbetweenOptions {
  easing: InbetweenEasing;
}

/** The node's interpolation settings, or null when it holds keyframes. */
export function inbetweenOptionsOf(params: Record<string, unknown>): InbetweenOptions | null {
  if (!params.interpolate) return null;
  return { easing: params.interpolateEasing === "ease" ? "ease" : "linear" };
}

export function ease(t: number, easing: InbetweenEasing): number {
  return easing === "ease" ? t * t * (3 - 2 * t) : t;
}

/** The keyframes around `frame`: the last at or before it and the first after it. */
export function bracketKeyframes(frames: KeyframeDrawing[], frame: number): { a: KeyframeDrawing | null; b: KeyframeDrawing | null } {
  let a: KeyframeDrawing | null = null;
  let b: KeyframeDrawing | null = null;
  for (const f of frames) {
    if (f.frame <= frame) {
      if (!a || f.frame > a.frame) a = f;
    } else if (!b || f.frame < b.frame) {
      b = f;
    }
  }
  return { a, b };
}

/** Whether two drawings can morph into each other: same stroke count, every stroke with points. */
export function drawingsMatch(a: KeyframeDrawing, b: KeyframeDrawing): boolean {
  return (
    a.strokes.length > 0 &&
    a.strokes.length === b.strokes.length &&
    a.strokes.every((s, i) => s.points.length > 0 && b.strokes[i].points.length > 0)
  );
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;

function lerpOptional(a: number | undefined, b: number | undefined, t: number): number | undefined {
  if (a === undefined) return b === undefined ? undefined : b;
  return b === undefined ? a : lerp(a, b, t);
}

function lerpPoint(p: StrokePoint, q: StrokePoint, t: number): StrokePoint {
  const out: StrokePoint = { x: lerp(p.x, q.x, t), y: lerp(p.y, q.y, t), z: lerp(p.z, q.z, t), pressure: lerp(p.pressure, q.pressure, t) };
  const nx = lerpOptional(p.nx, q.nx, t);
  const ny = lerpOptional(p.ny, q.ny, t);
  const nz = lerpOptional(p.nz, q.nz, t);
  if (nx !== undefined && ny !== undefined && nz !== undefined) {
    const len = Math.hypot(nx, ny, nz) || 1;
    out.nx = nx / len;
    out.ny = ny / len;
    out.nz = nz / len;
  }
  const tiltAngle = lerpOptional(p.tiltAngle, q.tiltAngle, t);
  const tiltInc = lerpOptional(p.tiltInc, q.tiltInc, t);
  if (tiltAngle !== undefined) out.tiltAngle = tiltAngle;
  if (tiltInc !== undefined) out.tiltInc = tiltInc;
  return out;
}

/** `n` points evenly spaced along the polyline (by length), every field interpolated. */
export function resamplePolyline(points: StrokePoint[], n: number): StrokePoint[] {
  if (points.length === 0 || n <= 0) return [];
  if (points.length === 1 || n === 1) return Array.from({ length: n }, () => ({ ...points[0] }));
  const at = [0];
  for (let i = 1; i < points.length; i++) {
    const p = points[i - 1], q = points[i];
    at.push(at[i - 1] + Math.hypot(q.x - p.x, q.y - p.y, q.z - p.z));
  }
  const total = at[at.length - 1];
  if (total <= 0) return Array.from({ length: n }, (_, i) => ({ ...points[Math.round((i * (points.length - 1)) / (n - 1))] }));
  const out: StrokePoint[] = [];
  let seg = 1;
  for (let i = 0; i < n; i++) {
    const s = (total * i) / (n - 1);
    while (seg < points.length - 1 && at[seg] < s) seg++;
    const span = at[seg] - at[seg - 1];
    out.push(lerpPoint(points[seg - 1], points[seg], span > 0 ? Math.min(1, Math.max(0, (s - at[seg - 1]) / span)) : 0));
  }
  return out;
}

function lerpPolyline(a: StrokePoint[], b: StrokePoint[], t: number): StrokePoint[] {
  const n = Math.max(a.length, b.length);
  const pa = a.length === n ? a : resamplePolyline(a, n);
  const pb = b.length === n ? b : resamplePolyline(b, n);
  return pa.map((p, i) => lerpPoint(p, pb[i], t));
}

const HEX = /^#([0-9a-f]{6})$/i;

/** Mixes two "#rrggbb" colours; anything else keeps the first. */
export function lerpHex(a: string | undefined, b: string | undefined, t: number): string | undefined {
  const ma = a && HEX.exec(a.trim());
  const mb = b && HEX.exec(b.trim());
  if (!ma || !mb) return a;
  const ca = parseInt(ma[1], 16), cb = parseInt(mb[1], 16);
  let out = 0;
  for (const shift of [16, 8, 0]) {
    out |= Math.round(lerp((ca >> shift) & 255, (cb >> shift) & 255, t)) << shift;
  }
  return `#${out.toString(16).padStart(6, "0")}`;
}

/** Stroke `a` on its way to stroke `b`; everything not interpolated (id, brush, fill, clay role) comes from `a`. */
export function lerpStroke(a: GreaseStroke, b: GreaseStroke, t: number): GreaseStroke {
  const out: GreaseStroke = { ...a, points: lerpPolyline(a.points, b.points, t) };
  if (a.width !== undefined && b.width !== undefined) out.width = lerp(a.width, b.width, t);
  if (a.color !== undefined) out.color = lerpHex(a.color, b.color, t);
  if (a.fillColor !== undefined) out.fillColor = lerpHex(a.fillColor, b.fillColor, t);
  if (a.holes && b.holes && a.holes.length === b.holes.length) {
    out.holes = a.holes.map((h, i) => (h.length > 0 && b.holes![i].length > 0 ? lerpPolyline(h, b.holes![i], t) : h));
  }
  if (a.clay?.depth !== undefined && b.clay?.depth !== undefined) out.clay = { ...a.clay, depth: lerp(a.clay.depth, b.clay.depth, t) };
  return out;
}

const samePoints = (a: readonly StrokePoint[], b: readonly StrokePoint[]) =>
  a === b || (a.length === b.length && a.every((p, i) => p.x === b[i].x && p.y === b[i].y && p.z === b[i].z && p.pressure === b[i].pressure));

/**
 * Whether a stroke is the same on both keyframes (it does not move): the
 * inbetween is then the stroke itself, so what downstream caches on it (a
 * loft, a fill) is not rebuilt frame after frame.
 */
export function sameStroke(a: GreaseStroke, b: GreaseStroke): boolean {
  if (a === b) return true;
  if (a.width !== b.width || a.color !== b.color || a.fillColor !== b.fillColor || a.clay?.depth !== b.clay?.depth) return false;
  if (!samePoints(a.points, b.points)) return false;
  const ha = a.holes ?? [], hb = b.holes ?? [];
  return ha.length === hb.length && ha.every((h, i) => samePoints(h, hb[i]));
}

/** Same frames, frame and easing → the same stroke objects (downstream caches key on them). */
const memo = new WeakMap<KeyframeDrawing[], Map<string, GreaseStroke[] | null>>();

/**
 * The inbetween drawn at `frame`, or null when `frame` is not between two
 * matching keyframes (on a keyframe, before the first, after the last, or
 * next to a keyframe with a different stroke count): the held drawing then.
 */
export function inbetweenAt(frames: KeyframeDrawing[], frame: number, opts: InbetweenOptions): GreaseStroke[] | null {
  let cache = memo.get(frames);
  if (!cache) memo.set(frames, (cache = new Map()));
  const key = `${frame}|${opts.easing}`;
  if (cache.has(key)) return cache.get(key)!;
  const { a, b } = bracketKeyframes(frames, frame);
  let strokes: GreaseStroke[] | null = null;
  if (a && b && frame > a.frame && drawingsMatch(a, b)) {
    const t = ease((frame - a.frame) / (b.frame - a.frame), opts.easing);
    strokes = a.strokes.map((s, i) => (sameStroke(s, b.strokes[i]) ? s : lerpStroke(s, b.strokes[i], t)));
  }
  if (cache.size > 512) cache.clear();
  cache.set(key, strokes);
  return strokes;
}

/** What the node shows at `frame`: the inbetween when there is one, else the held keyframe (the first before any). */
export function displayedDrawing(frames: KeyframeDrawing[], frame: number, opts: InbetweenOptions | null): KeyframeDrawing | null {
  if (!frames || frames.length === 0) return null;
  const between = opts ? inbetweenAt(frames, frame, opts) : null;
  if (between) return { frame, strokes: between };
  const { a } = bracketKeyframes(frames, frame);
  if (a) return a;
  return frames.reduce((first, f) => (f.frame < first.frame ? f : first), frames[0]);
}

/**
 * Frames ready to edit at `frame`: when it shows an inbetween, that
 * inbetween becomes a keyframe there first (a breakdown), so an edit changes
 * what is on screen rather than the keyframe before it. Else unchanged.
 */
export function keyInbetween(frames: KeyframeDrawing[], frame: number, opts: InbetweenOptions | null): KeyframeDrawing[] {
  const between = opts ? inbetweenAt(frames, frame, opts) : null;
  if (!between) return frames;
  const strokes = between.map((s) => ({ ...s, points: s.points.map((p) => ({ ...p })), ...(s.holes ? { holes: s.holes.map((h) => h.map((p) => ({ ...p }))) } : {}) }));
  return [...frames, { frame, strokes }].sort((x, y) => x.frame - y.frame);
}
