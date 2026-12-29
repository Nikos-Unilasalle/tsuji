import * as THREE from "three";
import template from "./playerGroup.json";
import { newNodeParams } from "./cloneGraph";
import { GROUP_TYPE } from "./groups";
import { rehydrateGraphParams } from "./rehydrateParams";
import type { Connection, Graph, NodeInstance, NodeRegistry } from "./types";

/**
 * The Player of the palette: a group of ordinary nodes, an Empty that says where it starts and
 * which way it faces, and a model for its body.
 * What is inside is written in playerGroup.json, which the demo generators read too.
 */
export function playerNodes(position: { x: number; y: number }, registry: NodeRegistry, newId: () => string): { start: NodeInstance; body: NodeInstance; player: NodeInstance; wires: Connection[] } {
  const inside = structuredClone(template) as unknown as Graph;
  const ids = new Map(inside.nodes.map((n) => [n.id, newId()]));
  const subgraph = rehydrateGraphParams(
    {
      nodes: inside.nodes.map((n) => ({ ...n, id: ids.get(n.id)!, params: { ...newNodeParams(registry.get(n.type) ?? {}), ...n.params } })),
      connections: inside.connections.map((c) => {
        const [fromNode, toNode] = [ids.get(c.fromNode)!, ids.get(c.toNode)!];
        return { ...c, fromNode, toNode, id: `${fromNode}.${c.fromSocket}->${toNode}.${c.toSocket}` };
      }),
      keyframes: {}, markers: [], exposedParams: [],
    },
    registry,
  );
  const player: NodeInstance = { id: newId(), type: GROUP_TYPE, params: { name: "Player" }, position, subgraph };
  const start: NodeInstance = {
    id: newId(), type: "object/empty", position: { x: position.x - 300, y: position.y },
    params: { name: "start", location: new THREE.Vector3(0, 0, 0), rotation: new THREE.Vector3(0, 0, 0), scale: new THREE.Vector3(1, 1, 1) },
  };
  // Somebody to begin with: any model with a human skeleton takes his place.
  const gltf = registry.get("object/gltf");
  const body: NodeInstance = {
    id: newId(), type: "object/gltf", position: { x: position.x - 300, y: position.y + 260 },
    params: { ...newNodeParams(gltf ?? {}), name: "Simon", filePath: "demos/simon.glb", scale: new THREE.Vector3(1.74, 1.74, 1.74) },
  };
  const wire = (from: NodeInstance, fromSocket: string, toSocket: string): Connection => ({ id: `${from.id}.${fromSocket}->${player.id}.${toSocket}`, fromNode: from.id, fromSocket, toNode: player.id, toSocket });
  return { start, body, player, wires: [wire(start, "matrix", "start"), wire(body, "geometry", "character")] };
}
