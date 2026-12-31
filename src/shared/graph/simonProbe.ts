import { readFileSync } from "node:fs";
import * as THREE from "three";
import { evaluateGraph } from "./evaluate";
import { DEFAULT_REGISTRY } from "./nodes";
import { deserializeProject } from "./storage";
import type { Graph } from "./types";
import { findSkinnedMesh } from "./ik/importedSkin";

/** For tests: a small garden with Simon's body loaded, without his texture (it needs a browser). */
export function simonFile(): Uint8Array {
  const file = readFileSync("public/demos/simon.glb");
  const json = JSON.parse(file.subarray(20, 20 + file.readUInt32LE(12)).toString("utf8"));
  delete json.images; delete json.textures; delete json.samplers;
  json.materials = [{}];
  const text = Buffer.from(JSON.stringify(json));
  const padded = Buffer.concat([text, Buffer.alloc((4 - (text.length % 4)) % 4, 0x20)]);
  const bin = file.subarray(20 + file.readUInt32LE(12));
  const head = Buffer.alloc(20);
  head.write("glTF"); head.writeUInt32LE(2, 4); head.writeUInt32LE(20 + padded.length + bin.length, 8); head.writeUInt32LE(padded.length, 12); head.writeUInt32LE(0x4e4f534a, 16);
  return new Uint8Array(Buffer.concat([head, padded, bin]));
}

export async function gardenWithSimon(session: string, change?: (graph: Graph) => void) {
  const graph = deserializeProject(readFileSync("src/shared/game/fixtures/garden_door.tsuji", "utf8"), DEFAULT_REGISTRY).canvases[0];
  change?.(graph);
  const node = graph.nodes.find((n) => n.id === "simon")!;
  const field = DEFAULT_REGISTRY.get("object/gltf")!.dynamicParamFields!(node).find((f) => f.id === "filePath") as unknown as { onLoaded: (id: string, path: string, content: Uint8Array) => void };
  field.onLoaded("simon", "demos/simon.glb", simonFile());
  let frame = 0;
  const game = {
    graph,
    results: new Map() as ReturnType<typeof evaluateGraph>,
    step(patch: Record<string, unknown> = {}) {
      frame++;
      game.results = evaluateGraph(graph, DEFAULT_REGISTRY, { time: frame / 60, step: frame, nodeId: "", fps: 60, currentFrame: -1, sessionId: session, isPlaying: true, simulationRun: true, ...patch } as never);
    },
    run(seconds: number, each?: () => void) { for (let i = 0; i < Math.round(seconds * 60); i++) { game.step(); each?.(); } },
    out: (id: string) => game.results.get(id)! as Record<string, any>,
    /** The drawn body: every vertex where the bones take it. */
    body() {
      const drawn = game.out("player").geometry as THREE.Object3D;
      // Skinned on the CPU when it is small: a plain mesh, already posed.
      let mesh = findSkinnedMesh(drawn) as THREE.Mesh | null;
      drawn.traverse((o) => { if (!mesh && o instanceof THREE.Mesh && o.geometry.attributes.position.count > 1000) mesh = o; });
      if (!mesh) throw new Error("no body drawn");
      (mesh as THREE.Mesh).updateWorldMatrix(true, true);
      return mesh as THREE.Mesh;
    },
  };
  for (let i = 0; i < 200 && !findSkinnedMesh(game.results.get("simon")?.geometry); i++) {
    game.step();
    await new Promise((r) => setTimeout(r, 10));
  }
  return game;
}

/** Lowest vertices of each boot: where the feet touch, left and right. */
export function soles(side: 1 | -1, rest: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): number[] {
  const out: number[] = [];
  for (let v = 0; v < rest.count; v++) if (rest.getY(v) < 0.02 && rest.getX(v) * side > 0) out.push(v);
  return out;
}
