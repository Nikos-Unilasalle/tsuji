import { compileSdfTree, OPC_SHAPE, SDF_RECORD, sdfTreeBounds, sdShape, type SdfTree } from "../mesh/sdfTree";
import { MeshBuffers, uvAndBounds } from "./marchingCubes";

/**
 * An analytic SDF tree (mesh/sdfTree.ts) → indexed surface, as a plain
 * function over typed arrays. The Rust build (wasm/kernels/src/sdf_tree.rs)
 * computes the same thing bit for bit — sdfTreeMesh.test.ts compares them.
 *
 * Meshed with naive Surface Nets over bricks of BRICK³ cells, like the blobs
 * (surfaceNets.ts), but the field is a signed distance and 1-Lipschitz, so
 * whole regions are skipped without sampling them: a brick whose centre is
 * farther from the surface than the brick's half-diagonal holds no sign
 * change. That test runs first on super-bricks of SUPER³ bricks, then on the
 * bricks of the super-bricks that survive. Sampling cost is then
 * proportional to the surface area, not the volume.
 *
 * The same bound specialises the program per region: at a combine whose two
 * sides' centre values are far enough apart (given the region's reach and
 * the blend), the blend weight is 0 or 1 everywhere in the region and one
 * side is dropped — its whole subtree is never evaluated there. Each brick
 * then only pays for the shapes near it. The combine is written so that
 * h = 0 or 1 gives exactly one side (sdfTree.ts), so a specialised program
 * returns the very same bits as the full one.
 *
 * Each vertex starts at the mean of its cell's edge crossings and is then
 * projected onto the exact surface along the field's gradient (one Newton
 * step, kept inside its cell); its normal is the gradient there and its
 * colour the tree's blended colour.
 */

/** Cells per brick edge. */
export const SDF_BRICK = 8;
/** Bricks per super-brick edge. */
const SUPER = 4;
/** Empty cells around the tree's bounds, so the outermost samples are outside. */
const PAD = 2;
/** Cells along the longest side the kernel accepts. */
export const SDF_MAX_RESOLUTION = 512;

export interface SdfTreeJob {
  /** The compiled program's records (SDF_RECORD floats each) — a copy: payloads are transferred. */
  records: Float32Array;
  count: number;
  /** Stack slots the program needs. */
  depth: number;
  /** Blend each vertex's colour from the tree. */
  colors: boolean;
  /** Box the surface lies in, in the tree's frame: min xyz, max xyz. */
  bounds: Float64Array;
  /** Cells along the longest side of the bounds. */
  resolution: number;
  maxVertices: number;
  maxIndices: number;
  uvDensity: number;
}

/** Vertices a job may make; past it the mesh is cut short (and holed) rather than run out of memory. */
export const SDF_MAX_VERTICES = 2_000_000;

/** The job for meshing `tree` at `resolution` cells along its longest side. */
export function sdfTreeJobFor(tree: SdfTree, resolution: number, uvDensity: number): SdfTreeJob {
  const program = compileSdfTree(tree);
  const box = sdfTreeBounds(tree);
  const bounds = new Float64Array(6);
  if (box) bounds.set([...box.min, ...box.max]);
  else bounds.fill(NaN);
  return {
    // Copied: the program is memoised and shared, and the payload's buffers are transferred to the worker.
    records: program.records.slice(0, program.count * SDF_RECORD),
    count: program.count,
    depth: program.depth,
    colors: program.colored,
    bounds,
    resolution,
    maxVertices: SDF_MAX_VERTICES,
    maxIndices: SDF_MAX_VERTICES * 6,
    uvDensity,
  };
}

/** The sampling grid a job meshes over: laid out once here so both kernels agree on it exactly. */
export interface SdfTreeGrid {
  originX: number;
  originY: number;
  originZ: number;
  cell: number;
  nx: number;
  ny: number;
  nz: number;
}

/** Null for empty or non-finite bounds. */
export function sdfTreeGrid(job: SdfTreeJob): SdfTreeGrid | null {
  const b = job.bounds;
  for (let i = 0; i < 6; i++) if (!Number.isFinite(b[i])) return null;
  if (job.count <= 0 || !(b[3] >= b[0] && b[4] >= b[1] && b[5] >= b[2])) return null;
  const longest = Math.max(b[3] - b[0], b[4] - b[1], b[5] - b[2], 1e-6);
  const resolution = Math.max(1, Math.min(SDF_MAX_RESOLUTION, Math.floor(job.resolution)));
  const cell = longest / resolution;
  const span = (lo: number, hi: number) => Math.min(resolution, Math.ceil((hi - lo) / cell)) + 2 * PAD;
  return {
    originX: b[0] - PAD * cell,
    originY: b[1] - PAD * cell,
    originZ: b[2] - PAD * cell,
    cell,
    nx: span(b[0], b[3]),
    ny: span(b[1], b[4]),
    nz: span(b[2], b[5]),
  };
}

/** Corner offsets of a cell, corner c = x + 2y + 4z. [corner a, corner b, axis] */
const EDGES: ReadonlyArray<readonly [number, number, number]> = [
  [0, 1, 0], [2, 3, 0], [4, 5, 0], [6, 7, 0],
  [0, 2, 1], [1, 3, 1], [4, 6, 1], [5, 7, 1],
  [0, 4, 2], [1, 5, 2], [2, 6, 2], [3, 7, 2],
];

const S1 = SDF_BRICK + 1;
const CELLS = SDF_BRICK * SDF_BRICK * SDF_BRICK;

const scratch = {
  samples: new Float64Array(S1 * S1 * S1),
  /** Per surface brick: CELLS vertex indices (−1 none). */
  vertexOf: [] as Int32Array[],
  /** Per surface brick: CELLS bytes — bit 0 the cell's min corner is inside, bits 1–3 its +x/+y/+z edge crosses. */
  edgeBits: [] as Uint8Array[],
  position: new Float32Array(3 * 4096),
  normal: new Float32Array(3 * 4096),
  color: new Float32Array(3 * 4096),
  index: new Uint32Array(6 * 4096),
};

function growFloat(a: Float32Array, min: number): Float32Array {
  let n = a.length * 2;
  while (n < min) n *= 2;
  const b = new Float32Array(n);
  b.set(a);
  return b;
}

function growIndex(a: Uint32Array, min: number): Uint32Array {
  let n = a.length * 2;
  while (n < min) n *= 2;
  const b = new Uint32Array(n);
  b.set(a);
  return b;
}

/** What the last run did, for the node's status line and the bench. */
export interface SdfTreeMeshStats {
  /** Bricks whose samples were evaluated. */
  sampledBricks: number;
  /** Bricks in the grid. */
  totalBricks: number;
  /** Records in the whole program, and on average in a sampled brick's specialised one. */
  records: number;
  meanBrickRecords: number;
}

let pruning = true;

/** Tests only: sample every brick, to check that pruning never drops a piece of surface. */
export function setSdfTreePruning(on: boolean): void {
  pruning = on;
}

export const lastSdfTreeMeshStats: SdfTreeMeshStats = { sampledBricks: 0, totalBricks: 0, records: 0, meanBrickRecords: 0 };

export function polygonizeSdfTree(job: SdfTreeJob): MeshBuffers {
  const grid = sdfTreeGrid(job);
  if (!grid) return uvAndBounds(new Float32Array(0), new Float32Array(0), 0, job.uvDensity);
  const r = runSdfTree(job, grid);
  const count = r.vertices;
  const s = scratch;
  return {
    ...uvAndBounds(s.position.slice(0, count * 3), s.normal.slice(0, count * 3), count, job.uvDensity),
    index: s.index.slice(0, r.indices),
    color: job.colors ? s.color.slice(0, count * 3) : undefined,
  };
}

const KEEP = 0;
/** The combine's result is its right side B everywhere in the region. */
const USE_B = 1;
/** …its left side A. */
const USE_A = 2;

/**
 * The program as a tree of record indices, an evaluator over any post-order
 * list of them, and the per-region specialisation. sdf_tree.rs mirrors it
 * line for line.
 */
class Field {
  readonly rec: Float32Array;
  readonly count: number;
  readonly left: Int32Array;
  readonly right: Int32Array;
  /** Some shape in the record's subtree paints. */
  readonly paints: Uint8Array;
  readonly root: number;
  /** Every record's value at the last recorded evaluation. */
  readonly vals: Float64Array;
  readonly full: Int32Array;
  private readonly dist: Float64Array;
  private readonly col: Float64Array;
  private readonly has: Uint8Array;

  constructor(job: SdfTreeJob) {
    const rec = job.records;
    const count = Math.min(job.count, Math.floor(rec.length / SDF_RECORD));
    this.rec = rec;
    this.count = count;
    this.left = new Int32Array(count).fill(-1);
    this.right = new Int32Array(count).fill(-1);
    this.paints = new Uint8Array(count);
    this.vals = new Float64Array(count);
    this.full = new Int32Array(count);
    const stack: number[] = [];
    for (let i = 0; i < count; i++) {
      this.full[i] = i;
      const o = i * SDF_RECORD;
      if (rec[o] === OPC_SHAPE) {
        this.paints[i] = rec[o + 22] ? 1 : 0;
      } else {
        const b = stack.pop()!;
        const a = stack.pop()!;
        this.left[i] = a;
        this.right[i] = b;
        this.paints[i] = this.paints[a] | this.paints[b];
      }
      stack.push(i);
    }
    this.root = count - 1;
    const n = Math.max(1, job.depth);
    this.dist = new Float64Array(n);
    this.col = new Float64Array(n * 3);
    this.has = new Uint8Array(n);
  }

  /**
   * Runs the first `n` records of `list` at (x, y, z). With `record`, every
   * record's value lands in vals; with `colors`, the blended colour is left
   * in rgb (white where nothing paints).
   */
  run(list: Int32Array, n: number, x: number, y: number, z: number, colors: boolean, record: boolean, rgb?: Float64Array): number {
    const r = this.rec;
    const dist = this.dist, col = this.col, has = this.has;
    let sp = 0;
    for (let li = 0; li < n; li++) {
      const i = list[li];
      const o = i * SDF_RECORD;
      if (r[o] === OPC_SHAPE) {
        const lx = r[o + 2] * x + r[o + 3] * y + r[o + 4] * z + r[o + 5];
        const ly = r[o + 6] * x + r[o + 7] * y + r[o + 8] * z + r[o + 9];
        const lz = r[o + 10] * x + r[o + 11] * y + r[o + 12] * z + r[o + 13];
        dist[sp] = sdShape(r[o + 1], lx, ly, lz, r[o + 15], r[o + 16], r[o + 17], r[o + 18]) * r[o + 14];
        if (colors) {
          has[sp] = r[o + 22] ? 1 : 0;
          col[sp * 3] = r[o + 19];
          col[sp * 3 + 1] = r[o + 20];
          col[sp * 3 + 2] = r[o + 21];
        }
        if (record) this.vals[i] = dist[sp];
        sp++;
        continue;
      }
      const op = r[o + 1];
      const k = r[o + 2];
      const ia = sp - 2, ib = sp - 1;
      const a = dist[ia], b = dist[ib];
      const x0 = op === 0 ? a : -a;
      const y0 = op === 2 ? -b : b;
      let h: number;
      let d: number;
      if (k > 0) {
        h = Math.max(0, Math.min(1, 0.5 + (0.5 * (y0 - x0)) / k));
        d = x0 * h + y0 * (1 - h) - k * h * (1 - h);
      } else {
        h = x0 < y0 ? 1 : 0;
        d = h ? x0 : y0;
      }
      dist[ia] = op === 0 ? d : -d;
      if (colors) {
        const ha = has[ia], hb = has[ib];
        if (ha && hb) {
          for (let c = 0; c < 3; c++) col[ia * 3 + c] = col[ia * 3 + c] * h + col[ib * 3 + c] * (1 - h);
        } else if (hb) {
          for (let c = 0; c < 3; c++) col[ia * 3 + c] = col[ib * 3 + c];
          has[ia] = 1;
        }
      }
      if (record) this.vals[i] = dist[ia];
      sp--;
    }
    if (rgb) {
      if (sp > 0 && has[0]) {
        rgb[0] = col[0];
        rgb[1] = col[1];
        rgb[2] = col[2];
      } else {
        rgb[0] = 1;
        rgb[1] = 1;
        rgb[2] = 1;
      }
    }
    return sp > 0 ? dist[0] : Infinity;
  }

  /**
   * The program for a region of reach `reach` around the point vals were
   * recorded at: writes its records into `out` (returning their count) and
   * each visited combine's decision into `dec`. A combine the enclosing
   * region already decided (`parent`, null at the top) keeps that decision.
   */
  specialise(parent: Uint8Array | null, reach: number, colors: boolean, out: Int32Array, dec: Uint8Array): number {
    let n = 0;
    const r = this.rec;
    const visit = (i: number): void => {
      const a = this.left[i];
      if (a < 0) {
        out[n++] = i;
        return;
      }
      const b = this.right[i];
      let d = parent ? parent[i] : KEEP;
      if (d === KEEP) {
        const o = i * SDF_RECORD;
        const op = r[o + 1];
        const k = r[o + 2];
        const va = this.vals[a], vb = this.vals[b];
        const diff = (op === 2 ? -vb : vb) - (op === 0 ? va : -va);
        // Over the region each side moves by at most `reach`, so y − x by 2·reach.
        if (diff + 2 * reach < -k) {
          // h = 0: the result is y, which is B itself for union and intersect (−(−b)); subtract would need −b.
          if (op !== 1 && !(colors && this.paints[a] && !this.paints[b])) d = USE_B;
        } else if (diff - 2 * reach > k) {
          // h = 1: the result is A itself for every operator.
          if (!(colors && this.paints[b] && !this.paints[a])) d = USE_A;
        }
      }
      dec[i] = d;
      if (d === USE_B) visit(b);
      else if (d === USE_A) visit(a);
      else {
        visit(a);
        visit(b);
        out[n++] = i;
      }
    };
    if (this.count > 0) visit(this.root);
    return n;
  }
}

function runSdfTree(job: SdfTreeJob, g: SdfTreeGrid): { vertices: number; indices: number } {
  const field = new Field(job);
  const h = g.cell;
  const nbx = Math.ceil(g.nx / SDF_BRICK);
  const nby = Math.ceil(g.ny / SDF_BRICK);
  const nbz = Math.ceil(g.nz / SDF_BRICK);
  const brickCount = nbx * nby * nbz;
  const nsx = Math.ceil(nbx / SUPER);
  const nsy = Math.ceil(nby / SUPER);
  const nsz = Math.ceil(nbz / SUPER);
  // A brick's samples run over BRICK + 1 points a side; its centre is BRICK / 2 cells from each face.
  const brickReach = Math.sqrt(3) * 0.5 * SDF_BRICK * h;
  const superReach = brickReach * SUPER;
  // What a specialised program must stay exact over: the samples, plus the
  // gradient probes a quarter cell past them — one cell covers both.
  const brickSpan = brickReach + h;
  const superSpan = superReach + h;

  const s = scratch;
  const samples = s.samples;
  const slot = new Int32Array(brickCount).fill(-1);
  const corner = new Float64Array(8);
  const rgb = new Float64Array(3);
  const superList = new Int32Array(field.count);
  const superDec = new Uint8Array(field.count);
  const list = new Int32Array(field.count);
  const dec = new Uint8Array(field.count);
  let superN = field.count;
  let n = field.count;
  let surfaceBricks = 0;
  let sampledBricks = 0;
  let brickRecords = 0;
  let vertices = 0;
  const maxVertices = job.maxVertices;
  const colors = job.colors;
  const e = h * 0.25;
  const f = (x: number, y: number, z: number): number => field.run(list, n, x, y, z, false, false);

  // Tetrahedral gradient (×4e) of the field at p, into grad.
  const grad = new Float64Array(3);
  const gradientAt = (px: number, py: number, pz: number): void => {
    const k0 = f(px + e, py - e, pz - e);
    const k1 = f(px - e, py - e, pz + e);
    const k2 = f(px - e, py + e, pz - e);
    const k3 = f(px + e, py + e, pz + e);
    grad[0] = k0 - k1 - k2 + k3;
    grad[1] = -k0 - k1 + k2 + k3;
    grad[2] = -k0 + k1 - k2 + k3;
  };

  for (let sz = 0; sz < nsz; sz++)
    for (let sy = 0; sy < nsy; sy++)
      for (let sx = 0; sx < nsx; sx++) {
        const half = SUPER * SDF_BRICK * 0.5;
        const dSuper = field.run(field.full, field.count, g.originX + (sx * SUPER * SDF_BRICK + half) * h, g.originY + (sy * SUPER * SDF_BRICK + half) * h, g.originZ + (sz * SUPER * SDF_BRICK + half) * h, false, pruning);
        if (pruning) {
          if (Math.abs(dSuper) > superReach) continue;
          superN = field.specialise(null, superSpan, colors, superList, superDec);
        }
        const bz1 = Math.min(nbz, (sz + 1) * SUPER);
        const by1 = Math.min(nby, (sy + 1) * SUPER);
        const bx1 = Math.min(nbx, (sx + 1) * SUPER);
        for (let bz = sz * SUPER; bz < bz1; bz++)
          for (let by = sy * SUPER; by < by1; by++)
            for (let bx = sx * SUPER; bx < bx1; bx++) {
              const gx0 = bx * SDF_BRICK;
              const gy0 = by * SDF_BRICK;
              const gz0 = bz * SDF_BRICK;
              if (pruning) {
                const hb = SDF_BRICK * 0.5;
                const dBrick = field.run(superList, superN, g.originX + (gx0 + hb) * h, g.originY + (gy0 + hb) * h, g.originZ + (gz0 + hb) * h, false, true);
                if (Math.abs(dBrick) > brickReach) continue;
                n = field.specialise(superDec, brickSpan, colors, list, dec);
              } else {
                list.set(field.full);
              }
              sampledBricks++;
              brickRecords += n;
              // Inside is positive below, as in surfaceNets.ts: v = −d.
              let inside = 0;
              for (let lz = 0; lz < S1; lz++) {
                const pz = g.originZ + (gz0 + lz) * h;
                for (let ly = 0; ly < S1; ly++) {
                  const py = g.originY + (gy0 + ly) * h;
                  for (let lx = 0; lx < S1; lx++) {
                    const v = -f(g.originX + (gx0 + lx) * h, py, pz);
                    samples[lx + S1 * (ly + S1 * lz)] = v;
                    if (v > 0) inside++;
                  }
                }
              }
              if (inside === 0 || inside === S1 * S1 * S1) continue;

              const b = bx + nbx * (by + nby * bz);
              const sb = surfaceBricks++;
              slot[b] = sb;
              if (!s.vertexOf[sb]) {
                s.vertexOf[sb] = new Int32Array(CELLS);
                s.edgeBits[sb] = new Uint8Array(CELLS);
              }
              const vertexOf = s.vertexOf[sb];
              const edgeBits = s.edgeBits[sb];
              vertexOf.fill(-1);
              edgeBits.fill(0);

              for (let lz = 0; lz < SDF_BRICK; lz++) {
                const cz = gz0 + lz;
                if (cz >= g.nz) break;
                for (let ly = 0; ly < SDF_BRICK; ly++) {
                  const cy = gy0 + ly;
                  if (cy >= g.ny) break;
                  for (let lx = 0; lx < SDF_BRICK; lx++) {
                    const cx = gx0 + lx;
                    if (cx >= g.nx) break;
                    let mask = 0;
                    for (let c = 0; c < 8; c++) {
                      const v = samples[lx + (c & 1) + S1 * (ly + ((c >> 1) & 1) + S1 * (lz + (c >> 2)))];
                      corner[c] = v;
                      if (v > 0) mask |= 1 << c;
                    }
                    const cellIndex = lx + SDF_BRICK * (ly + SDF_BRICK * lz);
                    edgeBits[cellIndex] =
                      (mask & 1) | (((mask ^ (mask >> 1)) & 1) << 1) | (((mask ^ (mask >> 2)) & 1) << 2) | (((mask ^ (mask >> 4)) & 1) << 3);
                    if (mask === 0 || mask === 255 || vertices >= maxVertices) continue;

                    let ox = 0, oy = 0, oz = 0, crossings = 0;
                    for (let k = 0; k < 12; k++) {
                      const [ca, cb, axis] = EDGES[k];
                      const va = corner[ca];
                      const vb = corner[cb];
                      if (va > 0 === vb > 0) continue;
                      const mu = va / (va - vb);
                      const ax = ca & 1, ay = (ca >> 1) & 1, az = ca >> 2;
                      ox += axis === 0 ? mu : ax;
                      oy += axis === 1 ? mu : ay;
                      oz += axis === 2 ? mu : az;
                      crossings++;
                    }
                    const x0 = g.originX + cx * h, y0 = g.originY + cy * h, z0 = g.originZ + cz * h;
                    let vx = x0 + (ox / crossings) * h;
                    let vy = y0 + (oy / crossings) * h;
                    let vz = z0 + (oz / crossings) * h;

                    // One Newton step onto the surface, kept inside the cell.
                    const d = f(vx, vy, vz);
                    gradientAt(vx, vy, vz);
                    const len2 = grad[0] * grad[0] + grad[1] * grad[1] + grad[2] * grad[2];
                    if (len2 > 1e-24) {
                      // grad is 4e·∇f, so ∇f / |∇f|² = grad · 4e / |grad|².
                      const step = (d * 4 * e) / len2;
                      vx = Math.min(x0 + h, Math.max(x0, vx - step * grad[0]));
                      vy = Math.min(y0 + h, Math.max(y0, vy - step * grad[1]));
                      vz = Math.min(z0 + h, Math.max(z0, vz - step * grad[2]));
                    }
                    gradientAt(vx, vy, vz);
                    let nl = Math.sqrt(grad[0] * grad[0] + grad[1] * grad[1] + grad[2] * grad[2]);
                    let nx = 0, ny = 1, nz = 0;
                    if (nl > 1e-12) {
                      nl = 1 / nl;
                      nx = grad[0] * nl;
                      ny = grad[1] * nl;
                      nz = grad[2] * nl;
                    }

                    const o = vertices * 3;
                    if (o + 3 > s.position.length) {
                      s.position = growFloat(s.position, o + 3);
                      s.normal = growFloat(s.normal, o + 3);
                      s.color = growFloat(s.color, o + 3);
                    }
                    s.position[o] = vx;
                    s.position[o + 1] = vy;
                    s.position[o + 2] = vz;
                    s.normal[o] = nx;
                    s.normal[o + 1] = ny;
                    s.normal[o + 2] = nz;
                    if (colors) {
                      field.run(list, n, vx, vy, vz, true, false, rgb);
                      s.color[o] = rgb[0];
                      s.color[o + 1] = rgb[1];
                      s.color[o + 2] = rgb[2];
                    }
                    vertexOf[cellIndex] = vertices++;
                  }
                }
              }
            }
      }
  lastSdfTreeMeshStats.sampledBricks = sampledBricks;
  lastSdfTreeMeshStats.totalBricks = brickCount;
  lastSdfTreeMeshStats.records = field.count;
  lastSdfTreeMeshStats.meanBrickRecords = sampledBricks ? brickRecords / sampledBricks : 0;

  // Faces: every crossed grid edge joins the four cells around it.
  let indices = 0;
  const maxIndices = job.maxIndices;
  const vertexAt = (cx: number, cy: number, cz: number): number => {
    if (cx < 0 || cy < 0 || cz < 0) return -1;
    const sb = slot[(cx >> 3) + nbx * ((cy >> 3) + nby * (cz >> 3))];
    if (sb < 0) return -1;
    return s.vertexOf[sb][(cx & 7) + SDF_BRICK * ((cy & 7) + SDF_BRICK * (cz & 7))];
  };
  const quad = (v0: number, v1: number, v2: number, v3: number) => {
    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0 || indices + 6 > maxIndices) return;
    if (indices + 6 > s.index.length) s.index = growIndex(s.index, indices + 6);
    const ix = s.index;
    ix[indices] = v0;
    ix[indices + 1] = v1;
    ix[indices + 2] = v2;
    ix[indices + 3] = v0;
    ix[indices + 4] = v2;
    ix[indices + 5] = v3;
    indices += 6;
  };
  for (let b = 0; b < brickCount; b++) {
    const sb = slot[b];
    if (sb < 0) continue;
    const bx = b % nbx;
    const by = Math.floor(b / nbx) % nby;
    const bz = Math.floor(b / (nbx * nby));
    const edgeBits = s.edgeBits[sb];
    for (let lz = 0; lz < SDF_BRICK; lz++)
      for (let ly = 0; ly < SDF_BRICK; ly++)
        for (let lx = 0; lx < SDF_BRICK; lx++) {
          const bits = edgeBits[lx + SDF_BRICK * (ly + SDF_BRICK * lz)];
          if (bits < 2) continue;
          const cx = bx * SDF_BRICK + lx;
          const cy = by * SDF_BRICK + ly;
          const cz = bz * SDF_BRICK + lz;
          const inside = (bits & 1) === 1;
          // Winding: counter-clockwise seen from outside.
          if (bits & 2) {
            const a = vertexAt(cx, cy - 1, cz - 1), c = vertexAt(cx, cy, cz - 1), d = vertexAt(cx, cy, cz), q = vertexAt(cx, cy - 1, cz);
            if (inside) quad(a, c, d, q);
            else quad(a, q, d, c);
          }
          if (bits & 4) {
            const a = vertexAt(cx - 1, cy, cz - 1), c = vertexAt(cx - 1, cy, cz), d = vertexAt(cx, cy, cz), q = vertexAt(cx, cy, cz - 1);
            if (inside) quad(a, c, d, q);
            else quad(a, q, d, c);
          }
          if (bits & 8) {
            const a = vertexAt(cx - 1, cy - 1, cz), c = vertexAt(cx, cy - 1, cz), d = vertexAt(cx, cy, cz), q = vertexAt(cx - 1, cy, cz);
            if (inside) quad(a, c, d, q);
            else quad(a, q, d, c);
          }
        }
  }
  return { vertices, indices };
}
