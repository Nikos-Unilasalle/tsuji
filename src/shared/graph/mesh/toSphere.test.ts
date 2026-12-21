import { describe, expect, it } from "vitest";
import { toSphere } from "./toSphere";
import { createQuadBox, type PolyMesh } from "../quadMesh";

const square: PolyMesh = {
  positions: [
    [1, 0, 0], [1, 1, 0], [0, 1, 0], [-1, 1, 0], [-1, 0, 0], [-1, -1, 0], [0, -1, 0], [1, -1, 0],
  ],
  faces: [[0, 1, 2, 3, 4, 5, 6, 7]],
};
const dist = (p: number[]) => Math.hypot(p[0], p[1], p[2]);

describe("toSphere", () => {
  it("a flat square ring becomes a circle at its mean radius, in its plane", () => {
    const all = square.positions.map((_p, i) => i);
    const r = toSphere(square, all, 1);
    const mean = (4 * 1 + 4 * Math.SQRT2) / 8;
    for (const p of r.positions) {
      expect(dist(p)).toBeCloseTo(mean, 6);
      expect(p[2]).toBeCloseTo(0, 9);
    }
  });

  it("factor blends between the start and the sphere, and leaves the rest alone", () => {
    const all = square.positions.map((_p, i) => i);
    const mean = (4 * 1 + 4 * Math.SQRT2) / 8;
    const half = toSphere(square, all, 0.5);
    expect(dist(half.positions[1])).toBeCloseTo((Math.SQRT2 + mean) / 2, 6);
    expect(dist(half.positions[0])).toBeCloseTo((1 + mean) / 2, 6);
    // Only the picked vertices move, and the input is never changed.
    const some = toSphere(square, [0, 2, 4, 6], 1);
    expect(some.positions[1]).toEqual([1, 1, 0]);
    expect(square.positions[0]).toEqual([1, 0, 0]);
    expect(toSphere(square, all, 0).positions).toEqual(square.positions);
  });

  it("a box becomes round: every corner at one distance from the centre", () => {
    const box = createQuadBox(2, 1, 1);
    const r = toSphere(box, box.positions.map((_p, i) => i), 1);
    const c = r.positions.reduce((s, p) => [s[0] + p[0], s[1] + p[1], s[2] + p[2]], [0, 0, 0]).map((x) => x / r.positions.length);
    const d = r.positions.map((p) => Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]));
    for (const x of d) expect(x).toBeCloseTo(d[0], 6);
  });
});
