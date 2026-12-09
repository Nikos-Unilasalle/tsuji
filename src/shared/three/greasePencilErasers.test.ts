import { describe, expect, it } from "vitest";
import * as THREE from "three";
import type { GreaseStroke, KeyframeDrawing, StrokePoint } from "../graph/nodes/greasePencil";
import { eraseStrokesAtPosition, eraseStrokesCut, eraseStrokesSoft, tintStrokesAtPosition, type ScreenProbe } from "./greasePencilDrawing";

const pt = (x: number, y: number, z: number): StrokePoint => ({ x, y, z, pressure: 1 });
/** A horizontal line through x = -1..1 at height y and depth z. */
const line = (id: string, y: number, z: number): GreaseStroke => ({ id, color: "#000000", points: [-1, -0.5, 0, 0.5, 1].map((x) => pt(x, y, z)) });
/** Two strokes on top of each other on screen, 5 units apart in depth. */
const frames: KeyframeDrawing[] = [{ frame: 0, strokes: [line("near", 0, 0), line("far", 0, -5)] }];
/** Orthographic-ish view down -Z: screen = (x, y) × 100 px, depth ignored. */
const probe = (x: number, y: number, radius: number): ScreenProbe => ({ at: { x: x * 100, y: y * 100 }, radius, project: (p) => ({ x: p.x * 100, y: p.y * 100 }) });

describe("erasers and tint reach strokes at any depth under the brush", () => {
  it("stroke eraser: both strokes under the brush go, whatever their depth", () => {
    expect(eraseStrokesAtPosition(frames, 0, probe(0, 0, 10), 0)[0].strokes).toHaveLength(0);
    // The depth-bound test (a drawing-space point) only reaches the stroke at its depth.
    expect(eraseStrokesAtPosition(frames, 0, new THREE.Vector3(0, 0, 0), 0.2)[0].strokes.map((s) => s.id)).toEqual(["far"]);
  });

  it("cut eraser: cuts every stroke under the brush, the cut on the brush rim", () => {
    const out = eraseStrokesCut(frames, 0, probe(0, 0, 30), 0)[0].strokes;
    expect(out).toHaveLength(4); // each stroke in two pieces
    const firstPiece = out[0].points;
    expect(firstPiece[firstPiece.length - 1].x).toBeCloseTo(-0.3, 2);
    expect(out.filter((s) => s.points[0].z === -5)).toHaveLength(2);
  });

  it("soft eraser thins and tint colours both strokes; segments count, not just points", () => {
    const soft = eraseStrokesSoft(frames, 0, probe(0, 0, 10), 0, 0.3)[0].strokes;
    expect(soft.every((s) => s.points[2].pressure < 1)).toBe(true);
    const tinted = tintStrokesAtPosition(frames, 0, probe(0.25, 0.05, 8), "#ffffff", 0, 1)[0].strokes;
    expect(tinted.map((s) => s.color)).toEqual(["#ffffff", "#ffffff"]); // between two points, on the segment
  });

  it("misses what is not under the brush", () => {
    expect(eraseStrokesAtPosition(frames, 0, probe(0, 1, 10), 0)[0].strokes).toHaveLength(2);
  });
});
