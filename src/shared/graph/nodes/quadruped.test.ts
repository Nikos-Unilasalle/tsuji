import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { buildQuadrupedSkeleton, QUADRUPED_SPECIES } from "../ik/quadruped";
import { QUADRUPED_GAITS } from "../ik/quadrupedGait";
import type { EvalContext } from "../types";
import { RIG_QUADRUPED_MOTION_NODE as MOTION, RIG_QUADRUPED_NODE as BODY, quadrupedData, type QuadrupedInfo } from "./quadruped";

type Out = Record<string, unknown> & { joints: THREE.Vector3[]; feet: THREE.Vector3[]; matrix: THREE.Matrix4; __quadrupedInfo: QuadrupedInfo };
const fps = 60;
const ctx = (nodeId: string, extra: Partial<EvalContext> = {}): EvalContext => ({ time: 0, step: 0, nodeId, ...extra });
const animal = (species: string) => BODY.evaluate({}, { ...BODY.defaultParams, ...QUADRUPED_SPECIES[species].body }, ctx(`q-${species}`)).geometry as THREE.Object3D;
const at = (id: string, species: string, frame: number, params: Record<string, unknown>, inputs: Record<string, unknown> = {}) =>
  MOTION.evaluate({ skeleton: animal(species), ...inputs }, { ...MOTION.defaultParams, ...params }, ctx(id, { time: frame / fps, currentFrame: frame, fps, sessionId: "q", connectedInputs: new Set(Object.keys(inputs)) })) as Out;
const play = (id: string, species: string, frames: number, params: Record<string, unknown>) => Array.from({ length: frames }, (_, f) => at(id, species, f, params));
const flatGap = (a: THREE.Vector3, b: THREE.Vector3) => Math.hypot(a.x - b.x, a.z - b.z);
const SPECIES = Object.keys(QUADRUPED_SPECIES);

describe("the four-legged skeleton", () => {
  it.each(SPECIES)("stands on its paws, elbows back and stifles forward: %s", (species) => {
    const { rig, legs, params } = buildQuadrupedSkeleton(QUADRUPED_SPECIES[species].body);
    expect(rig.rest.every((p) => Number.isFinite(p.x + p.y + p.z) && p.y > 0)).toBe(true);
    for (const leg of legs) {
      const [top, mid, , paw] = leg.joints.map((j) => rig.rest[j]);
      expect(Math.sign(mid.z - top.z)).toBe(leg.front ? -1 : 1);
      expect(paw.y).toBeLessThan(0.08 * params.height);
    }
  });
});

describe("Quadruped Motion", () => {
  const speeds: [string, number][] = [["idle", 0], ["walk", 0.2], ["trot", 1.2], ["gallop", 5]];

  it.each(SPECIES)("keeps every bone its length and its joints off the ground, at every pace: %s", (species) => {
    const data = quadrupedData(animal(species))!;
    const { rig, joint, hipHeight, params } = data.skeleton;
    const rigid = rig.joints.map((j, i) => ({ i, p: j.parent })).filter(({ i, p }) => p >= 0 && !joint.spine.includes(i) && i !== joint.chest);
    for (const [name, froude] of speeds) {
      const speed = Math.sqrt(froude * 9.81 * hipHeight);
      for (const out of play(`len-${species}-${name}`, species, 80, { locomotion: "inPlace", speed })) {
        for (const { i, p } of rigid) expect(Math.abs(out.joints[i].distanceTo(out.joints[p]) - rig.rest[i].distanceTo(rig.rest[p])) / params.height, `${name} ${data.skeleton.names[i]}`).toBeLessThan(0.02);
        for (const [i, p] of out.joints.entries()) expect(p.y, `${name} ${data.skeleton.names[i]}`).toBeGreaterThan(-0.05 * params.height);
      }
    }
  });

  it("does not slide a paw that is down", () => {
    for (const [species, speed] of [["dog", 0.9], ["horse", 1.6], ["cat", 2]] as const) {
      const frames = play(`slide-${species}`, species, 150, { locomotion: "drive", speed });
      let sum = 0;
      let count = 0;
      for (let f = 41; f < 150; f++) {
        for (let i = 0; i < 4; i++) {
          if (frames[f].__quadrupedInfo.swing[i] || frames[f - 1].__quadrupedInfo.swing[i]) continue;
          sum += flatGap(frames[f].feet[i], frames[f - 1].feet[i]) * fps;
          count++;
        }
      }
      expect(sum / count / speed, species).toBeLessThan(0.02);
    }
  });

  it("walks with a paw always down, trots, then gallops through the air", () => {
    const hip = buildQuadrupedSkeleton(QUADRUPED_SPECIES.horse.body).hipHeight;
    const down = (froude: number, id: string) => {
      const frames = play(id, "horse", 200, { locomotion: "inPlace", speed: Math.sqrt(froude * 9.81 * hip) }).slice(100);
      return { gait: frames[frames.length - 1].__quadrupedInfo.gait, least: Math.min(...frames.map((o) => o.__quadrupedInfo.swing.filter((s) => !s).length)) };
    };
    expect(down(0.2, "g-walk")).toMatchObject({ gait: "walk" });
    expect(down(0.2, "g-walk2").least).toBeGreaterThanOrEqual(2);
    expect(down(1.2, "g-trot").gait).toBe("trot");
    expect(down(5, "g-gallop")).toEqual({ gait: "gallop", least: 0 });
  });

  it("moves the diagonals together at a trot, the sides together at a pace", () => {
    const together = (runGait: string, a: number, b: number) => {
      const frames = play(`pair-${runGait}-${a}${b}`, "horse", 200, { locomotion: "inPlace", speed: 4, gait: "run", runGait }).slice(100);
      return frames.filter((o) => o.__quadrupedInfo.swing[a] === o.__quadrupedInfo.swing[b]).length / frames.length;
    };
    expect(together("trot", 0, 3)).toBeGreaterThan(0.95);
    expect(together("trot", 0, 2)).toBeLessThan(0.4);
    expect(together("pace", 0, 2)).toBeGreaterThan(0.8);
    expect(Object.keys(QUADRUPED_GAITS)).toContain("tolt");
  });

  it("gives the same animal at a frame whether it is reached by playing or by scrubbing", () => {
    const params = { locomotion: "drive", speed: 3, turnRate: 20 };
    const played = play("scrub-a", "dog", 91, params)[90];
    const jumped = at("scrub-b", "dog", 90, params);
    played.joints.forEach((p, i) => expect(p.distanceTo(jumped.joints[i])).toBeLessThan(1e-9));
  });

  it("jumps as high as told, legs folded, then comes down on its paws", () => {
    const { skeleton } = quadrupedData(animal("cat"))!;
    const frames = play("q-jump", "cat", 100, { show: "jump", jumpHeight: 0.8, jumpWindup: 0.1 });
    const up = frames.map((o) => new THREE.Vector3().setFromMatrixPosition(o.matrix).y);
    expect(Math.max(...up)).toBeCloseTo(0.8, 1);
    const top = up.indexOf(Math.max(...up));
    expect(Math.min(...frames[top].feet.map((p) => p.y - up[top]))).toBeGreaterThan(0.1 * skeleton.params.height);
    for (const p of frames[99].feet) expect(p.y).toBeLessThan(0.08 * skeleton.params.height);
    expect(frames[top + 10].__quadrupedInfo.state).toBe("Falling");
  });

  it("sits, lies down and grazes", () => {
    const { joint, params } = quadrupedData(animal("dog"))!.skeleton;
    const still = at("q-stand", "dog", 150, { show: "idle", idleLook: 0 });
    const rest = (id: string, p: Record<string, unknown>) => at(id, "dog", 150, { show: "idle", idleLook: 0, ...p });
    const sit = rest("q-sit", { idleSit: 1 });
    expect(sit.joints[joint.pelvis].y).toBeLessThan(still.joints[joint.pelvis].y * 0.65);
    expect(sit.joints[joint.chest].y).toBeGreaterThan(still.joints[joint.chest].y * 0.85);
    expect(rest("q-lie", { idleLie: 1 }).joints[joint.chest].y).toBeLessThan(still.joints[joint.chest].y * 0.65);
    expect(rest("q-graze", { idleGraze: 1 }).joints[joint.muzzle].y).toBeLessThan(0.15 * params.height);
  });
});
