import * as THREE from "three";
import type { UvTiling } from "./textureUv";

/*
 * One picture, several objects, each with its own tiling.
 *
 * three keeps a map's repeat and offset on the texture, not on the material, so objects that share a wired texture
 * would all show the tiling of whoever wrote last. Here an object that wants another tiling than the texture's gets a
 * view of it: an object that is the texture in every way (its image, version, wrapping, flags, read through the
 * prototype and so always current, video and canvas included) except for the repeat and offset, which are its own.
 * three shares one GPU texture between textures of the same source, so a view costs no memory there.
 *
 * What a GPU pass draws into has no source to share: there, the tiling is set as each material is about to be drawn.
 */

export type MapSlot = "map" | "normalMap" | "roughnessMap";

interface Held {
  views: Map<MapSlot, { of: THREE.Texture; view: THREE.Texture; release: () => void }>;
  drawn: Map<MapSlot, { of: THREE.Texture; uv: UvTiling }>;
}
const held = new WeakMap<THREE.Material, Held>();
const hooked = new WeakSet<THREE.Material>();

function makeView(of: THREE.Texture): THREE.Texture {
  const view = Object.create(of) as THREE.Texture;
  const fresh = new THREE.Texture();
  const own = (value: unknown) => ({ value, writable: true, configurable: true, enumerable: true });
  Object.defineProperties(view, {
    id: own(fresh.id),
    uuid: own(fresh.uuid),
    repeat: own(new THREE.Vector2(1, 1)),
    offset: own(new THREE.Vector2()),
    matrix: own(new THREE.Matrix3()),
    // The renderer listens to each texture apart, to free what it holds for it.
    _listeners: own({}),
    needsUpdate: { configurable: true, set: (value: boolean) => void (of.needsUpdate = value) },
  });
  return view;
}

function heldBy(material: THREE.Material): Held {
  let h = held.get(material);
  if (h) return h;
  const made: Held = (h = { views: new Map(), drawn: new Map() });
  held.set(material, made);
  material.addEventListener("dispose", () => {
    for (const { release } of made.views.values()) release();
    made.views.clear();
  });
  return h;
}

function setBeforeDrawing(material: THREE.Material, h: Held): void {
  const previous = material.onBeforeRender;
  material.onBeforeRender = function (...args) {
    previous.apply(this, args);
    for (const { of, uv } of h.drawn.values()) {
      of.repeat.set(uv.scaleX, uv.scaleY);
      of.offset.set(uv.offsetX, uv.offsetY);
    }
  };
}

/** What to put in that slot of the material for it to show `texture` tiled that way. Never writes the texture's tiling. */
export function tiledTexture(material: THREE.Material, slot: MapSlot, texture: THREE.Texture | null, uv: UvTiling): THREE.Texture | null {
  let h = held.get(material);
  const drop = () => {
    h?.views.get(slot)?.release();
    h?.views.delete(slot);
  };
  if (!texture?.isRenderTargetTexture) h?.drawn.delete(slot);
  if (!texture) {
    drop();
    return null;
  }
  if (texture.isRenderTargetTexture) {
    drop();
    h = heldBy(material);
    h.drawn.set(slot, { of: texture, uv: { scaleX: uv.scaleX, scaleY: uv.scaleY, offsetX: uv.offsetX, offsetY: uv.offsetY } });
    if (!hooked.has(material)) {
      hooked.add(material);
      setBeforeDrawing(material, h);
    }
    return texture;
  }
  if (texture.repeat.x === uv.scaleX && texture.repeat.y === uv.scaleY && texture.offset.x === uv.offsetX && texture.offset.y === uv.offsetY) {
    drop();
    return texture;
  }
  h = heldBy(material);
  let entry = h.views.get(slot);
  if (entry?.of !== texture) {
    drop();
    const view = makeView(texture);
    const free = () => view.dispose();
    texture.addEventListener("dispose", free);
    entry = { of: texture, view, release: () => (texture.removeEventListener("dispose", free), view.dispose()) };
    h.views.set(slot, entry);
  }
  entry.view.repeat.set(uv.scaleX, uv.scaleY);
  entry.view.offset.set(uv.offsetX, uv.offsetY);
  return entry.view;
}

/** Fills that slot of the material, the picture repeating. `colorSpace` is the one the slot is read in, if it matters. */
export function wearTexture(material: THREE.Material, slot: MapSlot, texture: THREE.Texture | null, uv: UvTiling, colorSpace?: THREE.ColorSpace): void {
  const slots = material as THREE.Material & Partial<Record<MapSlot, THREE.Texture | null>>;
  const before = slots[slot] ?? null;
  const next = tiledTexture(material, slot, texture, uv);
  slots[slot] = next;
  if (!texture) return;
  const same = texture.wrapS === THREE.RepeatWrapping && texture.wrapT === THREE.RepeatWrapping && (colorSpace === undefined || texture.colorSpace === colorSpace);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  if (colorSpace !== undefined) texture.colorSpace = colorSpace;
  // Sent to the GPU again only for a reason: a tiling that moves is not one.
  if (!same || next !== before || texture.version === 0) texture.needsUpdate = true;
}
