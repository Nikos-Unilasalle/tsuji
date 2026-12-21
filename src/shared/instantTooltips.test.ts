import { describe, expect, it } from "vitest";
import { tipHead } from "./instantTooltips";

describe("tipHead", () => {
  it("takes the name before a dash, a colon or a bracket", () => {
    expect(tipHead("Subdivide — a new point in the middle")).toEqual({ head: "Subdivide", rest: " — a new point in the middle" });
    expect(tipHead("Closed: the last point joins the first")?.head).toBe("Closed");
    expect(tipHead("Translate / Move (Shortcut: G / W)")?.head).toBe("Translate / Move");
    expect(tipHead("Points Mode — Select and transform vertices")?.head).toBe("Points Mode");
  });

  it("leaves a tip that opens with a sentence alone", () => {
    expect(tipHead("Pick every point")).toBeNull();
    expect(tipHead("Paint the selection with this colour (vertex colours) and keep going on and on")).toBeNull();
    expect(tipHead("A long sentence that runs on for quite a while before it says: something")).toBeNull();
  });

  it("looks for the name on the first line only", () => {
    expect(tipHead("Hide the panel\nShortcut: H")).toBeNull();
  });
});
