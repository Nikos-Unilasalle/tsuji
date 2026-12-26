import * as THREE from "three";
import type { NodeDefinition } from "../types";
import { standHeight, type LandscapeField } from "../../game/landscapeField";
import { dragHandle, readPath, round, scriptHandles, writePath, type CardSchema } from "../../game/cards/cards";

/** Where the view draws the handles of a node whose lines have places: standing on the ground. */
export function handlePoints(schema: CardSchema, text: string, active: unknown, field: LandscapeField | null): THREE.Vector3[] {
  return scriptHandles(schema, text, Number(active ?? -1)).map((h) => new THREE.Vector3(h.x, standHeight(field, h.x, h.z) + 0.3, h.z));
}

/** Dragging one of them rewrites its line, and makes it the active card. */
export function scriptHandleDefs(schema: CardSchema, param: string): Pick<NodeDefinition, "paramHandles" | "paramHandleAxes" | "paramHandleDots"> {
  return {
    paramHandleDots: true,
    paramHandles: (index, position, params) => {
      const moved = dragHandle(schema, String(params[param] ?? ""), Number(params.active ?? -1), index, position.x, position.z);
      return moved ? { [param]: moved.text } : null;
    },
    paramHandleAxes: () => ["x", "z"],
  };
}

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
