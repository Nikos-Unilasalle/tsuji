import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { composeTextureUv, setTextureUv, textureUvOf } from "./textureUv";
import { OBJECT_BOX_NODE as BOX_NODE } from "./nodes/object";
import { TEXTURE_PLANE_NODE } from "./nodes/texture";
import { VECTOR_COMPOSE_NODE } from "./nodes/vector";

/** A texture as a texture node hands it out: with an image, its UV Scale / Offset recorded. */
function wiredTexture(sx: number, sy: number, ox = 0, oy = 0): THREE.Texture {
  const texture = new THREE.Texture({ width: 4, height: 4 } as unknown as HTMLImageElement);
  setTextureUv(texture, sx, sy, ox, oy);
  return texture;
}

const run = (def: typeof BOX_NODE, inputs: Record<string, unknown>, params: Record<string, unknown> = {}, nodeId = `uv-${Math.random()}`) =>
  def.evaluate(inputs, { ...(def.defaultParams as Record<string, unknown>), ...params }, { time: 0, step: 0, nodeId });

describe("texture node UV Scale reaches the object", () => {
  it("composes the object's tiling with the texture node's", () => {
    const t = wiredTexture(2, 3, 0.5, 0);
    expect(textureUvOf(t)).toEqual({ scale: [2, 3], offset: [0.5, 0] });
    expect(composeTextureUv({ scaleX: 2, scaleY: 1, offsetX: 0.25, offsetY: 0 }, t)).toEqual({ scaleX: 4, scaleY: 3, offsetX: 1, offsetY: 0 });
    expect(composeTextureUv({ scaleX: 2, scaleY: 1, offsetX: 0, offsetY: 0 }, null)).toEqual({ scaleX: 2, scaleY: 1, offsetX: 0, offsetY: 0 });
  });

  it("a Box keeps the Compose Vector → Image Texture UV Scale instead of resetting it to 1", () => {
    const uv = VECTOR_COMPOSE_NODE.evaluate({ x: 4, y: 2 }, VECTOR_COMPOSE_NODE.defaultParams as Record<string, unknown>, { time: 0, step: 0, nodeId: "cv" }).out as THREE.Vector3;
    const texture = wiredTexture(uv.x, uv.y);
    const id = "uv-box";
    const mesh = run(BOX_NODE, { texture }, {}, id).geometry as THREE.Mesh;
    const map = (mesh.material as THREE.MeshStandardMaterial).map!;
    expect([map.repeat.x, map.repeat.y]).toEqual([4, 2]);
    // Evaluated again (the object re-applies its tiling every time): no compounding.
    run(BOX_NODE, { texture }, {}, id);
    expect([map.repeat.x, map.repeat.y]).toEqual([4, 2]);
  });

  it("each map keeps its own texture node's tiling", () => {
    const mesh = run(BOX_NODE, { texture: wiredTexture(1, 1), normal: wiredTexture(3, 3), roughnessMap: wiredTexture(2, 5) }, { uvScaleX: 2, uvScaleY: 2 }).geometry as THREE.Mesh;
    const m = mesh.material as THREE.MeshStandardMaterial;
    expect([m.map!.repeat.x, m.map!.repeat.y]).toEqual([2, 2]);
    expect([m.normalMap!.repeat.x, m.normalMap!.repeat.y]).toEqual([6, 6]);
    expect([m.roughnessMap!.repeat.x, m.roughnessMap!.repeat.y]).toEqual([4, 10]);
  });

  it("Texture to Plane keeps it too", () => {
    const texture = wiredTexture(3, 3);
    const mesh = run(TEXTURE_PLANE_NODE, { texture }).geometry as THREE.Mesh;
    const map = (mesh.material as THREE.MeshStandardMaterial).map!;
    expect([map.repeat.x, map.repeat.y]).toEqual([3, 3]);
  });
});
