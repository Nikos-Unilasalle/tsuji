import { planGrid, resampleGrid, type SdfGrid } from "./sdfGrid";

/** A sphere's distance sampled on a grid, as Mesh to SDF would produce one. */
export function sphereGrid(r: number, resolution = 24): SdfGrid {
  const plan = planGrid([-r, -r, -r], [r, r, r], { resolution, padding: r * 0.3 });
  return resampleGrid(plan, (x, y, z) => Math.sqrt(x * x + y * y + z * z) - r);
}
