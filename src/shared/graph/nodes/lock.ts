import * as THREE from "three";
import { growingSockets } from "../dynamicInputs";
import { NodeDefinition } from "../types";

const INPUT_PREFIX = "in";

/** Where Lock leaves the objects it locks in its result, for the viewport's picking to skip. */
export const LOCKED_OBJECTS_KEY = "__lockedObjects";

/**
 * Lock — the objects wired in can't be selected by clicking them in the 3D
 * view, like Blender's "Disable Selection" or a locked layer: a click goes
 * through to whatever lies behind. They are still drawn as before; Lock
 * neither owns nor changes them, it only names them (see the picking in
 * Viewport.tsx). Selecting them from the graph still works.
 */
export const LOCK_NODE: NodeDefinition = {
  type: "structure/lock",
  label: "Lock",
  category: "structure",
  description:
    "Objects wired in can no longer be selected by clicking them in the 3D view; clicks go through to what lies behind. They are still drawn.",
  pure: true,
  inputs: [{ id: `${INPUT_PREFIX}0`, label: "In 1", type: "geometry" }],
  dynamicInputs: (connections) =>
    growingSockets(connections, INPUT_PREFIX, (i) => ({
      id: `${INPUT_PREFIX}${i}`,
      label: `In ${i + 1}`,
      type: "geometry",
    })),
  outputs: [],
  defaultParams: { locked: true },
  paramFields: [{ id: "locked", label: "Locked", kind: "boolean" }],
  evaluate: (inputs, params) => {
    if (!params.locked) return { [LOCKED_OBJECTS_KEY]: [] };
    const objects: THREE.Object3D[] = [];
    for (const [key, value] of Object.entries(inputs)) {
      if (key.startsWith(INPUT_PREFIX) && value instanceof THREE.Object3D) objects.push(value);
    }
    return { [LOCKED_OBJECTS_KEY]: objects };
  },
};
