import { describe, expect, it } from "vitest";
import * as THREE from "three";
import type { GreaseStroke, KeyframeDrawing, StrokePoint } from "./greasePencil";
import { GREASE_PENCIL_NODE } from "./greasePencil";
import { displayedDrawing, inbetweenAt, keyInbetween, lerpHex, resamplePolyline } from "./greasePencilInbetween";

const pt = (x: number, y: number, pressure = 1): StrokePoint => ({ x, y, z: 0, pressure });
const stroke = (id: string, points: StrokePoint[], extra: Partial<GreaseStroke> = {}): GreaseStroke => ({ id, points, width: 10, color: "#000000", ...extra });
const linear = { easing: "linear" as const };

/** A horizontal line at y = 0 on frame 0, raised to y = 1 on frame 10. */
const lift: KeyframeDrawing[] = [
  { frame: 0, strokes: [stroke("a", [pt(0, 0), pt(1, 0)])] },
  { frame: 10, strokes: [stroke("b", [pt(0, 1), pt(1, 1)], { width: 20, color: "#ffffff" })] },
];

describe("Grease Pencil inbetweens", () => {
  it("morphs stroke i into stroke i: points, width and colour", () => {
    const s = inbetweenAt(lift, 5, linear)![0];
    expect(s.points.map((p) => p.y)).toEqual([0.5, 0.5]);
    expect(s.width).toBe(15);
    expect(s.color).toBe("#808080");
    expect(s.id).toBe("a"); // identity, brush, fill and clay role come from the keyframe before
  });

  it("eases in and out when asked", () => {
    const y = (frame: number, easing: "linear" | "ease") => inbetweenAt(lift, frame, { easing })![0].points[0].y;
    expect(y(2, "linear")).toBeCloseTo(0.2, 9);
    expect(y(2, "ease")).toBeCloseTo(0.104, 9);
    expect(y(5, "ease")).toBeCloseTo(0.5, 9);
  });

  it("holds on keyframes, before the first, after the last, and between drawings that do not match", () => {
    expect(inbetweenAt(lift, 0, linear)).toBeNull();
    expect(inbetweenAt(lift, 10, linear)).toBeNull();
    expect(inbetweenAt(lift, 12, linear)).toBeNull();
    const added: KeyframeDrawing[] = [lift[0], { frame: 10, strokes: [...lift[1].strokes, stroke("c", [pt(5, 5)])] }];
    expect(inbetweenAt(added, 5, linear)).toBeNull();
    expect(displayedDrawing(added, 5, linear)).toBe(added[0]);
    expect(displayedDrawing(lift, 5, null)).toBe(lift[0]); // interpolation off: plain hold
  });

  it("resamples strokes with different point counts along their length", () => {
    const r = resamplePolyline([pt(0, 0, 0), pt(1, 0, 0.5), pt(3, 0, 1)], 4);
    expect(r.map((p) => p.x)).toEqual([0, 1, 2, 3]);
    expect(r[2].pressure).toBeCloseTo(0.75, 9);
    const frames: KeyframeDrawing[] = [
      { frame: 0, strokes: [stroke("a", [pt(0, 0), pt(2, 0)])] },
      { frame: 4, strokes: [stroke("b", [pt(0, 2), pt(1, 2), pt(2, 2)])] },
    ];
    const s = inbetweenAt(frames, 2, linear)![0];
    expect(s.points.map((p) => [p.x, p.y])).toEqual([[0, 1], [1, 1], [2, 1]]);
  });

  it("a stroke that does not move between keyframes is passed through as is", () => {
    const still = stroke("still", [pt(3, 3), pt(4, 3)]);
    const frames: KeyframeDrawing[] = [
      { frame: 0, strokes: [lift[0].strokes[0], still] },
      { frame: 10, strokes: [lift[1].strokes[0], { ...still, points: still.points.map((p) => ({ ...p })) }] },
    ];
    const between = inbetweenAt(frames, 5, linear)!;
    expect(between[1]).toBe(still); // equal by value: the very same object, caches downstream keep their entry
    expect(between[0]).not.toBe(lift[0].strokes[0]);
  });

  it("gives the same strokes for the same frame (downstream caches key on them)", () => {
    expect(inbetweenAt(lift, 3, linear)).toBe(inbetweenAt(lift, 3, linear));
  });

  it("keys the inbetween on screen before an edit, and nothing else", () => {
    const keyed = keyInbetween(lift, 5, linear);
    expect(keyed.map((f) => f.frame)).toEqual([0, 5, 10]);
    expect(keyed[1].strokes[0].points[0].y).toBe(0.5);
    expect(keyed[1].strokes[0].points).not.toBe(inbetweenAt(lift, 5, linear)![0].points); // editable copy
    expect(keyInbetween(lift, 0, linear)).toBe(lift);
    expect(keyInbetween(lift, 5, null)).toBe(lift);
  });

  it("mixes hex colours and leaves anything else alone", () => {
    expect(lerpHex("#000000", "#ff0000", 0.5)).toBe("#800000");
    expect(lerpHex("red", "#ff0000", 0.5)).toBe("red");
  });

  it("the node shows the inbetween with Interpolate on, the held keyframe without", () => {
    const run = (interpolate: boolean) => {
      const out = GREASE_PENCIL_NODE.evaluate(
        {},
        { ...GREASE_PENCIL_NODE.defaultParams, frames: lift, interpolate },
        { nodeId: `gp${Math.random()}`, currentFrame: 5 } as never,
      ) as { geometry: THREE.Group };
      return out.geometry.userData.greaseStrokes as GreaseStroke[];
    };
    expect(run(true)[0].points[0].y).toBe(0.5);
    expect(run(false)[0].points[0].y).toBe(0);
  });
});
