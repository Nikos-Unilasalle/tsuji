import { describe, expect, it } from "vitest";
import type { GreaseStroke, KeyframeDrawing, StrokePoint } from "../graph/nodes/greasePencil";
import { applyGrab, grabCentroid, grabFalloff, grabWeights, setStrokesClay } from "./strokeGrab";
import type { PointProjector } from "./strokeLasso";

const pt = (x: number, y: number): StrokePoint => ({ x, y, z: 0, pressure: 1 });
/** Screen = drawing x, y × 100 px. */
const project: PointProjector = (p) => ({ x: p.x * 100, y: p.y * 100 });
const line = (id: string, y: number): GreaseStroke => ({ id, width: 10, points: [0, 1, 2, 3, 4].map((x) => pt(x, y)) });
const framesOf = (...strokes: GreaseStroke[]): KeyframeDrawing[] => [{ frame: 0, strokes }];

describe("Grab brush", () => {
  it("falls off from 1 at the centre to 0 at the rim, smoothly", () => {
    expect(grabFalloff(0)).toBe(1);
    expect(grabFalloff(1)).toBe(0);
    expect(grabFalloff(2)).toBe(0);
    expect(grabFalloff(0.5)).toBeCloseTo(0.5625, 9);
    expect(grabFalloff(0.01)).toBeGreaterThan(0.999); // flat at the centre
  });

  it("weighs only the points under the brush, and leaves other strokes out", () => {
    const a = line("a", 0);
    const b = line("b", 5);
    const w = grabWeights([a, b], { x: 200, y: 0 }, 150, project);
    expect([...w.keys()]).toEqual(["a"]);
    const wa = Array.from(w.get("a")!.points);
    expect(wa[2]).toBe(1);
    expect(wa[1]).toBeCloseTo(wa[3], 6);
    expect(wa[1]).toBeGreaterThan(0);
    expect(wa[0]).toBe(0);
    expect(wa[4]).toBe(0);
  });

  it("pulls the points by weight × drag from where they were on press, other strokes untouched", () => {
    const a = line("a", 0);
    const b = line("b", 5);
    const frames = framesOf(a, b);
    const w = grabWeights([a, b], { x: 200, y: 0 }, 150, project);
    const once = applyGrab(frames, 0, w, { x: 0, y: 0, z: 1 });
    const moved = once[0].strokes[0].points;
    expect(moved[2].z).toBe(1);
    expect(moved[0]).toBe(a.points[0]); // weight 0: same object
    expect(moved[1].z).toBeGreaterThan(0);
    expect(moved[1].z).toBeLessThan(1);
    expect(once[0].strokes[1]).toBe(b); // the fill cache keys on stroke identity
    expect(frames[0].strokes[0].points[2].z).toBe(0); // press-time frames not mutated
    // The whole drag applied to the press-time frames: no drift move after move.
    const again = applyGrab(frames, 0, w, { x: 0, y: 0, z: 1 });
    expect(again[0].strokes[0].points[2].z).toBe(1);
  });

  it("moves hole points too", () => {
    const fill: GreaseStroke = {
      id: "f",
      width: 10,
      fill: true,
      closed: true,
      points: [pt(-3, -3), pt(3, -3), pt(3, 3), pt(-3, 3)],
      holes: [[pt(-0.5, -0.5), pt(0.5, -0.5), pt(0.5, 0.5), pt(-0.5, 0.5)]],
    };
    const w = grabWeights([fill], { x: 0, y: 0 }, 100, project);
    expect(Array.from(w.get("f")!.points).every((v) => v === 0)).toBe(true);
    const out = applyGrab(framesOf(fill), 0, w, { x: 1, y: 0, z: 0 })[0].strokes[0];
    expect(out.points).toEqual(fill.points);
    expect(out.holes![0][0].x).toBeGreaterThan(-0.5);
  });

  it("centres the drag plane on the weighted grabbed points", () => {
    const a = line("a", 0);
    const c = grabCentroid([a], grabWeights([a], { x: 200, y: 0 }, 150, project))!;
    expect(c.x).toBeCloseTo(2, 6);
    expect(c.y).toBe(0);
    expect(grabCentroid([a], grabWeights([a], { x: 900, y: 900 }, 50, project))).toBeNull();
  });
});

describe("Clay role of selected strokes", () => {
  it("sets op and shape, and Auto / Add go back to the defaults new strokes store", () => {
    const frames = framesOf(line("a", 0), line("b", 1));
    const carved = setStrokesClay(frames, 0, ["a"], { op: "subtract", mode: "fill" });
    expect(carved[0].strokes[0].clay).toEqual({ op: "subtract", mode: "fill" });
    expect(carved[0].strokes[1]).toBe(frames[0].strokes[1]);
    const back = setStrokesClay(setStrokesClay(carved, 0, ["a"], { op: "add" }), 0, ["a"], { mode: null });
    expect(back[0].strokes[0].clay).toBeUndefined();
  });

  it("changes nothing when the strokes already have that role", () => {
    const frames = framesOf(line("a", 0));
    expect(setStrokesClay(frames, 0, ["a"], { op: "add", mode: null })).toBe(frames);
    expect(setStrokesClay(frames, 0, [], { op: "subtract" })).toBe(frames);
  });
});
