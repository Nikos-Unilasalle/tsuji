import * as THREE from "three";
import type { ExtendedTriangle, MeshBVH } from "three-mesh-bvh";
import { worldMatrixOf } from "../graph/objectPosition";
import { getBoundsTree, initBvhRaycast } from "./bvh";
import { isRealMesh } from "./objectKinds";
import { copiesNear } from "./solidCopies";

/**
 * Where a surface is, seen from a point: straight along a ray, or at its nearest. The surface is any object of the
 * graph, read triangle by triangle, the copies of an InstancedMesh included.
 */

/** Every mesh that is really there: hidden ones and helpers are not. */
export function meshesOf(object: THREE.Object3D, out: THREE.Mesh[] = []): THREE.Mesh[] {
  if (!object.visible || object.userData.isHelper) return out;
  if (isRealMesh(object) && (object.geometry.getAttribute("position")?.count ?? 0) > 0) out.push(object);
  for (const child of object.children) meshesOf(child, out);
  return out;
}

interface Part {
  geometry: THREE.BufferGeometry;
  bvh: MeshBVH;
  world: THREE.Matrix4;
  toLocal: THREE.Matrix4;
  normal: THREE.Matrix3;
  box: THREE.Box3;
}
export interface Surface {
  parts: Part[];
  box: THREE.Box3;
}
export interface SurfaceHit {
  point: THREE.Vector3;
  /** Of the shading: smooth over a terrain, one per face on a box. */
  normal: THREE.Vector3;
  distance: number;
}

export function surfaceOf(object: THREE.Object3D): Surface {
  initBvhRaycast();
  const surface: Surface = { parts: [], box: new THREE.Box3() };
  for (const mesh of meshesOf(object)) {
    // The pose of this evaluation: matrixWorld still holds the last frame's.
    worldMatrixOf(mesh, mesh.matrixWorld);
    const { geometry } = mesh;
    const bvh = getBoundsTree(geometry);
    const local = bvh.getBoundingBox(new THREE.Box3());
    for (const world of mesh instanceof THREE.InstancedMesh ? copiesNear(mesh) : [mesh.matrixWorld.clone()]) {
      // Flattened to nothing, it has no surface to stand on.
      if (Math.abs(world.determinant()) < 1e-12) continue;
      const box = local.clone().applyMatrix4(world);
      surface.parts.push({ geometry, bvh, world, toLocal: world.clone().invert(), normal: new THREE.Matrix3().getNormalMatrix(world), box });
      surface.box.union(box);
    }
  }
  return surface;
}

const _bary = new THREE.Vector3();
const [_a, _b, _c] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];

/** The normal at a point of a triangle, both in the space of the mesh, given in the world. */
function normalAt(part: Part, corners: readonly [number, number, number], point: THREE.Vector3): THREE.Vector3 {
  const position = part.geometry.getAttribute("position") as THREE.BufferAttribute;
  const shading = part.geometry.getAttribute("normal") as THREE.BufferAttribute | undefined;
  _a.fromBufferAttribute(position, corners[0]);
  _b.fromBufferAttribute(position, corners[1]);
  _c.fromBufferAttribute(position, corners[2]);
  const normal = new THREE.Vector3();
  if (shading && THREE.Triangle.getBarycoord(point, _a, _b, _c, _bary)) {
    corners.forEach((corner, i) => normal.addScaledVector(_corner.fromBufferAttribute(shading, corner), _bary.getComponent(i)));
  }
  if (!(normal.lengthSq() > 1e-12)) THREE.Triangle.getNormal(_a, _b, _c, normal);
  return normal.applyMatrix3(part.normal).normalize();
}
const _corner = new THREE.Vector3();
const _ray = new THREE.Ray();
const _at = new THREE.Vector3();

/** The first thing met along the ray, whichever way it faces; its normal looks back at the ray. */
export function castOn(surface: Surface, origin: THREE.Vector3, direction: THREE.Vector3): SurfaceHit | null {
  const ray = new THREE.Ray(origin, direction.clone().normalize());
  let best: SurfaceHit | null = null;
  for (const part of surface.parts) {
    if (!ray.intersectBox(part.box, _at) || (best && !part.box.containsPoint(origin) && _at.distanceTo(origin) > best.distance)) continue;
    const hit = part.bvh.raycastFirst(_ray.copy(ray).applyMatrix4(part.toLocal), THREE.DoubleSide);
    if (!hit?.face) continue;
    const point = hit.point.clone().applyMatrix4(part.world);
    const distance = point.distanceTo(origin);
    if (best && distance >= best.distance) continue;
    const normal = normalAt(part, [hit.face.a, hit.face.b, hit.face.c], hit.point);
    if (normal.dot(ray.direction) > 0) normal.negate();
    best = { point, normal, distance };
  }
  return best;
}

/** The point of the surface nearest to `from`, measured in the world, so that a stretched mesh is not misjudged. */
export function nearestOn(surface: Surface, from: THREE.Vector3): SurfaceHit | null {
  let distance = Infinity;
  let found: { part: Part; triangle: number; point: THREE.Vector3 } | null = null;
  const box = new THREE.Box3();
  const world = new THREE.Triangle();
  for (const part of surface.parts) {
    if (part.box.distanceToPoint(from) >= distance) continue;
    part.bvh.shapecast({
      boundsTraverseOrder: (bounds) => box.copy(bounds).applyMatrix4(part.world).distanceToPoint(from),
      intersectsBounds: (_bounds, _leaf, score) => (score ?? 0) < distance,
      intersectsTriangle: (triangle: ExtendedTriangle, index: number) => {
        world.a.copy(triangle.a).applyMatrix4(part.world);
        world.b.copy(triangle.b).applyMatrix4(part.world);
        world.c.copy(triangle.c).applyMatrix4(part.world);
        world.closestPointToPoint(from, _at);
        const d = _at.distanceTo(from);
        if (d < distance) {
          distance = d;
          found = { part, triangle: index, point: _at.clone() };
        }
        return false;
      },
    });
  }
  // Assigned in a callback, which the compiler does not follow.
  const nearest = found as { part: Part; triangle: number; point: THREE.Vector3 } | null;
  if (!nearest) return null;
  const { part, point } = nearest;
  const first = nearest.triangle * 3;
  const index = part.geometry.getIndex();
  const corner = (i: number) => (index ? index.getX(first + i) : first + i);
  const normal = normalAt(part, [corner(0), corner(1), corner(2)], point.clone().applyMatrix4(part.toLocal));
  return { point, normal, distance };
}
