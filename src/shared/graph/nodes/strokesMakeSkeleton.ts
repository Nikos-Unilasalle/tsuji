import * as THREE from "three";
import type { Connection, NodeInstance } from "../types";
import { newNodeParams } from "../cloneGraph";
import type { RigData } from "../ik/skinning";
import { RIG_SKELETON_NODE } from "./skeleton";
import { SKIN_NODE } from "./skin";

/*
 * Make Skeleton, the Strokes to SDF node's button: a Skeleton node holding
 * the strokes' joints (the Rig output, at rest) and a Skin wired to pose the
 * clay with it. The Skeleton takes the Grease Pencil's matrix, the frame the
 * strokes and the clay are in, so its joints sit inside the clay. It starts
 * in Pose mode: drag a joint and the clay follows, keyframe the joints to
 * animate.
 */

export interface MadeSkeleton {
  nodes: NodeInstance[];
  connections: Connection[];
  skeletonId: string;
}

export function makeSkeletonNodes(
  clay: NodeInstance,
  /** The wires into the clay node (its Grease Pencil source among them). */
  incoming: readonly Connection[],
  rig: Pick<RigData, "parents" | "rest" | "names">,
  newId: () => string,
): MadeSkeleton | null {
  if (rig.rest.length === 0) return null;
  const skeletonId = newId();
  const skinId = newId();
  const rest = rig.rest.map((p) => p.clone());
  const skeleton: NodeInstance = {
    id: skeletonId,
    type: RIG_SKELETON_NODE.type,
    params: {
      ...newNodeParams(RIG_SKELETON_NODE),
      pointsList: rest.map((p) => p.clone()),
      restPoints: rest.map((p) => p.clone()),
      parents: [...rig.parents],
      names: rig.names ? [...rig.names] : rest.map((_, i) => `Joint ${i + 1}`),
      mode: "Pose",
      location: new THREE.Vector3(0, 0, 0),
      name: "Clay skeleton",
    },
    position: { x: clay.position.x, y: clay.position.y + 260 },
  };
  const skin: NodeInstance = {
    id: skinId,
    type: SKIN_NODE.type,
    // World: the Skeleton carries the Grease Pencil's matrix and so does the
    // clay; they meet in world space. (In Rig space the clay's vertices are
    // taken as rig coordinates and placed by both matrices: scaled twice.)
    params: { ...newNodeParams(SKIN_NODE), bindSpace: "World", name: "Clay pose" },
    position: { x: clay.position.x + 300, y: clay.position.y + 120 },
  };
  const wire = (fromNode: string, fromSocket: string, toNode: string, toSocket: string): Connection => ({ id: newId(), fromNode, fromSocket, toNode, toSocket });
  const connections = [wire(clay.id, "geometry", skinId, "geometry"), wire(skeletonId, "geometry", skinId, "rig")];
  const source = incoming.find((c) => c.toNode === clay.id && c.toSocket === "geometry");
  if (source) connections.push(wire(source.fromNode, "matrix", skeletonId, "matrix"));
  return { nodes: [skeleton, skin], connections, skeletonId };
}
