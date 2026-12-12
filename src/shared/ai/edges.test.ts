import { describe, expect, it } from "vitest";
import { mergeEdges, sobelMagnitude } from "./edges";

describe("sobelMagnitude", () => {
  it("peaks on a step and is flat elsewhere", () => {
    const w = 12;
    const h = 8;
    const img = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 6; x < w; x++) img[y * w + x] = 255;
    const mag = sobelMagnitude(img, w, h);
    const row = 4 * w;
    expect(Math.max(mag[row + 5], mag[row + 6])).toBeCloseTo(1, 5);
    expect(mag[row + 2]).toBe(0);
    expect(mag[row + 9]).toBe(0);
  });

  it("is all zero on a flat image", () => {
    expect(Array.from(sobelMagnitude(new Float32Array(100).fill(7), 10, 10)).every((v) => v === 0)).toBe(true);
  });
});

describe("mergeEdges", () => {
  it("keeps a pixel when any map passes its own threshold", () => {
    const a = Float32Array.from([0.5, 0.05, 0]);
    const b = Float32Array.from([0, 0.2, 0.05]);
    expect(Array.from(mergeEdges([{ mag: a, threshold: 0.1 }, { mag: b, threshold: 0.1 }], 3))).toEqual([255, 255, 0]);
  });
});
