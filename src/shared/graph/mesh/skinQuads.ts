import * as THREE from "three";
import { createQuadSphere, type PolyMesh } from "../quadMesh";
import { convexHull } from "./modelingAlgos";
import { catmullClarkQuadMesh } from "./subdivide";
import type { SkinWeights } from "../ik/skinning";

/*
 * Skin Graph, phase 2 of docs/skin-graph-plan.md: the quad cage of a skeleton
 * whose joints carry radii, the way Blender's Skin modifier and Dust3D build
 * it. Catmull-Clark of the cage is the smooth body.
 *
 *  - The tree is cut into chains: runs of degree-2 joints between "node"
 *    joints (an end, degree 1, or a junction, degree 3+).
 *  - A chain is a tube of rings, `sides` vertices each, oriented by parallel
 *    transport (no twist of its own); when both of its ends are fixed by
 *    junctions, the twist between them is spread evenly along the rings.
 *  - An end is closed by a cap (a quad, a quad fan or an n-gon), round caps
 *    with one smaller ring past the joint so subdivision makes a dome.
 *  - A junction places one ring on each of its bones a little way out, takes
 *    the convex hull of all those rings, drops the hull faces lying on a
 *    single ring (they are the openings the chains join through) and pairs
 *    the remaining triangles into quads. The rings' vertices are the chains'
 *    first rings — shared indices, nothing to weld afterwards. A ring the
 *    hull swallows slides out along its branch, past its first joints if it
 *    has to (an elephant's leg leaves a body fatter than its thigh is long):
 *    the joints it passes are inside the body, and the branch's tube starts
 *    at the ring.
 *
 * Skin weights come with the cage, by construction (phase 3): bone i is the
 * segment parents[i] -> i, as in ik/skinning.ts. A ring on a bone belongs to
 * it; a ring at a joint between two bones is shared half and half, and so is
 * a junction's ring on a child bone, with the bone the junction rides. Caps
 * follow their end ring. Subdividing the cage blends these linearly.
 */

export type SkinCap = "round" | "flat";

export interface SkinQuadOptions {
  /** Vertices per ring, 3..16. */
  sides: number;
  cap: SkinCap;
  /**
   * Grow the cage so its Catmull-Clark limit, not the cage itself, has the
   * joints' radii (a subdivided square ring is about 0.7 times its corners).
   */
  fitLimit: boolean;
}

/** Bone and weight pairs of one vertex, summing to 1. */
export type BoneWeights = [number, number][];

export interface SkinQuadResult {
  mesh: PolyMesh;
  /** Per cage vertex. */
  weights: BoneWeights[];
  /** Junctions the hull could not open cleanly, for the node's status. */
  warnings: string[];
}

type V3 = THREE.Vector3;

/** Flat ends under subdivision: how far past the joint the face sits, and how far its holding loop is inset, both relative to the radius. */
const FLAT_LIP = 0.12;
const FLAT_INSET = 0.12;

/** Most of a bone between two junctions that one of them may take for its ring. */
const STRETCH = 0.7;

/** How far outside a junction, relative to its own radius, a joint its ring slid past may lie and still be covered. */
const BARE_REACH = 0.5;

/** How far out, relative to the corner radius, Catmull-Clark's limit of a regular ring lies (mean of corner and edge). */
export function ringLimitFactor(sides: number): number {
  // Uniform cubic B-spline of a regular polygon: at a corner (1, 4, 1) / 6, mid-edge (1, 23, 23, 1) / 48.
  const corner = (2 * Math.cos((2 * Math.PI) / sides) + 4) / 6;
  const edge = (46 * Math.cos(Math.PI / sides) + 2 * Math.cos((3 * Math.PI) / sides)) / 48;
  return (corner + edge) / 2;
}

/** A joint closer to the mirror plane than this share of its radius sits on it: its twin would be the same ball again. */
export const MIRROR_WELD = 0.5;

const reflectX = (p: V3) => new THREE.Vector3(-p.x, p.y, p.z);

/**
 * The skeleton made symmetric across X = 0, as the SDF output does it: every
 * joint folded onto +X, then each joint off the plane gets a mirrored twin
 * (its bone to a twin parent, or to the shared parent if that one is on the
 * plane). A joint nearly on the plane (MIRROR_WELD) is put on it, so a spine
 * drawn by hand is one spine and not two inside each other; not when its
 * parent has a twin, though, or the twin's limb would lose its end.
 * `source[i]` is the original joint that joint i comes from.
 */
export function mirrorSkeletonX(
  points: readonly V3[],
  parents: readonly number[],
  radii: readonly number[],
  eps = 1e-5,
): { points: V3[]; parents: number[]; radii: number[]; source: number[] } {
  const n = points.length;
  const outPoints = points.map((p) => new THREE.Vector3(Math.abs(p.x), p.y, p.z));
  const outParents = [...parents];
  const outRadii = [...radii];
  const source = points.map((_p, i) => i);
  const near = (i: number) => outPoints[i].x <= Math.max(eps, (radii[i] ?? 0) * MIRROR_WELD);
  /** On the plane: near it, and so is every joint up to the root. */
  const central = (i: number) => {
    let j = i;
    for (let guard = 0; guard <= n; guard++) {
      if (!near(j)) return false;
      const parent = parents[j];
      if (parent === undefined || parent < 0 || parent >= n || parent === j) return true;
      j = parent;
    }
    return true;
  };
  const twin = new Map<number, number>();
  const onPlane = outPoints.map((_p, i) => central(i));
  outPoints.forEach((p, i) => {
    if (onPlane[i]) p.x = 0;
    else twin.set(i, n + twin.size);
  });
  twin.forEach((_t, i) => {
    outPoints.push(reflectX(outPoints[i]));
    const parent = parents[i];
    outParents.push(parent < 0 ? -1 : (twin.get(parent) ?? parent));
    outRadii.push(radii[i]);
    source.push(i);
  });
  return { points: outPoints, parents: outParents, radii: outRadii, source };
}

/** A unit vector perpendicular to `t`, chosen the same way every time. */
function anyPerpendicular(t: V3): V3 {
  const ref = Math.abs(t.z) < 0.9 ? new THREE.Vector3(0, 0, 1) : new THREE.Vector3(1, 0, 0);
  return ref.sub(t.clone().multiplyScalar(ref.dot(t))).normalize();
}

/** `v` with its component along unit `t` removed, normalised; null if nothing is left. */
function perpendicularPart(v: V3, t: V3): V3 | null {
  const p = v.clone().sub(t.clone().multiplyScalar(v.dot(t)));
  return p.lengthSq() > 1e-12 ? p.normalize() : null;
}

/** Ring points: `sides` around `t` (counter-clockwise seen from +t), the first half a step past `n`. */
function ringPoints(center: V3, t: V3, n: V3, radius: number, sides: number): V3[] {
  const b = t.clone().cross(n);
  const out: V3[] = [];
  for (let k = 0; k < sides; k++) {
    const a = ((2 * k + 1) * Math.PI) / sides;
    out.push(center.clone().addScaledVector(n, Math.cos(a) * radius).addScaledVector(b, Math.sin(a) * radius));
  }
  return out;
}

class Builder {
  positions: [number, number, number][] = [];
  faces: number[][] = [];
  weights: BoneWeights[] = [];
  add(p: V3, w: BoneWeights): number {
    this.positions.push([p.x, p.y, p.z]);
    this.weights.push(w);
    return this.positions.length - 1;
  }
  at(i: number): V3 {
    const p = this.positions[i];
    return new THREE.Vector3(p[0], p[1], p[2]);
  }
}

// ------------------------------------------------------------- junctions

interface JunctionRing {
  /** Global vertex ids, counter-clockwise around `t` (pointing away from the junction). */
  ids: number[];
  center: V3;
  t: V3;
  n: V3;
  /** Its radius, as placed. */
  r: number;
  /** Its distance from the junction along the branch. */
  d: number;
  /** Joints of the branch the ring slid past (0: it sits on the first bone). */
  skip: number;
}

interface LocalRing {
  nb: number;
  /** The branch from the junction: joints [junction, nb, ...] up to an end or another junction, and arc length at each. */
  path: number[];
  arc: number[];
  /** First bone's direction (which way the branch leaves). */
  dir: V3;
  /** Distance of the ring from the joint along the branch, and the farthest it may go. */
  d: number;
  maxD: number;
  /** Toward another junction: how far it may go once stuck at maxD, on the room the other can spare. */
  stretchD: number;
  n: V3;
}

/** Where along a branch a ring at arc length `d` sits: the bone it is on (index into path), its centre, tangent and the joint radii's blend there. */
function alongBranch(points: readonly V3[], r: LocalRing, d: number): { seg: number; center: V3; t: V3; f: number } {
  let seg = 0;
  while (seg < r.path.length - 2 && d > r.arc[seg + 1]) seg++;
  const a = points[r.path[seg]];
  const b = points[r.path[seg + 1]];
  const len = r.arc[seg + 1] - r.arc[seg];
  const f = len > 1e-12 ? Math.min(1, Math.max(0, (d - r.arc[seg]) / len)) : 0;
  return { seg, center: a.clone().lerp(b, f), t: b.clone().sub(a).normalize(), f };
}

/**
 * The hull of the rings with their own caps removed, checked to be a surface
 * whose only border is the rings. `bad` lists the rings that fail it.
 */
function junctionHull(points: V3[], ringOf: number[], ringCount: number, sides: number): { faces: number[][]; bad: Set<number> } {
  const tris = convexHull(points.map((p) => [p.x, p.y, p.z]), false);
  const kept = tris.filter((f) => !(ringOf[f[0]] === ringOf[f[1]] && ringOf[f[1]] === ringOf[f[2]]));
  const bad = new Set<number>();
  const used = new Set<number>();
  const edgeUse = new Map<string, number>();
  const key = (a: number, b: number) => (a < b ? `${a}_${b}` : `${b}_${a}`);
  for (const f of kept) {
    for (let k = 0; k < 3; k++) {
      used.add(f[k]);
      const e = key(f[k], f[(k + 1) % 3]);
      edgeUse.set(e, (edgeUse.get(e) ?? 0) + 1);
    }
  }
  for (let r = 0; r < ringCount; r++) {
    for (let k = 0; k < sides; k++) {
      const a = r * sides + k;
      const b = r * sides + ((k + 1) % sides);
      if (!used.has(a) || edgeUse.get(key(a, b)) !== 1) bad.add(r);
    }
  }
  // Any other edge must join exactly two faces; a stray one is blamed on its rings.
  edgeUse.forEach((count, e) => {
    const [a, b] = e.split("_").map(Number);
    const ringEdge = ringOf[a] === ringOf[b] && ((a + 1 - b) % sides === 0 || (b + 1 - a) % sides === 0);
    if (!ringEdge && count !== 2) {
      bad.add(ringOf[a]);
      bad.add(ringOf[b]);
    }
  });
  return { faces: kept, bad };
}

function triNormal(points: V3[], f: number[]): V3 {
  const a = points[f[0]], b = points[f[1]], c = points[f[2]];
  return b.clone().sub(a).cross(c.clone().sub(a)).normalize();
}

function convexQuad(points: V3[], q: number[], normal: V3): boolean {
  for (let k = 0; k < 4; k++) {
    const a = points[q[k]], b = points[q[(k + 1) % 4]], c = points[q[(k + 2) % 4]];
    if (b.clone().sub(a).cross(c.clone().sub(b)).dot(normal) <= 0) return false;
  }
  return true;
}

/**
 * Greedy pairing of hull triangles into quads: flattest pairs first, never
 * across a ring edge (those are borders here anyway), only convex results.
 */
export function pairTriangles(points: V3[], tris: number[][], minDot = Math.cos((40 * Math.PI) / 180)): number[][] {
  const normals = tris.map((f) => triNormal(points, f));
  const byEdge = new Map<string, number>();
  tris.forEach((f, i) => {
    for (let k = 0; k < 3; k++) byEdge.set(`${f[k]}_${f[(k + 1) % 3]}`, i);
  });
  const candidates: { a: number; b: number; quad: number[]; score: number }[] = [];
  tris.forEach((f, i) => {
    for (let k = 0; k < 3; k++) {
      const x = f[k], y = f[(k + 1) % 3], z = f[(k + 2) % 3];
      const j = byEdge.get(`${y}_${x}`);
      if (j === undefined || j <= i) continue;
      const dot = normals[i].dot(normals[j]);
      if (dot < minDot) continue;
      const w = tris[j].find((v) => v !== x && v !== y)!;
      const quad = [y, z, x, w];
      const normal = normals[i].clone().add(normals[j]).normalize();
      if (!convexQuad(points, quad, normal)) continue;
      // Flat and square: favour normals that agree and diagonals of like length.
      const d1 = points[quad[0]].distanceTo(points[quad[2]]);
      const d2 = points[quad[1]].distanceTo(points[quad[3]]);
      const squareness = Math.min(d1, d2) / Math.max(d1, d2, 1e-12);
      candidates.push({ a: i, b: j, quad, score: dot + 0.5 * squareness });
    }
  });
  candidates.sort((p, q) => q.score - p.score);
  const taken = new Set<number>();
  const out: number[][] = [];
  for (const c of candidates) {
    if (taken.has(c.a) || taken.has(c.b)) continue;
    taken.add(c.a).add(c.b);
    out.push(c.quad);
  }
  tris.forEach((f, i) => {
    if (!taken.has(i)) out.push(f);
  });
  return out;
}

// ------------------------------------------------------------------ main

/**
 * The quad cage of a skeleton with radii. `parents[i]` is joint i's parent
 * (-1 for a root); bones are child-to-parent links.
 */
export function skinQuadCage(points: readonly V3[], parents: readonly number[], radii: readonly number[], options: SkinQuadOptions): SkinQuadResult {
  const sides = Math.max(3, Math.min(16, Math.round(options.sides)));
  const grow = options.fitLimit ? 1 / ringLimitFactor(sides) : 1;
  const warnings: string[] = [];
  const out = new Builder();
  const count = points.length;
  const radius = (i: number) => Math.max(1e-4, radii[i] ?? 0.1);

  const adj: number[][] = points.map(() => []);
  parents.forEach((p, i) => {
    if (p < 0 || p >= count || p === i) return;
    if (points[p].distanceToSquared(points[i]) < 1e-12) return;
    adj[i].push(p);
    adj[p].push(i);
  });
  const deg = (i: number) => adj[i].length;
  /** The bone joining joints a and b: the child's index. */
  const boneOf = (a: number, b: number) => (parents[a] === b ? a : b);
  /** Half and half between two bones, or all of one. */
  const shared = (a: number, b: number): BoneWeights => (a === b ? [[a, 1]] : [[a, 0.5], [b, 0.5]]);
  const dirTo = (a: number, b: number) => points[b].clone().sub(points[a]).normalize();

  // ---- lone joints: a ball each
  for (let i = 0; i < count; i++) {
    if (deg(i) !== 0) continue;
    const ball = createQuadSphere(radius(i) * (options.fitLimit ? 1.1 : 1), 2, "even_area");
    const base = out.positions.length;
    for (const p of ball.positions) out.add(new THREE.Vector3(p[0], p[1], p[2]).add(points[i]), [[i, 1]]);
    for (const f of ball.faces) out.faces.push(f.map((v) => v + base));
  }

  // ---- junctions
  const junctionRings = new Map<string, JunctionRing>();
  for (let j = 0; j < count; j++) {
    if (deg(j) < 3) continue;
    const rings: LocalRing[] = adj[j].map((nb) => {
      // The branch: through degree-2 joints to an end or another junction.
      const path = [j, nb];
      while (deg(path[path.length - 1]) === 2 && path.length <= count) {
        const here = path[path.length - 1];
        const prev = path[path.length - 2];
        path.push(adj[here][0] === prev ? adj[here][1] : adj[here][0]);
      }
      const arc = [0];
      for (let k = 1; k < path.length; k++) arc.push(arc[k - 1] + points[path[k - 1]].distanceTo(points[path[k]]));
      const total = arc[arc.length - 1];
      const lastBone = total - arc[arc.length - 2];
      // A ring may go most of the way to an end, but only half way to another
      // junction, which places its own ring on the branch from its side.
      // If that one needed more than its half (see below), what it left.
      const end = path[path.length - 1];
      const facing = junctionRings.get(`${end}>${path[path.length - 2]}`);
      const room = total * 0.9 - (facing?.d ?? 0);
      const maxD = deg(end) >= 3 ? Math.min(total * 0.45, room) : total - lastBone * 0.2;
      const stretchD = deg(end) >= 3 ? Math.max(maxD, Math.min(total * STRETCH, room)) : maxD;
      return { nb, path, arc, dir: dirTo(j, nb), d: Math.min(radius(j), maxD), maxD, stretchD, n: new THREE.Vector3() };
    });
    /** Two branches that are each other's image across X = 0. */
    const mirrored = (a: LocalRing, b: LocalRing) =>
      Math.abs(radius(a.nb) - radius(b.nb)) < 1e-6 && reflectX(points[a.nb]).distanceToSquared(points[b.nb]) < 1e-10;
    // Each ring's first axis leans toward the other bones, which lines its
    // edges up with the hull's and leaves fewer triangles to pair.
    const others = (r: LocalRing) => {
      const sum = new THREE.Vector3();
      rings.forEach((o) => {
        if (o !== r) sum.add(o.dir);
      });
      return sum;
    };
    /** The ring where it now sits on its branch: centre, axis, first direction, radius. */
    const placeRing = (r: LocalRing) => {
      const at = alongBranch(points, r, r.d);
      // Past the first bone the ring faces away from the junction rather than
      // along its bone: rings on parallel bones (an elephant's legs) would lie
      // in parallel planes, and two of those can't both stay open on a hull.
      if (at.seg > 0) {
        const radial = at.center.clone().sub(points[j]);
        if (radial.lengthSq() > 1e-12) at.t = radial.normalize();
      }
      r.n = perpendicularPart(others(r), at.t) ?? anyPerpendicular(at.t);
      const radiusThere = (radius(r.path[at.seg]) * (1 - at.f) + radius(r.path[at.seg + 1]) * at.f) * grow;
      return { ...at, radius: radiusThere };
    };
    // Rings in the junction; a bone too thin to stay on the hull of the others
    // (a T-rex arm on its chest) is let go of: its chain then starts inside the
    // body as a part of its own, capped (see buildChain).
    let active = [...rings];
    let points3: V3[] = [];
    let hull: { faces: number[][]; bad: Set<number> } = { faces: [], bad: new Set() };
    let ringOf: number[] = [];
    for (let round = 0; round <= rings.length && active.length >= 2; round++) {
      ringOf = active.flatMap((_r, ri) => Array.from({ length: sides }, () => ri));
      // Small steps: a ring stops just clear of the others, not well past them.
      for (let attempt = 0; attempt < 40; attempt++) {
        points3 = active.flatMap((r) => {
          const at = placeRing(r);
          return ringPoints(at.center, at.t, r.n, at.radius, sides);
        });
        hull = junctionHull(points3, ringOf, active.length, sides);
        if (hull.bad.size === 0) break;
        // A ring swallowed by the hull: slide it (and only it) further out along its bone.
        let moved = false;
        hull.bad.forEach((ri) => {
          const r = active[ri];
          if (r.d < r.maxD) {
            r.d = Math.min(r.maxD, r.d * 1.08 + 1e-4);
            moved = true;
          }
        });
        if (!moved) {
          // Two junctions close together (a T-rex's hips and chest): the half
          // bone may not clear the limbs beside it. Borrow from the other half.
          hull.bad.forEach((ri) => {
            const r = active[ri];
            if (r.maxD < r.stretchD) {
              r.maxD = Math.min(r.stretchD, r.maxD * 1.05);
              r.d = r.maxD;
              moved = true;
            }
          });
        }
        if (!moved) break;
      }
      if (hull.bad.size === 0) {
        // A ring may slide past a joint only if the junction covers that joint:
        // otherwise the hull has cut straight across (a neck and its mirror
        // image, one inside the other) and left it bare. Let go of that branch.
        const bare = active.filter((r) => {
          const passed = r.path.slice(1, placeRing(r).seg + 1);
          return passed.some((q) => hull.faces.some((f) => triNormal(points3, f).dot(points[q].clone().sub(points3[f[0]])) > radius(q) * BARE_REACH));
        });
        if (bare.length === 0) break;
        active = active.filter((r) => !bare.some((b) => b === r || mirrored(r, b)));
        // The others may have slid only to make room for it.
        active.forEach((r) => (r.d = Math.min(radius(j), r.maxD)));
        continue;
      }
      // Still swallowed at the end of its bone: drop the thinnest failing ring and try again.
      const thinnest = [...hull.bad].sort((x, y) => radius(active[x].nb) - radius(active[y].nb))[0];
      // Its mirror image goes with it, or a symmetric body would come out lopsided.
      const gone = active[thinnest];
      active = active.filter((r, ri) => ri !== thinnest && !(hull.bad.has(ri) && mirrored(r, gone)));
    }
    if (active.length < 2) {
      // Nothing left to join: every bone leaves the joint as a part of its own.
      continue;
    }
    if (hull.bad.size > 0) warnings.push(`Junction at joint ${j + 1}: bones too close together for a clean quad junction`);
    const base = out.positions.length;
    const placed = active.map((r) => placeRing(r));
    // On its first bone a ring shares it with the bone the junction rides; further out it is the bone it sits on.
    const ringWeights = active.map((r, ri): BoneWeights =>
      placed[ri].seg === 0 ? shared(boneOf(j, r.nb), j) : [[boneOf(r.path[placed[ri].seg], r.path[placed[ri].seg + 1]), 1]],
    );
    points3.forEach((p, k) => out.add(p, ringWeights[ringOf[k]]));
    active.forEach((r, ri) => {
      junctionRings.set(`${j}>${r.nb}`, {
        ids: Array.from({ length: sides }, (_v, k) => base + ri * sides + k),
        center: placed[ri].center,
        t: placed[ri].t,
        n: r.n.clone(),
        r: placed[ri].radius,
        d: r.d,
        skip: placed[ri].seg,
      });
    });
    for (const f of pairTriangles(points3, hull.faces)) out.faces.push(f.map((v) => v + base));
  }

  // ---- chains
  const walked = new Set<string>();
  for (let start = 0; start < count; start++) {
    if (deg(start) === 0 || deg(start) === 2) continue;
    for (const first of adj[start]) {
      if (walked.has(`${start}>${first}`)) continue;
      const chain = [start, first];
      // (The bound only guards against a parents list that loops.)
      while (deg(chain[chain.length - 1]) === 2 && chain.length <= count) {
        const here = chain[chain.length - 1];
        const prev = chain[chain.length - 2];
        chain.push(adj[here][0] === prev ? adj[here][1] : adj[here][0]);
      }
      walked.add(`${start}>${first}`);
      walked.add(`${chain[chain.length - 1]}>${chain[chain.length - 2]}`);
      buildChain(chain);
    }
  }

  function buildChain(chain: number[]): void {
    const m = chain.length - 1;
    const first = chain[0];
    const last = chain[m];
    const startRing = deg(first) >= 3 ? junctionRings.get(`${first}>${chain[1]}`) : undefined;
    const endRing = deg(last) >= 3 ? junctionRings.get(`${last}>${chain[m - 1]}`) : undefined;

    interface Station {
      center: V3;
      t: V3;
      r: number;
      ids?: number[];
      w: BoneWeights;
    }
    const stations: Station[] = [];
    const jointStation = (k: number): Station => {
      const j = chain[k];
      const tIn = k > 0 ? dirTo(chain[k - 1], j) : null;
      const tOut = k < m ? dirTo(j, chain[k + 1]) : null;
      let t = tIn && tOut ? tIn.clone().add(tOut) : (tIn ?? tOut)!.clone();
      if (t.lengthSq() < 1e-10) t = (tIn ?? tOut)!.clone();
      if (deg(j) >= 3) {
        // A junction this chain was let go of: start (or end) inside it at the bone's own thickness.
        const other = k === 0 ? chain[1] : chain[k - 1];
        return { center: points[j].clone(), t: t.normalize(), r: Math.min(radius(j), radius(other)) * grow, w: shared(boneOf(j, other), j) };
      }
      const w = shared(k > 0 ? boneOf(chain[k - 1], j) : boneOf(j, chain[1]), k < m ? boneOf(j, chain[k + 1]) : boneOf(chain[k - 1], j));
      return { center: points[j].clone(), t: t.normalize(), r: radius(j) * grow, w };
    };
    stations.push(startRing ? { center: startRing.center, t: startRing.t, r: startRing.r, ids: startRing.ids, w: [] } : jointStation(0));
    // Joints a junction's ring slid past are inside that junction: the tube starts (or ends) at the ring.
    const kStart = 1 + (startRing?.skip ?? 0);
    const kEnd = endRing ? m - endRing.skip : m;
    for (let k = kStart; k <= kEnd; k++) {
      const next: Station = k === kEnd && endRing
        ? { center: endRing.center, t: endRing.t.clone().negate(), r: endRing.r, ids: [...endRing.ids].reverse(), w: [] }
        : jointStation(k);
      // Rings between stations on a long bone, so the tube keeps its shape through subdivision.
      const prev = stations[stations.length - 1];
      const from = prev.center;
      const span = next.center.distanceTo(from);
      const rFrom = prev.r;
      const rTo = next.r;
      const extra = Math.min(16, Math.max(0, Math.ceil(span / (rFrom + rTo)) - 1));
      const along = next.center.clone().sub(from).normalize();
      const bone: BoneWeights = [[boneOf(chain[k - 1], chain[k]), 1]];
      for (let e = 1; e <= extra; e++) {
        const f = e / (extra + 1);
        stations.push({ center: from.clone().lerp(next.center, f), t: along.clone(), r: rFrom + (rTo - rFrom) * f, w: bone });
      }
      stations.push(next);
    }

    // Frames: parallel transport from the start, any twist the end imposes spread by arc length.
    const normals: V3[] = [startRing ? startRing.n.clone() : anyPerpendicular(stations[0].t)];
    for (let s = 1; s < stations.length; s++) {
      const q = new THREE.Quaternion().setFromUnitVectors(stations[s - 1].t, stations[s].t);
      normals.push(perpendicularPart(normals[s - 1].clone().applyQuaternion(q), stations[s].t) ?? anyPerpendicular(stations[s].t));
    }
    if (endRing) {
      const s = stations.length - 1;
      const t = stations[s].t;
      const want = endRing.n;
      const twist = Math.atan2(normals[s].clone().cross(want).dot(t), normals[s].dot(want));
      const arc = [0];
      for (let i = 1; i < stations.length; i++) arc.push(arc[i - 1] + stations[i].center.distanceTo(stations[i - 1].center));
      const total = arc[arc.length - 1] || 1;
      normals.forEach((n, i) => n.applyAxisAngle(stations[i].t, (twist * arc[i]) / total));
    }

    const ringIds = stations.map((st, i) => st.ids ?? ringPoints(st.center, st.t, normals[i], st.r, sides).map((p) => out.add(p, st.w)));
    for (let i = 0; i + 1 < ringIds.length; i++) bridge(ringIds[i], ringIds[i + 1]);

    if (!startRing) cap(ringIds[0], stations[0], normals[0], true);
    if (!endRing) cap(ringIds[ringIds.length - 1], stations[stations.length - 1], normals[normals.length - 1], false);
  }

  /** Quads between two rings ordered the same way round, at the cyclic shift that pairs them closest. */
  function bridge(a: number[], b: number[]): void {
    let best = 0;
    let bestCost = Infinity;
    for (let o = 0; o < sides; o++) {
      let cost = 0;
      for (let i = 0; i < sides; i++) cost += out.at(a[i]).distanceToSquared(out.at(b[(i + o) % sides]));
      if (cost < bestCost) {
        bestCost = cost;
        best = o;
      }
    }
    for (let i = 0; i < sides; i++) {
      const i1 = (i + 1) % sides;
      out.faces.push([a[i], a[i1], b[(i1 + best) % sides], b[(i + best) % sides]]);
    }
  }

  /** Close an end ring; `atStart` means the outside is against the chain's direction. */
  function cap(ring: number[], st: { center: V3; t: V3; r: number; w: BoneWeights }, n: V3, atStart: boolean): void {
    const outward = atStart ? st.t.clone().negate() : st.t.clone();
    let rim = ring;
    let center = st.center.clone();
    if (options.cap === "round") {
      center = st.center.clone().addScaledVector(outward, st.r * 0.6 / grow);
      const tip = ringPoints(center, st.t, n, st.r * 0.7, sides).map((p) => out.add(p, st.w));
      if (atStart) bridge(tip, ring);
      else bridge(ring, tip);
      rim = tip;
    } else if (options.fitLimit) {
      // Flat under subdivision: a bare n-gon on the end ring melts into a
      // dome (or a point, with 4 sides). Two holding loops keep it flat: a
      // ring a little past the joint at full radius, then an inset ring in
      // the same plane; the cap closes the inset ring, so it is planar.
      center = st.center.clone().addScaledVector(outward, (st.r * FLAT_LIP) / grow);
      const edge = ringPoints(center, st.t, n, st.r, sides).map((p) => out.add(p, st.w));
      const inset = ringPoints(center, st.t, n, st.r * (1 - FLAT_INSET), sides).map((p) => out.add(p, st.w));
      if (atStart) {
        bridge(edge, ring);
        bridge(inset, edge);
      } else {
        bridge(ring, edge);
        bridge(edge, inset);
      }
      rim = inset;
    }
    // Seen from outside the ring must run counter-clockwise.
    const loop = atStart ? [...rim].reverse() : rim;
    if (sides === 4 || sides % 2 === 1) {
      out.faces.push(loop);
      return;
    }
    const pole = out.add(center.addScaledVector(outward, options.cap === "round" ? st.r * 0.2 : 0), st.w);
    for (let k = 0; k < sides; k += 2) out.faces.push([loop[k], loop[k + 1], loop[(k + 2) % sides], pole]);
  }

  return { mesh: { positions: out.positions, faces: out.faces, shading: "smooth" }, weights: out.weights, warnings };
}

// ---------------------------------------------------------------- weights

/**
 * Cage weights carried through `levels` of Catmull-Clark. Its rules are
 * linear in what the vertices hold and its output order depends on the faces
 * alone, so the weights are subdivided as positions three bones at a time.
 */
export function subdivideWeights(cage: PolyMesh, weights: readonly BoneWeights[], levels: number): BoneWeights[] {
  if (levels <= 0) return weights.map((w) => w.map(([b, x]) => [b, x] as [number, number]));
  const bones = [...new Set(weights.flatMap((w) => w.map(([b]) => b)))].sort((a, b) => a - b);
  const column = new Map(bones.map((b, c) => [b, c]));
  const V = cage.positions.length;
  const dense = new Float64Array(V * bones.length);
  weights.forEach((w, v) => w.forEach(([b, x]) => (dense[v * bones.length + column.get(b)!] += x)));
  let out: BoneWeights[] | null = null;
  for (let c0 = 0; c0 < bones.length; c0 += 3) {
    const value = (v: number, c: number) => (c < bones.length ? dense[v * bones.length + c] : 0);
    const proxy: PolyMesh = {
      positions: cage.positions.map((_p, v) => [value(v, c0), value(v, c0 + 1), value(v, c0 + 2)]),
      faces: cage.faces,
    };
    const smooth = catmullClarkQuadMesh(proxy, levels).positions;
    out ??= smooth.map(() => []);
    smooth.forEach((p, v) => {
      for (let k = 0; k < 3 && c0 + k < bones.length; k++) if (p[k] > 1e-6) out![v].push([bones[c0 + k], p[k]]);
    });
  }
  return out ?? [];
}

/**
 * Per-vertex SkinWeights for a geometry made from the mesh the weights belong
 * to: `vertexOf[i]` is the mesh vertex of geometry vertex i (polyVertexOf).
 * The heaviest `influences` bones are kept and renormalised.
 */
export function packSkinWeights(weights: readonly BoneWeights[], vertexOf: ArrayLike<number>, influences: number): SkinWeights {
  const count = vertexOf.length;
  const indices = new Uint16Array(count * influences);
  const values = new Float32Array(count * influences);
  for (let i = 0; i < count; i++) {
    const w = [...(weights[vertexOf[i]] ?? [])].sort((a, b) => b[1] - a[1]).slice(0, influences);
    const total = w.reduce((sum, [, x]) => sum + x, 0);
    w.forEach(([b, x], k) => {
      indices[i * influences + k] = b;
      values[i * influences + k] = total > 0 ? x / total : 0;
    });
  }
  return { influences, indices, weights: values };
}
