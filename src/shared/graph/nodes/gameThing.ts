import * as THREE from "three";
import { NodeDefinition, NodeInstance } from "../types";
import { createNodeCache } from "../nodeCaches";
import { nodeRef, refSlug } from "../drivenParams";
import { setNodeIssues } from "../nodeIssues";
import { syncedClone } from "./syncedClone";
import { numberInput } from "./object";
import { asVector3 } from "./transform";
import { sampleHeight, sampleNormal } from "../../game/landscapeField";
import { asPulse } from "../../game/pulse";
import { compileExpr, isTrue } from "../../game/storyExpr";
import { parseInline } from "../../game/storyScript";
import { askHands, playerHands } from "../../game/hands";
import { findStory } from "../../game/storyRuntime";
import { playSound } from "../../game/sfx";
import { SOUND_EFFECT_NAMES } from "../../game/soundNames";
import { LANDSCAPE_INPUT, PULSE_INPUT, gameDelta, landscapeInput, playerInput, type GameClock } from "./gameShared";

interface ThingState {
  group: THREE.Group;
  ring: THREE.LineLoop;
  clock: GameClock;
  copies: THREE.Object3D[];
  shownObject: THREE.Object3D | null;
  inside: boolean;
  used: boolean;
  shown: boolean;
  goneAt: number | null;
  name: string;
  fired: boolean;
  /** In the player's hand, or on its way out of the world there. */
  inHand: boolean;
  /** Where it was put down, once it has been carried. */
  put: THREE.Vector3 | null;
  /** The middle of the object, in its own space: what the hand closes on. */
  middle: THREE.Vector3;
}
const thingCache = createNodeCache<ThingState>((s) => {
  s.ring.geometry.dispose();
  (s.ring.material as THREE.Material).dispose();
});

function middleOf(object: THREE.Object3D | null): THREE.Vector3 {
  if (!object) return new THREE.Vector3();
  (object.parent ?? object).updateWorldMatrix(true, true, true);
  const box = new THREE.Box3();
  // In the group's space: the object carries its own place in it.
  const inverse = object.parent ? object.parent.matrixWorld.clone().invert() : new THREE.Matrix4();
  object.traverse((o) => {
    if (!(o instanceof THREE.Mesh) || !o.geometry.attributes.position) return;
    if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
    box.union(o.geometry.boundingBox!.clone().applyMatrix4(inverse.clone().multiply(o.matrixWorld)));
  });
  return box.isEmpty() ? new THREE.Vector3() : box.getCenter(new THREE.Vector3());
}

/** A circle on the ground, for the author only: how near is near. */
export function reachRing(): THREE.LineLoop {
  const points = Array.from({ length: 48 }, (_, i) => new THREE.Vector3(Math.cos((i / 48) * Math.PI * 2), 0, Math.sin((i / 48) * Math.PI * 2)));
  const ring = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(points), new THREE.LineBasicMaterial({ color: 0xffcf7d, transparent: true, opacity: 0.85, depthTest: false }));
  ring.userData.isHelper = true;
  ring.renderOrder = 990;
  ring.raycast = () => {};
  return ring;
}

/** Whether something has been taken, by its name: "gone_key" in a Story. */
export const goneVar = (name: string) => `gone_${refSlug(name)}`;

/** Whether a thing that happens once has happened. By node, not by name: ten chests may all be called "chest". */
const usedVar = (nodeId: string) => `used_${refSlug(nodeId)}`;

const WHEN = ["use", "near", "touch", "never"];

export const THING_NODE: NodeDefinition = {
  type: "game/thing",
  label: "Interactive Object",
  category: "game",
  description:
    "Makes any object part of the game: stand it somewhere, choose when it reacts — a key press, someone coming near, a touch — and what happens then. With nothing wired in, it is an invisible spot. Drag it in the view to place it.",
  inputs: [
    { id: "geometry", label: "Object", type: "geometry", owns: true },
    { id: "matrix", label: "Matrix", type: "matrix" },
    LANDSCAPE_INPUT,
    playerInput("player", "Player"),
    PULSE_INPUT,
  ],
  outputs: [
    { id: "geometry", label: "Geometry", type: "geometry", provides: "solid", providesIf: "solid" },
    { id: "triggered", label: "Triggered", type: "value" },
    { id: "near", label: "Near (0–1)", type: "value" },
    { id: "position", label: "Position", type: "vector" },
  ],
  defaultParams: {
    location: new THREE.Vector3(0, 0, 0), turn: 0, size: 1, onGround: true, tilt: 0, motion: "still", solid: true, visible: 1,
    when: "use", radius: 2.5, prompt: "Look", then: "think Hm. Interesting.", sound: "none", again: true, vanish: false, carry: false, putPrompt: "Put down", onlyIf: "", visibleIf: "", hidden: false, story: "main",
  },
  paramFields: [
    { id: "when", label: "Reacts When the Player", kind: "select", options: WHEN, optionLabels: ["Presses E nearby", "Comes near", "Touches it", "Never (scenery)"] },
    { id: "prompt", label: "Prompt", kind: "text", showIf: { when: ["use"] } },
    { id: "radius", label: "Within", kind: "number", step: 0.25, showIf: { when: ["use", "near", "touch"] } },
    { id: "then", label: "Then", kind: "cards", schema: "commands", showIf: { when: ["use", "near", "touch"] } },
    { id: "sound", label: "Sound", kind: "select", options: [...SOUND_EFFECT_NAMES], showIf: { when: ["use", "near", "touch"] } },
    { id: "again", label: "Can Happen Again", kind: "boolean", showIf: { when: ["use", "near", "touch"], vanish: [false], carry: [false] } },
    { id: "vanish", label: "Disappears After (taken)", kind: "boolean", showIf: { when: ["use", "near", "touch"] } },
    { id: "carry", label: "Can Be Carried (taken, then put down)", kind: "boolean", showIf: { when: ["use"], vanish: [false] } },
    { id: "putPrompt", label: "Prompt to Put It Down", kind: "text", showIf: { when: ["use"], vanish: [false], carry: [true] } },
    { id: "onlyIf", label: "Reacts Only If", kind: "text", group: "Conditions" },
    { id: "visibleIf", label: "There Only If", kind: "text", group: "Conditions" },
    { id: "hidden", label: "Hidden until an Echo", kind: "boolean", group: "Conditions" },
    { id: "location", label: "Location (Y: above the ground)", kind: "vector", group: "Placement" },
    { id: "turn", label: "Turn (°)", kind: "number", step: 5, group: "Placement" },
    { id: "size", label: "Size", kind: "number", step: 0.1, group: "Placement" },
    { id: "motion", label: "Motion", kind: "select", options: ["still", "float", "spin"], optionLabels: ["Still", "Floats and Turns", "Turns"], group: "Placement" },
    { id: "onGround", label: "Stands on the Ground", kind: "boolean", group: "Placement" },
    { id: "tilt", label: "Follows the Slope (0–1)", kind: "number", step: 0.1, group: "Placement", showIf: { onGround: [true] } },
    { id: "solid", label: "Solid", kind: "boolean", group: "Placement" },
    { id: "visible", label: "Visible", kind: "boolean", group: "Placement" },
    { id: "story", label: "Story", kind: "text", group: "Conditions" },
  ],
  paramHandleDots: true,
  paramHandles: (_index, position, params, nodeId) => {
    const base = asVector3(params.location, new THREE.Vector3());
    const ground = groundUnder.get(nodeId);
    const y = params.onGround !== false && ground ? base.y : position.y;
    return { location: new THREE.Vector3(Math.round(position.x * 100) / 100, y, Math.round(position.z * 100) / 100) };
  },
  paramHandleAxes: (_i, params) => (params.onGround === false ? ["x", "y", "z"] : ["x", "z"]),
  evaluate: (inputs, params, ctx) => {
    let s = thingCache.get(ctx.nodeId);
    if (!s) {
      s = { group: new THREE.Group(), ring: reachRing(), clock: {}, copies: [], shownObject: null, inside: false, used: false, shown: false, goneAt: null, name: "", fired: false, inHand: false, put: null, middle: new THREE.Vector3() };
      s.group.userData.nodeId = ctx.nodeId;
      s.ring.userData.nodeId = ctx.nodeId;
      s.group.matrixAutoUpdate = false;
      thingCache.set(ctx.nodeId, s);
    }
    const n = (id: string, fallback: number) => numberInput(undefined, params[id], fallback);
    const { dt, reset } = gameDelta(s.clock, ctx);
    const name = String(params.name || "") || (ctx.instance ? nodeRef(ctx.instance as NodeInstance) : "thing");
    s.name = name;
    if (reset) Object.assign(s, { inside: false, used: false, shown: false, goneAt: null, inHand: false, put: null });

    const field = landscapeInput(inputs.landscape);
    const at = asVector3(params.location, new THREE.Vector3()).clone();
    if (field) groundUnder.set(ctx.nodeId, true);
    else groundUnder.delete(ctx.nodeId);
    if (params.onGround !== false && field) at.y += sampleHeight(field, at.x, at.z);
    const rest = at.clone();
    const hands = playerHands();
    const story = findStory(String(params.story || "main"));
    const carried = Boolean(params.carry) && params.vanish !== true && params.when === "use";
    const key = refSlug(ctx.nodeId);
    // Put down before the game was saved: there it still is.
    if (carried && !s.put && story?.number(`put_${key}`)) s.put = new THREE.Vector3(story.number(`put_${key}_x`), story.number(`put_${key}_y`), story.number(`put_${key}_z`));
    if (carried && s.put) at.copy(s.put);
    // Where it really is, once carried by the matrix: there it reacts, there it is heard from.
    const spot = carried && s.put ? s.put : inputs.matrix instanceof THREE.Matrix4 ? rest.clone().applyMatrix4(inputs.matrix) : rest;

    const source = inputs.geometry instanceof THREE.Object3D ? inputs.geometry : null;
    // The object itself when nobody else shows it, a copy kept in step with it otherwise: one lantern can stand in ten places.
    const shown = source === null ? null : source.parent === null || source.parent === s.group ? source : syncedClone(s.copies, 0, source);
    if (s.shownObject !== shown || (shown && shown.parent !== s.group)) {
      s.group.clear();
      if (shown) s.group.add(shown);
      s.group.add(s.ring);
      s.shownObject = shown;
    } else if (!s.ring.parent) s.group.add(s.ring);

    // Nameless, it goes by its node: they would otherwise all be called "thing", and leave together.
    const gone = goneVar(refSlug(String(params.name ?? "")) ? name : ctx.nodeId);
    if (params.vanish && !s.inHand && s.goneAt === null && story?.number(gone)) s.goneAt = -99;
    const time = ctx.time ?? 0;
    const ask = (id: string) => {
      const text = String(params[id] ?? "").trim();
      return !text || !story || isTrue(text, story.scope);
    };
    const pulse = asPulse(inputs.pulse);
    if (params.hidden && pulse.strength > 0.02 && Math.hypot(spot.x - pulse.origin.x, spot.z - pulse.origin.z) < pulse.radius) s.shown = true;
    // Laid out in the editor, everything is there to be seen and moved, whatever the story will make of it.
    const editing = ctx.simulationRun === false;
    const there = editing || (ask("visibleIf") && (!params.hidden || s.shown));
    const fading = s.goneAt === null ? 0 : Math.min(1, (time - s.goneAt) / 0.4);

    const player = inputs.player instanceof THREE.Vector3 ? inputs.player : null;
    const radius = Math.max(0.1, n("radius", 2.5));
    const when = WHEN.includes(String(params.when)) ? String(params.when) : "use";
    const far = player ? (when === "touch" ? Math.hypot(player.x - spot.x, player.y - spot.y - 0.6, player.z - spot.z) : Math.hypot(player.x - spot.x, player.z - spot.z)) : Infinity;
    // A spot on a cliff does not answer someone walking at its foot.
    const level = player ? Math.abs(player.y - spot.y) < Math.max(4, radius) : false;
    // Used by hand, it happens between two frames: the next one says so.
    let triggered = s.fired ? 1 : 0;
    s.fired = false;
    let here = true;
    const used = usedVar(ctx.nodeId);
    const fire = () => {
      if (here) triggered = 1;
      else s!.fired = true;
      s!.used = true;
      story?.emit(refSlug(name));
      story?.emit(name);
      if (params.sound && params.sound !== "none" && ctx.isPlaying === true) playSound(String(params.sound), 1, 0.7);
      if (params.vanish) {
        if (!s!.inHand) s!.goneAt = time;
        story?.vars.set(gone, 1);
      }
      const then = String(params.then ?? "").trim();
      const once = params.again === false && !carried ? used : undefined;
      if (then && story) story.tell(parseInline(then).beat, once);
      else if (once) story?.vars.set(once, 1);
    };
    const grasp = () => {
      s!.inHand = true;
      s!.middle = middleOf(shown);
    };
    // Where the hand has to go: the thing's own middle, as it lies there.
    const handle = () => middleOf(shown).applyMatrix4(s!.group.matrix);
    /** By hand where the body has hands for it: gone from there once pocketed. */
    const takeAway = () => {
      if (!hands.able) return fire();
      askHands({ kind: "take", at: handle(), contact: () => (grasp(), fire()), done: () => Object.assign(s!, { inHand: false, goneAt: -99 }) });
    };
    const pickUp = () =>
      askHands({
        kind: "take", at: handle(),
        contact: () => {
          grasp();
          hands.holding = ctx.nodeId;
          story?.vars.set(`held_${refSlug(name)}`, 1);
          fire();
        },
      });
    const putDown = () => {
      const to = hands.feet.clone().addScaledVector(hands.ahead, 0.5);
      if (field && Math.abs(sampleHeight(field, to.x, to.z) - to.y) < 0.6) to.y = sampleHeight(field, to.x, to.z);
      if (params.onGround !== false) to.y += asVector3(params.location, new THREE.Vector3()).y;
      askHands({
        kind: "put", at: to.clone().add(s!.middle.clone().multiplyScalar(n("size", 1))),
        contact: () => {
          Object.assign(s!, { inHand: false, put: to });
          hands.holding = null;
          story?.vars.set(`held_${refSlug(name)}`, 0);
          story?.vars.set(`put_${key}`, 1);
          (["x", "y", "z"] as const).forEach((a) => story?.vars.set(`put_${key}_${a}`, to[a]));
          story?.emit(`put_${refSlug(name)}`);
        },
      });
    };
    if (carried && s.inHand && hands.holding !== ctx.nodeId) s.inHand = false;
    if (s.inHand) {
      // Anything near enough to be used comes first.
      if (carried && dt > 0 && !hands.task && story && !story.hud.locked) story.offer({ prompt: String(params.putPrompt || "Put down"), distance: 1e3, use: putDown });
    } else if (player && dt > 0 && there && when !== "never" && s.goneAt === null && (params.again !== false || carried || !(s.used || story?.number(used))) && !story?.hud.locked) {
      const within = far < radius && level && ask("onlyIf");
      if (when === "use") {
        if (within && story && !hands.task && !(carried && hands.holding)) story.offer({ prompt: String(params.prompt || "…"), distance: far, use: params.vanish ? takeAway : carried ? pickUp : fire });
      } else if (within && !s.inside) fire();
      s.inside = within;
    }

    const problems: string[] = [];
    if (when !== "never") problems.push(...parseInline(String(params.then ?? "")).errors.map((e) => `Then, ${e}`));
    for (const [id, label] of [["onlyIf", "Reacts Only If"], ["visibleIf", "There Only If"]] as const) {
      try {
        compileExpr(String(params[id] ?? "") || "1");
      } catch (e) {
        problems.push(`${label}: ${(e as Error).message}`);
      }
    }
    setNodeIssues(ctx.nodeId, problems);

    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), THREE.MathUtils.degToRad(n("turn", 0)));
    const tilt = Math.max(0, Math.min(1, n("tilt", 0)));
    if (field && tilt > 0 && params.onGround !== false) q.premultiply(new THREE.Quaternion().slerp(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), sampleNormal(field, at.x, at.z)), tilt));
    if (params.motion === "float") at.y += 0.12 * Math.sin(time * 1.7 + at.x);
    if (params.motion === "float" || params.motion === "spin") q.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), time * 0.8 + fading * 8));
    at.y += fading * 1.2;
    const size = Math.max(0.001, n("size", 1) * (1 - fading));
    s.group.matrix.compose(at, q, new THREE.Vector3(size, size, size));
    if (inputs.matrix instanceof THREE.Matrix4 && !(carried && s.put)) s.group.matrix.premultiply(inputs.matrix);
    if (s.inHand && hands.hold) s.group.matrix.makeTranslation(s.middle.clone().multiplyScalar(-size)).scale(new THREE.Vector3(size, size, size)).premultiply(hands.hold);
    s.group.matrixWorldNeedsUpdate = true;
    // Nobody bumps into what they carry.
    s.group.userData.inHand = s.inHand;
    s.group.visible = there && fading < 1 && n("visible", 1) > 0.5;
    // The ring keeps its real size on the ground whatever the object's own.
    const inverse = 1 / size;
    s.ring.scale.set(radius * inverse, 1, radius * inverse);
    s.ring.position.y = (rest.y + 0.08 - at.y) * inverse;
    s.ring.visible = !s.inHand && when !== "never" && editing;
    here = false;
    return { geometry: s.group, triggered, near: player ? Math.max(0, Math.min(1, 1 - far / radius)) : 0, position: spot.clone(), __controlPoints: [rest.clone()] };
  },
};

/** Whether a node found a ground to stand on, for its handle to know what its height means. */
const groundUnder = new Map<string, boolean>();
