import * as THREE from "three";
import type { NodeDefinition } from "../types";
import { createNodeCache } from "../nodeCaches";
import { worldMatrixOf } from "../objectPosition";
import { fromBoolean } from "../sockets";
import { castOn, meshesOf, nearestOn, surfaceOf, type Surface, type SurfaceHit } from "../../three/surfaceQuery";
import { numberInput } from "./object";
import { asVector3 } from "./transform";

/**
 * Puts something down on a surface: an object, a place, a pose or a whole list of points, on a terrain, a table, a
 * ball or anything else made of triangles.
 */

const snapCache = createNodeCache<THREE.Group>((group) => group.clear());

const DOWN = new THREE.Vector3(0, -1, 0);
const UP = new THREE.Vector3(0, 1, 0);
type Way = "top" | "below" | "nearest" | "direction";

function find(surface: Surface, from: THREE.Vector3, way: Way, direction: THREE.Vector3): SurfaceHit | null {
  if (surface.parts.length === 0) return null;
  if (way === "nearest") return nearestOn(surface, from);
  const along = way === "direction" ? direction : DOWN;
  if (along.lengthSq() < 1e-12) return null;
  const origin = way === "top" ? new THREE.Vector3(from.x, surface.box.max.y + 1, from.z) : from;
  const hit = castOn(surface, origin, along);
  if (hit) return hit;
  // A ray may slip between two triangles, or past the last one when it falls right on the border: try a hair inwards.
  const inwards = surface.box.getCenter(new THREE.Vector3()).sub(origin).projectOnPlane(along.clone().normalize());
  if (inwards.lengthSq() < 1e-12) inwards.set(1, 0.7, 0.4).projectOnPlane(along.clone().normalize());
  return castOn(surface, origin.clone().addScaledVector(inwards.normalize(), 1e-4), along);
}

/** The object itself rather than the untouched groups the graph wrapped it in: its pose is the one that counts. */
function payload(object: THREE.Object3D): THREE.Object3D {
  let inner = object;
  while (inner instanceof THREE.Group && inner.children.length === 1) {
    if (inner.matrixAutoUpdate) inner.updateMatrix();
    if (!inner.matrix.equals(IDENTITY)) break;
    inner = inner.children[0];
  }
  return inner;
}
const IDENTITY = new THREE.Matrix4();

/** How far the object reaches below its own origin once `turn` has replaced its pose, whose inverse is `undo`. */
function depthBelow(object: THREE.Object3D, turn: THREE.Matrix4, undo: THREE.Matrix4): number {
  let lowest = Infinity;
  const m = new THREE.Matrix4();
  for (const mesh of meshesOf(object)) {
    const e = m.copy(turn).multiply(undo).multiply(worldMatrixOf(mesh)).elements;
    const position = mesh.geometry.getAttribute("position");
    for (let i = 0; i < position.count; i++) {
      lowest = Math.min(lowest, e[1] * position.getX(i) + e[5] * position.getY(i) + e[9] * position.getZ(i) + e[13]);
    }
  }
  return Number.isFinite(lowest) ? -lowest : 0;
}

/** A place on a wire, or in a saved file. */
function pointOf(value: unknown): THREE.Vector3 | null {
  if (value instanceof THREE.Matrix4) return new THREE.Vector3().setFromMatrixPosition(value);
  const at = asVector3(value, NOWHERE);
  return at === NOWHERE ? null : at;
}
const NOWHERE = new THREE.Vector3();

export const SNAP_TO_SURFACE_NODE: NodeDefinition = {
  type: "transform/snap-to-surface",
  label: "Snap to Surface",
  category: "transform",
  description:
    "Puts something down on a surface: a house on a hill, a cup on a table, a sticker on a ball. Wire an object, or only a place, a matrix or a list of points; the surface can be any object. Where there is nothing to stand on, it stays where it was.",
  pure: true,
  inputs: [
    { id: "object", label: "Object", type: "geometry", owns: true },
    { id: "surface", label: "Surface", type: "geometry" },
    { id: "place", label: "Place (Position, Matrix, Points)", type: "any" },
    { id: "turn", label: "Turn (°)", type: "value" },
    { id: "lift", label: "Above the Surface", type: "value" },
    { id: "direction", label: "Direction", type: "vector" },
  ],
  outputs: [
    { id: "geometry", label: "Geometry", type: "geometry" },
    { id: "matrix", label: "Matrix", type: "matrix" },
    { id: "position", label: "Position", type: "vector" },
    { id: "normal", label: "Normal", type: "vector" },
    { id: "height", label: "Height of the Surface", type: "value" },
    { id: "found", label: "On the Surface", type: "value" },
    { id: "points", label: "Points", type: "list" },
    { id: "normals", label: "Normals", type: "list" },
  ],
  defaultParams: { way: "top", direction: new THREE.Vector3(0, -1, 0), lean: 1, turn: 0, lift: 0, rests: "lowest", at: new THREE.Vector3(0, 0, 0) },
  paramFields: [
    {
      id: "way",
      label: "Goes",
      kind: "select",
      options: ["top", "below", "nearest", "direction"],
      optionLabels: ["Down, onto the Highest Surface", "Down from Where It Is (indoors, under a bridge)", "To the Nearest Point (a wall, a ball)", "Along a Direction, from Where It Is"],
    },
    { id: "direction", label: "Direction", kind: "vector", step: 0.1, showIf: { way: ["direction"] } },
    { id: "lean", label: "Leans with the Surface (0–1)", kind: "number", step: 0.1 },
    { id: "turn", label: "Turn (°)", kind: "number", step: 5 },
    { id: "lift", label: "Above the Surface", kind: "number", step: 0.05 },
    { id: "rests", label: "An Object Rests on", kind: "select", options: ["lowest", "origin"], optionLabels: ["Its Lowest Point", "Its Origin"] },
    // Not named after its socket: an unwired socket would be given it, and send every object there.
    { id: "at", label: "Place (with no object and no wire)", kind: "vector" },
  ],
  evaluate: (inputs, params, ctx) => {
    let group = snapCache.get(ctx.nodeId);
    if (!group) snapCache.set(ctx.nodeId, (group = new THREE.Group()));
    group.clear();
    group.matrixAutoUpdate = false;
    group.matrix.identity();
    group.userData.nodeId = ctx.nodeId;

    const wired = inputs.object instanceof THREE.Object3D ? inputs.object : null;
    const object = wired && (wired.parent && wired.parent !== group ? wired.clone(true) : wired);
    if (object) group.add(object);
    const own = object ? worldMatrixOf(payload(object)) : new THREE.Matrix4();

    const way = String(params.way ?? "top") as Way;
    const lean = Math.max(0, Math.min(1, numberInput(undefined, params.lean, 1)));
    const lift = numberInput(inputs.lift, params.lift, 0);
    const direction = asVector3(inputs.direction, asVector3(params.direction, DOWN));
    const surface = inputs.surface instanceof THREE.Object3D ? surfaceOf(inputs.surface) : null;
    // Away from what it was dropped on: up for what falls, off the wall for what is stuck to it.
    const away = (hit: SurfaceHit) => (way === "nearest" ? hit.normal : way === "direction" ? direction.clone().normalize().negate() : UP);
    const land = (from: THREE.Vector3) => {
      const hit = surface && find(surface, from, way, direction);
      return { hit, at: hit ? hit.point.clone().addScaledVector(away(hit), lift) : from.clone() };
    };

    const list = Array.isArray(inputs.place) ? inputs.place : null;
    const landed = list?.flatMap((value) => {
      const from = pointOf(value);
      return from ? [land(from)] : [];
    });

    const place = list ? list.find((value) => pointOf(value)) : inputs.place;
    const from = pointOf(place) ?? (object ? new THREE.Vector3().setFromMatrixPosition(own) : asVector3(params.at, new THREE.Vector3()).clone());
    const { hit, at } = landed?.[0] ?? land(from);

    // How it stands: as the matrix wired says, at its own size; or as it already did.
    const pose = place instanceof THREE.Matrix4 ? (object ? new THREE.Matrix4().extractRotation(place).scale(new THREE.Vector3().setFromMatrixScale(own)) : place.clone()) : own.clone();
    pose.setPosition(0, 0, 0);
    pose.premultiply(new THREE.Matrix4().makeRotationY(THREE.MathUtils.degToRad(numberInput(inputs.turn, params.turn, 0))));
    const tilt = new THREE.Quaternion();
    if (hit) tilt.slerp(new THREE.Quaternion().setFromUnitVectors(UP, hit.normal), lean);
    const undo = own.clone().invert();
    if (object && hit && params.rests !== "origin") at.addScaledVector(UP.clone().applyQuaternion(tilt), depthBelow(object, pose, undo));
    const matrix = pose.premultiply(new THREE.Matrix4().makeRotationFromQuaternion(tilt)).setPosition(at);
    // What is inside keeps its own matrix: the group makes up the difference.
    if (object) group.matrix.copy(matrix).multiply(undo);

    return {
      geometry: group,
      matrix,
      position: at.clone(),
      normal: hit ? hit.normal.clone() : UP.clone(),
      height: hit ? hit.point.y : 0,
      found: fromBoolean(hit !== null),
      points: (landed ?? [{ hit, at }]).map((one) => one.at.clone()),
      normals: (landed ?? [{ hit, at }]).map((one) => (one.hit ? one.hit.normal.clone() : UP.clone())),
    };
  },
};
