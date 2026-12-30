import * as THREE from "three";
import { NodeDefinition } from "../types";
import { createNodeCache } from "../nodeCaches";
import { clockInput, numberInput } from "./object";
import { asVector3 } from "./transform";
import { flatGround, isRunning, landscapeInput, placeOf } from "./gameShared";
import { sampleHeight, sampleNormal } from "../../game/landscapeField";
import {
  CapsuleMotionState,
  DEFAULT_CAPSULE_PARAMS,
  collectColliders,
  createCapsuleState,
  depenetrateCapsule,
  stepCapsule,
} from "../../three/controls/capsuleController";

interface ControllerState extends CapsuleMotionState {
  lastTime?: number;
  /** The simulation epoch this walk was accumulated in. */
  epoch?: number;
  /** Stood last on something above the ground, a jetty or a bridge. */
  raised?: boolean;
  /** Gentle ground stood on lately, the older first: where a bad fall is taken back to. */
  safe?: THREE.Vector3[];
  safeAt?: number;
  /** As tall as it stood last frame. */
  height?: number;
  /** Which way it faces: +Z ahead, as every figure. */
  yaw?: number;
}

const controllerCache = createNodeCache<ControllerState>();

/** Same scrub threshold the integrators and Spring use. */
const REWIND_THRESHOLD = 0.5;

/**
 * Capsule Controller — a body that walks on geometry.
 *
 * Wire a movement vector in (an Action Map's two axes composed into one, a
 * gamepad stick, anything) and a collider mesh, and get back a position that
 * stands on floors, slides along walls and falls off ledges. It is the piece
 * that turns "which way is the player pushing" into "where the player is",
 * which no combination of the existing nodes can do: an Integrate Vector
 * accumulates movement but knows nothing about the world it moves through.
 *
 * Kinematic, not rigid-body. A solver would give momentum for free at the cost
 * of exact control, and character movement is precisely where an author wants
 * exact control — this speed, this jump, no bouncing off walls, no tipping
 * over. The body is moved directly and pushed back out of anything it entered.
 *
 * The collider is any geometry: a ground plane, an imported level, a Merge of
 * both. Collision runs on the CPU against a BVH (`three-mesh-bvh`), so it costs
 * nothing on the GPU and works the same in an export as in the viewport.
 */
export const CAPSULE_CONTROLLER_NODE: NodeDefinition = {
  type: "physics/capsule-controller",
  label: "Capsule Controller",
  category: "physics",
  inputs: [
    { id: "collider", label: "Collider", type: "geometry" },
    { id: "move", label: "Move (XZ)", type: "vector" },
    { id: "jump", label: "Jump", type: "value" },
    { id: "walkSpeed", label: "Walk Speed", type: "value" },
    { id: "time", label: "Time", type: "value" },
    { id: "reset", label: "Reset", type: "value" },
    { id: "ground", label: "Ground", type: "any" },
    { id: "launch", label: "Launch", type: "vector" },
    { id: "teleport", label: "Teleport To", type: "any" },
    { id: "teleportNow", label: "Teleport Now", type: "value" },
    { id: "start", label: "Starts At (Feet)", type: "any" },
  ],
  outputs: [
    { id: "position", label: "Position", type: "vector" },
    { id: "matrix", label: "Matrix", type: "matrix" },
    { id: "grounded", label: "Grounded", type: "value" },
    { id: "velocity", label: "Velocity", type: "vector" },
    { id: "speed", label: "Speed", type: "value" },
    { id: "groundNormal", label: "Ground Normal", type: "vector" },
    { id: "rescued", label: "Rescued", type: "value" },
    { id: "pose", label: "Pose (Feet, Facing Its Way)", type: "matrix" },
  ],
  defaultParams: {
    startPosition: new THREE.Vector3(0, 2, 0),
    radius: DEFAULT_CAPSULE_PARAMS.radius,
    height: DEFAULT_CAPSULE_PARAMS.height,
    walkSpeed: DEFAULT_CAPSULE_PARAMS.walkSpeed,
    acceleration: DEFAULT_CAPSULE_PARAMS.acceleration,
    friction: DEFAULT_CAPSULE_PARAMS.friction,
    gravity: DEFAULT_CAPSULE_PARAMS.gravity,
    jumpSpeed: DEFAULT_CAPSULE_PARAMS.jumpSpeed,
    maxSlope: DEFAULT_CAPSULE_PARAMS.maxSlope,
    airControl: DEFAULT_CAPSULE_PARAMS.airControl,
    airBrake: 0,
    coyoteTime: 0,
    iterations: DEFAULT_CAPSULE_PARAMS.iterations,
    // Falling for ever after walking off the edge of a level is a hang, not a
    // feature: below this the character is put back at its start.
    respawnBelow: -50,
    // The lowest ground it will walk onto by itself: how deep it wades before the sea says no.
    minGround: -1000,
    rescueFall: 0,
    rescueBelow: 0,
    flatFloor: false,
    turnSpeed: 540,
    jump: 0,
    reset: 0,
  },
  paramFields: [
    { id: "startPosition", label: "Start Position", kind: "vector" },
    { id: "radius", label: "Capsule Radius", kind: "number", step: 0.05, group: "Body" },
    { id: "height", label: "Capsule Height", kind: "number", step: 0.1, group: "Body" },
    { id: "walkSpeed", label: "Walk Speed (units/s)", kind: "number", step: 0.5, group: "Movement" },
    { id: "acceleration", label: "Acceleration", kind: "number", step: 1, group: "Movement" },
    { id: "friction", label: "Ground Friction", kind: "number", step: 0.5, group: "Movement" },
    { id: "airControl", label: "Air Control (0–1)", kind: "number", step: 0.05, group: "Movement" },
    { id: "airBrake", label: "Air Brake When Letting Go (0–1)", kind: "number", step: 0.05, group: "Movement" },
    { id: "turnSpeed", label: "Turns to Its Way at Most (°/s)", kind: "number", step: 30, group: "Movement" },
    { id: "coyoteTime", label: "Late Jump Allowed (s)", kind: "number", step: 0.02, group: "Jump & Gravity" },
    { id: "gravity", label: "Gravity", kind: "number", step: 0.5, group: "Jump & Gravity" },
    { id: "jumpSpeed", label: "Jump Speed", kind: "number", step: 0.5, group: "Jump & Gravity" },
    {
      id: "maxSlope",
      label: "Max Slope (°)",
      kind: "number",
      step: 1,
      degrees: true,
      group: "Jump & Gravity",
    },
    { id: "iterations", label: "Collision Passes", kind: "number", step: 1, group: "Solver" },
    { id: "respawnBelow", label: "Respawn Below Y", kind: "number", step: 1, group: "Solver" },
    { id: "minGround", label: "Will Not Walk Below Ground Y (with a Ground)", kind: "number", step: 0.1, group: "Solver" },
    { id: "rescueFall", label: "Taken Back After Falling More Than (0 = never)", kind: "number", step: 1, group: "Solver" },
    { id: "rescueBelow", label: "…and Landing Below Y", kind: "number", step: 0.5, group: "Solver" },
    { id: "flatFloor", label: "Flat Floor When No Ground Is Wired", kind: "boolean", group: "Solver" },
  ],
  evaluate: (inputs, params, ctx) => {
    let height = Math.max(0.02, numberInput(undefined, params.height, DEFAULT_CAPSULE_PARAMS.height));
    let start = asVector3(params.startPosition, new THREE.Vector3(0, 2, 0));
    const wiredField = landscapeInput(inputs.ground);
    // Wired, the start is where the feet go; the ground under it wins, or a hill would be started from inside.
    const place = placeOf(inputs.start)?.at;
    const feet = place ? (wiredField ? Math.max(place.y, sampleHeight(wiredField, place.x, place.z)) : place.y) : start.y - height / 2;
    if (place) start = place.setY(feet + height / 2 + 0.02);
    const field = wiredField ?? (params.flatFloor === true ? flatGround(feet) : null);

    let state = controllerCache.get(ctx.nodeId);
    if (!state) {
      state = { ...createCapsuleState(start), lastTime: undefined };
      controllerCache.set(ctx.nodeId, state);
    }

    const epoch = ctx.simulationEpoch ?? 0;
    const staleEpoch = state.epoch !== undefined && state.epoch !== epoch;
    state.epoch = epoch;

    const time = clockInput(inputs, params, ctx);
    const rewound = state.lastTime !== undefined && time < state.lastTime - REWIND_THRESHOLD;
    const first = state.lastTime === undefined;
    // Clamped: one long stall (a tab in the background, a shader compile)
    // would otherwise teleport the character through a wall in a single step.
    const dt = first || rewound ? 0 : Math.min(0.1, Math.max(0, time - state.lastTime!));
    state.lastTime = time;

    let rescued = 0;
    // Laid out rather than played, it stands where it starts: moving the start shows at once.
    const resetting = Number(inputs.reset !== undefined ? inputs.reset : params.reset) > 0.5 || (place !== undefined && !isRunning(ctx));

    if (first || rewound || staleEpoch || resetting) {
      // A scrub is a jump to a different point in time, and everything this
      // node holds is history — the only reproducible answer is the start.
      state.position.copy(start);
      state.velocity.set(0, 0, 0);
      state.grounded = false;
      state.groundNormal.set(0, 1, 0);
      state.safe = undefined;
      state.raised = false;
    } else {
      const colliders = collectColliders(
        inputs.collider instanceof THREE.Object3D || Array.isArray(inputs.collider) ? inputs.collider : null,
        // As far as it can get within this frame, a fall or a launch included.
        new THREE.Sphere(state.position.clone(), height + 1 + (state.velocity.length() + 20 + (inputs.launch instanceof THREE.Vector3 ? inputs.launch.length() : 0)) * dt),
      );

      // Shorter or taller from one frame to the next, the feet stay where they are; and there is no standing up under a beam.
      const was = state.height ?? height;
      if (height !== was) {
        const up = state.position.clone().setY(state.position.y + (height - was) / 2);
        const radius = Math.max(0.01, numberInput(undefined, params.radius, DEFAULT_CAPSULE_PARAMS.radius));
        // Its head and shoulders alone: what the feet and sides touch is no reason to stay down.
        const top = up.clone().setY(up.y + height / 2 - radius);
        if (height > was && depenetrateCapsule(colliders, top, radius * 0.8, radius * 1.6).offset.lengthSq() > 1e-6) height = was;
        else state.position.copy(up);
      }
      const to = Number(inputs.teleportNow) > 0.5 ? placeOf(inputs.teleport) : null;
      if (to) {
        state.position.copy(to.at);
        state.velocity.set(0, 0, 0);
        state.safe = undefined;
      }
      const beforeX = state.position.x;
      const beforeZ = state.position.z;

      stepCapsule(
        state,
        {
          move: asVector3(inputs.move, new THREE.Vector3()),
          jump: Number(inputs.jump !== undefined ? inputs.jump : params.jump) > 0.5,
          impulse: inputs.launch instanceof THREE.Vector3 ? inputs.launch : undefined,
        },
        colliders,
        {
          radius: Math.max(0.01, numberInput(undefined, params.radius, DEFAULT_CAPSULE_PARAMS.radius)),
          height,
          walkSpeed: Math.max(0, numberInput(inputs.walkSpeed, params.walkSpeed, DEFAULT_CAPSULE_PARAMS.walkSpeed)),
          acceleration: Math.max(0, numberInput(undefined, params.acceleration, DEFAULT_CAPSULE_PARAMS.acceleration)),
          friction: Math.max(0, numberInput(undefined, params.friction, DEFAULT_CAPSULE_PARAMS.friction)),
          gravity: numberInput(undefined, params.gravity, DEFAULT_CAPSULE_PARAMS.gravity),
          jumpSpeed: numberInput(undefined, params.jumpSpeed, DEFAULT_CAPSULE_PARAMS.jumpSpeed),
          maxSlope: numberInput(undefined, params.maxSlope, DEFAULT_CAPSULE_PARAMS.maxSlope),
          airControl: numberInput(undefined, params.airControl, DEFAULT_CAPSULE_PARAMS.airControl),
          airBrake: Math.max(0, numberInput(undefined, params.airBrake, 0)),
          coyoteTime: Math.max(0, numberInput(undefined, params.coyoteTime, 0)),
          iterations: Math.max(1, Math.min(12, numberInput(undefined, params.iterations, 4))),
        },
        dt,
        field && { height: (x, z) => sampleHeight(field, x, z), normal: (x, z) => sampleNormal(field, x, z) },
      );

      if (field) {
        // The edge of the ground stops a walker. So does the depth they were given, unless they start out below it.
        const depth = numberInput(undefined, params.minGround, -1000);
        const lowest = Math.max(field.floor !== undefined ? field.floor - 0.3 : -Infinity, sampleHeight(field, start.x, start.z) < depth ? -Infinity : depth);
        const depthAt = (x: number, z: number) => sampleHeight(field, x, z);
        const was = depthAt(beforeX, beforeZ);
        // Up on something, a jetty or a bridge, how deep it is underneath does not matter.
        // Kept through a jump: hopping does not take a wader further out.
        if (state.grounded) state.raised = state.position.y - height / 2 - was > 0.35;
        const tooFar = (x: number, z: number) => depthAt(x, z) < lowest && depthAt(x, z) < was;
        const { x, z } = state.position;
        if (!state.raised && tooFar(x, z)) {
          // Along the edge, if one of the two ways is open: whoever walks at an angle is turned, not nailed there.
          const [alongX, alongZ] = [!tooFar(x, beforeZ), !tooFar(beforeX, z)];
          const keepX = alongX && (!alongZ || Math.abs(x - beforeX) >= Math.abs(z - beforeZ));
          if (!keepX) {
            state.position.x = beforeX;
            state.velocity.x = 0;
          }
          if (keepX || !alongZ) {
            state.position.z = beforeZ;
            state.velocity.z = 0;
          }
          // The step already followed the drop: back on the surface, not under it.
          state.position.y = Math.max(state.position.y, depthAt(state.position.x, state.position.z) + height / 2);
        }
      }

      // At the foot of a sea cliff there is no way back up: the player is put where they last stood well.
      const rescueFall = numberInput(undefined, params.rescueFall, 0);
      if (rescueFall > 0) {
        const safe = state.safe?.[0];
        const p = state.position;
        if (safe && safe.y - p.y > rescueFall && p.y < numberInput(undefined, params.rescueBelow, 0)) {
          p.copy(safe);
          state.velocity.set(0, 0, 0);
          state.safe = [safe];
          rescued = 1;
        } else if (state.grounded && state.groundNormal.y > 0.86 && time - (state.safeAt ?? -99) > 1) {
          state.safe = [...(state.safe ?? []).slice(-2), p.clone()];
          state.safeAt = time;
        }
      }

      const floor = numberInput(undefined, params.respawnBelow, -50);
      if (state.position.y < floor) {
        state.position.copy(start);
        state.velocity.set(0, 0, 0);
      }
    }

    const heading = placeOf(inputs.start)?.yaw;
    const fresh = first || rewound || staleEpoch || resetting;
    if (fresh || state.yaw === undefined) state.yaw = (heading ?? 0) + Math.PI;
    else if (Number(inputs.teleportNow) > 0.5) state.yaw = (placeOf(inputs.teleport)?.yaw ?? state.yaw - Math.PI) + Math.PI;
    // Turned as a body turns: quickly at first, gently as it comes round, and never faster than feet can follow.
    if (dt > 0 && Math.hypot(state.velocity.x, state.velocity.z) > 0.15 && asVector3(inputs.move, new THREE.Vector3()).lengthSq() > 1e-4) {
      const off = Math.atan2(state.velocity.x, state.velocity.z) - state.yaw;
      const most = THREE.MathUtils.degToRad(Math.max(0, numberInput(undefined, params.turnSpeed, 540))) * dt;
      state.yaw += THREE.MathUtils.clamp(Math.atan2(Math.sin(off), Math.cos(off)) * (1 - Math.exp(-9 * dt)), -most, most);
    }

    state.height = height;
    return {
      height,
      position: state.position.clone(),
      matrix: new THREE.Matrix4().setPosition(state.position),
      grounded: state.grounded ? 1 : 0,
      velocity: state.velocity.clone(),
      speed: Math.hypot(state.velocity.x, state.velocity.z),
      groundNormal: state.groundNormal.clone(),
      rescued,
      pose: new THREE.Matrix4().makeRotationY(state.yaw).setPosition(state.position.x, state.position.y - height / 2, state.position.z),
    };
  },
};
