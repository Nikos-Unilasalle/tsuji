import * as THREE from "three";
import type { SdfTree } from "./sdfTree";
import type { Vec3 } from "./sdfGrid";
import { ballShape, boneShape } from "./sdfBones";
import type { ClayMode, GreaseStroke } from "../nodes/greasePencil";
import { fillLeaf } from "./strokeFill";
import { loftLeaf } from "./strokeLoft";
import { teddyAxis } from "./strokeTeddy";

/*
 * Strokes to SDF — phase 1 of docs/claypencil-plan.md (ClayPencil style).
 *
 * Every Grease Pencil stroke becomes a tube of clay: a ball per kept point,
 * its radius the ribbon's own half-width (width × 0.02 × pressure, the scale
 * the Grease Pencil node draws with), and a round cone between neighbours.
 * The cones of one stroke meet tangent, so they join with a hard union; the
 * smooth blend is only between strokes. Strokes fold in drawing order: a
 * carve stroke (clay.op = "subtract") digs into everything drawn before it
 * and paints nothing.
 *
 * A raw stroke has hundreds of points and the raymarcher takes 256 records
 * (about 2 per cone), so each stroke is simplified first (Ramer–Douglas–
 * Peucker on position and radius, the tolerance a fraction of the local
 * radius), the tolerance loosened until the whole drawing fits the budget.
 */

/** Ribbon half-width per unit of stroke width, as greasePencil.ts draws it. */
export const STROKE_RADIUS_PER_WIDTH = 0.02;
const MIN_RADIUS = 1e-3;
/** Default stroke width (the Grease Pencil node's brush size default). */
const DEFAULT_WIDTH = 4;
/** Tolerance loosening rounds before the drawing is declared too big. */
const MAX_LOOSEN = 12;
const LOOSEN = 1.6;
/** Fill height over inradius when the node does not say (a little flatter than a ball). */
const DEFAULT_FILL_DEPTH = 0.8;
/** Cones per guarded run of a tube (see tubeTree). */
const TUBE_CHUNK = 4;

export interface TubeSample {
  p: THREE.Vector3;
  r: number;
}

export interface StrokeSdfOptions {
  /** Smooth-min radius between added strokes. */
  blend: number;
  /** Smooth-min radius of carve strokes. */
  carveBlend: number;
  /** Multiplies every stroke's radius. */
  radiusScale: number;
  /** Simplification tolerance, as a fraction of the local radius (0 keeps every point). */
  tolerance: number;
  /** Most records the tree may compile to before simplification is loosened. */
  budget: number;
  /** Stroke colours (true) or `color` for all. */
  useStrokeColor: boolean;
  color: Vec3 | null;
  /** Fill strokes' height at their deepest, relative to the distance to their edge (default 0.8). */
  fillDepth?: number;
  /** How Fill strokes become solids: a pillow grid (default), or Teddy's round cones along the outline's medial axis. */
  fillMethod?: "pillow" | "teddy";
  /** Coarser loft grids, for playback: interpolated frames rebuild every loft. */
  draft?: boolean;
}

export interface StrokeSdfResult {
  tree: SdfTree | null;
  /** Records the tree compiles to (shapes + combines). */
  records: number;
  /** Tolerance finally used (≥ the requested one). */
  tolerance: number;
  /** Still above the budget at the loosest tolerance tried. */
  overBudget: boolean;
  /** Kept points over all strokes. */
  samples: number;
  /** Carve strokes drawn before anything to carve (left out). */
  idleCarves: number;
  /** Strokes filled as solids (each a grid leaf). */
  fills: number;
  /** Lofts: runs of consecutive Loft strokes skinned together (each a grid leaf). */
  lofts: number;
}

/** A stroke's points with their radii, repeated points dropped, closed strokes looped back. */
export function tubeSamples(stroke: GreaseStroke, radiusScale: number): TubeSample[] {
  const width = Number(stroke.width) > 0 ? Number(stroke.width) : DEFAULT_WIDTH;
  const base = width * STROKE_RADIUS_PER_WIDTH * radiusScale;
  const out: TubeSample[] = [];
  for (const pt of stroke.points ?? []) {
    if (![pt.x, pt.y, pt.z].every(Number.isFinite)) continue;
    const pressure = Number.isFinite(pt.pressure) ? Math.min(1, Math.max(0, pt.pressure)) : 1;
    const s = { p: new THREE.Vector3(pt.x, pt.y, pt.z), r: Math.max(MIN_RADIUS, base * pressure) };
    const last = out[out.length - 1];
    if (last && last.p.distanceToSquared(s.p) < 1e-12) {
      last.r = Math.max(last.r, s.r);
      continue;
    }
    out.push(s);
  }
  if (stroke.closed && out.length > 2 && out[0].p.distanceToSquared(out[out.length - 1].p) > 1e-12) {
    out.push({ p: out[0].p.clone(), r: out[0].r });
  }
  return out;
}

/**
 * Ramer–Douglas–Peucker on (position, radius): a sample goes when the cone
 * between the kept ones passes within `tolerance × its radius` of it, the
 * error being the distance to the segment plus the radius mismatch there.
 */
export function simplifyTube(samples: readonly TubeSample[], tolerance: number): TubeSample[] {
  const n = samples.length;
  if (n <= 2 || tolerance <= 0) return samples.slice();
  const keep = new Uint8Array(n);
  keep[0] = keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  const seg = new THREE.Vector3();
  const rel = new THREE.Vector3();
  while (stack.length) {
    const [i, j] = stack.pop()!;
    if (j - i < 2) continue;
    const a = samples[i];
    const b = samples[j];
    seg.subVectors(b.p, a.p);
    const len2 = seg.lengthSq();
    let worst = -1;
    let worstExcess = 0;
    for (let k = i + 1; k < j; k++) {
      const s = samples[k];
      rel.subVectors(s.p, a.p);
      const t = len2 > 1e-18 ? Math.min(1, Math.max(0, rel.dot(seg) / len2)) : 0;
      const off = rel.addScaledVector(seg, -t).length();
      const err = off + Math.abs(s.r - (a.r + (b.r - a.r) * t));
      const excess = err - tolerance * s.r;
      if (excess > worstExcess) {
        worstExcess = excess;
        worst = k;
      }
    }
    if (worst < 0) continue;
    keep[worst] = 1;
    stack.push([i, worst], [worst, j]);
  }
  return samples.filter((_, k) => keep[k] === 1);
}

/** One stroke's tube: its cones in a hard union (they meet tangent), or a ball for a single point. */
export function tubeTree(samples: readonly TubeSample[], color: Vec3 | null): SdfTree | null {
  if (samples.length === 0) return null;
  if (samples.length === 1) return ballShape(samples[0].p, samples[0].r, color);
  const cones: SdfTree[] = [];
  for (let k = 1; k < samples.length; k++) cones.push(boneShape(samples[k - 1].p, samples[k - 1].r, samples[k].p, samples[k].r, color));
  if (cones.length <= TUBE_CHUNK) return cones.length === 1 ? cones[0] : { kind: "op", op: "union", blend: 0, children: cones };
  // Runs of TUBE_CHUNK cones, each its own union: the same records (a hard
  // union is associative), but each run gets a small box the raymarcher can
  // skip it by (the combine guards of sdfTree.ts), so a pixel only pays for
  // the part of a long stroke near it.
  const runs: SdfTree[] = [];
  for (let k = 0; k < cones.length; k += TUBE_CHUNK) {
    const run = cones.slice(k, k + TUBE_CHUNK);
    runs.push(run.length === 1 ? run[0] : { kind: "op", op: "union", blend: 0, children: run });
  }
  return { kind: "op", op: "union", blend: 0, children: runs };
}

/** Records `tree` compiles to: one per shape, one per combine (domains: open + close). */
export function countRecords(tree: SdfTree): number {
  if (tree.kind === "shape" || tree.kind === "grid") return 1;
  if (tree.kind === "domain") return 2 + countRecords(tree.child);
  return tree.children.reduce((sum, c) => sum + countRecords(c), tree.children.length - 1);
}

function strokeColor(stroke: GreaseStroke, opts: StrokeSdfOptions): Vec3 | null {
  if (!opts.useStrokeColor || !stroke.color) return opts.color;
  const c = new THREE.Color(stroke.color);
  return [c.r, c.g, c.b];
}

/** A fill paints with the stroke's fill colour, as the Grease Pencil node draws it. */
function fillColor(stroke: GreaseStroke, opts: StrokeSdfOptions): Vec3 | null {
  if (!opts.useStrokeColor || !(stroke.fillColor || stroke.color)) return opts.color;
  const c = new THREE.Color(stroke.fillColor || stroke.color);
  return [c.r, c.g, c.b];
}

/** Tube, Fill or Loft: the stroke's own choice, else Fill for a closed or filled stroke (it outlines an area). Loft is never automatic. */
export function strokeMode(stroke: GreaseStroke): ClayMode {
  return stroke.clay?.mode ?? (stroke.fill || stroke.closed ? "fill" : "tube");
}

interface Part {
  /** A tube's samples, simplified anew at each tolerance. */
  samples?: TubeSample[];
  /** A fill's grid leaf, built once. */
  fill?: SdfTree;
  /** A Teddy fill's medial axis: chains of balls, simplified anew at each tolerance like a tube. */
  chains?: TubeSample[][];
  carve: boolean;
  color: Vec3 | null;
}

interface Built {
  tree: SdfTree | null;
  samples: number;
  idleCarves: number;
}

function build(parts: readonly Part[], tolerance: number, opts: StrokeSdfOptions): Built {
  let tree: SdfTree | null = null;
  let samples = 0;
  let idleCarves = 0;
  for (const p of parts) {
    let kept = p.samples ? simplifyTube(p.samples, tolerance) : [];
    let part = p.fill ?? tubeTree(kept, p.carve ? null : p.color);
    if (p.chains) {
      // The axis chains meet at junctions inside each other's balls: a hard union.
      const simplified = p.chains.map((c) => simplifyTube(c, tolerance));
      kept = simplified.flat();
      const trees = simplified.map((c) => tubeTree(c, p.carve ? null : p.color)).filter((t): t is SdfTree => t !== null);
      part = trees.length === 0 ? null : trees.length === 1 ? trees[0] : { kind: "op", op: "union", blend: 0, children: trees };
    }
    if (!part) continue;
    if (!tree) {
      if (p.carve) {
        idleCarves++;
        continue;
      }
      tree = part;
      samples += kept.length;
      continue;
    }
    samples += kept.length;
    const op = p.carve ? "subtract" : "union";
    const blend = Math.max(0, p.carve ? opts.carveBlend : opts.blend);
    // Consecutive strokes of one kind share a node: (acc ∘ s1 ∘ s2 …), keeping
    // the tree shallow. The fold is left to right either way, so joining the
    // first stroke's own cone union (same op, same blend) changes nothing.
    if (tree.kind === "op" && tree.op === op && tree.blend === blend) {
      tree = { ...tree, children: [...tree.children, part] };
    } else {
      tree = { kind: "op", op, blend, children: [tree, part] };
    }
  }
  return { tree, samples, idleCarves };
}

/**
 * Fill leaves by stroke: rebuilding one samples a grid, so a stroke that has
 * not changed (same points and holes arrays, same depth and colour) keeps
 * its leaf — and the very grid object, which keeps the tree's signature and
 * the GPU upload cached too.
 */
const fillCache = new WeakMap<GreaseStroke, { points: unknown; holes: unknown; key: string; leaf: SdfTree | null }>();

function cachedFill(stroke: GreaseStroke, depth: number, color: Vec3 | null): SdfTree | null {
  const key = `${depth}|${color ? color.join(",") : "-"}`;
  const hit = fillCache.get(stroke);
  if (hit && hit.points === stroke.points && hit.holes === stroke.holes && hit.key === key) return hit.leaf;
  const leaf = fillLeaf(stroke, { depth }, color)?.node ?? null;
  fillCache.set(stroke, { points: stroke.points, holes: stroke.holes, key, leaf });
  return leaf;
}

/** Teddy axes by stroke (same points and holes arrays → same axis). */
const teddyCache = new WeakMap<GreaseStroke, { points: unknown; holes: unknown; chains: TubeSample[][] | null }>();

/** A fill's Teddy axis, computed once per outline (shared with the rig). */
export function cachedTeddy(stroke: GreaseStroke): TubeSample[][] | null {
  const hit = teddyCache.get(stroke);
  if (hit && hit.points === stroke.points && hit.holes === stroke.holes) return hit.chains;
  const chains = teddyAxis(stroke)?.chains ?? null;
  teddyCache.set(stroke, { points: stroke.points, holes: stroke.holes, chains });
  return chains;
}

/** Loft leaves by run, keyed on the run's first stroke: same strokes (by identity), same scale and colour → same leaf. */
const loftCache = new WeakMap<GreaseStroke, { run: readonly GreaseStroke[]; key: string; leaf: SdfTree | null }>();

function cachedLoft(run: readonly GreaseStroke[], radiusScale: number, color: Vec3 | null, draft = false): SdfTree | null {
  const key = `${radiusScale}|${color ? color.join(",") : "-"}|${draft ? "draft" : "full"}`;
  const hit = loftCache.get(run[0]);
  if (hit && hit.key === key && hit.run.length === run.length && hit.run.every((s, i) => s === run[i])) return hit.leaf;
  const leaf = loftLeaf(run, radiusScale, color, draft);
  loftCache.set(run[0], { run: [...run], key, leaf });
  return leaf;
}

/** The drawing as one SDF tree in the strokes' frame, simplified to fit `opts.budget` records. */
export function strokesToSdfTree(strokes: readonly GreaseStroke[], opts: StrokeSdfOptions): StrokeSdfResult {
  let fills = 0;
  let lofts = 0;
  const parts: Part[] = [];
  for (let i = 0; i < strokes.length; i++) {
    const s = strokes[i];
    const carve = s.clay?.op === "subtract";
    if (strokeMode(s) === "loft") {
      // A run of consecutive Loft strokes in one role is one skin.
      let end = i + 1;
      while (end < strokes.length && strokeMode(strokes[end]) === "loft" && (strokes[end].clay?.op === "subtract") === carve) end++;
      const run = strokes.slice(i, end);
      const color = carve ? null : strokeColor(s, opts);
      const loft = run.length >= 2 ? cachedLoft(run, opts.radiusScale, color, opts.draft === true) : null;
      if (loft) {
        lofts++;
        parts.push({ fill: loft, carve, color });
        i = end - 1;
        continue;
      }
      // A lone section has nothing to skin to: it is a tube.
    }
    if (strokeMode(s) === "fill" && opts.fillMethod === "teddy") {
      const chains = cachedTeddy(s);
      if (chains) {
        parts.push({ chains, carve, color: carve ? null : fillColor(s, opts) });
        continue;
      }
    }
    if (strokeMode(s) === "fill") {
      const color = carve ? null : fillColor(s, opts);
      const fill = cachedFill(s, (opts.fillDepth ?? DEFAULT_FILL_DEPTH) * (s.clay?.depth ?? 1), color);
      if (fill) {
        fills++;
        parts.push({ fill, carve, color });
        continue;
      }
      // Nothing to fill (an open scribble, a sliver): it is still a tube.
    }
    const samples = tubeSamples(s, opts.radiusScale);
    if (samples.length > 0) parts.push({ samples, carve, color: strokeColor(s, opts) });
  }
  let tolerance = Math.max(0, opts.tolerance);
  let built = build(parts, tolerance, opts);
  let records = built.tree ? countRecords(built.tree) : 0;
  for (let i = 0; i < MAX_LOOSEN && records > opts.budget; i++) {
    tolerance = tolerance > 0 ? tolerance * LOOSEN : 0.05;
    built = build(parts, tolerance, opts);
    records = built.tree ? countRecords(built.tree) : 0;
  }
  return { tree: built.tree, records, tolerance, overBudget: records > opts.budget, samples: built.samples, idleCarves: built.idleCarves, fills, lofts };
}
