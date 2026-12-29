import * as THREE from "three";
import type { NodeDefinition } from "../types";
import { standHeight, type LandscapeField } from "../../game/landscapeField";
import { readPath, round, writePath } from "../../game/cards/cards";

/** A node that stands in one place: its handle moves that param over the ground, its height kept. */
export function placeHandleDefs(param: string): Pick<NodeDefinition, "paramHandles" | "paramHandleAxes" | "paramHandleDots"> {
  return {
    paramHandleDots: true,
    paramHandles: (_i, position, params) => {
      const y = (params[param] as { y?: number } | undefined)?.y ?? 0;
      return { [param]: new THREE.Vector3(round(position.x, 2), y, round(position.z, 2)) };
    },
    paramHandleAxes: () => ["x", "z"],
  };
}

/* "x z more, x z more": a river, a tunnel. A line of four numbers has its height second. */
const heightFirst = (rest: string) => rest.split(" ").length >= 2;

export function pathPoints(text: string, field: LandscapeField | null): THREE.Vector3[] {
  return readPath(text.replace(/\n/g, ",")).map((p) => {
    const r = p.rest.split(" ").map(Number);
    if (heightFirst(p.rest)) return new THREE.Vector3(p.x, p.z, r[0]);
    return new THREE.Vector3(p.x, standHeight(field, p.x, p.z) + 0.3, p.z);
  });
}

export function pathHandleDefs(param: string): Pick<NodeDefinition, "paramHandles" | "paramHandleAxes" | "paramHandleDots"> {
  return {
    paramHandleDots: true,
    paramHandles: (index, position, params) => {
      const points = readPath(String(params[param] ?? "").replace(/\n/g, ","));
      const p = points[index];
      if (!p) return null;
      if (heightFirst(p.rest)) {
        const rest = p.rest.split(" ");
        points[index] = { x: round(position.x), z: round(position.y), rest: [String(round(position.z)), ...rest.slice(1)].join(" ") };
      } else points[index] = { ...p, x: round(position.x), z: round(position.z) };
      return { [param]: writePath(points) };
    },
    paramHandleAxes: (index, params) => (heightFirst(readPath(String(params[param] ?? "").replace(/\n/g, ","))[index]?.rest ?? "") ? ["x", "y", "z"] : ["x", "z"]),
  };
}
