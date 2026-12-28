import * as THREE from "three";

/**
 * The copies an InstancedMesh draws, for whoever bumps into them: a body, a camera. To three.js they are one object
 * with one matrix; each is a thing of its own here, and only those near enough to matter are handed out, so a forest
 * costs its bodies no more than the trees around them.
 */

/** Marks a mesh nothing bumps into, whatever it is wired to: leaves. */
export const SOFT = "soft";

export function isSoft(object: THREE.Object3D): boolean {
  return object.userData[SOFT] === true;
}

interface Reach {
  version: number;
  count: number;
  geometry: THREE.BufferGeometry;
  world: THREE.Matrix4;
  /** x, y, z and radius of each copy, in the world; no radius for one scaled away. */
  spheres: Float32Array;
}
const reaches = new WeakMap<THREE.InstancedMesh, Reach>();
const _matrix = new THREE.Matrix4();
const _center = new THREE.Vector3();

function reachOf(mesh: THREE.InstancedMesh): Reach {
  const { version } = mesh.instanceMatrix;
  const known = reaches.get(mesh);
  if (known && known.version === version && known.count === mesh.count && known.geometry === mesh.geometry && known.world.equals(mesh.matrixWorld)) return known;
  if (!mesh.geometry.boundingSphere) mesh.geometry.computeBoundingSphere();
  const ball = mesh.geometry.boundingSphere!;
  const spheres = known?.count === mesh.count ? known.spheres : new Float32Array(mesh.count * 4);
  for (let i = 0; i < mesh.count; i++) {
    mesh.getMatrixAt(i, _matrix);
    _matrix.premultiply(mesh.matrixWorld);
    _center.copy(ball.center).applyMatrix4(_matrix);
    // Flattened to nothing, it has no inverse and no inside: an unused slot.
    const there = Math.abs(_matrix.determinant()) > 1e-12;
    spheres.set([_center.x, _center.y, _center.z, there ? ball.radius * _matrix.getMaxScaleOnAxis() : -1], i * 4);
  }
  const reach = { version, count: mesh.count, geometry: mesh.geometry, world: mesh.matrixWorld.clone(), spheres };
  reaches.set(mesh, reach);
  return reach;
}

/** The world matrices of the copies that may touch `near`, or of all of them. `mesh.matrixWorld` must be up to date. */
export function copiesNear(mesh: THREE.InstancedMesh, near?: THREE.Sphere): THREE.Matrix4[] {
  const { spheres, count } = reachOf(mesh);
  const found: THREE.Matrix4[] = [];
  for (let i = 0; i < count; i++) {
    const r = spheres[i * 4 + 3];
    if (r < 0) continue;
    if (near) {
      const [x, y, z] = [spheres[i * 4] - near.center.x, spheres[i * 4 + 1] - near.center.y, spheres[i * 4 + 2] - near.center.z];
      if (x * x + y * y + z * z > (r + near.radius) ** 2) continue;
    }
    const world = new THREE.Matrix4();
    mesh.getMatrixAt(i, world);
    found.push(world.premultiply(mesh.matrixWorld));
  }
  return found;
}
