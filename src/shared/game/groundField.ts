import * as THREE from "three";
import { worldMatrixOf } from "../graph/objectPosition";
import { getBoundsTree, initBvhRaycast } from "../three/bvh";
import { isRealMesh } from "../three/objectKinds";
import { GROUND_DROP, buildLandscape, type LandscapeField, type LandscapeStart } from "./landscapeField";
import { smoothstep } from "./noise";

/**
 * Any object of the graph read as the ground of a game: a Terrain, a sculpted mesh, an imported model, several of them
 * merged. Heights are taken straight down from above, so the highest surface is the one walked on.
 */

const DRAFT = 64;
const SETTLE = 260;

function meshesOf(object: THREE.Object3D, out: THREE.Mesh[] = []): THREE.Mesh[] {
  if (!object.visible || object.userData.isHelper) return out;
  if (isRealMesh(object) && (object.geometry.getAttribute("position")?.count ?? 0) > 0) out.push(object);
  for (const child of object.children) meshesOf(child, out);
  return out;
}

const _m = new THREE.Matrix4();

/** Changes when a mesh is reshaped (same geometry, higher version), replaced or moved. */
function groundKey(meshes: readonly THREE.Mesh[]): string {
  return meshes.map((mesh) => {
    const position = mesh.geometry.getAttribute("position") as THREE.BufferAttribute;
    return `${mesh.geometry.uuid}@${position.version ?? 0}:${worldMatrixOf(mesh, _m).elements.map((n) => Math.round(n * 1000)).join()}`;
  }).join("|");
}

/** The square around the origin that holds all of it, and the height of every sample of a grid over it. */
export function readGround(meshes: readonly THREE.Mesh[], res: number): { size: number; start: LandscapeStart } | null {
  if (meshes.length === 0) return null;
  initBvhRaycast();
  const bounds = new THREE.Box3();
  const box = new THREE.Box3();
  for (const mesh of meshes) {
    // The pose of this evaluation: matrixWorld still holds the last frame's.
    worldMatrixOf(mesh, mesh.matrixWorld);
    getBoundsTree(mesh.geometry);
    box.setFromBufferAttribute(mesh.geometry.getAttribute("position") as THREE.BufferAttribute).applyMatrix4(mesh.matrixWorld);
    bounds.union(box);
  }
  const half = Math.max(Math.abs(bounds.min.x), Math.abs(bounds.max.x), Math.abs(bounds.min.z), Math.abs(bounds.max.z));
  if (!(half > 0.01) || !Number.isFinite(half)) return null;
  const n = res + 1;
  const heights = new Float32Array(n * n);
  const hit = new Uint8Array(n * n);
  const ray = new THREE.Raycaster();
  ray.firstHitOnly = true;
  const from = new THREE.Vector3();
  const down = new THREE.Vector3(0, -1, 0);
  const top = bounds.max.y + 1;
  // A ray right on the border slips past the last triangle.
  const inset = half * 1e-5;
  for (let iz = 0; iz < n; iz++) {
    for (let ix = 0; ix < n; ix++) {
      const x = (ix / res - 0.5) * 2 * half;
      const z = (iz / res - 0.5) * 2 * half;
      if (x < bounds.min.x - inset || x > bounds.max.x + inset || z < bounds.min.z - inset || z > bounds.max.z + inset) continue;
      from.set(Math.max(bounds.min.x + inset, Math.min(bounds.max.x - inset, x)), top, Math.max(bounds.min.z + inset, Math.min(bounds.max.z - inset, z)));
      ray.set(from, down);
      const i = iz * n + ix;
      for (const mesh of meshes) {
        const found = ray.intersectObject(mesh, false)[0];
        if (!found || (hit[i] && found.point.y <= heights[i])) continue;
        heights[i] = found.point.y;
        hit[i] = 1;
      }
    }
  }
  // A ray lost in a seam between two triangles is not a well.
  const seams: [number, number][] = [];
  for (let iz = 1; iz < res; iz++) {
    for (let ix = 1; ix < res; ix++) {
      const i = iz * n + ix;
      if (hit[i]) continue;
      const near = [i - 1, i + 1, i - n, i + n].filter((k) => hit[k]);
      if (near.length >= 3) seams.push([i, near.reduce((sum, k) => sum + heights[k], 0) / near.length]);
    }
  }
  for (const [i, h] of seams) {
    heights[i] = h;
    hit[i] = 1;
  }
  let floor = Infinity;
  for (let i = 0; i < heights.length; i++) if (hit[i]) floor = Math.min(floor, heights[i]);
  if (!Number.isFinite(floor)) return null;

  const grass = new Float32Array(n * n);
  const cell = (2 * half) / res;
  for (let iz = 0; iz < n; iz++) {
    for (let ix = 0; ix < n; ix++) {
      const i = iz * n + ix;
      if (!hit[i]) {
        heights[i] = floor - GROUND_DROP;
        continue;
      }
      const at = (k: number) => (hit[k] ? heights[k] : heights[i]);
      const dx = at(iz * n + Math.min(res, ix + 1)) - at(iz * n + Math.max(0, ix - 1));
      const dz = at(Math.min(res, iz + 1) * n + ix) - at(Math.max(0, iz - 1) * n + ix);
      grass[i] = 1 - smoothstep(0.5, 0.95, Math.hypot(dx, dz) / (2 * cell));
    }
  }
  return { size: 2 * half, start: { heights, hit, grass } };
}

/** Keeps the field of one object up to date: fine while it rests, coarse while it is being sculpted, moved or animated. */
export class GroundReader {
  private key = "";
  private wanted = "";
  private changedAt = -1e9;
  private field: LandscapeField | null = null;

  read(object: THREE.Object3D, res = 256, script = "", seed = 1): LandscapeField | null {
    const meshes = meshesOf(object);
    const now = performance.now();
    const wanted = `${res}|${seed}|${script}|${groundKey(meshes)}`;
    const first = this.wanted === "";
    if (this.wanted !== wanted) {
      if (!first) this.changedAt = now;
      this.wanted = wanted;
    }
    const cells = now - this.changedAt < SETTLE ? Math.min(DRAFT, res) : res;
    const key = `${cells}|${wanted}`;
    if (this.key === key) return this.field;
    this.key = key;
    const ground = readGround(meshes, cells);
    this.dispose();
    this.field = ground && buildLandscape(script, ground.size, cells, seed, ground.start);
    if (this.field) this.field.signature = `ground|${key}`;
    return this.field;
  }

  dispose(): void {
    this.field?.texture.dispose();
    this.field = null;
  }
}

const readers = new WeakMap<THREE.Object3D, GroundReader>();

/** An object wired straight into a Landscape input: everyone who asks about it shares one field. */
export function groundOf(object: THREE.Object3D): LandscapeField | null {
  let reader = readers.get(object);
  if (!reader) readers.set(object, (reader = new GroundReader()));
  return reader.read(object);
}
