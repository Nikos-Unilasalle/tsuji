import type { PolyMesh } from "../quadMesh";
import { isSdfGrid, planGrid, resampleGrid, sdfToPolyMesh, type SdfGrid, type Vec3 } from "./sdfGrid";
import { valueNoise3 } from "../../math/valueNoise";

/*
 * Analytic SDF trees — phase 1 of docs/sdf-csg-plan.md.
 *
 * A tree is exact primitives (sphere, box, cylinder…) combined by smooth
 * boolean operators. Unlike an SdfGrid it is evaluated in closed form at any
 * point, so it has no resolution of its own: the grid it is rasterised onto
 * (for the preview mesh, or for the grid-based Volume nodes) is the only
 * thing that does.
 *
 * Trees travel in the `geometry` socket like grids do: the node outputs a
 * mesh of the zero iso-surface and `userData.sdfTree` carries the tree, in
 * the mesh's local frame. Trees are never mutated once handed out.
 *
 * Evaluation goes through a flat program (compileSdfTree): one fixed-size
 * record per shape or operator, in post-order, run on a small stack. The same
 * records are what a GPU raymarcher (phase 2) will upload as a float texture
 * and what the worker / WASM mesher (phase 3) will receive, so the tree
 * object itself never has to cross a thread or reach a shader.
 *
 * Everything here is plain numbers and typed arrays, free of THREE.
 */

export const SDF_SHAPES = ["sphere", "box", "cylinder", "capsule", "torus", "cone", "ellipsoid", "roundCone"] as const;
export type SdfShapeKind = (typeof SDF_SHAPES)[number];

export const SDF_TREE_OPS = ["union", "subtract", "intersect"] as const;
export type SdfTreeOp = (typeof SDF_TREE_OPS)[number];

/** Column-major 4×4, the layout of THREE.Matrix4.elements. */
export type Mat4 = readonly number[];

export interface SdfShapeNode {
  kind: "shape";
  shape: SdfShapeKind;
  /**
   * Shape dimensions, meaning per shape (all half-extents, centred on the origin, axis = +Y):
   *   sphere [r] · box [hx, hy, hz] · cylinder [r, halfHeight] · capsule [r, halfSegment]
   *   torus [R, r] · cone [bottomR, halfHeight, topR] · ellipsoid [rx, ry, rz]
   *   roundCone [bottomR, halfSegment, topR] — two spheres on the Y axis and the cone tangent to both
   */
  size: Vec3;
  /** Edge rounding, eaten out of the size (box, cylinder) or added to it (cone). */
  round: number;
  /** Shape-local → tree frame. */
  matrix: Mat4;
  /** Linear RGB, or null for a shape that leaves the colour around it alone (a carving tool). */
  color: Vec3 | null;
}

export interface SdfOpNode {
  kind: "op";
  op: SdfTreeOp;
  /** Smooth-min radius in tree-frame units; 0 = hard boolean. */
  blend: number;
  /** Folded left to right: ((c0 ∘ c1) ∘ c2) … */
  children: SdfTree[];
}

export const SDF_DOMAINS = ["mirror", "repeat", "twist", "bend", "shell", "displace"] as const;
export type SdfDomainKind = (typeof SDF_DOMAINS)[number];

/**
 * An operation on space (mirror, repeat, twist, bend) or on the distance
 * (shell, displace) applied to one subtree — phase 5. The child is expressed
 * in the domain's own frame (`matrix`: domain → parent frame), blends
 * included, so moving the domain moves the effect, not the shapes.
 *
 * `params`, per domain:
 *   mirror   [axis 0|1|2, smooth]           |x| (or √(x² + smooth²)) along that axis, on the child's side
 *   repeat   [sx, sy, sz, cx, cy, cz]       cx copies spaced sx along x (1 or a spacing ≤ 0: none)
 *   twist    [rate]                         turns the XZ plane by rate × y radians
 *   bend     [rate]                         turns the XY plane by rate × x radians
 *   shell    [thickness]                    |d| − thickness: a hollow skin
 *   displace [amount, frequency, octaves, seed]   d + amount × noise (valueNoise3, centred to ±1)
 */
export interface SdfDomainNode {
  kind: "domain";
  domain: SdfDomainKind;
  params: number[];
  matrix: Mat4;
  child: SdfTree;
}

/**
 * A sampled distance field as a leaf — phase 5: an imported or grid-built
 * volume blended with analytic shapes. `matrix`: grid-local → parent frame.
 */
export interface SdfGridNode {
  kind: "grid";
  grid: SdfGrid;
  matrix: Mat4;
  color: Vec3 | null;
}

export type SdfTree = SdfShapeNode | SdfOpNode | SdfDomainNode | SdfGridNode;

const IDENTITY: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
export const SDF_IDENTITY = IDENTITY;

/** Neutral surface colour where nothing paints it. */
export const SDF_DEFAULT_COLOR: Vec3 = [1, 1, 1];

// ---------------------------------------------------------------- validation

function isMat4(v: unknown): v is Mat4 {
  return Array.isArray(v) && v.length === 16 && v.every((n) => typeof n === "number" && Number.isFinite(n));
}

function isVec3(v: unknown): v is Vec3 {
  return Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === "number" && Number.isFinite(n));
}

/** True when `v` is a structurally sound tree (nodes check before trusting userData). */
export function isSdfTree(v: unknown, depth = 0): v is SdfTree {
  if (!v || typeof v !== "object" || depth > 64) return false;
  const t = v as { kind?: unknown; shape?: unknown; size?: unknown; round?: unknown; matrix?: unknown; color?: unknown; op?: unknown; blend?: unknown; children?: unknown };
  if (t.kind === "shape") {
    return (SDF_SHAPES as readonly string[]).includes(t.shape as string) && isVec3(t.size) && typeof t.round === "number" && Number.isFinite(t.round) && isMat4(t.matrix) && (t.color === null || isVec3(t.color));
  }
  if (t.kind === "op") {
    return (SDF_TREE_OPS as readonly string[]).includes(t.op as string) && typeof t.blend === "number" && Number.isFinite(t.blend) && Array.isArray(t.children) && t.children.length > 0 && t.children.every((c: unknown) => isSdfTree(c, depth + 1));
  }
  const d = v as { domain?: unknown; params?: unknown; child?: unknown; grid?: unknown };
  if (t.kind === "domain") {
    return (SDF_DOMAINS as readonly string[]).includes(d.domain as string) && Array.isArray(d.params) && d.params.every((n) => typeof n === "number" && Number.isFinite(n)) && isMat4(t.matrix) && isSdfTree(d.child, depth + 1);
  }
  if (t.kind === "grid") {
    return isSdfGrid(d.grid) && isMat4(t.matrix) && (t.color === null || isVec3(t.color));
  }
  return false;
}

// ---------------------------------------------------------------- matrices

function mul(a: Mat4, b: Mat4): number[] {
  const out = new Array<number>(16);
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
    }
  }
  return out;
}

/** Inverse of an affine matrix (bottom row 0 0 0 1); a singular one gives the identity. */
export function invertAffine(m: Mat4): number[] {
  const [a, b, c] = [m[0], m[1], m[2]];
  const [d, e, f] = [m[4], m[5], m[6]];
  const [g, h, i] = [m[8], m[9], m[10]];
  const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (!(Math.abs(det) > 1e-14)) return [...IDENTITY];
  const inv = 1 / det;
  // Inverse of the 3×3 (column-major: column j = image of axis j).
  const r00 = A * inv, r01 = (c * h - b * i) * inv, r02 = (b * f - c * e) * inv;
  const r10 = B * inv, r11 = (a * i - c * g) * inv, r12 = (c * d - a * f) * inv;
  const r20 = C * inv, r21 = (b * g - a * h) * inv, r22 = (a * e - b * d) * inv;
  const tx = m[12], ty = m[13], tz = m[14];
  return [
    r00, r01, r02, 0,
    r10, r11, r12, 0,
    r20, r21, r22, 0,
    -(r00 * tx + r10 * ty + r20 * tz), -(r01 * tx + r11 * ty + r21 * tz), -(r02 * tx + r12 * ty + r22 * tz), 1,
  ];
}

function columnLength(m: Mat4, c: number): number {
  return Math.hypot(m[c * 4], m[c * 4 + 1], m[c * 4 + 2]);
}

/**
 * How a matrix scales distances. Exact for a uniform scale; under a
 * non-uniform one the smallest axis scale is used, which underestimates the
 * true distance — a field that stays a safe bound for marching and meshing.
 */
export function distanceScale(m: Mat4): number {
  const s = Math.min(columnLength(m, 0), columnLength(m, 1), columnLength(m, 2));
  return s > 1e-12 ? s : 1;
}

/** Average scale (cube root of the determinant), for lengths that are not distances, like blend radii. */
function meanScale(m: Mat4): number {
  const det = m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9]) + m[8] * (m[1] * m[6] - m[2] * m[5]);
  const s = Math.cbrt(Math.abs(det));
  return s > 1e-12 ? s : 1;
}

function isIdentity(m: Mat4): boolean {
  for (let i = 0; i < 16; i++) if (Math.abs(m[i] - IDENTITY[i]) > 1e-12) return false;
  return true;
}

/**
 * The same tree seen from another frame: `m` maps the tree's current frame
 * into the new one. Shapes move with it; blend radii scale with it.
 */
export function transformSdfTree(tree: SdfTree, m: Mat4): SdfTree {
  if (isIdentity(m)) return tree;
  const s = meanScale(m);
  // A domain or a grid carries its subtree in its own frame: only its placement changes.
  const walk = (t: SdfTree): SdfTree =>
    t.kind === "op" ? { ...t, blend: t.blend * s, children: t.children.map(walk) } : { ...t, matrix: mul(m, t.matrix) };
  return walk(tree);
}

// ---------------------------------------------------------------- bounds

export interface SdfBounds {
  min: Vec3;
  max: Vec3;
}

/** Half-extents of a shape in its own frame. */
function shapeExtent(s: SdfShapeNode): Vec3 {
  const [a, b, c] = s.size.map((v) => Math.max(0, v)) as Vec3;
  const r = Math.max(0, s.round);
  switch (s.shape) {
    case "sphere":
      return [a, a, a];
    case "box":
      return [a, b, c];
    case "cylinder":
      return [a, b, a];
    case "capsule":
      return [a, b + a, a];
    case "torus":
      return [a + b, b, a + b];
    case "cone": {
      const rr = Math.max(a, c) + r;
      return [rr, b + r, rr];
    }
    case "ellipsoid":
      return [a, b, c];
    case "roundCone": {
      const rr = Math.max(a, c);
      return [rr, b + rr, rr];
    }
  }
}

/** The box `min..max` carried through an affine matrix (its eight corners' box). */
function boxThrough(m: Mat4, min: Vec3, max: Vec3): SdfBounds {
  const outMin: Vec3 = [Infinity, Infinity, Infinity];
  const outMax: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let corner = 0; corner < 8; corner++) {
    const x = corner & 1 ? max[0] : min[0];
    const y = corner & 2 ? max[1] : min[1];
    const z = corner & 4 ? max[2] : min[2];
    for (let k = 0; k < 3; k++) {
      const v = m[k] * x + m[4 + k] * y + m[8 + k] * z + m[12 + k];
      if (v < outMin[k]) outMin[k] = v;
      if (v > outMax[k]) outMax[k] = v;
    }
  }
  return { min: outMin, max: outMax };
}

/** Largest distance from the axis pair (i, j) over a box's corners. */
function cornerRadius(box: SdfBounds, i: number, j: number): number {
  let r = 0;
  for (const a of [box.min[i], box.max[i]]) for (const b of [box.min[j], box.max[j]]) r = Math.max(r, Math.sqrt(a * a + b * b));
  return r;
}

/** The grid's sampled box, in grid-local units. */
function gridBox(g: SdfGrid): SdfBounds {
  return { min: [...g.origin] as Vec3, max: [0, 1, 2].map((k) => g.origin[k] + g.voxel * (g.dims[k] - 1)) as Vec3 };
}

/** A domain's box in its own frame, from its child's (null: empty). */
function domainBox(t: SdfDomainNode, child: SdfBounds | null): SdfBounds | null {
  if (!child) return null;
  const min: Vec3 = [...child.min];
  const max: Vec3 = [...child.max];
  const p = t.params;
  switch (t.domain) {
    case "mirror": {
      const a = Math.max(0, Math.min(2, Math.round(p[0] ?? 0)));
      const m = Math.max(Math.abs(min[a]), Math.abs(max[a])) + Math.max(0, p[1] ?? 0);
      min[a] = -m;
      max[a] = m;
      break;
    }
    case "repeat":
      for (let k = 0; k < 3; k++) {
        const sp = p[k] ?? 0, c = Math.round(p[3 + k] ?? 1);
        if (sp > 0 && c > 1) {
          min[k] -= (sp * (c - 1)) / 2;
          max[k] += (sp * (c - 1)) / 2;
        }
      }
      break;
    case "twist": {
      // Turning about Y keeps each point's distance to the axis.
      const r = cornerRadius(child, 0, 2);
      min[0] = min[2] = -r;
      max[0] = max[2] = r;
      break;
    }
    case "bend": {
      const r = cornerRadius(child, 0, 1);
      min[0] = min[1] = -r;
      max[0] = max[1] = r;
      break;
    }
    case "shell":
    case "displace": {
      const pad = Math.abs(p[0] ?? 0);
      for (let k = 0; k < 3; k++) {
        min[k] -= pad;
        max[k] += pad;
      }
      break;
    }
  }
  return { min, max };
}

/**
 * A box the surface is guaranteed to lie in, in the tree's frame, or null
 * when the tree is empty (an intersection of disjoint shapes).
 */
export function sdfTreeBounds(tree: SdfTree): SdfBounds | null {
  if (tree.kind === "shape") {
    const e = shapeExtent(tree);
    return boxThrough(tree.matrix, [-e[0], -e[1], -e[2]], e);
  }
  if (tree.kind === "grid") {
    const b = gridBox(tree.grid);
    return boxThrough(tree.matrix, b.min, b.max);
  }
  if (tree.kind === "domain") {
    const b = domainBox(tree, sdfTreeBounds(tree.child));
    return b ? boxThrough(tree.matrix, b.min, b.max) : null;
  }
  const boxes = tree.children.map(sdfTreeBounds);
  if (tree.op === "subtract") return boxes[0];
  if (tree.op === "intersect") {
    let acc = boxes[0];
    for (let i = 1; i < boxes.length && acc; i++) {
      const b = boxes[i];
      if (!b) return null;
      const min = [0, 1, 2].map((k) => Math.max(acc!.min[k], b.min[k])) as Vec3;
      const max = [0, 1, 2].map((k) => Math.min(acc!.max[k], b.max[k])) as Vec3;
      acc = min.every((v, k) => v <= max[k]) ? { min, max } : null;
    }
    return acc;
  }
  // A smooth union bulges out by at most blend / 4 between its parts.
  const pad = Math.max(0, tree.blend) * 0.25;
  let acc: SdfBounds | null = null;
  for (const b of boxes) {
    if (!b) continue;
    acc = acc ? { min: [0, 1, 2].map((k) => Math.min(acc!.min[k], b.min[k])) as Vec3, max: [0, 1, 2].map((k) => Math.max(acc!.max[k], b.max[k])) as Vec3 } : { min: [...b.min], max: [...b.max] };
  }
  return acc && pad > 0 ? { min: acc.min.map((v) => v - pad) as Vec3, max: acc.max.map((v) => v + pad) as Vec3 } : acc;
}

// ---------------------------------------------------------------- program

/*
 * Record layout, SDF_RECORD floats each (6 RGBA texels once on the GPU):
 *
 *   [0]  opcode
 *   SHAPE:   [1] shape id · [2..13] frame → shape local, 3 rows of 4
 *            [14] distance scale · [15..17] size · [18] round
 *            [19..21] colour · [22] has colour (0/1)
 *   COMBINE: [1] op id · [2] blend · [3..11] guard (see writeGuard), read by the GPU only
 *   GRID:    [1] grid slot (program.grids) · [2..13] frame → grid local
 *            [14] distance scale · [19..21] colour · [22] has colour
 *   PUSH:    [1] domain id · [2..13] frame → domain frame · [14..19] params
 *            twist / bend: [14] rate · [15..20] guard box · [21] has guard
 *            Saves the point, moves it into the domain frame and folds it
 *            (mirror, repeat, twist, bend); the records up to the matching
 *            POP run on the folded point.
 *   POP:     [1] domain id · [2] factor · [3..8] params · [9] distance scale
 *            Applies the distance part (shell, displace), multiplies by
 *            factor = the domain's distance scale / its Lipschitz constant,
 *            and restores the point.
 *
 * "frame" is the enclosing domain's frame, or the tree's at the top level.
 * Dividing by the Lipschitz constant keeps the whole field a distance bound
 * (≤ 1-Lipschitz) even through twist, bend and displace, so sphere tracing,
 * brick pruning and the mesher's region specialisation stay safe unchanged.
 */
export const SDF_RECORD = 24;
export const OPC_SHAPE = 1;
export const OPC_COMBINE = 2;
export const OPC_GRID = 3;
export const OPC_PUSH = 4;
export const OPC_POP = 5;

export interface SdfProgram {
  records: Float32Array;
  count: number;
  /** Stack slots the program needs. */
  depth: number;
  /** Domains nested at most this deep (saved points). */
  pointDepth: number;
  /** True when some shape paints a colour. */
  colored: boolean;
  /** The sampled leaves, by slot. */
  grids: SdfGrid[];
  /** Hash of the program's shape (opcodes, shape and op kinds) — what a compiled shader depends on. */
  topologyKey: string;
  /** Hash of every value, grid samples included — what a mesh depends on. */
  key: string;
}

function fnv(words: Uint32Array, filter?: (i: number) => boolean, seed = 0x811c9dc5): number {
  let h = seed;
  for (let i = 0; i < words.length; i++) {
    if (filter && !filter(i)) continue;
    h ^= words[i];
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

const gridHashes = new WeakMap<SdfGrid, number>();

function gridHash(g: SdfGrid): number {
  let h = gridHashes.get(g);
  if (h === undefined) {
    const v = g.values;
    h = fnv(new Uint32Array(v.buffer, v.byteOffset, v.length), undefined, fnv(new Uint32Array(new Float32Array([...g.dims, ...g.origin, g.voxel]).buffer)));
    gridHashes.set(g, h);
  }
  return h;
}

/** Largest value valueNoise3 reaches with `octaves` octaves (Processing-style weights 1/2, 1/4…). */
export function noiseMax(octaves: number): number {
  // Multiplied out rather than Math.pow, so the Rust kernel computes the same bits.
  let w = 1;
  for (let i = 0; i < octaves; i++) w *= 0.5;
  return 1 - w;
}

export function noiseOctaves(raw: number): number {
  return Math.max(1, Math.min(4, Math.round(raw)));
}

/**
 * How much a domain can stretch distances: the Lipschitz constant its POP
 * divides by. Twist and bend from the turn rate times the farthest radius
 * the child reaches; displace from the noise's slope (smoothstep 1.5 per
 * axis, octave i at 2^i × frequency with weight 2^−(i+1), centred to ±1).
 */
function domainLipschitz(t: SdfDomainNode): number {
  const p = t.params;
  switch (t.domain) {
    case "twist":
    case "bend": {
      const guard = guardBox(t);
      if (!guard) return 1;
      const r = t.domain === "twist" ? cornerRadius(guard, 0, 2) : cornerRadius(guard, 0, 1);
      const k = (p[0] ?? 0) * r;
      return Math.sqrt(1 + k * k);
    }
    case "displace": {
      const octaves = noiseOctaves(p[2] ?? 3);
      const slope = octaves * 0.5 * Math.abs(p[1] ?? 1) * 1.5 * Math.sqrt(3);
      return 1 + Math.abs(p[0] ?? 0) * (2 / noiseMax(octaves)) * slope;
    }
    default:
      return 1;
  }
}

/**
 * Twist and bend stretch space more the farther a point is from their axis,
 * without limit. Their field is divided by the stretch over this box (the
 * domain's own box grown by a margin) and, outside it, replaced by the
 * distance to it — both lower bounds of the true distance, so marching and
 * pruning stay safe everywhere (the field jumps at the box's faces, which
 * is why the mesher never specialises around these domains).
 */
function guardBox(t: SdfDomainNode): SdfBounds | null {
  const b = domainBox(t, sdfTreeBounds(t.child));
  if (!b) return null;
  const diag = Math.sqrt([0, 1, 2].reduce((acc, k) => acc + (b.max[k] - b.min[k]) ** 2, 0));
  const m = diag * 0.1 + 1e-3;
  return { min: b.min.map((v) => v - m) as Vec3, max: b.max.map((v) => v + m) as Vec3 };
}

/** Domains whose field jumps at their guard box (twist, bend): no Lipschitz bound across them. */
export function isGuardedDomain(id: number): boolean {
  return id === 2 || id === 3;
}

/** Domain params as stored in PUSH/POP records: defaults filled in, octaves clamped. */
function domainParams(t: SdfDomainNode): number[] {
  const p = t.params;
  switch (t.domain) {
    case "mirror": {
      // The fold keeps the side the child is on: whichever half its box's centre lies in.
      const axis = Math.max(0, Math.min(2, Math.round(p[0] ?? 0)));
      const box = sdfTreeBounds(t.child);
      const side = box && box.min[axis] + box.max[axis] < 0 ? -1 : 1;
      return [axis, Math.max(0, p[1] ?? 0), side];
    }
    case "repeat":
      return [0, 1, 2].map((k) => p[k] ?? 0).concat([3, 4, 5].map((k) => Math.max(1, Math.round(p[k] ?? 1))));
    case "twist":
    case "bend":
      return [p[0] ?? 0];
    case "shell":
      return [Math.max(0, p[0] ?? 0)];
    case "displace":
      return [p[0] ?? 0, p[1] ?? 1, noiseOctaves(p[2] ?? 3), p[3] ?? 0];
  }
}

const programCache = new WeakMap<SdfTree, SdfProgram>();

/** The tree as a flat post-order program. Memoised per tree object (trees are immutable). */
/**
 * Combine guards — the raymarcher's way to skip what is far (sdfRaymarch.ts).
 *
 * A union or subtract folds its right operand b into the left value x with
 * a smooth min of radius k; once b ≥ x + k, that min is exactly x (h = 1).
 * So where a lower bound of b already reaches x + k, b need not be
 * evaluated at all and the result does not change by a single bit. The
 * bound, outside b's box only, is the distance to that box minus `slack`
 * (inside the box b may be anything): `slack` is what the smooth unions
 * inside b may dip below their operands (k / 4 each, summed over b's
 * combines). It holds when every shape in b returns its true distance
 * (exact primitives, carried by rotations, translations and uniform
 * scales) and b combines them by union and subtract only.
 *
 * Whether a combine is guarded follows from the program's shape alone (the
 * opcodes and kinds the topology key hashes), so a compiled shader stays
 * valid; the box, slack and an on/off flag are data, written into the
 * COMBINE record:
 *   [3] guarded (structure) · [4..6] box min · [7] slack · [8..10] box max · [11] enabled
 */
const GUARD_MIN_RECORDS = 3;
/** Shapes whose function is the exact distance (the ellipsoid's is an approximation). */
const EXACT_SHAPES: ReadonlySet<SdfShapeKind> = new Set(["sphere", "box", "cylinder", "capsule", "torus", "cone", "roundCone"]);

/** Structure only: exact shape kinds under union / subtract. */
function guardable(t: SdfTree): boolean {
  if (t.kind === "shape") return EXACT_SHAPES.has(t.shape);
  if (t.kind === "op") return t.op !== "intersect" && t.children.every(guardable);
  return false;
}

/** Rotation × uniform scale × translation: distances scale by one factor, so the scaled field stays exact. */
function isSimilarity(m: Mat4): boolean {
  const c = [0, 1, 2].map((k) => [m[k * 4], m[k * 4 + 1], m[k * 4 + 2]]);
  const l = c.map((v) => v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
  const tol = 1e-6 * Math.max(...l);
  const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  return Math.abs(l[0] - l[1]) <= tol && Math.abs(l[0] - l[2]) <= tol && Math.abs(dot(c[0], c[1])) <= tol && Math.abs(dot(c[0], c[2])) <= tol && Math.abs(dot(c[1], c[2])) <= tol;
}

/** The values a guard needs, or null when this subtree's field is not a safe bound (a sheared or stretched shape). */
function guardData(t: SdfTree): { slack: number } | null {
  if (t.kind === "shape") return isSimilarity(t.matrix) ? { slack: 0 } : null;
  if (t.kind !== "op") return null;
  let slack = (t.children.length - 1) * Math.max(0, t.blend) * 0.25;
  for (const c of t.children) {
    const d = guardData(c);
    if (!d) return null;
    slack += d.slack;
  }
  return { slack };
}

function writeGuard(rec: number[], t: SdfTree): void {
  rec[3] = 1;
  const data = guardData(t);
  const box = data && sdfTreeBounds(t);
  if (!data || !box) return; // structure guarded, values not: the flag stays off
  // Grown by a hair so float32 rounding can only loosen the bound, never tighten it.
  const pad = 1e-5 * Math.max(...[0, 1, 2].map((k) => box.max[k] - box.min[k]), ...[0, 1, 2].map((k) => Math.abs(box.min[k]) + Math.abs(box.max[k]))) + 1e-6;
  rec[4] = box.min[0] - pad;
  rec[5] = box.min[1] - pad;
  rec[6] = box.min[2] - pad;
  rec[7] = data.slack + pad;
  rec[8] = box.max[0] + pad;
  rec[9] = box.max[1] + pad;
  rec[10] = box.max[2] + pad;
  rec[11] = 1;
}

export function compileSdfTree(tree: SdfTree): SdfProgram {
  const hit = programCache.get(tree);
  if (hit) return hit;
  const recs: number[][] = [];
  const grids: SdfGrid[] = [];
  let depth = 0;
  let maxDepth = 0;
  let nesting = 0;
  let maxNesting = 0;
  let colored = false;
  const push = () => {
    depth++;
    if (depth > maxDepth) maxDepth = depth;
  };
  const writeFrame = (rec: number[], m: Mat4) => {
    const inv = invertAffine(m);
    for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) rec[2 + r * 4 + c] = inv[c * 4 + r];
  };
  const writeColor = (rec: number[], color: Vec3 | null) => {
    if (!color) return;
    rec[19] = color[0];
    rec[20] = color[1];
    rec[21] = color[2];
    rec[22] = 1;
    colored = true;
  };
  const walk = (t: SdfTree) => {
    if (t.kind === "shape") {
      const rec = new Array<number>(SDF_RECORD).fill(0);
      rec[0] = OPC_SHAPE;
      rec[1] = SDF_SHAPES.indexOf(t.shape);
      writeFrame(rec, t.matrix);
      rec[14] = distanceScale(t.matrix);
      rec[15] = Math.max(0, t.size[0]);
      rec[16] = Math.max(0, t.size[1]);
      rec[17] = Math.max(0, t.size[2]);
      rec[18] = Math.max(0, t.round);
      writeColor(rec, t.color);
      recs.push(rec);
      push();
      return;
    }
    if (t.kind === "grid") {
      const rec = new Array<number>(SDF_RECORD).fill(0);
      rec[0] = OPC_GRID;
      let slot = grids.indexOf(t.grid);
      if (slot < 0) slot = grids.push(t.grid) - 1;
      rec[1] = slot;
      writeFrame(rec, t.matrix);
      rec[14] = distanceScale(t.matrix);
      writeColor(rec, t.color);
      recs.push(rec);
      push();
      return;
    }
    if (t.kind === "domain") {
      const id = SDF_DOMAINS.indexOf(t.domain);
      const params = domainParams(t);
      const open = new Array<number>(SDF_RECORD).fill(0);
      open[0] = OPC_PUSH;
      open[1] = id;
      writeFrame(open, t.matrix);
      params.forEach((v, i) => (open[14 + i] = v));
      if (t.domain === "twist" || t.domain === "bend") {
        const guard = guardBox(t);
        if (guard) {
          open[15] = guard.min[0];
          open[16] = guard.min[1];
          open[17] = guard.min[2];
          open[18] = guard.max[0];
          open[19] = guard.max[1];
          open[20] = guard.max[2];
          open[21] = 1;
        }
      }
      recs.push(open);
      nesting++;
      if (nesting > maxNesting) maxNesting = nesting;
      walk(t.child);
      nesting--;
      const close = new Array<number>(SDF_RECORD).fill(0);
      close[0] = OPC_POP;
      close[1] = id;
      close[2] = distanceScale(t.matrix) / domainLipschitz(t);
      params.forEach((v, i) => (close[3 + i] = v));
      close[9] = distanceScale(t.matrix);
      recs.push(close);
      return;
    }
    walk(t.children[0]);
    for (let i = 1; i < t.children.length; i++) {
      const first = recs.length;
      walk(t.children[i]);
      const rec = new Array<number>(SDF_RECORD).fill(0);
      rec[0] = OPC_COMBINE;
      rec[1] = SDF_TREE_OPS.indexOf(t.op);
      rec[2] = Math.max(0, t.blend);
      if (t.op !== "intersect" && recs.length - first >= GUARD_MIN_RECORDS && guardable(t.children[i])) writeGuard(rec, t.children[i]);
      recs.push(rec);
      depth--;
    }
  };
  walk(tree);
  const records = new Float32Array(recs.length * SDF_RECORD);
  recs.forEach((r, i) => records.set(r, i * SDF_RECORD));
  const words = new Uint32Array(records.buffer);
  let key = fnv(words);
  for (const g of grids) key = Math.imul(key ^ gridHash(g), 0x01000193) >>> 0;
  const program: SdfProgram = {
    records,
    count: recs.length,
    depth: maxDepth,
    pointDepth: maxNesting,
    colored,
    grids,
    topologyKey: `${fnv(words, (i) => i % SDF_RECORD < 2).toString(36)}g${grids.length}`,
    key: key.toString(36),
  };
  programCache.set(tree, program);
  return program;
}

/** A stable content signature for rebuild checks: equal trees, equal signature. */
export function sdfTreeSignature(tree: SdfTree): string {
  const p = compileSdfTree(tree);
  return `sdft#${p.key}.${p.count}`;
}

// ---------------------------------------------------------------- primitives (Quilez)

/**
 * Length of (x, y[, z]) as a plain sqrt of the sum of squares — not Math.hypot,
 * whose rounding differs between engines: the Rust kernel must match this bit
 * for bit.
 */
function len(x: number, y: number, z = 0): number {
  return Math.sqrt(x * x + y * y + z * z);
}

/** One primitive's distance in its own frame (record fields 1, 15–18). */
export function sdShape(id: number, x: number, y: number, z: number, a: number, b: number, c: number, round: number): number {
  switch (id) {
    case 0: // sphere
      return len(x, y, z) - a;
    case 1: {
      // round box: size is the outer half-extent, the rounding eats into it
      const r = Math.min(round, a, b, c);
      const qx = Math.abs(x) - a + r, qy = Math.abs(y) - b + r, qz = Math.abs(z) - c + r;
      return len(Math.max(qx, 0), Math.max(qy, 0), Math.max(qz, 0)) + Math.min(Math.max(qx, qy, qz), 0) - r;
    }
    case 2: {
      // rounded cylinder along Y
      const r = Math.min(round, a, b);
      const dx = len(x, z) - a + r, dy = Math.abs(y) - b + r;
      return Math.min(Math.max(dx, dy), 0) + len(Math.max(dx, 0), Math.max(dy, 0)) - r;
    }
    case 3: {
      // capsule: segment along Y of half length b, radius a
      const cy = y - Math.max(-b, Math.min(b, y));
      return len(x, cy, z) - a;
    }
    case 4: // torus in XZ: major a, minor b
      return len(len(x, z) - a, y) - b;
    case 5: {
      // capped cone along Y: bottom radius a at -b, top radius c at +b
      const qx = len(x, z), qy = y;
      const h = b, r1 = a, r2 = c;
      const k2x = r2 - r1, k2y = 2 * h;
      const cax = qx - Math.min(qx, qy < 0 ? r1 : r2), cay = Math.abs(qy) - h;
      const k2d = k2x * k2x + k2y * k2y;
      const t = k2d > 0 ? Math.max(0, Math.min(1, ((r2 - qx) * k2x + (h - qy) * k2y) / k2d)) : 0;
      const cbx = qx - r2 + k2x * t, cby = qy - h + k2y * t;
      const s = cbx < 0 && cay < 0 ? -1 : 1;
      return s * Math.sqrt(Math.min(cax * cax + cay * cay, cbx * cbx + cby * cby)) - round;
    }
    case 6: {
      // ellipsoid (Quilez's bound: exact on the surface, a slight underestimate off it)
      const rx = Math.max(a, 1e-6), ry = Math.max(b, 1e-6), rz = Math.max(c, 1e-6);
      const k0 = len(x / rx, y / ry, z / rz);
      const k1 = len(x / (rx * rx), y / (ry * ry), z / (rz * rz));
      return k1 > 1e-12 ? (k0 * (k0 - 1)) / k1 : -Math.min(rx, ry, rz);
    }
    case 7: {
      // round cone along Y: sphere of radius a at -b, sphere of radius c at +b, and the cone tangent to both
      const qx = len(x, z), qy = y + b;
      const h = 2 * b, d = a - c;
      // One sphere swallows the other (or the segment is empty): the bigger sphere is the shape.
      if (h <= Math.abs(d)) return Math.min(len(qx, qy) - a, len(qx, qy - h) - c);
      const sb = d / h, sa = Math.sqrt(1 - sb * sb);
      const k = -sb * qx + sa * qy;
      if (k < 0) return len(qx, qy) - a;
      if (k > sa * h) return len(qx, qy - h) - c;
      return qx * sa + qy * sb - a;
    }
  }
  return Infinity;
}

// ---------------------------------------------------------------- evaluation

/** Floats before a packed grid's samples: nx, ny, nz, origin xyz, voxel. */
export const SDF_GRID_HEADER = 7;

/** The program's grids packed for the evaluator and the worker: per grid its header, then its samples. */
export function packSdfGrids(grids: readonly SdfGrid[]): Float32Array {
  let total = 0;
  for (const g of grids) total += SDF_GRID_HEADER + g.values.length;
  const out = new Float32Array(total);
  let o = 0;
  for (const g of grids) {
    out.set([g.dims[0], g.dims[1], g.dims[2], g.origin[0], g.origin[1], g.origin[2], g.voxel], o);
    out.set(g.values, o + SDF_GRID_HEADER);
    o += SDF_GRID_HEADER + g.values.length;
  }
  return out;
}

/** Offsets of each packed grid's header. */
function gridOffsets(data: Float32Array): number[] {
  const offsets: number[] = [];
  for (let o = 0; o + SDF_GRID_HEADER <= data.length; ) {
    offsets.push(o);
    o += SDF_GRID_HEADER + data[o] * data[o + 1] * data[o + 2];
  }
  return offsets;
}

/** Trilinear sample of packed grid at `o`; outside its box, the distance to the box plus the border sample. */
function sampleGrid(data: Float32Array, o: number, x: number, y: number, z: number): number {
  const nx = data[o], ny = data[o + 1], nz = data[o + 2];
  if (nx < 2 || ny < 2 || nz < 2) return Infinity;
  const voxel = data[o + 6];
  const inv = 1 / voxel;
  let fx = (x - data[o + 3]) * inv;
  let fy = (y - data[o + 4]) * inv;
  let fz = (z - data[o + 5]) * inv;
  let outside = 0;
  if (fx < 0 || fx > nx - 1 || fy < 0 || fy > ny - 1 || fz < 0 || fz > nz - 1) {
    const cx = Math.min(Math.max(fx, 0), nx - 1);
    const cy = Math.min(Math.max(fy, 0), ny - 1);
    const cz = Math.min(Math.max(fz, 0), nz - 1);
    outside = len(fx - cx, fy - cy, fz - cz) * voxel;
    fx = cx;
    fy = cy;
    fz = cz;
  }
  const x0 = Math.min(Math.floor(fx), nx - 2);
  const y0 = Math.min(Math.floor(fy), ny - 2);
  const z0 = Math.min(Math.floor(fz), nz - 2);
  const tx = fx - x0, ty = fy - y0, tz = fz - z0;
  const sxy = nx * ny;
  const i = o + SDF_GRID_HEADER + x0 + nx * y0 + sxy * z0;
  const v = data;
  const c00 = v[i] + (v[i + 1] - v[i]) * tx;
  const c10 = v[i + nx] + (v[i + nx + 1] - v[i + nx]) * tx;
  const c01 = v[i + sxy] + (v[i + sxy + 1] - v[i + sxy]) * tx;
  const c11 = v[i + sxy + nx] + (v[i + sxy + nx + 1] - v[i + sxy + nx]) * tx;
  const c0 = c00 + (c10 - c00) * ty;
  const c1 = c01 + (c11 - c01) * ty;
  return c0 + (c1 - c0) * tz + outside;
}

/**
 * The program's interpreter: runs any post-order list of its records (the
 * whole program, or a mesher's per-region specialisation of it). Stacks are
 * preallocated — no allocation per sample. Not re-entrant: one per thread
 * of evaluation. wasm/kernels/src/sdf_tree.rs mirrors it operation for
 * operation (no Math.hypot, no fused multiply-adds), so both mesh the same.
 */
export class SdfMachine {
  readonly records: Float32Array;
  readonly count: number;
  readonly grids: Float32Array;
  private readonly offsets: number[];
  private readonly dist: Float64Array;
  private readonly col: Float64Array;
  private readonly has: Uint8Array;
  private readonly pts: Float64Array;

  constructor(records: Float32Array, count: number, depth: number, pointDepth: number, grids: Float32Array) {
    this.records = records;
    this.count = Math.min(count, Math.floor(records.length / SDF_RECORD));
    this.grids = grids;
    this.offsets = gridOffsets(grids);
    const n = Math.max(1, depth);
    this.dist = new Float64Array(n);
    this.col = new Float64Array(n * 3);
    this.has = new Uint8Array(n);
    this.pts = new Float64Array(Math.max(1, pointDepth) * POINT_SLOT);
  }

  /**
   * Runs the first `n` records of `list` (null: the program in order) at
   * (x, y, z). `vals`, when given, receives every record's value; `rgb`, the
   * blended colour (white where nothing paints).
   */
  run(list: Int32Array | null, n: number, x: number, y: number, z: number, colors: boolean, vals: Float64Array | null, rgb: Float64Array | Vec3 | null): number {
    const r = this.records;
    const dist = this.dist, col = this.col, has = this.has, pts = this.pts;
    let sp = 0;
    let pp = 0;
    let px = x, py = y, pz = z;
    for (let li = 0; li < n; li++) {
      const i = list ? list[li] : li;
      const o = i * SDF_RECORD;
      const opc = r[o];
      if (opc === OPC_SHAPE || opc === OPC_GRID) {
        const lx = r[o + 2] * px + r[o + 3] * py + r[o + 4] * pz + r[o + 5];
        const ly = r[o + 6] * px + r[o + 7] * py + r[o + 8] * pz + r[o + 9];
        const lz = r[o + 10] * px + r[o + 11] * py + r[o + 12] * pz + r[o + 13];
        const d =
          opc === OPC_SHAPE
            ? sdShape(r[o + 1], lx, ly, lz, r[o + 15], r[o + 16], r[o + 17], r[o + 18])
            : r[o + 1] < this.offsets.length
              ? sampleGrid(this.grids, this.offsets[r[o + 1]], lx, ly, lz)
              : Infinity;
        dist[sp] = d * r[o + 14];
        if (colors) {
          has[sp] = r[o + 22] ? 1 : 0;
          col[sp * 3] = r[o + 19];
          col[sp * 3 + 1] = r[o + 20];
          col[sp * 3 + 2] = r[o + 21];
        }
        if (vals) vals[i] = dist[sp];
        sp++;
        continue;
      }
      if (opc === OPC_PUSH) {
        let qx = r[o + 2] * px + r[o + 3] * py + r[o + 4] * pz + r[o + 5];
        let qy = r[o + 6] * px + r[o + 7] * py + r[o + 8] * pz + r[o + 9];
        let qz = r[o + 10] * px + r[o + 11] * py + r[o + 12] * pz + r[o + 13];
        const slot = pp * POINT_SLOT;
        pts[slot] = px;
        pts[slot + 1] = py;
        pts[slot + 2] = pz;
        // Twist / bend: the distance to the guard box, when outside it (−1 inside).
        pts[slot + 3] = r[o + 21] ? boxDistance(qx, qy, qz, r[o + 15], r[o + 16], r[o + 17], r[o + 18], r[o + 19], r[o + 20]) : -1;
        pp++;
        switch (r[o + 1]) {
          case 0: {
            // mirror: |q| along the axis, rounded by `smooth` at the plane
            const k = r[o + 15];
            const axis = r[o + 14];
            const side = r[o + 16];
            if (axis === 0) qx = side * Math.sqrt(qx * qx + k * k);
            else if (axis === 1) qy = side * Math.sqrt(qy * qy + k * k);
            else qz = side * Math.sqrt(qz * qz + k * k);
            break;
          }
          case 1: {
            // repeat: back into the nearest of c copies spaced s apart, centred
            qx = repeatAxis(qx, r[o + 14], r[o + 17]);
            qy = repeatAxis(qy, r[o + 15], r[o + 18]);
            qz = repeatAxis(qz, r[o + 16], r[o + 19]);
            break;
          }
          case 2: {
            // twist: the XZ plane turned by rate × y
            const a = r[o + 14] * qy;
            const c = Math.cos(a), s = Math.sin(a);
            const tx = c * qx - s * qz;
            qz = s * qx + c * qz;
            qx = tx;
            break;
          }
          case 3: {
            // bend: the XY plane turned by rate × x
            const a = r[o + 14] * qx;
            const c = Math.cos(a), s = Math.sin(a);
            const tx = c * qx - s * qy;
            qy = s * qx + c * qy;
            qx = tx;
            break;
          }
        }
        px = qx;
        py = qy;
        pz = qz;
        continue;
      }
      if (opc === OPC_POP) {
        let d = dist[sp - 1];
        const id = r[o + 1];
        if (id === 4) {
          d = Math.abs(d) - r[o + 3];
        } else if (id === 5) {
          const f = r[o + 4], octaves = r[o + 5], seed = r[o + 6];
          const noise = valueNoise3(px * f + seed * 7.13, py * f + seed * 3.71, pz * f + seed * 5.19, octaves, 0.5);
          d = d + r[o + 3] * (noise * (2 / noiseMax(octaves)) - 1);
        }
        pp--;
        const slot = pp * POINT_SLOT;
        const guard = pts[slot + 3];
        dist[sp - 1] = guard > 0 ? guard * r[o + 9] : d * r[o + 2];
        if (vals) vals[i] = dist[sp - 1];
        px = pts[slot];
        py = pts[slot + 1];
        pz = pts[slot + 2];
        continue;
      }
      // COMBINE the top two: a = left (sp-2), b = right (sp-1).
      const op = r[o + 1];
      const k = r[o + 2];
      const ia = sp - 2, ib = sp - 1;
      const a = dist[ia], b = dist[ib];
      // Everything is a smooth min of (x, y) with h = weight of x:
      //   union      min(a, b)      x = a,  y = b
      //   subtract   max(a, −b)     x = −a, y = b,  negated
      //   intersect  max(a, b)      x = −a, y = −b, negated
      const x0 = op === 0 ? a : -a;
      const y0 = op === 2 ? -b : b;
      let h: number;
      let d: number;
      if (k > 0) {
        h = Math.max(0, Math.min(1, 0.5 + (0.5 * (y0 - x0)) / k));
        // Weighted, not y + (x − y)·h: at h = 0 or 1 this is exactly y or x,
        // which lets the mesher drop a side that cannot matter (sdfTreeMesh.ts).
        d = x0 * h + y0 * (1 - h) - k * h * (1 - h);
      } else {
        h = x0 < y0 ? 1 : 0;
        d = h ? x0 : y0;
      }
      dist[ia] = op === 0 ? d : -d;
      if (colors) {
        // h weighs A's colour; a side that paints nothing defers to the other.
        const ha = has[ia], hb = has[ib];
        if (ha && hb) {
          for (let c = 0; c < 3; c++) col[ia * 3 + c] = col[ia * 3 + c] * h + col[ib * 3 + c] * (1 - h);
        } else if (hb) {
          for (let c = 0; c < 3; c++) col[ia * 3 + c] = col[ib * 3 + c];
          has[ia] = 1;
        }
      }
      if (vals) vals[i] = dist[ia];
      sp--;
    }
    if (rgb) {
      const painted = sp > 0 && has[0];
      rgb[0] = painted ? col[0] : SDF_DEFAULT_COLOR[0];
      rgb[1] = painted ? col[1] : SDF_DEFAULT_COLOR[1];
      rgb[2] = painted ? col[2] : SDF_DEFAULT_COLOR[2];
    }
    return sp > 0 ? dist[0] : Infinity;
  }
}

/** Floats saved per open domain: the point, then the guard-box distance. */
const POINT_SLOT = 4;

/** Distance from q to the box (0 inside). */
function boxDistance(x: number, y: number, z: number, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number): number {
  const dx = Math.max(x0 - x, 0, x - x1);
  const dy = Math.max(y0 - y, 0, y - y1);
  const dz = Math.max(z0 - z, 0, z - z1);
  return len(dx, dy, dz);
}

/** One repeat axis: q folded into the nearest of `count` copies spaced `spacing` apart, centred on 0. */
function repeatAxis(q: number, spacing: number, count: number): number {
  if (!(spacing > 0) || count <= 1) return q;
  const half = (count - 1) / 2;
  const i = Math.min(count - 1, Math.max(0, Math.floor(q / spacing + half + 0.5)));
  return q - spacing * (i - half);
}

export interface SdfEvaluator {
  /** Signed distance at (x, y, z), in the tree's frame; negative inside. */
  (x: number, y: number, z: number): number;
  /** Same, writing the blended surface colour into `out` (SDF_DEFAULT_COLOR where nothing paints). */
  withColor(x: number, y: number, z: number, out: Vec3): number;
}

/** An evaluator for a whole program (see SdfMachine). Not re-entrant. */
export function sdfEvaluator(program: SdfProgram): SdfEvaluator {
  const m = new SdfMachine(program.records, program.count, program.depth, program.pointDepth, packSdfGrids(program.grids));
  const n = m.count;
  const evaluate = ((x: number, y: number, z: number) => m.run(null, n, x, y, z, false, null, null)) as SdfEvaluator;
  evaluate.withColor = (x, y, z, out) => m.run(null, n, x, y, z, true, null, out);
  return evaluate;
}

// ---------------------------------------------------------------- rasterisation and meshing

export interface RasterizeOptions {
  resolution?: number;
  voxel?: number;
  padding?: number;
}

/**
 * The tree sampled on a grid fitted to its bounds (planGrid: the same caps
 * and spare voxels as every other grid). Distances are exact at every
 * sample, not just near the surface. Null for an empty tree.
 */
export function rasterizeSdfTree(tree: SdfTree, opts: RasterizeOptions = {}): { grid: SdfGrid; capped: boolean } | null {
  const bounds = sdfTreeBounds(tree);
  if (!bounds || !bounds.min.every(Number.isFinite) || !bounds.max.every(Number.isFinite)) return null;
  const plan = planGrid(bounds.min, bounds.max, { resolution: opts.resolution ?? 64, voxel: opts.voxel, padding: opts.padding ?? 0 });
  const evaluate = sdfEvaluator(compileSdfTree(tree));
  return { grid: resampleGrid(plan, evaluate), capped: plan.capped };
}

/**
 * The tree's surface as a PolyMesh, meshed from `grid` (rasterizeSdfTree's),
 * with each corner coloured by the tree when some shape paints.
 */
export function sdfTreeToPolyMesh(tree: SdfTree, grid: SdfGrid, opts: { relax?: number } = {}): PolyMesh {
  const mesh = sdfToPolyMesh(grid, { iso: 0, relax: opts.relax ?? 1 });
  const program = compileSdfTree(tree);
  if (!program.colored || !mesh.faces.length) return mesh;
  const evaluate = sdfEvaluator(program);
  const out: Vec3 = [0, 0, 0];
  const perVertex = mesh.positions.map((p) => {
    evaluate.withColor(p[0], p[1], p[2], out);
    return [out[0], out[1], out[2]] as Vec3;
  });
  mesh.faceColors = mesh.faces.map((f) => f.map((v) => perVertex[v]));
  return mesh;
}

// ---------------------------------------------------------------- colours

const uncolored = new WeakMap<SdfTree, SdfTree>();

/**
 * The same shape with no colour anywhere: what a node draws when its wired
 * material should show as it is, untinted by the shapes' own colours. Cached
 * per tree, so an unchanged tree keeps handing out the same uncoloured one.
 */
export function withoutSdfColors(tree: SdfTree): SdfTree {
  const cached = uncolored.get(tree);
  if (cached) return cached;
  const walk = (t: SdfTree): SdfTree => {
    switch (t.kind) {
      case "shape":
      case "grid":
        return t.color === null ? t : { ...t, color: null };
      case "op":
        return { ...t, children: t.children.map(walk) };
      case "domain":
        return { ...t, child: walk(t.child) };
    }
  };
  const result = walk(tree);
  uncolored.set(tree, result);
  return result;
}
