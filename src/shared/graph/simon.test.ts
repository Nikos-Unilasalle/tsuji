import { afterEach, beforeAll, describe, expect, it } from "vitest";
import * as THREE from "three";
import { DEFAULT_REGISTRY } from "./nodes";
import { simulateKeyDown, simulateKeyUp } from "./nodes/keyboard";
import { resolveSceneRoots } from "./sceneRoots";
import { gardenWithSimon } from "./simonProbe";

/** The demo's character: a model with its own bones, walked by the Biped Motion of the Player group. */
describe("Simon, wired into the Player group", () => {
  let game: Awaited<ReturnType<typeof gardenWithSimon>>;
  const box = () => {
    const mesh = game.body();
    return new THREE.Box3().setFromBufferAttribute(mesh.geometry.attributes.position as THREE.BufferAttribute).applyMatrix4(mesh.matrixWorld);
  };
  beforeAll(async () => {
    game = await gardenWithSimon("simon", (graph) => void (graph.nodes.find((n) => n.id === "start")!.params.location = new THREE.Vector3(-20, 0, 60)));
    game.run(0.5);
  });
  afterEach(() => ["arrowup", "arrowdown", "shift"].forEach(simulateKeyUp));

  it("gives the skeleton its own proportions", () => {
    const { skeleton } = (game.out("player_human").geometry as THREE.Object3D).userData.humanRig;
    expect(skeleton.relaxedRest[skeleton.joint.hip[0]].y).toBeGreaterThan(0.7);
    expect(skeleton.relaxedRest[skeleton.joint.hip[0]].y).toBeLessThan(0.85);
  });

  it("is drawn once, by the Player", () => {
    const roots = resolveSceneRoots(game.graph, DEFAULT_REGISTRY);
    expect(roots).toContain("player");
    expect(roots).not.toContain("simon");
    // Dressed, the bones are put away.
    expect((game.out("player_walk").geometry as THREE.Object3D).visible).toBe(false);
  });

  it("stands with his soles on the ground, at his own height", () => {
    const b = box();
    expect(b.max.y - b.min.y).toBeCloseTo(1.74, 1);
    expect(Math.abs(b.min.y)).toBeLessThan(0.01);
    const at = game.out("player").position as THREE.Vector3;
    expect(Math.hypot((b.min.x + b.max.x) / 2 - at.x, (b.min.z + b.max.z) / 2 - at.z)).toBeLessThan(0.15);
  });

  it("walks on nearly straight legs, without skating", () => {
    simulateKeyDown("arrowup");
    game.run(1.5);
    const { skeleton } = (game.out("player_walk").geometry as THREE.Object3D).userData.humanRig;
    const under: number[] = [];
    const slip: number[] = [];
    let last: THREE.Vector3 | null = null;
    game.run(2, () => {
      const { joints, feet } = game.out("player_walk") as { joints: THREE.Vector3[]; feet: THREE.Vector3[] };
      const at = game.out("player").position as THREE.Vector3;
      const [hip, knee] = [joints[skeleton.joint.hip[0]], joints[skeleton.joint.knee[0]]];
      if (last && feet[0].y < 0.08) {
        slip.push(Math.hypot(feet[0].x - last.x, feet[0].z - last.z) * 60);
        if (Math.abs(feet[0].z - at.z) < 0.06) under.push(THREE.MathUtils.radToDeg(hip.clone().sub(knee).angleTo(feet[0].clone().sub(knee))));
      }
      last = feet[0].clone();
      expect(box().min.y).toBeGreaterThan(-0.04);
    });
    const mean = (l: number[]) => l.reduce((a, b) => a + b, 0) / l.length;
    expect(mean(under)).toBeGreaterThan(148);
    expect(mean(slip)).toBeLessThan(0.3);
  });

  it("carries his head level, walking and running", () => {
    const { skeleton } = (game.out("player_walk").geometry as THREE.Object3D).userData.humanRig;
    const neck = skeleton.rig.joints[skeleton.joint.head].parent;
    for (const keys of [["arrowup"], ["arrowup", "shift"]]) {
      keys.forEach(simulateKeyDown);
      game.run(1.5);
      let most = 0;
      game.run(2, () => {
        const joints = game.out("player_walk").joints as THREE.Vector3[];
        const up = joints[skeleton.joint.head].clone().sub(joints[neck]);
        most = Math.max(most, THREE.MathUtils.radToDeg(up.angleTo(new THREE.Vector3(0, 1, 0))));
      });
      // The neck used to take all the slack of the spine: 29 degrees to each side, at every step.
      expect(most).toBeLessThan(5);
      keys.forEach(simulateKeyUp);
    }
  });

  it("comes round without falling over", () => {
    simulateKeyDown("arrowdown");
    game.run(1, () => {
      const { skeleton } = (game.out("player_walk").geometry as THREE.Object3D).userData.humanRig;
      const joints = game.out("player_walk").joints as THREE.Vector3[];
      const spine = joints[skeleton.joint.head].clone().sub(joints[skeleton.joint.pelvis]);
      expect(THREE.MathUtils.radToDeg(spine.angleTo(new THREE.Vector3(0, 1, 0)))).toBeLessThan(25);
    });
  });
});
