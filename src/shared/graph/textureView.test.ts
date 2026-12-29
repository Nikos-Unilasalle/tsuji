import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { DEFAULT_REGISTRY } from "./nodes";
import { disposeNodeCaches } from "./nodeCaches";
import { setTextureUv } from "./textureUv";

const picture = () => {
  const t = new THREE.DataTexture(new Uint8Array(16).fill(255), 2, 2);
  t.needsUpdate = true;
  return t;
};
function box(id: string, inputs: Record<string, unknown>, params: Record<string, unknown> = {}) {
  const def = DEFAULT_REGISTRY.get("object/box")!;
  const mesh = def.evaluate(inputs, { ...def.defaultParams, ...params }, { nodeId: id, time: 0, step: 0 } as never).geometry as THREE.Mesh;
  return mesh.material as THREE.MeshStandardMaterial;
}
const tiling = (t: THREE.Texture | null) => [...t!.repeat.toArray(), ...t!.offset.toArray()];

describe("a texture shared by several objects", () => {
  it.each([0, 1])("keeps the tiling of each, on every map (shadeless %s)", (shadeless) => {
    const texture = picture();
    const inputs = { texture, ...(shadeless ? {} : { normal: texture, roughnessMap: texture }) };
    const a = box(`a${shadeless}`, inputs, { shadeless, uvScaleX: 2, uvScaleY: 3, uvOffsetX: 0.5 });
    const b = box(`b${shadeless}`, inputs, { shadeless, uvScaleX: 7, uvScaleY: 1 });
    const c = box(`c${shadeless}`, inputs, { shadeless });
    for (const slot of shadeless ? (["map"] as const) : (["map", "normalMap", "roughnessMap"] as const)) {
      expect(tiling(a[slot])).toEqual([2, 3, 0.5, 0]);
      expect(tiling(b[slot])).toEqual([7, 1, 0, 0]);
      // Nothing to change: the texture itself, untouched.
      expect(c[slot]).toBe(texture);
    }
    expect(tiling(texture)).toEqual([1, 1, 0, 0]);
  });

  it("does so on a Texture to Plane too, over the texture node's own tiling", () => {
    const texture = picture();
    setTextureUv(texture, 2, 2, 0, 0);
    const def = DEFAULT_REGISTRY.get("texture/plane")!;
    const plane = (id: string, x: number) => (def.evaluate({ texture, uvScale: new THREE.Vector3(x, 1, 1) }, { ...def.defaultParams }, { nodeId: id, time: 0, step: 0 } as never).geometry as THREE.Mesh).material as THREE.MeshStandardMaterial;
    const [a, b] = [plane("p1", 3), plane("p2", 5)];
    expect([a.map!.repeat.x, b.map!.repeat.x, texture.repeat.x]).toEqual([6, 10, 2]);
  });

  it("is made once, and follows its image, its version and its end", () => {
    const texture = picture();
    const first = box("live", { texture }, { uvScaleX: 2 }).map!;
    const next = box("live", { texture }, { uvScaleX: 4 }).map!;
    expect(next).toBe(first);
    expect(next.repeat.x).toBe(4);
    const version = next.version;
    texture.image = { data: new Uint8Array(4), width: 1, height: 1 } as never;
    texture.needsUpdate = true;
    expect((next.image as { width: number }).width).toBe(1);
    expect(next.version).toBe(version + 1);
    next.needsUpdate = true;
    expect(texture.version).toBe(version + 2);
    expect(next.version).toBe(version + 2);
    let freed = 0;
    next.addEventListener("dispose", () => freed++);
    texture.dispose();
    expect(freed).toBe(1);
  });

  it("is freed with its object, and the texture is not", () => {
    const texture = picture();
    let freed = 0;
    let ended = 0;
    texture.addEventListener("dispose", () => ended++);
    const material = box("gone", { texture }, { uvScaleX: 2 });
    material.map!.addEventListener("dispose", () => freed++);
    disposeNodeCaches(["gone"]);
    material.dispose();
    expect([freed, ended]).toEqual([1, 0]);
  });

  it("sets it as each is drawn when a GPU pass drew the picture", () => {
    const texture = new THREE.WebGLRenderTarget(4, 4).texture;
    const [a, b] = [box("g1", { texture }, { uvScaleX: 2 }), box("g2", { texture }, { uvScaleX: 5 })];
    const draw = (m: THREE.Material) => (m.onBeforeRender as () => void)();
    draw(a);
    expect(a.map!.repeat.x).toBe(2);
    draw(b);
    expect(b.map!.repeat.x).toBe(5);
    draw(a);
    expect(a.map!.repeat.x).toBe(2);
  });
});
