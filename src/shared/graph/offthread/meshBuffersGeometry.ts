import * as THREE from "three";
import type { MeshBuffers } from "./marchingCubes";

/**
 * Attaches a finished kernel result to the node's own geometry — the arrays
 * as they came back from the worker (transferred, so not copied), the bounds
 * it already computed.
 *
 * Writing into one geometry rather than handing back a new mesh keeps §9b's
 * identity contract: the object downstream caches key on never changes.
 * Same-size results are copied into the existing attributes, so the GPU
 * buffers are updated in place rather than reallocated.
 */
export function applyMeshBuffers(geometry: THREE.BufferGeometry, mesh: MeshBuffers): void {
  const position = geometry.getAttribute("position") as THREE.BufferAttribute;
  const color = geometry.getAttribute("color") as THREE.BufferAttribute | undefined;
  const index = geometry.getIndex();
  const sameShape =
    position.count === mesh.count &&
    (index?.count ?? -1) === (mesh.index?.length ?? -1) &&
    (color?.count ?? -1) === (mesh.color ? mesh.count : -1);
  if (sameShape) {
    (position.array as Float32Array).set(mesh.position);
    (geometry.getAttribute("normal").array as Float32Array).set(mesh.normal);
    (geometry.getAttribute("uv").array as Float32Array).set(mesh.uv);
    position.needsUpdate = true;
    (geometry.getAttribute("normal") as THREE.BufferAttribute).needsUpdate = true;
    (geometry.getAttribute("uv") as THREE.BufferAttribute).needsUpdate = true;
    if (index && mesh.index) {
      (index.array as Uint32Array).set(mesh.index);
      index.needsUpdate = true;
    }
    if (color && mesh.color) {
      (color.array as Float32Array).set(mesh.color);
      color.needsUpdate = true;
    }
  } else {
    // New buffers: drop the renderer's copies of the old ones first. Besides
    // freeing them (replaced attributes are otherwise only released with the
    // geometry), this clears three's cached wireframe index, which it never
    // rebuilds for a non-indexed geometry and rebuilds for an indexed one only
    // when the index's version goes up — a fresh index starts back at 0.
    geometry.dispose();
    geometry.setAttribute("position", new THREE.BufferAttribute(mesh.position, 3));
    geometry.setAttribute("normal", new THREE.BufferAttribute(mesh.normal, 3));
    geometry.setAttribute("uv", new THREE.BufferAttribute(mesh.uv, 2));
    geometry.setIndex(mesh.index ? new THREE.BufferAttribute(mesh.index, 1) : null);
    if (mesh.color) geometry.setAttribute("color", new THREE.BufferAttribute(mesh.color, 3));
    else geometry.deleteAttribute("color");
  }
  geometry.setDrawRange(0, mesh.index ? mesh.index.length : mesh.count);
  if (mesh.count === 0) {
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
    return;
  }
  const b = mesh.bounds;
  (geometry.boundingBox ??= new THREE.Box3()).min.set(b[0], b[1], b[2]);
  geometry.boundingBox.max.set(b[3], b[4], b[5]);
  (geometry.boundingSphere ??= new THREE.Sphere()).center.set(b[6], b[7], b[8]);
  geometry.boundingSphere.radius = b[9];
}

/** A geometry applyMeshBuffers can write into: empty position, normal and uv attributes. */
export function emptyMeshBuffersGeometry(): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(0), 3));
  geometry.setAttribute("normal", new THREE.BufferAttribute(new Float32Array(0), 3));
  geometry.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(0), 2));
  return geometry;
}
