import * as THREE from "three";
import type { NodeDefinition } from "../types";
import { createNodeCache } from "../nodeCaches";
import { worldMatrixOf } from "../objectPosition";
import { perSession, sessionKey } from "../sessionState";
import { fromBoolean, toBoolean } from "../sockets";
import { sampleHeight } from "../../game/landscapeField";
import { landscapeInput } from "./gameShared";
import { asVector3 } from "./transform";

/**
 * Makes one thing go with another for as long as asked: a lantern in a hand, a hat on a head, a crate on a lift, a
 * passenger on a boat. It never learns what either of them is.
 */

interface Hold {
  time: number;
  epoch: number;
  held: boolean;
  was: { attach: boolean; release: boolean };
  /** Where the thing is now, once it has been moved at all. */
  at: THREE.Matrix4 | null;
  /** Where it was in its holder's space when it was taken, to be kept there. */
  grip: THREE.Matrix4 | null;
}
interface AttachState {
  group: THREE.Group;
  sessions: Map<string, Hold>;
}
// The thing inside belongs to its own node.
const attachCache = createNodeCache<AttachState>((s) => s.group.clear());

/** A pose without its size: the size of a hand is nothing to a lantern. */
function rigid(value: unknown): THREE.Matrix4 | null {
  const source = value instanceof THREE.Object3D ? worldMatrixOf(value) : value instanceof THREE.Vector3 ? new THREE.Matrix4().setPosition(value) : value instanceof THREE.Matrix4 ? value : null;
  return source && new THREE.Matrix4().extractRotation(source).copyPosition(source);
}

/** The same pose, standing straight: only the way it faces is left of its turn. */
function upright(pose: THREE.Matrix4): THREE.Matrix4 {
  const e = pose.elements;
  // Whichever of its sides lies flattest tells the way: a hanging arm points its own "up" at the ground.
  const [x, z] = Math.abs(e[9]) < 0.9 ? [e[8], e[10]] : [e[4], e[6]];
  return new THREE.Matrix4().makeRotationY(Math.atan2(x, z)).copyPosition(pose);
}

export const ATTACH_NODE: NodeDefinition = {
  type: "transform/attach",
  label: "Attach",
  category: "transform",
  description: "Makes an object go with another: held in a hand, worn on a head, carried by a lift or a boat. Attach and Release are pulses; Held While On is for a value that stays on. Let go, it stays where it was, or is put down on the ground wired in.",
  inputs: [
    { id: "object", label: "Object", type: "geometry", owns: true },
    { id: "holder", label: "Holder (Matrix, Object, Position)", type: "any" },
    { id: "hold", label: "Held While On", type: "value" },
    { id: "attach", label: "Attach", type: "value" },
    { id: "release", label: "Release", type: "value" },
    { id: "ground", label: "Ground (to be put down on)", type: "any" },
  ],
  outputs: [
    { id: "geometry", label: "Geometry", type: "geometry" },
    { id: "matrix", label: "Matrix", type: "matrix" },
    { id: "position", label: "Position", type: "vector" },
    { id: "held", label: "Held", type: "value" },
  ],
  defaultParams: { startsHeld: false, grip: "place", turns: "all", offset: new THREE.Vector3(0, 0, 0), turnedBy: new THREE.Vector3(0, 0, 0) },
  paramFields: [
    { id: "startsHeld", label: "Held from the Start", kind: "boolean" },
    { id: "grip", label: "When Taken", kind: "select", options: ["place", "keep"], optionLabels: ["Goes to Its Holder", "Stays as It Is Then"] },
    { id: "turns", label: "Turns with Its Holder", kind: "select", options: ["all", "upright"], optionLabels: ["Every Way", "Stays Upright (a lantern, a cup)"] },
    { id: "offset", label: "Offset from the Holder", kind: "vector", showIf: { grip: ["place"] } },
    { id: "turnedBy", label: "Turned by (°)", kind: "vector", step: 1, degrees: true, showIf: { grip: ["place"] } },
  ],
  evaluate: (inputs, params, ctx) => {
    let s = attachCache.get(ctx.nodeId);
    if (!s) attachCache.set(ctx.nodeId, (s = { group: new THREE.Group(), sessions: new Map() }));
    const { group } = s;
    group.clear();
    group.matrixAutoUpdate = false;
    group.matrix.identity();
    group.userData.nodeId = ctx.nodeId;

    const object = inputs.object instanceof THREE.Object3D ? inputs.object : null;
    if (object) group.add(object.parent && object.parent !== group ? object.clone(true) : object);
    const own = object ? worldMatrixOf(object) : new THREE.Matrix4();

    const [time, epoch] = [ctx.time ?? 0, ctx.simulationEpoch ?? 0];
    const running = ctx.simulationRun !== false;
    const fresh = (): Hold => ({ time, epoch, held: toBoolean(params.startsHeld), was: { attach: false, release: false }, at: null, grip: null });
    const key = sessionKey(ctx);
    let h = perSession(s.sessions, key, fresh);
    if (!running || h.epoch !== epoch || time < h.time - 0.001) s.sessions.set(key, (h = fresh()));
    h.time = time;

    const was = h.held;
    if (ctx.connectedInputs?.has("hold") ?? inputs.hold !== undefined) h.held = toBoolean(inputs.hold);
    if (running && ctx.isPlaying !== false) {
      const now = { attach: toBoolean(inputs.attach), release: toBoolean(inputs.release) };
      if (now.attach && !h.was.attach) h.held = true;
      if (now.release && !h.was.release) h.held = false;
      h.was = now;
    }

    const holder = rigid(inputs.holder);
    const pose = holder && (params.turns === "upright" ? upright(holder) : holder);
    if (h.held && pose) {
      const before = h.at ?? own;
      if (params.grip === "keep") {
        if (!was || !h.grip) h.grip = pose.clone().invert().multiply(before);
        h.at = pose.clone().multiply(h.grip);
      } else {
        const turn = asVector3(params.turnedBy, new THREE.Vector3());
        const offset = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(turn.x, turn.y, turn.z)).setPosition(asVector3(params.offset, new THREE.Vector3()));
        h.at = pose.clone().multiply(offset).scale(new THREE.Vector3().setFromMatrixScale(own));
      }
    } else if (was && !h.held && h.at) {
      h.grip = null;
      const field = landscapeInput(inputs.ground);
      if (field) h.at = upright(h.at).scale(new THREE.Vector3().setFromMatrixScale(h.at)).setPosition(h.at.elements[12], sampleHeight(field, h.at.elements[12], h.at.elements[14]), h.at.elements[14]);
    }
    const at = h.at ?? own;
    // What is inside keeps its own matrix: the group makes up the difference.
    if (h.at) group.matrix.copy(at).multiply(own.clone().invert());
    return { geometry: group, matrix: at.clone(), position: new THREE.Vector3().setFromMatrixPosition(at), held: fromBoolean(h.held && pose !== null) };
  },
};
