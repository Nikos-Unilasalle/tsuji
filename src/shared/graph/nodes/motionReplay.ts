import * as THREE from "three";
import type { GaitStyle } from "../ik/gaitModel";
import type { EvalContext } from "../types";
import { evaluateKeyframeValue } from "../evaluate";
import { createNodeCache } from "../nodeCaches";
import { numberInput } from "./object";

/** What Biped Motion and Quadruped Motion share: what moves the body, how that is measured, and the replay that makes it a function of the frame. */

/** What drives the body at one frame: the node's own pose (the body in Follow), and the Drive speed and turn. */
export interface FrameInput {
  base: THREE.Matrix4;
  speed: number;
  /** Radians per second. */
  turnRate: number;
  /** Route: the body's place in the node's space, given rather than integrated. */
  root?: THREE.Matrix4;
  /** The body's motion where the caller knows it exactly (a game's character controller), rather than measured from `base`. */
  motion?: { velocity: THREE.Vector3; yawRate: number };
  /** Route: the walk at this moment, when a mark has handed over to another; `styleKey` names it for comparison. */
  style?: GaitStyle;
  styleKey?: string;
  jump?: boolean;
  /** Told whether it stands on something; missing, it does. */
  grounded?: boolean;
  /** Held in the air to be looked at. */
  hang?: boolean;
}

export interface MotionTrack {
  prevPos: THREE.Vector3 | null;
  prevForward: THREE.Vector3 | null;
  prevTime: number;
  velocity: THREE.Vector3;
  yawRate: number;
  forwardSpeed: number;
  accel: number;
}

/** Smoothed velocity, turn rate and forward acceleration of the body, or exactly the driven ones. */
export function measureMotion(
  state: MotionTrack,
  pos: THREE.Vector3,
  forward: THREE.Vector3,
  up: THREE.Vector3,
  now: number,
  unit: number,
  driven: { speed: number; yawRate: number } | null,
  minSample: number,
) {
  const flatForward = forward.clone().addScaledVector(up, -forward.dot(up)).normalize();
  const elapsed = now - state.prevTime;
  if (driven) {
    const v = driven.speed;
    if (elapsed > 1e-4) state.accel += ((v - state.forwardSpeed) / elapsed - state.accel) * Math.min(1, elapsed * 4);
    state.velocity.copy(flatForward).multiplyScalar(v);
    state.yawRate = driven.yawRate;
    state.forwardSpeed = v;
    state.prevTime = now;
    state.prevPos = pos.clone();
    state.prevForward = flatForward;
    return;
  }
  // Measured over at least a thirtieth of a second: the graph can be evaluated
  // more than once per displayed frame, and a whole frame's movement over a
  // near-zero wall-clock gap reads as a huge speed.
  if (!state.prevPos || !state.prevForward || elapsed > 0.5 || elapsed < 0) {
    state.prevPos = pos.clone();
    state.prevForward = flatForward;
    state.prevTime = now;
    return;
  }
  if (elapsed < minSample) return;
  const v = pos.clone().sub(state.prevPos).divideScalar(elapsed);
  v.addScaledVector(up, -v.dot(up));
  const k = Math.min(1, elapsed * 6);
  // Faster than anyone moves is a jump (the timeline looping, a teleport): start over.
  if (v.length() / unit > 12) {
    state.velocity.set(0, 0, 0);
    state.yawRate = 0;
    state.accel = 0;
  } else {
    state.velocity.lerp(v, k);
    const turn = Math.atan2(state.prevForward.clone().cross(flatForward).dot(up), state.prevForward.dot(flatForward)) / elapsed;
    state.yawRate += (turn - state.yawRate) * k;
    const fwd = state.velocity.dot(flatForward);
    state.accel += ((fwd - state.forwardSpeed) / elapsed - state.accel) * Math.min(1, elapsed * 3);
    state.forwardSpeed = fwd;
  }
  state.prevPos = pos.clone();
  state.prevForward = flatForward;
  state.prevTime = now;
}

/** The body's motion as the caller gives it. The lean it causes is bounded: a game character starts and stops far harder than anybody. */
export function takeMotion(state: MotionTrack, motion: { velocity: THREE.Vector3; yawRate: number }, pos: THREE.Vector3, forward: THREE.Vector3, now: number, dt: number) {
  state.velocity.set(motion.velocity.x, 0, motion.velocity.z);
  state.yawRate = Math.max(-4, Math.min(4, motion.yawRate));
  const speed = state.velocity.dot(forward);
  if (dt > 0) state.accel += (Math.max(-3, Math.min(3, (speed - state.forwardSpeed) / dt)) - state.accel) * Math.min(1, dt * 5);
  state.forwardSpeed = speed;
  state.prevPos = pos.clone();
  state.prevForward = forward.clone();
  state.prevTime = now;
}

/**
 * The motion on the timeline: a function of the frame, not of when it was
 * looked at. Simulated in steps of one frame from frame 0, the state after
 * each frame kept, so going back, looping or exporting replays exactly the
 * same walk; a frame is worked out from the one before it.
 *
 * What drives each frame is recorded as frames are seen. A frame not seen yet
 * is estimated (`estimate`) — exactly for Drive and In Place, whose speed and
 * turn come from the node's own params and keys, by interpolation for a body
 * moved upstream. When a frame is seen and was estimated differently,
 * everything after it is worked out again.
 */
interface TimelineSim {
  key: string;
  states: Map<number, { state: unknown; input: FrameInput }>;
  seen: Map<number, FrameInput>;
}

const timelineSims = createNodeCache<Map<string, TimelineSim>>();
/** More than this many frames worked out at once (a jump far ahead) starts the walk over from the jump instead. */
const MAX_REPLAY = 6000;

function sameInput(a: FrameInput, b: FrameInput): boolean {
  if (Math.abs(a.speed - b.speed) > 1e-9 || Math.abs(a.turnRate - b.turnRate) > 1e-9) return false;
  if (Boolean(a.root) !== Boolean(b.root) || (a.root && !a.root.equals(b.root!))) return false;
  if (Boolean(a.jump) !== Boolean(b.jump) || Boolean(a.hang) !== Boolean(b.hang) || a.grounded !== b.grounded) return false;
  if ((a.styleKey ?? "") !== (b.styleKey ?? "")) return false;
  const x = a.base.elements;
  const y = b.base.elements;
  for (let i = 0; i < 16; i++) if (Math.abs(x[i] - y[i]) > 1e-7) return false;
  return true;
}

export interface ReplayEngine<S, O> {
  create(input: FrameInput, now: number): S;
  clone(state: S): S;
  advance(state: S, input: FrameInput, dt: number, now: number): O;
}

export function runTimeline<S, O>(
  nodeId: string,
  session: string,
  key: string,
  frame: number,
  fps: number,
  input: FrameInput,
  engine: ReplayEngine<S, O>,
  estimate: (frame: number, seen: Map<number, FrameInput>) => FrameInput,
): { out: O; state: S } {
  let sims = timelineSims.get(nodeId);
  if (!sims) {
    sims = new Map();
    timelineSims.set(nodeId, sims);
  }
  let sim = sims.get(session);
  if (!sim || sim.key !== key) {
    sim = { key, states: new Map(), seen: new Map() };
    sims.set(session, sim);
  }
  sim.seen.set(frame, { ...input, base: input.base.clone() });
  // Everything worked out from an estimate of this frame that turned out wrong goes.
  const kept = sim.states.get(frame);
  if (kept && !sameInput(kept.input, input)) {
    for (const f of [...sim.states.keys()]) if (f >= frame) sim.states.delete(f);
  }

  let from = frame - 1;
  while (from >= 0 && !sim.states.has(from)) from--;
  let state: S;
  if (from < 0 || frame - from > MAX_REPLAY) {
    from = frame - 1 > MAX_REPLAY ? frame - 1 : -1;
    state = engine.create(from < 0 ? (frame === 0 ? input : estimate(0, sim.seen)) : input, (from + 1) / fps);
  } else {
    // This key is only ever used with this engine: see the caller's `key`.
    state = engine.clone(sim.states.get(from)!.state as S);
  }
  let out: O | null = null;
  for (let j = from + 1; j <= frame; j++) {
    const at = j === frame ? input : sim.seen.get(j) ?? estimate(j, sim.seen);
    out = engine.advance(state, at, j === from + 1 && from < 0 ? 0 : 1 / fps, j / fps);
    sim.states.set(j, { state: engine.clone(state), input: { ...at, base: at.base.clone() } });
  }
  return { out: out!, state };
}

/**
 * This node's input at a frame it has not been shown: speed and turn from its
 * own keys (a wired socket's value is only known where it was seen), the body
 * interpolated between the nearest frames seen.
 */
export function estimateInput(ctx: EvalContext, params: Record<string, unknown>, current: FrameInput) {
  return (j: number, seen: Map<number, FrameInput>): FrameInput => {
    let before: number | null = null;
    let after: number | null = null;
    for (const f of seen.keys()) {
      if (f <= j && (before === null || f > before)) before = f;
      if (f >= j && (after === null || f < after)) after = f;
    }
    const a = before !== null ? seen.get(before)! : null;
    const b = after !== null ? seen.get(after)! : null;
    let base = current.base.clone();
    if (a && b && before !== after) base = lerpMatrix(a.base, b.base, (j - before!) / (after! - before!));
    else if (a ?? b) base = (a ?? b)!.base.clone();
    const keyed = (id: string, fallback: number) =>
      ctx.connectedInputs?.has(id) ? ((a ?? b)?.[id === "speed" ? "speed" : "turnRate"] ?? fallback) : Number(evaluateKeyframeValue(ctx.keyframes, ctx.nodeId, id, j, fallback));
    const speed = keyed("speed", numberInput(undefined, params.speed, 1.3));
    const turnDeg = ctx.connectedInputs?.has("turnRate") ? undefined : Number(evaluateKeyframeValue(ctx.keyframes, ctx.nodeId, "turnRate", j, numberInput(undefined, params.turnRate, 0)));
    const turnRate = turnDeg === undefined ? ((a ?? b)?.turnRate ?? current.turnRate) : (turnDeg * Math.PI) / 180;
    const jump = ctx.connectedInputs?.has("jump") ? false : Number(evaluateKeyframeValue(ctx.keyframes, ctx.nodeId, "jump", j, numberInput(undefined, params.jump, 0))) > 0.5;
    const grounded = ctx.connectedInputs?.has("grounded") ? (a ?? b)?.grounded : undefined;
    return { base, jump, grounded, speed: Number.isFinite(speed) ? speed : current.speed, turnRate: Number.isFinite(turnRate) ? turnRate : current.turnRate };
  };
}

export function lerpMatrix(a: THREE.Matrix4, b: THREE.Matrix4, t: number): THREE.Matrix4 {
  const pa = new THREE.Vector3(), qa = new THREE.Quaternion(), sa = new THREE.Vector3();
  const pb = new THREE.Vector3(), qb = new THREE.Quaternion(), sb = new THREE.Vector3();
  a.decompose(pa, qa, sa);
  b.decompose(pb, qb, sb);
  return new THREE.Matrix4().compose(pa.lerp(pb, t), qa.slerp(qb, t), sa.lerp(sb, t));
}
