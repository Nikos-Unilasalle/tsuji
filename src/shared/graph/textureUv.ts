import * as THREE from "three";

/*
 * A texture node's own UV Scale / UV Offset (Image Texture, Procedural
 * Texture, AI Texture), carried on the texture it outputs.
 *
 * The object the texture dresses (a primitive, Texture to Plane...) sets the
 * map's repeat / offset from its own UV Scale / Offset on every evaluation,
 * which used to overwrite whatever the texture node had set: wiring a
 * Compose Vector into the texture node's UV Scale did nothing. The texture
 * node now records its tiling here, and the object composes the two.
 */

export interface TextureUv {
  scale: [number, number];
  offset: [number, number];
}

const IDENTITY: TextureUv = { scale: [1, 1], offset: [0, 0] };

/** Sets the texture's tiling and records it as the texture node's own. */
export function setTextureUv(texture: THREE.Texture, scaleX: number, scaleY: number, offsetX: number, offsetY: number): void {
  texture.repeat.set(scaleX, scaleY);
  texture.offset.set(offsetX, offsetY);
  texture.userData.uvTransform = { scale: [scaleX, scaleY], offset: [offsetX, offsetY] } satisfies TextureUv;
}

/** The tiling a texture node gave `texture` (none: 1 × 1, no offset). */
export function textureUvOf(texture: THREE.Texture | null | undefined): TextureUv {
  const uv = texture?.userData?.uvTransform as TextureUv | undefined;
  if (!uv || !Array.isArray(uv.scale) || !Array.isArray(uv.offset)) return IDENTITY;
  const finite = (v: number, fallback: number) => (Number.isFinite(v) ? v : fallback);
  return {
    scale: [finite(uv.scale[0], 1), finite(uv.scale[1], 1)],
    offset: [finite(uv.offset[0], 0), finite(uv.offset[1], 0)],
  };
}

/**
 * The object's tiling (its own UV Scale / Offset) applied on top of the
 * texture node's: UVs scaled and shifted by the object first, then by the
 * texture node — u' = (u · objectScale + objectOffset) · textureScale + textureOffset.
 */
export function composeTextureUv(
  own: { scaleX: number; scaleY: number; offsetX: number; offsetY: number },
  texture: THREE.Texture | null | undefined,
): { scaleX: number; scaleY: number; offsetX: number; offsetY: number } {
  const t = textureUvOf(texture);
  return {
    scaleX: own.scaleX * t.scale[0],
    scaleY: own.scaleY * t.scale[1],
    offsetX: own.offsetX * t.scale[0] + t.offset[0],
    offsetY: own.offsetY * t.scale[1] + t.offset[1],
  };
}
