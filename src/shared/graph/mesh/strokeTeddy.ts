import * as THREE from "three";
import type { GreaseStroke } from "../nodes/greasePencil";
import { outlineField, type OutlineField } from "./strokeFill";
import type { TubeSample } from "./strokeSdf";

/*
 * Fill « Teddy » (docs/claypencil-plan.md §2.3; Igarashi et al. 1999): a
 * closed outline inflated along its medial axis instead of into a grid. The
 * axis is the thinned inside of the outline's distance field; each axis
 * point carries a ball as big as its distance to the edge, and the chains
 * of balls become round cones, like a tube's. No grid, so no limit of four
 * per raymarch and nothing to rebake but cones; and the chains are a
 * skeleton too. The section is always round (Fill Depth does not apply),
 * and fine detail of the outline is rounded off.
 */

const CELLS = 48;
/**
 * A branch whose balls all stay within this factor of the ball at its root
 * adds next to nothing (a rounded corner, a bump): it is pruned.
 */
const SPUR = 1.5;

/** Zhang-Suen thinning of a 0/1 mask (nu × nv, x fastest), in place. */
export function thin(mask: Uint8Array, nu: number, nv: number): void {
  const at = (i: number, j: number) => (i >= 0 && j >= 0 && i < nu && j < nv ? mask[i + nu * j] : 0);
  let changed = true;
  const remove: number[] = [];
  while (changed) {
    changed = false;
    for (const pass of [0, 1]) {
      remove.length = 0;
      for (let j = 0; j < nv; j++) {
        for (let i = 0; i < nu; i++) {
          if (!mask[i + nu * j]) continue;
          // Neighbours P2..P9, clockwise from north.
          const p = [at(i, j - 1), at(i + 1, j - 1), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1), at(i - 1, j + 1), at(i - 1, j), at(i - 1, j - 1)];
          const b = p.reduce((s, x) => s + x, 0);
          if (b < 2 || b > 6) continue;
          let a = 0;
          for (let k = 0; k < 8; k++) if (!p[k] && p[(k + 1) % 8]) a++;
          if (a !== 1) continue;
          if (pass === 0 ? p[0] * p[2] * p[4] || p[2] * p[4] * p[6] : p[0] * p[2] * p[6] || p[0] * p[4] * p[6]) continue;
          remove.push(i + nu * j);
        }
      }
      for (const k of remove) mask[k] = 0;
      if (remove.length) changed = true;
    }
  }
}

const NEIGHBOURS = [[-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1]] as const;

function neighbours(mask: Uint8Array, nu: number, nv: number, k: number): number[] {
  const i = k % nu, j = (k - i) / nu;
  const out: number[] = [];
  for (const [di, dj] of NEIGHBOURS) {
    const x = i + di, y = j + dj;
    if (x >= 0 && y >= 0 && x < nu && y < nv && mask[x + nu * y]) out.push(x + nu * y);
  }
  return out;
}

/**
 * Prunes spurs: from each end, the branch up to the first junction goes if
 * every ball along it stays inside SPUR × the junction's ball (measured by
 * distance + radius), as a corner's or a bump's does. Repeated until none.
 */
function prune(mask: Uint8Array, nu: number, nv: number, radius: (k: number) => number, step: number): void {
  for (let round = 0; round < 8; round++) {
    let pruned = false;
    for (let k = 0; k < mask.length; k++) {
      if (!mask[k] || neighbours(mask, nu, nv, k).length !== 1) continue;
      const branch = [k];
      let prev = -1, cur = k;
      for (;;) {
        const next = neighbours(mask, nu, nv, cur).filter((n) => n !== prev && !branch.includes(n));
        if (next.length !== 1) break; // a junction (or the far end)
        prev = cur;
        cur = next[0];
        if (neighbours(mask, nu, nv, cur).length > 2) break;
        branch.push(cur);
      }
      const root = cur;
      if (branch.includes(root) || neighbours(mask, nu, nv, root).length <= 2) continue; // a lone chain: keep
      const ri = root % nu, rj = (root - ri) / nu, rr = radius(root);
      const covered = branch.every((b) => {
        const bi = b % nu, bj = (b - bi) / nu;
        return Math.hypot(bi - ri, bj - rj) * step + radius(b) <= SPUR * rr;
      });
      if (covered) {
        for (const b of branch) mask[b] = 0;
        pruned = true;
      }
    }
    if (!pruned) return;
  }
}

/** The skeleton pixels as chains from node to node (ends and junctions); a loop with no node is cut anywhere. */
function chains(mask: Uint8Array, nu: number, nv: number): number[][] {
  const deg = (k: number) => neighbours(mask, nu, nv, k).length;
  const used = new Set<string>();
  const edge = (a: number, b: number) => (a < b ? `${a}-${b}` : `${b}-${a}`);
  const out: number[][] = [];
  const walk = (start: number, first: number) => {
    const path = [start, first];
    used.add(edge(start, first));
    let prev = start, cur = first;
    while (deg(cur) === 2) {
      const next = neighbours(mask, nu, nv, cur).find((n) => n !== prev);
      if (next === undefined || used.has(edge(cur, next))) break;
      used.add(edge(cur, next));
      path.push(next);
      prev = cur;
      cur = next;
    }
    out.push(path);
  };
  const pixels: number[] = [];
  for (let k = 0; k < mask.length; k++) if (mask[k]) pixels.push(k);
  for (const k of pixels) {
    if (deg(k) === 2) continue;
    for (const n of neighbours(mask, nu, nv, k)) if (!used.has(edge(k, n))) walk(k, n);
  }
  // Loops (a ring round a hole) and isolated pixels.
  for (const k of pixels) {
    const free = neighbours(mask, nu, nv, k).filter((n) => !used.has(edge(k, n)));
    if (deg(k) === 0) out.push([k]);
    else if (free.length > 0) walk(k, free[0]);
  }
  return out;
}

export interface TeddyAxis {
  /** Chains of axis balls in the strokes' frame, as tube samples. */
  chains: TubeSample[][];
  /** Deepest ball's radius (the outline's inradius). */
  inradius: number;
}

/** The outline's medial axis as chains of balls, or null with no inside. */
export function teddyAxis(stroke: GreaseStroke, cells = CELLS): TeddyAxis | null {
  const field: OutlineField | null = outlineField(stroke, cells);
  if (!field) return null;
  const { origin, u, v, u0, v0, step, nu, nv, raw } = field;
  const mask = new Uint8Array(nu * nv);
  let deepest = -1, inradius = 0;
  raw.forEach((d, k) => {
    if (d < 0) mask[k] = 1;
    if (-d > inradius) {
      inradius = -d;
      deepest = k;
    }
  });
  if (deepest < 0 || inradius < step * 0.5) return null;
  thin(mask, nu, nv);
  const radius = (k: number) => Math.max(step * 0.5, -raw[k]);
  prune(mask, nu, nv, radius, step);
  const at = (k: number): TubeSample => {
    const i = k % nu, j = (k - i) / nu;
    return { p: origin.clone().addScaledVector(u, u0 + i * step).addScaledVector(v, v0 + j * step), r: radius(k) };
  };
  let paths = chains(mask, nu, nv);
  if (paths.length === 0) paths = [[deepest]];
  let balls = paths.map((path) => path.map(at));
  // Junctions thin into a knot of pixels, traced as stubs of two or three:
  // a stub whose balls lie within the other chains' balls adds nothing.
  balls.sort((a, b) => a.length - b.length);
  for (let i = 0; i < balls.length && balls.length > 1; ) {
    const stub = balls[i];
    const others = balls.filter((_, k) => k !== i).flat();
    const covered = stub.length <= 3 && stub.every((b) => others.some((o) => o.p.distanceTo(b.p) + b.r <= o.r * 1.05 + step));
    if (covered) balls = balls.filter((_, k) => k !== i);
    else i++;
  }
  return { chains: balls, inradius };
}

/** World-space check helper for tests: the axis ball nearest `p`. */
export function nearestAxisBall(axis: TeddyAxis, p: THREE.Vector3): TubeSample | null {
  let best: TubeSample | null = null;
  for (const c of axis.chains) for (const s of c) if (!best || s.p.distanceTo(p) < best.p.distanceTo(p)) best = s;
  return best;
}
