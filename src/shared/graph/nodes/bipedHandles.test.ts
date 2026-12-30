import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { NATURAL_STYLE, type BodyMetrics, type GaitSolution } from "../ik/gaitModel";
import { armPose } from "./bipedHandles";

describe("Forearms Out", () => {
  const metrics = { upperArm: 0.3, armLength: 0.55 } as BodyMetrics;
  // Elbows bent as a runner's.
  const running = { elbowFlex: 1.5 } as GaitSolution;
  const hand = (side: number, forearmOut: number) => armPose(metrics, { ...NATURAL_STYLE, forearmOut }, running, new THREE.Vector3(side * 0.2, 1.2, 0), side, 0.3, 1).hand;

  it("takes both hands round the belly, as high as before", () => {
    for (const side of [1, -1]) {
      const [straight, out] = [hand(side, 0), hand(side, 35)];
      expect(side * (out.x - straight.x)).toBeGreaterThan(0.1);
      expect(out.y).toBeCloseTo(straight.y);
      expect(out.z).toBeLessThan(straight.z);
    }
    expect(hand(1, 35).x).toBeCloseTo(-hand(-1, 35).x);
  });
});
