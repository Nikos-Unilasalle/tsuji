/**
 * Persistence for multi-layer splat weights.
 *
 * Three formats have existed:
 * - raw bytes in base64: exact, but 5.6 MB for 1024² and four layers, more
 *   than the autosave quota;
 * - `{"v":1,...}`: four layers to the RGBA channels of a PNG, through a canvas.
 *   A canvas multiplies colour by alpha, and alpha was the fourth layer's
 *   weight: wherever that layer was absent the other three were erased. Files
 *   saved that way are still read, for what is left in them;
 * - `splat2:...`, written now: the bytes layer after layer, each as its
 *   difference from the texel before, packed with zlib. Exact and compact, and
 *   no canvas comes near the weights.
 */

import { unzlibSync, zlibSync } from "three/examples/jsm/libs/fflate.module.js";

/** Layers packed per PNG image in v1 files, one per RGBA channel. */
export const LAYERS_PER_IMAGE = 4;

const HEAD = "splat2";

/** Weights with the size they were painted at. */
export interface SplatMap {
  width: number;
  height: number;
  layerCount: number;
  /** width * height * layerCount, layers interleaved. */
  weights: Float32Array;
}

export interface SplatEnvelope {
  v: 1;
  w: number;
  h: number;
  /** Layer count, which may not be a multiple of LAYERS_PER_IMAGE. */
  l: number;
  /** One data URL per group of four layers. */
  png: string[];
}

/** True when the string is one of the v1 PNG envelopes. */
export function isSplatEnvelope(serialized: string): boolean {
  return typeof serialized === "string" && serialized.startsWith('{"v":1');
}

export function parseSplatEnvelope(serialized: string): SplatEnvelope | null {
  if (!isSplatEnvelope(serialized)) return null;
  try {
    const parsed = JSON.parse(serialized) as SplatEnvelope;
    if (parsed.v !== 1 || !Array.isArray(parsed.png)) return null;
    return parsed;
  } catch {
    return null;
  }
}

const validSize = (w: number, h: number, l: number) =>
  Number.isInteger(w) && Number.isInteger(h) && Number.isInteger(l) &&
  w > 0 && h > 0 && l > 0 && w <= 4096 && h <= 4096 && l <= 32;

/** The weights as text, exact to the 8 bits they are stored in. */
export function serializeSplat(weights: Float32Array, width: number, height: number, layerCount: number): string {
  const count = Math.max(1, layerCount);
  const pixels = width * height;
  if (weights.length !== pixels * count) return "";

  const bytes = new Uint8Array(pixels * count);
  for (let l = 0; l < count; l++) {
    let before = 0;
    for (let i = 0; i < pixels; i++) {
      const v = Math.round(Math.max(0, Math.min(1, weights[i * count + l])) * 255);
      bytes[l * pixels + i] = v - before;
      before = v;
    }
  }
  return `${HEAD}:${width}:${height}:${count}:${bytesToBase64(zlibSync(bytes, { level: 6 }))}`;
}

function decodeSplat(serialized: string): SplatMap | null {
  const [, w, h, l, data] = serialized.split(":");
  const [width, height, layerCount] = [Number(w), Number(h), Number(l)];
  if (!validSize(width, height, layerCount) || !data) return null;
  try {
    const bytes = unzlibSync(base64ToBytes(data));
    const pixels = width * height;
    if (bytes.length !== pixels * layerCount) return null;
    const weights = new Float32Array(bytes.length);
    for (let layer = 0; layer < layerCount; layer++) {
      let v = 0;
      for (let i = 0; i < pixels; i++) {
        v = (v + bytes[layer * pixels + i]) & 255;
        weights[i * layerCount + layer] = v / 255;
      }
    }
    return { width, height, layerCount, weights };
  } catch {
    return null;
  }
}

/** The first format carries no size: `res` says how to cut it into layers. */
function decodeRaw(serialized: string, res: number): SplatMap | null {
  try {
    const bytes = base64ToBytes(serialized);
    const layerCount = bytes.length / (res * res);
    if (!validSize(res, res, layerCount)) return null;
    return { width: res, height: res, layerCount, weights: Float32Array.from(bytes, (b) => b / 255) };
  } catch {
    return null;
  }
}

/** Reads one v1 image's RGBA bytes into the four layers it holds. */
export function unpackLayerGroup(map: SplatMap, bytes: Uint8ClampedArray, groupIndex: number): void {
  const { width, height, layerCount, weights } = map;
  const base = groupIndex * LAYERS_PER_IMAGE;
  for (let pixel = 0; pixel < width * height; pixel++) {
    for (let c = 0; c < LAYERS_PER_IMAGE && base + c < layerCount; c++) {
      weights[pixel * layerCount + base + c] = bytes[pixel * 4 + c] / 255;
    }
  }
}

/** Gives the first layer whatever weight is missing, so that no texel is left to nothing (black). */
export function fillMissingWeight(map: SplatMap): void {
  const { layerCount, weights } = map;
  for (let at = 0; at < weights.length; at += layerCount) {
    let sum = 0;
    for (let l = 0; l < layerCount; l++) sum += weights[at + l];
    if (sum < 1) weights[at] += 1 - sum;
  }
}

function restoreEnvelope(envelope: SplatEnvelope, onDone: (map: SplatMap | null) => void): void {
  const { w: width, h: height, l: layerCount, png } = envelope;
  if (!validSize(width, height, layerCount) || png.length === 0 || typeof Image === "undefined") {
    onDone(null);
    return;
  }

  const map: SplatMap = { width, height, layerCount, weights: new Float32Array(width * height * layerCount) };
  let remaining = png.length;
  let failed = false;
  const landed = () => {
    if (--remaining > 0) return;
    if (failed) {
      onDone(null);
      return;
    }
    fillMissingWeight(map);
    onDone(map);
  };

  png.forEach((dataUrl, groupIndex) => {
    const img = new Image();
    img.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (ctx) {
          ctx.drawImage(img, 0, 0, width, height);
          unpackLayerGroup(map, ctx.getImageData(0, 0, width, height).data, groupIndex);
        } else {
          failed = true;
        }
      } catch {
        failed = true;
      }
      landed();
    };
    img.onerror = () => {
      failed = true;
      landed();
    };
    img.src = dataUrl;
  });
}

/**
 * Restores weights from any format, at the size they were painted at.
 *
 * Only v1 files answer later (an image decodes asynchronously); the others
 * call `onDone` before returning.
 */
export function restoreSplat(serialized: string, res: number, onDone: (map: SplatMap | null) => void): void {
  if (!serialized) {
    onDone(null);
    return;
  }
  if (serialized.startsWith(`${HEAD}:`)) {
    onDone(decodeSplat(serialized));
    return;
  }
  if (isSplatEnvelope(serialized)) {
    const envelope = parseSplatEnvelope(serialized);
    if (envelope) restoreEnvelope(envelope, onDone);
    else onDone(null);
    return;
  }
  onDone(decodeRaw(serialized, res));
}

/** The same painting at another resolution or layer count. What a removed layer covered goes to the first one. */
export function fitSplat(from: SplatMap, res: number, layerCount: number): Float32Array {
  const count = Math.max(1, layerCount);
  if (from.width === res && from.height === res && from.layerCount === count) return from.weights;

  const to: SplatMap = { width: res, height: res, layerCount: count, weights: new Float32Array(res * res * count) };
  const kept = Math.min(from.layerCount, count);
  const at = (x: number, y: number, l: number) => from.weights[(y * from.width + x) * from.layerCount + l];
  for (let y = 0; y < res; y++) {
    const sy = Math.max(0, Math.min(from.height - 1, ((y + 0.5) * from.height) / res - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(from.height - 1, y0 + 1);
    const ty = sy - y0;
    for (let x = 0; x < res; x++) {
      const sx = Math.max(0, Math.min(from.width - 1, ((x + 0.5) * from.width) / res - 0.5));
      const x0 = Math.floor(sx);
      const x1 = Math.min(from.width - 1, x0 + 1);
      const tx = sx - x0;
      for (let l = 0; l < kept; l++) {
        to.weights[(y * res + x) * count + l] =
          (at(x0, y0, l) * (1 - tx) + at(x1, y0, l) * tx) * (1 - ty) +
          (at(x0, y1, l) * (1 - tx) + at(x1, y1, l) * tx) * ty;
      }
    }
  }
  fillMissingWeight(to);
  return to.weights;
}

function base64ToBytes(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * Base64 for a byte array, in chunks: building the binary string one `+=` at a
 * time was measurably seconds of frozen UI on a large map.
 */
export function bytesToBase64(bytes: Uint8Array): string {
  if (typeof btoa === "undefined") return "";
  const CHUNK = 0x8000;
  const parts: string[] = [];
  for (let i = 0; i < bytes.length; i += CHUNK) {
    parts.push(String.fromCharCode(...bytes.subarray(i, i + CHUNK)));
  }
  return btoa(parts.join(""));
}
