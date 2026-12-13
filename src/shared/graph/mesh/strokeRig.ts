import * as THREE from "three";
import type { GreaseStroke } from "../nodes/greasePencil";
import { simplifyTube, strokeMode, tubeSamples, type TubeSample } from "./strokeSdf";

/*
 * The clay's skeleton, from the strokes (docs/claypencil-plan.md §5): what
 * the Strokes to SDF node's Rig output publishes and Make Skeleton copies
 * into a Skeleton node, for a Skin to pose the clay with.
 *
 * - A tube is a chain of joints along the stroke, simplified, at most
 *   MAX_CHAIN joints (an arm: shoulder, elbow, wrist; a short stroke: two).
 * - A fill, or a run of lofts, is one joint at its centre (a body, a head).
 * - A stroke that starts on or in something drawn before it hangs from it:
 *   its first joint's parent is the nearest joint of that shape. Drawn the
 *   other way (towards the body), the chain is turned round so its root is
 *   the attached end.
 * - Carve strokes, and strokes too short to bend (a dot, a glint: shorter
 *   than SHORT radii), make no joints: their clay follows the nearest bone.
 */

const MAX_CHAIN = 5;
/** A tube shorter than this many of its radii is a blob, not a limb. */
const SHORT = 3;
/** A chain end within this many radii (its own plus the shape's) of a shape attaches to it. */
const REACH = 1.5;

export interface StrokeRig {
  points: THREE.Vector3[];
  parents: number[];
  names: string[];
}

/** A shape already rigged, to hang later strokes from. */
interface Body {
  joints: number[];
  /** Distance from a point to the shape's surface, roughly (≤ 0 inside). */
  gap: (p: THREE.Vector3) => number;
}

/** `n` samples evenly along the polyline (by length), radii interpolated. */
function resampleChain(samples: readonly TubeSample[], n: number): TubeSample[] {
  const at = [0];
  for (let i = 1; i < samples.length; i++) at.push(at[i - 1] + samples[i].p.distanceTo(samples[i - 1].p));
  const total = at[at.length - 1];
  if (total <= 0) return [samples[0]];
  const out: TubeSample[] = [];
  let seg = 1;
  for (let k = 0; k < n; k++) {
    const s = (total * k) / (n - 1);
    while (seg < samples.length - 1 && at[seg] < s) seg++;
    const span = at[seg] - at[seg - 1];
    const t = span > 0 ? Math.min(1, Math.max(0, (s - at[seg - 1]) / span)) : 0;
    const a = samples[seg - 1], b = samples[seg];
    out.push({ p: a.p.clone().lerp(b.p, t), r: a.r + (b.r - a.r) * t });
  }
  return out;
}

/** A tube's joints: simplified, then at most MAX_CHAIN, evenly spread. */
export function chainJoints(stroke: GreaseStroke, radiusScale: number): TubeSample[] {
  const samples = tubeSamples(stroke, radiusScale);
  if (samples.length <= 1) return samples;
  // Joints only where the stroke bends a lot: a joint per wiggle is no use to a pose.
  const kept = simplifyTube(samples, 2.0);
  return kept.length > MAX_CHAIN ? resampleChain(samples, MAX_CHAIN) : kept;
}

/**
 * Gap from a point to a filled outline: in the outline's plane, negative
 * inside it (by the distance to the edge), positive outside; the distance
 * off the plane counts too, less the fill's thickness (about its inradius).
 */
function outlineGap(outline: readonly THREE.Vector3[]): (p: THREE.Vector3) => number {
  const centre = outline.reduce((c, q) => c.add(q), new THREE.Vector3()).divideScalar(outline.length);
  const w = new THREE.Vector3();
  for (let i = 0; i < outline.length; i++) {
    const a = outline[i], b = outline[(i + 1) % outline.length];
    w.x += (a.y - b.y) * (a.z + b.z);
    w.y += (a.z - b.z) * (a.x + b.x);
    w.z += (a.x - b.x) * (a.y + b.y);
  }
  if (w.lengthSq() < 1e-18) w.set(0, 0, 1);
  w.normalize();
  const u = new THREE.Vector3().crossVectors(w, Math.abs(w.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0)).normalize();
  const v = new THREE.Vector3().crossVectors(w, u);
  const ring = outline.map((q) => {
    const d = q.clone().sub(centre);
    return [d.dot(u), d.dot(v)] as const;
  });
  // Thickness of the puffed fill: about its inradius, the centre's distance to the edge.
  const edge = (x: number, y: number) => {
    let best = Infinity;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [ax, ay] = ring[j], [bx, by] = ring[i];
      const ex = bx - ax, ey = by - ay;
      const len2 = ex * ex + ey * ey;
      const t = len2 > 0 ? Math.min(1, Math.max(0, ((x - ax) * ex + (y - ay) * ey) / len2)) : 0;
      best = Math.min(best, Math.hypot(x - ax - ex * t, y - ay - ey * t));
    }
    return best;
  };
  const thickness = edge(0, 0);
  return (p) => {
    const d = p.clone().sub(centre);
    const x = d.dot(u), y = d.dot(v), off = Math.abs(d.dot(w));
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [ax, ay] = ring[j], [bx, by] = ring[i];
      if (ay > y !== by > y && x < ax + ((y - ay) * (bx - ax)) / (by - ay)) inside = !inside;
    }
    const inPlane = inside ? -edge(x, y) : edge(x, y);
    return Math.max(inPlane, off - thickness);
  };
}

/** Distance from p to segment ab. */
function segmentDistance(p: THREE.Vector3, a: THREE.Vector3, b: THREE.Vector3): number {
  const ab = b.clone().sub(a);
  const len2 = ab.lengthSq();
  const t = len2 > 0 ? Math.min(1, Math.max(0, p.clone().sub(a).dot(ab) / len2)) : 0;
  return p.distanceTo(a.clone().addScaledVector(ab, t));
}

export function strokesRig(strokes: readonly GreaseStroke[], radiusScale = 1): StrokeRig {
  const points: THREE.Vector3[] = [];
  const parents: number[] = [];
  const names: string[] = [];
  const bodies: Body[] = [];

  /** The shape a point touches (nearest surface within `reach`), and its joint nearest that point. */
  const attach = (p: THREE.Vector3, reach: number): { joint: number; gap: number } | null => {
    let best: { joint: number; gap: number } | null = null;
    for (const b of bodies) {
      const gap = b.gap(p);
      if (gap > reach || (best && gap >= best.gap)) continue;
      let joint = b.joints[0];
      for (const j of b.joints) if (points[j].distanceTo(p) < points[joint].distanceTo(p)) joint = j;
      best = { joint, gap };
    }
    return best;
  };

  const add = (p: THREE.Vector3, parent: number, name: string) => {
    points.push(p.clone());
    parents.push(parent);
    names.push(name);
    return points.length - 1;
  };

  let n = 0;
  for (let i = 0; i < strokes.length; i++) {
    const s = strokes[i];
    if (s.clay?.op === "subtract") continue;
    const mode = strokeMode(s);
    if (mode === "fill" || mode === "loft") {
      // A loft run is one shape, as Strokes to SDF skins it.
      let end = i + 1;
      if (mode === "loft") while (end < strokes.length && strokeMode(strokes[end]) === "loft" && strokes[end].clay?.op !== "subtract") end++;
      const run = strokes.slice(i, end);
      const pts = run.flatMap((r) => r.points ?? []).filter((p) => [p.x, p.y, p.z].every(Number.isFinite)).map((p) => new THREE.Vector3(p.x, p.y, p.z));
      if (mode === "fill" || run.length >= 2) {
        i = end - 1;
        if (pts.length === 0) continue;
        const centre = pts.reduce((c, p) => c.add(p), new THREE.Vector3()).divideScalar(pts.length);
        const extent = Math.max(...pts.map((p) => p.distanceTo(centre)));
        const gap = mode === "fill" && pts.length >= 3 ? outlineGap(pts) : (p: THREE.Vector3) => p.distanceTo(centre) - extent;
        // A shape touching one drawn before it (a head on a body) hangs from it.
        let at: { joint: number; gap: number } | null = null;
        for (const q of pts) {
          const hit = attach(q, extent * 0.1);
          if (hit && (!at || hit.gap < at.gap)) at = hit;
        }
        n++;
        const joint = add(centre, at ? at.joint : -1, `Shape ${n}`);
        bodies.push({ joints: [joint], gap });
        continue;
      }
      // A lone loft is a tube.
    }

    let chain = chainJoints(s, radiusScale);
    if (chain.length === 0) continue;
    const samples = tubeSamples(s, radiusScale);
    let length = 0;
    for (let k = 1; k < samples.length; k++) length += samples[k].p.distanceTo(samples[k - 1].p);
    if (length < SHORT * Math.max(...samples.map((q) => q.r))) continue;
    const first = chain[0], last = chain[chain.length - 1];
    const atFirst = attach(first.p, first.r * REACH);
    const atLast = chain.length > 1 ? attach(last.p, last.r * REACH) : null;
    // Hang the chain from its attached end; drawn towards the body, turn it round.
    let anchor = atFirst;
    if (atLast && (!atFirst || atLast.gap < atFirst.gap)) {
      chain = [...chain].reverse();
      anchor = atLast;
    }
    n++;
    const joints: number[] = [];
    chain.forEach((c, k) => {
      joints.push(add(c.p, k === 0 ? (anchor ? anchor.joint : -1) : joints[k - 1], chain.length === 1 ? `Stroke ${n}` : `Stroke ${n}.${k + 1}`));
    });
    const links = chain.map((c, k) => ({ a: c, b: chain[Math.min(k + 1, chain.length - 1)] }));
    bodies.push({ joints, gap: (p) => Math.min(...links.map(({ a, b }) => segmentDistance(p, a.p, b.p) - Math.max(a.r, b.r))) });
  }
  return { points, parents, names };
}
