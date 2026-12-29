import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { ATTACH_NODE } from "./attach";

let count = 0;
function attach(params: Record<string, unknown> = {}) {
  const nodeId = `attach${count++}`;
  const object = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
  object.position.set(5, 1, 0);
  object.scale.setScalar(2);
  let step = 0;
  return (inputs: Record<string, unknown>, ctx: Record<string, unknown> = {}) => {
    step++;
    const out = ATTACH_NODE.evaluate({ object, ...inputs }, { ...ATTACH_NODE.defaultParams, ...params }, { nodeId, time: step / 60, step, isPlaying: true, simulationRun: true, connectedInputs: new Set(["object", ...Object.keys(inputs)]), ...ctx } as never);
    // Where the box is really drawn.
    (out.geometry as THREE.Object3D).updateMatrixWorld(true);
    const [at, turn, size] = [new THREE.Vector3(), new THREE.Quaternion(), new THREE.Vector3()];
    object.matrixWorld.decompose(at, turn, size);
    return { at, turn, size, held: out.held, position: out.position as THREE.Vector3 };
  };
}
const pose = (x: number, y: number, z: number, turn = new THREE.Euler()) => new THREE.Matrix4().makeRotationFromEuler(turn).setPosition(x, y, z);

describe("Attach", () => {
  it("leaves a thing where it is until it is taken, then takes it along at its own size", () => {
    const step = attach({ offset: new THREE.Vector3(0, 0, 1) });
    expect(step({ holder: pose(0, 2, 0), attach: 0 }).at.toArray()).toEqual([5, 1, 0]);
    const taken = step({ holder: pose(0, 2, 0), attach: 1 });
    expect(taken.held).toBe(1);
    expect(taken.at.toArray()).toEqual([0, 2, 1]);
    expect(taken.size.x).toBeCloseTo(2);
    // The offset turns with the holder.
    const turned = step({ holder: pose(3, 2, 0, new THREE.Euler(0, Math.PI / 2, 0)), attach: 0 });
    expect(turned.at.x).toBeCloseTo(4);
    expect(turned.position.x).toBeCloseTo(4);
  });

  it("stays where it is let go, or is put down on the ground", () => {
    const step = attach();
    step({ holder: pose(0, 2, 0), attach: 1 });
    step({ holder: pose(1, 2, 0), release: 1 });
    expect(step({ holder: pose(9, 9, 9) }).at.toArray()).toEqual([0, 2, 0]);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(20, 20).rotateX(-Math.PI / 2).translate(0, 0.5, 0));
    const down = attach();
    down({ holder: pose(1, 2, 0), hold: 1, ground });
    expect(down({ holder: pose(1, 2, 0), hold: 0, ground }).at.y).toBeCloseTo(0.5);
  });

  it("hangs straight from a hand that swings", () => {
    const step = attach({ turns: "upright" });
    for (const swing of [-2.6, -Math.PI, 2.4]) {
      const { turn } = step({ holder: pose(0, 1, 0, new THREE.Euler(swing, 0.4, 0)), hold: 1 });
      expect(new THREE.Vector3(0, 1, 0).applyQuaternion(turn).y).toBeCloseTo(1);
    }
  });

  it("can keep the place it had: glued rather than gripped", () => {
    const step = attach({ grip: "keep" });
    step({ holder: pose(4, 0, 0), attach: 0 });
    expect(step({ holder: pose(4, 0, 0), attach: 1 }).at.toArray()).toEqual([5, 1, 0]);
    const lifted = step({ holder: pose(4, 3, 0), attach: 1 });
    expect(lifted.at.y).toBeCloseTo(4);
    expect(lifted.size.x).toBeCloseTo(2);
  });

  it("starts over with the simulation, and holds nothing without a holder", () => {
    const step = attach();
    step({ holder: pose(0, 2, 0), attach: 1 });
    expect(step({ holder: pose(0, 2, 0) }, { simulationRun: false }).at.toArray()).toEqual([5, 1, 0]);
    expect(step({ attach: 1 }).held).toBe(0);
  });
});
