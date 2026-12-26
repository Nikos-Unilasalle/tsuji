import * as THREE from "three";
import type { NodeDefinition } from "../types";
import { createNodeCache } from "../nodeCaches";
import { applyStickDeadzone, axisValue, getGamepadSnapshot } from "../gamepadRuntime";
import { takeLook } from "../../game/playerInput";
import { gameDelta, isRunning, type GameClock } from "./gameShared";
import { numberInput } from "./object";
import { asVector3, extractPositionFromInput } from "./transform";

/** What the viewer has done to the view, on top of how it is set: at rest, all zeros. */
interface Turned {
  yaw: number;
  pitch: number;
  /** A power: 0 as set, 1 twice as far. */
  far: number;
}
interface OrbitState {
  clock: GameClock;
  wanted: Turned;
  now: Turned;
}
const still = (): Turned => ({ yaw: 0, pitch: 0, far: 0 });
const states = createNodeCache<OrbitState>();
const { degToRad: rad, clamp } = THREE.MathUtils;

export const ORBIT_CAMERA_NODE: NodeDefinition = {
  type: "camera/orbit",
  label: "Orbit Camera",
  category: "camera",
  description:
    "Lets whoever watches turn around something while the scene runs: drag to turn, wheel to come closer, double-click to go back, or a gamepad's right stick. Set the view it starts from and how far it may go. Wire Matrix and FOV into a Camera left at 0 0 0.",
  inputs: [
    { id: "target", label: "Target", type: "any" },
    { id: "enabled", label: "Enabled", type: "value" },
  ],
  outputs: [
    { id: "matrix", label: "Matrix", type: "matrix" },
    { id: "fov", label: "FOV", type: "value" },
    { id: "yaw", label: "Yaw (rad)", type: "value" },
    { id: "position", label: "Position", type: "vector" },
  ],
  defaultParams: {
    target: new THREE.Vector3(0, 0, 0), distance: 10, yaw: 0, pitch: 35, lift: 0, fov: 50,
    turn: 180, minPitch: 5, maxPitch: 85, closest: 0.5, farthest: 2, sensitivity: 1, smoothing: 0.12, spin: 0, enabled: 1,
  },
  paramFields: [
    { id: "target", label: "Target (with nothing wired)", kind: "vector", group: "View at the Start" },
    { id: "distance", label: "Distance", kind: "number", step: 0.5, group: "View at the Start" },
    { id: "yaw", label: "Around (°)", kind: "number", step: 5, group: "View at the Start" },
    { id: "pitch", label: "Above (°)", kind: "number", step: 1, group: "View at the Start" },
    { id: "lift", label: "Looks Higher than the Target (°)", kind: "number", step: 1, group: "View at the Start" },
    { id: "fov", label: "FOV (°)", kind: "number", step: 1, group: "View at the Start" },
    { id: "enabled", label: "Can Be Turned", kind: "boolean", group: "What the Viewer May Do" },
    { id: "turn", label: "Turns Either Way by (°, 180: all around)", kind: "number", step: 5, group: "What the Viewer May Do" },
    { id: "minPitch", label: "Lowest (°)", kind: "number", step: 5, group: "What the Viewer May Do" },
    { id: "maxPitch", label: "Highest (°)", kind: "number", step: 5, group: "What the Viewer May Do" },
    { id: "closest", label: "Closest (× Distance)", kind: "number", step: 0.05, group: "What the Viewer May Do" },
    { id: "farthest", label: "Farthest (× Distance)", kind: "number", step: 0.05, group: "What the Viewer May Do" },
    { id: "sensitivity", label: "Sensitivity", kind: "number", step: 0.1, group: "What the Viewer May Do" },
    { id: "smoothing", label: "Smoothing (s)", kind: "number", step: 0.02, group: "What the Viewer May Do" },
    { id: "spin", label: "Turns by Itself when Left Alone (° per s)", kind: "number", step: 1, group: "What the Viewer May Do" },
    { id: "keysNote", label: "While it plays: drag to turn · wheel to come closer · double-click to go back · gamepad: right stick", kind: "note" },
  ],
  evaluate: (inputs, params, ctx) => {
    const n = (id: string, fallback: number) => numberInput(inputs[id], params[id], fallback);
    let s = states.get(ctx.nodeId);
    if (!s) states.set(ctx.nodeId, (s = { clock: {}, wanted: still(), now: still() }));
    const { dt, reset } = gameDelta(s.clock, ctx);
    if (reset || !isRunning(ctx)) Object.assign(s, { wanted: still(), now: still() });

    const pitch = n("pitch", 35);
    const [lowest, highest] = [Math.min(pitch, n("minPitch", 5)), Math.max(pitch, n("maxPitch", 85))];
    const { wanted, now } = s;
    if (dt > 0 && n("enabled", 1) > 0.5) {
      const look = takeLook(false);
      const pad = getGamepadSnapshot(0);
      const stick = applyStickDeadzone(axisValue(pad, 2), axisValue(pad, 3), 0.15);
      const k = 0.006 * n("sensitivity", 1);
      wanted.yaw -= look.dx * k + stick.x * 2.2 * dt;
      wanted.pitch += look.dy * k + stick.y * 1.5 * dt;
      wanted.far += look.wheel * 0.14;
      if (look.idle > 2 && stick.x === 0) wanted.yaw += rad(n("spin", 0)) * dt;
      if (look.double) {
        // The short way back, however many times round.
        now.yaw = Math.atan2(Math.sin(now.yaw), Math.cos(now.yaw));
        Object.assign(wanted, still());
      }
    }
    const turn = n("turn", 180);
    if (turn < 180) wanted.yaw = clamp(wanted.yaw, -rad(Math.max(0, turn)), rad(Math.max(0, turn)));
    wanted.pitch = clamp(wanted.pitch, rad(lowest - pitch), rad(highest - pitch));
    wanted.far = clamp(wanted.far, Math.min(0, Math.log2(Math.max(0.05, n("closest", 0.5)))), Math.max(0, Math.log2(Math.max(0.05, n("farthest", 2)))));
    const follow = 1 - Math.exp(-dt / Math.max(0.001, n("smoothing", 0.12)));
    for (const id of ["yaw", "pitch", "far"] as const) now[id] += (wanted[id] - now[id]) * follow;

    const target = extractPositionFromInput(inputs.target, asVector3(params.target, new THREE.Vector3()));
    const yaw = rad(n("yaw", 0)) + now.yaw;
    // Never quite overhead: there would be no telling which way up is.
    const above = clamp(rad(pitch) + now.pitch, rad(-89.5), rad(89.5));
    const distance = Math.max(0.01, n("distance", 10)) * Math.pow(2, now.far);
    const turned = new THREE.Quaternion().setFromEuler(new THREE.Euler(-above, yaw, 0, "YXZ"));
    const position = new THREE.Vector3(0, 0, distance).applyQuaternion(turned).add(target);
    const looking = turned.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), rad(n("lift", 0))));
    return { matrix: new THREE.Matrix4().compose(position, looking, new THREE.Vector3(1, 1, 1)), fov: n("fov", 50), yaw, position };
  },
};
