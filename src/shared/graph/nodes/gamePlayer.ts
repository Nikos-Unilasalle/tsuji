import * as THREE from "three";
import { EvalContext, NodeDefinition } from "../types";
import { createNodeCache, disposeNodeCaches } from "../nodeCaches";

import { numberInput } from "./object";
import { asVector3 } from "./transform";
import { MOVE_INPUT_NODE } from "./input";
import { CAPSULE_CONTROLLER_NODE } from "./character";
import { AVATAR_NODE, CHARACTER_INPUT, FIGURE_FIELDS, FIGURE_PARAMS } from "./gameActors";
import { FOLLOW_CAMERA_NODE, PLAYER_LOOK_NODE } from "./gamePlay";
import { STORY_NODE } from "./gameStory";
import { behaviorOf, CROUCH_HEIGHT } from "../../game/behavior";
import { approach, reachWeight, stepDoing, type Doing } from "../../game/doing";
import { clearHands, playerHands } from "../../game/hands";
import { isKeyPressed } from "./keyboard";
import { playSound } from "../../game/sfx";
import { buildLandscape, sampleHeight, type LandscapeField } from "../../game/landscapeField";
import { findStory, hasStoryNode } from "../../game/storyRuntime";
import { withdrawHud } from "../../game/hudStore";
import { LANDSCAPE_INPUT, gameDelta, isRunning, landscapeInput, takePushes, type GameClock } from "./gameShared";

/** The five nodes a Player is made of keep their state under ids of their own; this is how they go when it does. */
const PARTS = ["keys", "keys2", "look", "body", "walker", "camera", "story"] as const;
const playerCache = createNodeCache<{ id: string; clock: GameClock; teleport: number; doing: Doing | null; pressed: Set<string>; low: number }>((s) => {
  clearHands();
  disposeNodeCaches(PARTS.map((p) => `${s.id}#${p}`));
});

let flat: { y: number; field: LandscapeField } | null = null;
function flatGround(y: number): LandscapeField {
  if (flat?.y !== y) flat = { y, field: buildLandscape(`base ${y}`, 100, 8, 1) };
  return flat.field;
}

/** The capsule of someone upright. */
const STANDING = 1.8;

const WALKER = ["coat", "trim", "trousers", "boots", "hat", "skin", "hair", "pack", "backpack"];

export const PLAYER_NODE: NodeDefinition = {
  type: "game/player",
  label: "Player",
  category: "game",
  drivesCamera: true,
  description:
    "Someone to play: keyboard, mouse and gamepad, a body that walks on the ground and bumps into solid things, a figure to look at and the camera behind them. The figure is a hiker, a Human walked by Biped Motion, or whatever body is wired into Character. Drop it, press Play. Drag it in the view to choose where the game starts.",
  inputs: [
    CHARACTER_INPUT,
    LANDSCAPE_INPUT,
    { id: "solids", label: "Solid Things", type: "any", auto: "solid", autoMany: true },
    { id: "enabled", label: "Enabled", type: "value" },
  ],
  outputs: [
    { id: "geometry", label: "Geometry", type: "geometry" },
    { id: "position", label: "Position", type: "vector", provides: "player" },
    { id: "speed", label: "Speed", type: "value" },
    { id: "grounded", label: "On the Ground", type: "value" },
    { id: "matrix", label: "Camera Matrix", type: "matrix" },
    { id: "fov", label: "Camera FOV", type: "value" },
  ],
  defaultParams: {
    location: new THREE.Vector3(0, 0, 0), facing: 0, enabled: 1, view: "third", distance: 5, height: 0.62, shoulder: 0.4, fov: 56, viewDistance: 1500, shake: 0,
    walkSpeed: 3.4, run: 2.15, jump: 8, gravity: 22, maxSlope: 49, wade: 0.55, slowdown: 1, cliffRescue: true, floor: true, mouse: "lock", sensitivity: 1, invertY: false, footsteps: 0.5,
    slump: 0, action: "none", story: "main", showCharacter: true, ...FIGURE_PARAMS, ...Object.fromEntries(WALKER.map((k) => [k, AVATAR_NODE.defaultParams[k]])),
  },
  paramFields: [
    { id: "location", label: "Starts At (Y: above the ground)", kind: "vector" },
    { id: "facing", label: "Facing (°)", kind: "number", step: 5 },
    { id: "view", label: "Seen From", kind: "select", options: ["third", "first"], optionLabels: ["Behind", "Their Eyes"] },
    ...FIGURE_FIELDS,
    { id: "distance", label: "Camera Distance", kind: "number", step: 0.2, group: "Camera", showIf: { view: ["third"] } },
    { id: "height", label: "Aims Above", kind: "number", step: 0.05, group: "Camera", showIf: { view: ["third"] } },
    { id: "shoulder", label: "Over the Shoulder", kind: "number", step: 0.05, group: "Camera", showIf: { view: ["third"] } },
    { id: "fov", label: "Lens (°)", kind: "number", step: 1, group: "Camera" },
    { id: "viewDistance", label: "Sees as Far As", kind: "number", step: 50, group: "Camera" },
    { id: "shake", label: "Shake", kind: "number", step: 0.05, group: "Camera" },
    { id: "walkSpeed", label: "Walking Speed", kind: "number", step: 0.1, group: "Movement" },
    { id: "run", label: "Running (× walking)", kind: "number", step: 0.05, group: "Movement" },
    { id: "slowdown", label: "Pace (1 normal, 0 stuck)", kind: "number", step: 0.05, group: "Movement" },
    { id: "jump", label: "Jump", kind: "number", step: 0.5, group: "Movement" },
    { id: "gravity", label: "Gravity", kind: "number", step: 1, group: "Movement" },
    { id: "maxSlope", label: "Steepest Climb (°)", kind: "number", step: 1, group: "Movement" },
    { id: "wade", label: "Wades as Deep As", kind: "number", step: 0.1, group: "Movement" },
    { id: "cliffRescue", label: "Brought Back after a Fall into the Sea", kind: "boolean", group: "Movement" },
    { id: "floor", label: "Flat Ground When There Is No Landscape", kind: "boolean", group: "Movement" },
    { id: "mouse", label: "Mouse", kind: "select", options: ["lock", "drag"], optionLabels: ["Click to capture", "Hold and drag"], group: "Controls" },
    { id: "sensitivity", label: "Sensitivity", kind: "number", step: 0.1, group: "Controls" },
    { id: "invertY", label: "Invert Vertical", kind: "boolean", group: "Controls" },
    { id: "keysNote", label: "ZQSD, WASD or arrows · Shift runs · Space jumps · E acts · gamepad. A Character Behavior adds its own keys", kind: "note", group: "Controls" },
    { id: "showCharacter", label: "Show the Character", kind: "boolean", group: "Character" },
    { id: "slump", label: "Slump (0 upright, 1 bowed)", kind: "number", step: 0.05, group: "Character" },
    { id: "footsteps", label: "Footsteps", kind: "number", step: 0.1, group: "Character" },
    ...(AVATAR_NODE.paramFields ?? []).filter((f) => WALKER.includes(f.id)).map((f) => ({ ...f, group: "Character" })),
    { id: "story", label: "Story", kind: "text", group: "Controls" },
  ],
  paramHandleDots: true,
  paramHandles: (_index, position, params) => {
    const y = asVector3(params.location, new THREE.Vector3()).y;
    return { location: new THREE.Vector3(Math.round(position.x * 100) / 100, y, Math.round(position.z * 100) / 100) };
  },
  paramHandleAxes: () => ["x", "z"],
  evaluate: (inputs, params, ctx) => {
    let s = playerCache.get(ctx.nodeId);
    if (!s) playerCache.set(ctx.nodeId, (s = { id: ctx.nodeId, clock: {}, teleport: -1, doing: null, pressed: new Set(), low: 0 }));
    const n = (id: string, fallback: number) => numberInput(inputs[id], params[id], fallback);
    const part = (id: (typeof PARTS)[number]): EvalContext => ({ ...ctx, nodeId: `${ctx.nodeId}#${id}`, connectedInputs: undefined });
    const { dt, reset } = gameDelta(s.clock, ctx);
    if (reset) {
      s.teleport = -1;
      s.doing = null;
      clearHands();
    }
    const field = landscapeInput(inputs.landscape);
    const storyName = String(params.story || "main");
    const running = isRunning(ctx);

    // A game with no Story node still has things to say: signs, objects, prompts. The Player tells them.
    const ownStory = part("story");
    if (hasStoryNode(storyName)) {
      withdrawHud(ownStory.nodeId);
    } else {
      STORY_NODE.evaluate({ landscape: inputs.landscape }, { ...STORY_NODE.defaultParams, story: storyName, script: "", titleScreen: false, save: false, fallback: true }, ownStory);
    }
    const story = findStory(storyName);
    const held = story?.hud.locked ?? false;
    const enabled = !held && n("enabled", 1) > 0.5 && running;

    const keys = MOVE_INPUT_NODE.evaluate({}, { ...MOVE_INPUT_NODE.defaultParams, layout: "zqsd+arrows", smoothing: 0.06 }, part("keys"));
    const keys2 = MOVE_INPUT_NODE.evaluate({}, { ...MOVE_INPUT_NODE.defaultParams, layout: "wasd", useGamepad: false, smoothing: 0.06 }, part("keys2"));
    const pushed = (keys.move as THREE.Vector3).clone().add(keys2.move as THREE.Vector3);
    if (pushed.length() > 1) pushed.normalize();

    const first = params.view === "first";
    const look = PLAYER_LOOK_NODE.evaluate(
      { move: pushed, enabled: enabled ? 1 : 0 },
      { ...PLAYER_LOOK_NODE.defaultParams, mouse: params.mouse, sensitivity: params.sensitivity, invertY: params.invertY, startYaw: n("facing", 0), startPitch: first ? 0 : 10, minPitch: first ? -80 : -35, maxPitch: first ? 80 : 70, story: storyName },
      part("look"),
    );

    // What a Character Behavior adds: crouching, taking things in hand, actions of the author's.
    const behavior = behaviorOf(inputs.character);
    const hands = playerHands();
    hands.able = behavior !== null;
    const crouching = behavior !== null && enabled && !s.doing && isKeyPressed(behavior.crouchKey);
    let pressed: string | null = null;
    for (const a of behavior?.custom ?? []) {
      const down = a.key !== "" && isKeyPressed(a.key);
      if (down && !s.pressed.has(a.key) && enabled) pressed ??= a.name;
      if (down) s.pressed.add(a.key);
      else s.pressed.delete(a.key);
    }

    const start = asVector3(params.location, new THREE.Vector3()).clone();
    // Nothing to stand on yet: a first Player dropped in an empty scene walks, it does not fall for ever.
    const ground = field ?? (params.floor === false ? null : flatGround(start.y));
    if (field) start.y += sampleHeight(field, start.x, start.z);
    start.y += 0.95;
    const jumpTo = story?.teleport && story.teleport.at !== s.teleport && dt > 0 ? story.teleport : null;
    if (jumpTo) s.teleport = jumpTo.at;
    const push = dt > 0 ? takePushes() : undefined;
    const speed = Math.max(0, n("walkSpeed", 3.4)) * Math.max(0, n("slowdown", 1));
    const pace = s.low > 0.5 ? behavior?.crouchSpeed ?? 1 : s.doing?.coming !== undefined ? 0.6 : Number(keys.sprint) ? Math.max(0, n("run", 2.15)) : 1;
    // Its hands busy, the body stands still, or goes where they are needed.
    const move = s.doing ? (approach(s.doing, hands.feet) ?? new THREE.Vector3()) : (look.move as THREE.Vector3);
    const body = CAPSULE_CONTROLLER_NODE.evaluate(
      {
        collider: inputs.solids, ground, move, jump: enabled && !s.doing ? keys.jump : 0, walkSpeed: speed * pace, launch: push,
        teleport: jumpTo?.to, teleportNow: jumpTo ? 1 : 0, reset: running ? 0 : 1,
      },
      {
        ...CAPSULE_CONTROLLER_NODE.defaultParams, startPosition: start, height: crouching ? CROUCH_HEIGHT : STANDING, radius: 0.32, acceleration: 30, friction: 11, jumpSpeed: n("jump", 8), gravity: n("gravity", 22),
        airControl: 0.4, airBrake: 0.9, coyoteTime: 0.15, maxSlope: THREE.MathUtils.degToRad(n("maxSlope", 49)), minGround: field ? (field.floor !== undefined ? field.floor - 0.3 : -Math.max(0, n("wade", 0.55))) : -1e6, respawnBelow: field ? (field.floor ?? 0) - 40 : start.y - 40,
        rescueFall: params.cliffRescue === false ? 0 : 9, rescueBelow: 3.5,
      },
      part("body"),
    );
    if (Number(body.rescued)) story?.emit("rescued");
    const tall = Number(body.height);
    const low = tall < STANDING - 0.01;
    // Everyone else goes by where the middle of a standing body would be.
    const position = (body.position as THREE.Vector3).clone().setY((body.position as THREE.Vector3).y + (STANDING - tall) / 2);
    if (dt > 0) s.low += ((low ? 1 : 0) - s.low) * (1 - Math.exp(-9 * dt));
    if (reset) s.low = 0;
    hands.feet.copy(position).setY(position.y - STANDING / 2);

    const before = s.doing;
    s.doing = dt > 0 || before ? stepDoing(before, behavior, held ? null : pressed, hands.feet, Number(body.speed), dt) : null;
    if (s.doing && !before) {
      const event = behavior?.custom.find((a) => a.name === s!.doing!.name)?.event;
      if (event) story?.emit(event);
    }

    const camera = FOLLOW_CAMERA_NODE.evaluate(
      { target: s.low > 0.005 ? position.clone().setY(position.y - 0.45 * s.low) : position, yaw: look.yaw, pitch: look.pitch, zoom: first ? 1 : look.zoom, speed: body.speed, shake: n("shake", 0), landscape: field, obstacles: first ? undefined : inputs.solids },
      { ...FOLLOW_CAMERA_NODE.defaultParams, distance: first ? 0.001 : n("distance", 5), height: n("height", 0.62), shoulder: first ? 0 : n("shoulder", 0.4), fov: n("fov", 56), story: storyName, firstPerson: first },
      part("camera"),
    );

    const told = story && story.action !== "none" ? story.action : String(params.action ?? "none");
    const busy = s.doing && s.doing.coming === undefined ? s.doing : null;
    const action = busy ? busy.name : told;
    const reaching = reachWeight(s.doing);
    const doing = { crouch: low || told === "crouch", holding: hands.holding !== null, ...(busy ? { actionTime: busy.time } : {}), ...(busy?.task ? { reach: { at: busy.task.at, weight: reaching } } : {}) };
    const walker = AVATAR_NODE.evaluate(
      { character: inputs.character, landscape: field, position, velocity: body.velocity, grounded: body.grounded, resting: move.lengthSq() < 1e-4 ? 1 : 0, slump: n("slump", 0), action, doing, facing: s.doing?.task?.at },
      { ...AVATAR_NODE.defaultParams, ...Object.fromEntries(WALKER.map((k) => [k, params[k]])), figure: params.figure, gait: params.gait, turn: n("facing", 0) + 180 },
      part("walker"),
    );
    const yaw = Number(walker.yaw);
    hands.ahead.set(Math.sin(yaw), 0, Math.cos(yaw));
    // A figure without hands of its own holds things out in front.
    const hold = walker.hand instanceof THREE.Vector3 && behavior ? walker.hand : hands.feet.clone().addScaledVector(hands.ahead, 0.45).setY(hands.feet.y + 1.05);
    hands.hold = new THREE.Matrix4().makeRotationY(yaw).setPosition(hold);
    const geometry = walker.geometry as THREE.Object3D;
    const seen = params.showCharacter !== false && (story?.shot ? true : !first && Number(camera.clear) > 0.5);
    geometry.visible = seen || !running;
    geometry.userData.nodeId = ctx.nodeId;
    if (Number(walker.step) && ctx.isPlaying === true) playSound("step", 1, n("footsteps", 0.5));

    return {
      geometry, position, speed: body.speed, grounded: body.grounded, matrix: camera.matrix, fov: camera.fov, near: 0.12, far: Math.max(10, n("viewDistance", 1500)),
      projection: null, projectionType: "perspective", active: 1, yaw: look.yaw, __controlPoints: [start.clone().setY(start.y - 0.95)],
    };
  },
};

