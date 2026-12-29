import { describe, expect, it } from "vitest";
import {
  LAYERS_PER_SPLAT_TEXTURE,
  MAX_GPU_LAYERS,
  buildSplatFragmentShader,
  compositeOnGpu,
  packSplatBytes,
  splatTextureCount,
} from "./splatCompositorGPU";
import {
  SplatMap,
  bytesToBase64,
  fillMissingWeight,
  fitSplat,
  isSplatEnvelope,
  parseSplatEnvelope,
  restoreSplat,
  serializeSplat,
  unpackLayerGroup,
} from "./splatSerialization";
import { createSplatBuffer, serializeSplatBuffer } from "./textureMixEngine";

describe("packSplatBytes", () => {
  it("quantizes weights into RGBA channels, one layer per channel", () => {
    const w = 2;
    const h = 2;
    const layers = 3;
    const weights = new Float32Array(w * h * layers);
    // Pixel 0: layer0 = 1, pixel 1: layer2 = 0.5.
    weights[0] = 1;
    weights[1 * layers + 2] = 0.5;

    const bytes = new Uint8Array(w * h * 4);
    packSplatBytes(weights, w, h, layers, [bytes]);

    expect(bytes[0]).toBe(255);
    expect(bytes[1]).toBe(0);
    expect(bytes[6]).toBe(128); // pixel 1, blue channel = layer 2
    // The fourth channel has no layer behind it and must be zero.
    expect(bytes[3]).toBe(0);
  });

  it("spreads layers past the fourth into the second texture", () => {
    const layers = 6;
    const weights = new Float32Array(1 * 1 * layers);
    weights[5] = 1; // layer 5 -> texture 1, green channel

    const t0 = new Uint8Array(4);
    const t1 = new Uint8Array(4);
    packSplatBytes(weights, 1, 1, layers, [t0, t1]);

    expect(Array.from(t0)).toEqual([0, 0, 0, 0]);
    expect(t1[1]).toBe(255);
  });

  it("only repacks the requested region", () => {
    const size = 4;
    const layers = 2;
    const weights = new Float32Array(size * size * layers).fill(1);
    const bytes = new Uint8Array(size * size * 4);

    packSplatBytes(weights, size, size, layers, [bytes], { minX: 0, minY: 0, maxX: 0, maxY: 0 });
    expect(bytes[0]).toBe(255);
    // Anything outside the rect must be untouched — that is the whole point.
    expect(bytes[(3 * size + 3) * 4]).toBe(0);
  });

  it("sizes the texture set from the layer count", () => {
    expect(splatTextureCount(1)).toBe(1);
    expect(splatTextureCount(LAYERS_PER_SPLAT_TEXTURE)).toBe(1);
    expect(splatTextureCount(LAYERS_PER_SPLAT_TEXTURE + 1)).toBe(2);
    expect(splatTextureCount(MAX_GPU_LAYERS)).toBe(2);
  });
});

describe("buildSplatFragmentShader", () => {
  it("unrolls one guarded block per layer slot", () => {
    const src = buildSplatFragmentShader(MAX_GPU_LAYERS);
    for (let i = 0; i < MAX_GPU_LAYERS; i++) {
      expect(src).toContain(`uniform sampler2D uLayer${i};`);
      expect(src).toContain(`if (uLayerCount > ${i})`);
    }
    // Weights come from two RGBA textures, not a sampler array.
    expect(src).toContain("w0[0]");
    expect(src).toContain("w1[0]");
    expect(src).not.toContain("uLayers[");
  });

  it("normalizes by the accumulated weight so drifted maps stay stable", () => {
    expect(buildSplatFragmentShader()).toContain("acc / total");
  });
});

describe("compositeOnGpu", () => {
  it("declines without a renderer, so the caller falls back to the CPU", () => {
    const weights = createSplatBuffer(4, 4, 2);
    expect(compositeOnGpu(null, {}, [{ color: "#fff" }], weights, 4, 2)).toBeNull();
  });

  it("declines when there are more layers than the shader binds", () => {
    const weights = createSplatBuffer(4, 4, 12);
    const fakeRenderer = {} as never;
    expect(compositeOnGpu(fakeRenderer, {}, [], weights, 4, MAX_GPU_LAYERS + 1)).toBeNull();
  });
});

/** Smooth weights over every layer, summing to 1 in bytes. */
function painted(res: number, layers: number): Float32Array {
  const weights = createSplatBuffer(res, res, layers);
  for (let p = 0; p < res * res; p++) {
    let left = 255;
    for (let l = 1; l < layers; l++) {
      const w = Math.min(left, Math.round(60 * (1 + Math.sin(p / 40 + l))));
      weights[p * layers + l] = w / 255;
      left -= w;
    }
    weights[p * layers] = left / 255;
  }
  return weights;
}

function restored(text: string, res: number): SplatMap | null {
  let map: SplatMap | null = null;
  restoreSplat(text, res, (m) => {
    map = m;
  });
  return map;
}

describe("splat persistence", () => {
  it.each([1, 2, 3, 4, 5, 8])("gives back every weight of %i layers", (layers) => {
    const weights = painted(32, layers);
    const map = restored(serializeSplat(weights, 32, 32, layers), 32);
    expect(map).toMatchObject({ width: 32, height: 32, layerCount: layers });
    expect(map!.weights).toEqual(weights);
  });

  it("stays small on a full-size map", () => {
    expect(serializeSplat(painted(1024, 4), 1024, 1024, 4).length).toBeLessThan(400_000);
  });

  it("still restores files written in the raw format", () => {
    const weights = painted(16, 3);
    expect(restored(serializeSplatBuffer(weights), 16)?.weights).toEqual(weights);
  });

  it("recognizes the PNG envelopes of older files", () => {
    const envelope = JSON.stringify({ v: 1, w: 4, h: 4, l: 2, png: ["data:image/png;base64,x"] });
    expect(parseSplatEnvelope(envelope)?.l).toBe(2);
    expect(isSplatEnvelope(serializeSplat(createSplatBuffer(4, 4, 2), 4, 4, 2))).toBe(false);
    expect(parseSplatEnvelope("{\"v\":1, broken")).toBeNull();
  });

  it("leaves no texel black where an older file lost its weights", () => {
    const map: SplatMap = { width: 2, height: 1, layerCount: 6, weights: new Float32Array(12) };
    unpackLayerGroup(map, new Uint8ClampedArray([0, 0, 0, 0, 0, 0, 0, 255]), 0);
    unpackLayerGroup(map, new Uint8ClampedArray(8), 1);
    fillMissingWeight(map);
    expect([...map.weights]).toEqual([1, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0]);
  });

  it("answers nothing for an empty or broken payload", () => {
    for (const text of ["", "splat2:4:4:2:AAAA", "splat2:4:4", "{\"v\":1, broken", "%%%"]) {
      expect(restored(text, 4)).toBeNull();
    }
  });

  it("fits a painting to another resolution and layer count", () => {
    const map: SplatMap = { width: 2, height: 2, layerCount: 2, weights: new Float32Array([1, 0, 0, 1, 1, 0, 0, 1]) };
    const wider = fitSplat(map, 4, 3);
    expect(wider.length).toBe(4 * 4 * 3);
    expect([...wider.slice(0, 3)]).toEqual([1, 0, 0]);
    expect([...wider.slice(9, 12)]).toEqual([0, 1, 0]);
    expect([...fitSplat(map, 2, 1)]).toEqual([1, 1, 1, 1]);
  });
});

describe("bytesToBase64", () => {
  it("encodes in chunks rather than one character at a time", () => {
    const bytes = new Uint8Array(100_000);
    for (let i = 0; i < bytes.length; i++) bytes[i] = i % 256;

    const started = Date.now();
    const encoded = bytesToBase64(bytes);
    // The old per-character concat took seconds on a buffer this size.
    expect(Date.now() - started).toBeLessThan(500);
    expect(encoded.length).toBeGreaterThan(100_000);
    expect(atob(encoded).charCodeAt(5)).toBe(5);
  });
});
