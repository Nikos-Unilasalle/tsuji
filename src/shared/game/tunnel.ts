import * as THREE from "three";
import { noise2 } from "./noise";

export interface TunnelPoint {
  x: number;
  y: number;
  z: number;
  r: number;
}

/**
 * A vault over a line of points: the roof and walls of a cave, open underneath, to set over a trench in a landscape
 * (a height field cannot hang over itself). Two shells, so it reads as rock from inside and as a mound from outside.
 */
export function buildTunnel(points: TunnelPoint[], roughness: number, seed: number, arc: number, thickness: number): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  if (points.length < 2) return g;
  const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(p.x, p.y, p.z)), false, "centripetal");
  const steps = Math.max(8, Math.min(160, Math.round(curve.getLength() / 0.9)));
  const around = 22;
  const position: number[] = [];
  const inner: number[] = [];
  const index: number[] = [];
  const p = new THREE.Vector3();
  const t = new THREE.Vector3();
  const side = new THREE.Vector3();
  for (let shell = 0; shell < 2; shell++) {
    for (let i = 0; i <= steps; i++) {
      const f = i / steps;
      curve.getPoint(f, p);
      curve.getTangent(f, t);
      side.set(-t.z, 0, t.x).normalize();
      const k = f * (points.length - 1);
      const a = points[Math.floor(k)];
      const b = points[Math.min(points.length - 1, Math.floor(k) + 1)];
      const r = a.r + (b.r - a.r) * (k - Math.floor(k)) + shell * thickness;
      for (let j = 0; j <= around; j++) {
        const ang = -arc / 2 + (j / around) * arc;
        const along = f * curve.getLength();
        const bump = 1 + (noise2(along * 0.42 + ang * 1.4, ang * 2.1 + along * 0.13, seed) * 0.62 + noise2(along * 1.25, ang * 4.7, seed + 4) * 0.38) * roughness;
        position.push(p.x + side.x * Math.sin(ang) * r * bump, p.y + Math.cos(ang) * r * bump * (shell ? 0.96 : 0.92), p.z + side.z * Math.sin(ang) * r * bump);
        inner.push(shell === 0 ? 1 : 0);
      }
    }
  }
  const row = around + 1;
  const second = (steps + 1) * row;
  for (let i = 0; i < steps; i++) {
    for (let j = 0; j < around; j++) {
      const a = i * row + j;
      index.push(a, a + 1, a + row, a + 1, a + row + 1, a + row);
      const b = second + a;
      index.push(b, b + row, b + 1, b + 1, b + row, b + row + 1);
    }
  }
  // Rims at both mouths and along the feet, so the shell has a thickness.
  for (const i of [0, steps]) {
    for (let j = 0; j < around; j++) {
      const a = i * row + j;
      const b = second + a;
      if (i === 0) index.push(a, b, a + 1, a + 1, b, b + 1);
      else index.push(a, a + 1, b, a + 1, b + 1, b);
    }
  }
  g.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute("aInner", new THREE.Float32BufferAttribute(inner, 1));
  g.setIndex(index);
  const flat = g.toNonIndexed();
  flat.computeVertexNormals();
  g.dispose();
  flat.computeBoundingSphere();
  flat.computeBoundingBox();
  return flat;
}
