/**
 * Where a Grease Pencil stroke goes in depth (docs/claypencil-plan.md §3).
 *
 * On press, an anchor is picked — the surface under the pen, else the end of
 * a stroke near it, else the node's 3D cursor — and the whole stroke is drawn
 * on a plane through that anchor (camera-facing, or an axis plane). In
 * Surface mode every point is laid on the surface instead, the plane only
 * catching the points that miss it.
 *
 * Pure: the caller hands in rays, hits and projectors, in world space.
 */

import * as THREE from "three";
import { compileSdfTree, isSdfTree, sdfEvaluator, type SdfEvaluator, type SdfTree } from "../graph/mesh/sdfTree";
import type { GreaseStroke, StrokePoint } from "../graph/nodes/greasePencil";
import type { LassoPoint, PointProjector } from "./strokeLasso";

export const PLACEMENT_MODES = ["auto", "cursor", "surface", "origin"] as const;
export type PlacementMode = (typeof PLACEMENT_MODES)[number];
export const PLANE_ORIENTATIONS = ["view", "front", "side", "top"] as const;
export type PlaneOrientation = (typeof PLANE_ORIENTATIONS)[number];

export interface SurfaceHit {
  point: THREE.Vector3;
  normal: THREE.Vector3;
}

export interface PlacementSettings {
  mode: PlacementMode;
  orientation: PlaneOrientation;
  /** Distance kept above a surface, along its normal. */
  offset: number;
  /** Screen radius (px) within which a stroke end catches the pen. */
  snapRadius: number;
}

/**
 * The node's placement settings. Missing ones take the node defaults, as the
 * param panel shows them: Auto, facing the view. With nothing under the pen
 * and the cursor at the origin, Auto is the original projection.
 */
export function placementSettingsOf(params: Record<string, unknown>): PlacementSettings {
  const mode = (PLACEMENT_MODES as readonly string[]).includes(params.placement as string) ? (params.placement as PlacementMode) : "auto";
  const orientation = (PLANE_ORIENTATIONS as readonly string[]).includes(params.drawPlane as string)
    ? (params.drawPlane as PlaneOrientation)
    : "view";
  const offset = Number(params.surfaceOffset);
  return { mode, orientation, offset: Number.isFinite(offset) ? offset : 0.02, snapRadius: 14 };
}

/** The drawing plane's normal: towards the camera for "view", else a world axis. */
export function planeNormal(orientation: PlaneOrientation, cameraDirection: THREE.Vector3): THREE.Vector3 {
  switch (orientation) {
    case "front":
      return new THREE.Vector3(0, 0, 1);
    case "side":
      return new THREE.Vector3(1, 0, 0);
    case "top":
      return new THREE.Vector3(0, 1, 0);
    default:
      return cameraDirection.clone().negate().normalize();
  }
}

/** The drawing plane through `anchor`. */
export function drawingPlaneAt(anchor: THREE.Vector3, orientation: PlaneOrientation, cameraDirection: THREE.Vector3): THREE.Plane {
  return new THREE.Plane().setFromNormalAndCoplanarPoint(planeNormal(orientation, cameraDirection), anchor);
}

/** Where the ray meets the plane, from either side; null if it runs parallel. */
export function rayOnPlane(ray: THREE.Ray, plane: THREE.Plane): THREE.Vector3 | null {
  const hit = ray.intersectPlane(plane, new THREE.Vector3());
  if (hit) return hit;
  const back = plane.clone().negate();
  return ray.intersectPlane(back, new THREE.Vector3());
}

/** The end of a stroke (first or last point) closest to `at` on screen, within `radius` px. */
export function nearestStrokeEnd(strokes: GreaseStroke[], at: LassoPoint, radius: number, project: PointProjector): StrokePoint | null {
  let best: StrokePoint | null = null;
  let bestD = radius;
  for (const s of strokes) {
    if (!s.points?.length || s.closed) continue;
    for (const p of [s.points[0], s.points[s.points.length - 1]]) {
      const sp = project(p);
      if (!sp) continue;
      const d = Math.hypot(sp.x - at.x, sp.y - at.y);
      if (d <= bestD) {
        bestD = d;
        best = p;
      }
    }
  }
  return best;
}

export type AnchorSource = "surface" | "stroke" | "cursor";

/**
 * The anchor of a new stroke: a stroke end under the pen (the precise,
 * deliberate target: an arm starts where the shoulder stroke ends, inside
 * the clay, not on its skin), else the surface lifted by `offset`, else the
 * cursor. Cursor and Origin modes skip the first two.
 */
export function chooseAnchor(
  mode: PlacementMode,
  candidates: { surface?: SurfaceHit | null; strokeEnd?: THREE.Vector3 | null; cursor: THREE.Vector3 },
  offset: number,
): { point: THREE.Vector3; source: AnchorSource } {
  if (mode === "auto" || mode === "surface") {
    if (candidates.strokeEnd) return { point: candidates.strokeEnd.clone(), source: "stroke" };
    if (candidates.surface) {
      return { point: candidates.surface.point.clone().addScaledVector(candidates.surface.normal, offset), source: "surface" };
    }
  }
  return { point: candidates.cursor.clone(), source: "cursor" };
}

/**
 * Sphere-traces a ray against an SDF given in its own space, the object
 * placed by `matrixWorld` (a similarity: uniform scale). World-space hit
 * and normal, or null.
 */
export function traceSdf(
  field: SdfEvaluator | ((x: number, y: number, z: number) => number),
  matrixWorld: THREE.Matrix4,
  ray: THREE.Ray,
  opts: { far?: number; steps?: number; eps?: number } = {},
): SurfaceHit | null {
  const toLocal = matrixWorld.clone().invert();
  const o = ray.origin.clone().applyMatrix4(toLocal);
  const dir = ray.direction.clone().transformDirection(toLocal); // unit, local
  // Local length of one world unit along the ray: distances convert by it.
  const scale = ray.direction.clone().applyMatrix3(new THREE.Matrix3().setFromMatrix4(toLocal)).length() || 1;
  const far = (opts.far ?? 1000) * scale;
  const steps = opts.steps ?? 256;
  const eps = opts.eps ?? 1e-4;
  let t = 0;
  const p = new THREE.Vector3();
  for (let i = 0; i < steps && t < far; i++) {
    p.copy(o).addScaledVector(dir, t);
    const d = field(p.x, p.y, p.z);
    if (Math.abs(d) < eps * Math.max(1, t)) {
      const h = Math.max(eps, 1e-4 * Math.max(1, t));
      const n = new THREE.Vector3(
        field(p.x + h, p.y, p.z) - field(p.x - h, p.y, p.z),
        field(p.x, p.y + h, p.z) - field(p.x, p.y - h, p.z),
        field(p.x, p.y, p.z + h) - field(p.x, p.y, p.z - h),
      );
      if (n.lengthSq() === 0) n.copy(dir).negate();
      const normal = n.applyMatrix3(new THREE.Matrix3().getNormalMatrix(matrixWorld)).normalize();
      return { point: p.clone().applyMatrix4(matrixWorld), normal };
    }
    // Started inside: no surface to anchor on from this side.
    if (d < 0 && i === 0) return null;
    t += Math.max(d, eps);
  }
  return null;
}

const evaluators = new WeakMap<SdfTree, SdfEvaluator>();

/** The CPU field of an object's userData.sdfTree, compiled once per tree. */
export function sdfFieldOf(object: THREE.Object3D): SdfEvaluator | null {
  const tree = object.userData?.sdfTree;
  if (!isSdfTree(tree)) return null;
  let ev = evaluators.get(tree);
  if (!ev) {
    ev = sdfEvaluator(compileSdfTree(tree));
    evaluators.set(tree, ev);
  }
  return ev;
}

/**
 * The nearest surface the ray meets among `roots`: objects carrying an SDF
 * are sphere-traced (their mesh may be a raymarch proxy), other meshes are
 * raycast. `skip` leaves out an object and everything under it.
 */
export function pickSurface(roots: Iterable<THREE.Object3D>, ray: THREE.Ray, skip?: (o: THREE.Object3D) => boolean): SurfaceHit | null {
  let best: (SurfaceHit & { d: number }) | null = null;
  const consider = (hit: SurfaceHit | null) => {
    if (!hit) return;
    const d = hit.point.distanceTo(ray.origin);
    if (!best || d < best.d) best = { ...hit, d };
  };
  const raycaster = new THREE.Raycaster(ray.origin.clone(), ray.direction.clone().normalize());
  const visit = (o: THREE.Object3D) => {
    if (!o.visible || skip?.(o)) return;
    const field = sdfFieldOf(o);
    if (field) {
      o.updateWorldMatrix(true, false);
      consider(traceSdf(field, o.matrixWorld, ray));
      return; // its mesh is that same surface (or a proxy box)
    }
    if (o instanceof THREE.Mesh && !o.userData?.isStrokeMesh) {
      o.updateWorldMatrix(true, false);
      const hit = raycaster.intersectObject(o, false)[0];
      if (hit) {
        const normal = hit.face ? hit.face.normal.clone().applyMatrix3(new THREE.Matrix3().getNormalMatrix(o.matrixWorld)).normalize() : ray.direction.clone().negate();
        if (normal.dot(ray.direction) > 0) normal.negate(); // back faces: face the pen
        consider({ point: hit.point.clone(), normal });
      }
    }
    for (const c of o.children) visit(c);
  };
  for (const r of roots) visit(r);
  if (!best) return null;
  const { point, normal } = best as SurfaceHit & { d: number };
  return { point, normal };
}
