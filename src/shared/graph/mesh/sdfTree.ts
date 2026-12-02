import type { PolyMesh } from "../quadMesh";
import { planGrid, resampleGrid, sdfToPolyMesh, type SdfGrid, type Vec3 } from "./sdfGrid";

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

export const SDF_SHAPES = ["sphere", "box", "cylinder", "capsule", "torus", "cone", "ellipsoid"] as const;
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

export type SdfTree = SdfShapeNode | SdfOpNode;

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
  const walk = (t: SdfTree): SdfTree => (t.kind === "shape" ? { ...t, matrix: mul(m, t.matrix) } : { ...t, blend: t.blend * s, children: t.children.map(walk) });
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
  }
}

/**
 * A box the surface is guaranteed to lie in, in the tree's frame, or null
 * when the tree is empty (an intersection of disjoint shapes).
 */
export function sdfTreeBounds(tree: SdfTree): SdfBounds | null {
  if (tree.kind === "shape") {
    const e = shapeExtent(tree);
    const m = tree.matrix;
    const min: Vec3 = [Infinity, Infinity, Infinity];
    const max: Vec3 = [-Infinity, -Infinity, -Infinity];
    for (let corner = 0; corner < 8; corner++) {
      const x = corner & 1 ? e[0] : -e[0];
      const y = corner & 2 ? e[1] : -e[1];
      const z = corner & 4 ? e[2] : -e[2];
      for (let k = 0; k < 3; k++) {
        const v = m[k] * x + m[4 + k] * y + m[8 + k] * z + m[12 + k];
        if (v < min[k]) min[k] = v;
        if (v > max[k]) max[k] = v;
      }
    }
    return { min, max };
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
 *   [0]  opcode: OPC_SHAPE | OPC_COMBINE
 *   shape:   [1] shape id · [2..13] tree frame → shape local, 3 rows of 4
 *            [14] distance scale · [15..17] size · [18] round
 *            [19..21] colour · [22] has colour (0/1)
 *   combine: [1] op id · [2] blend
 */
export const SDF_RECORD = 24;
export const OPC_SHAPE = 1;
export const OPC_COMBINE = 2;

export interface SdfProgram {
  records: Float32Array;
  count: number;
  /** Stack slots the program needs. */
  depth: number;
  /** True when some shape paints a colour. */
  colored: boolean;
  /** Hash of the program's shape (opcodes, shape and op kinds) — what a compiled shader depends on. */
  topologyKey: string;
  /** Hash of every value — what a mesh depends on. */
  key: string;
}

function fnv(words: Uint32Array, filter?: (i: number) => boolean): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < words.length; i++) {
    if (filter && !filter(i)) continue;
    h ^= words[i];
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}

const programCache = new WeakMap<SdfTree, SdfProgram>();

/** The tree as a flat post-order program. Memoised per tree object (trees are immutable). */
export function compileSdfTree(tree: SdfTree): SdfProgram {
  const hit = programCache.get(tree);
  if (hit) return hit;
  const recs: number[][] = [];
  let depth = 0;
  let maxDepth = 0;
  let colored = false;
  const push = () => {
    depth++;
    if (depth > maxDepth) maxDepth = depth;
  };
  const walk = (t: SdfTree) => {
    if (t.kind === "shape") {
      const inv = invertAffine(t.matrix);
      const rec = new Array<number>(SDF_RECORD).fill(0);
      rec[0] = OPC_SHAPE;
      rec[1] = SDF_SHAPES.indexOf(t.shape);
      for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) rec[2 + r * 4 + c] = inv[c * 4 + r];
      rec[14] = distanceScale(t.matrix);
      rec[15] = Math.max(0, t.size[0]);
      rec[16] = Math.max(0, t.size[1]);
      rec[17] = Math.max(0, t.size[2]);
      rec[18] = Math.max(0, t.round);
      if (t.color) {
        rec[19] = t.color[0];
        rec[20] = t.color[1];
        rec[21] = t.color[2];
        rec[22] = 1;
        colored = true;
      }
      recs.push(rec);
      push();
      return;
    }
    walk(t.children[0]);
    for (let i = 1; i < t.children.length; i++) {
      walk(t.children[i]);
      const rec = new Array<number>(SDF_RECORD).fill(0);
      rec[0] = OPC_COMBINE;
      rec[1] = SDF_TREE_OPS.indexOf(t.op);
      rec[2] = Math.max(0, t.blend);
      recs.push(rec);
      depth--;
    }
  };
  walk(tree);
  const records = new Float32Array(recs.length * SDF_RECORD);
  recs.forEach((r, i) => records.set(r, i * SDF_RECORD));
  const words = new Uint32Array(records.buffer);
  const program: SdfProgram = {
    records,
    count: recs.length,
    depth: maxDepth,
    colored,
    topologyKey: fnv(words, (i) => i % SDF_RECORD < 2),
    key: fnv(words),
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
  }
  return Infinity;
}

// ---------------------------------------------------------------- evaluation

export interface SdfEvaluator {
  /** Signed distance at (x, y, z), in the tree's frame; negative inside. */
  (x: number, y: number, z: number): number;
  /** Same, writing the blended surface colour into `out` (SDF_DEFAULT_COLOR where nothing paints). */
  withColor(x: number, y: number, z: number, out: Vec3): number;
}

/**
 * An evaluator for a program, with its stacks preallocated: no allocation per
 * sample. Not re-entrant — one evaluator per thread of evaluation.
 */
export function sdfEvaluator(program: SdfProgram): SdfEvaluator {
  const { records, count } = program;
  const n = Math.max(1, program.depth);
  const dist = new Float64Array(n);
  const col = new Float64Array(n * 3);
  const has = new Uint8Array(n);

  const run = (x: number, y: number, z: number, colors: boolean): number => {
    let sp = 0;
    for (let i = 0; i < count; i++) {
      const o = i * SDF_RECORD;
      if (records[o] === OPC_SHAPE) {
        const lx = records[o + 2] * x + records[o + 3] * y + records[o + 4] * z + records[o + 5];
        const ly = records[o + 6] * x + records[o + 7] * y + records[o + 8] * z + records[o + 9];
        const lz = records[o + 10] * x + records[o + 11] * y + records[o + 12] * z + records[o + 13];
        dist[sp] = sdShape(records[o + 1], lx, ly, lz, records[o + 15], records[o + 16], records[o + 17], records[o + 18]) * records[o + 14];
        if (colors) {
          has[sp] = records[o + 22];
          col[sp * 3] = records[o + 19];
          col[sp * 3 + 1] = records[o + 20];
          col[sp * 3 + 2] = records[o + 21];
        }
        sp++;
        continue;
      }
      // Combine the top two: a = left (sp-2), b = right (sp-1).
      const op = records[o + 1];
      const k = records[o + 2];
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
      sp--;
    }
    return sp > 0 ? dist[0] : Infinity;
  };

  const evaluate = ((x: number, y: number, z: number) => run(x, y, z, false)) as SdfEvaluator;
  evaluate.withColor = (x, y, z, out) => {
    const d = run(x, y, z, true);
    if (has[0]) {
      out[0] = col[0];
      out[1] = col[1];
      out[2] = col[2];
    } else {
      out[0] = SDF_DEFAULT_COLOR[0];
      out[1] = SDF_DEFAULT_COLOR[1];
      out[2] = SDF_DEFAULT_COLOR[2];
    }
    return d;
  };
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
