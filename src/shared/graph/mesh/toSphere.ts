import type { PolyMesh } from "../quadMesh";

/**
 * To Sphere (Blender's Shift+Alt+S, "roundify"): the selected vertices pulled
 * toward the sphere through their centre whose radius is their mean
 * distance to it. `factor` 0 leaves them, 1 puts them on the sphere; a flat
 * ring of vertices around its centre becomes a circle. Only `vertices` move;
 * a new mesh is returned.
 */
export function toSphere(mesh: PolyMesh, vertices: Iterable<number>, factor: number): PolyMesh {
  const picked = [...new Set(vertices)].filter((v) => v >= 0 && v < mesh.positions.length);
  const positions = mesh.positions.map((p) => [p[0], p[1], p[2]] as [number, number, number]);
  const out: PolyMesh = { ...mesh, positions };
  if (picked.length < 2 || factor === 0) return out;

  const centre = [0, 0, 0];
  for (const v of picked) for (let k = 0; k < 3; k++) centre[k] += mesh.positions[v][k];
  for (let k = 0; k < 3; k++) centre[k] /= picked.length;

  const dist = (v: number) => Math.hypot(...[0, 1, 2].map((k) => mesh.positions[v][k] - centre[k]));
  const radius = picked.reduce((s, v) => s + dist(v), 0) / picked.length;
  if (radius < 1e-12) return out;

  for (const v of picked) {
    const d = dist(v);
    // A vertex on the centre has no direction to go: it stays.
    if (d < 1e-12) continue;
    const scale = 1 + factor * (radius / d - 1);
    for (let k = 0; k < 3; k++) positions[v][k] = centre[k] + (mesh.positions[v][k] - centre[k]) * scale;
  }
  return out;
}
