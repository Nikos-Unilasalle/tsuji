import * as THREE from "three";
import { NodeDefinition } from "../types";
import { createNodeCache } from "../nodeCaches";
import { numberInput } from "./object";
import { applyStickDeadzone, axisValue, getGamepadSnapshot } from "../gamepadRuntime";
import { sampleHeight } from "../../game/landscapeField";
import { takeLook } from "../../game/playerInput";
import { findStory, shotPose, type StoryRuntime } from "../../game/storyRuntime";
import { isTrue } from "../../game/storyExpr";
import { initBvhRaycast, getBoundsTree } from "../../three/bvh";
import { copiesNear, isSoft } from "../../three/solidCopies";
import { ZONE_CARDS } from "../../game/cards/worldCards";
import { setNodeIssues } from "../nodeIssues";
import { disposeObject3D } from "../nodeCaches";
import { reachRing } from "./gameThing";
import { handlePoints, scriptHandleDefs } from "./gameHandles";
import { LANDSCAPE_INPUT, gameDelta, isRunning, landscapeInput, placeOf, playerInput, vec, type GameClock } from "./gameShared";

interface LookState {
  clock: GameClock;
  yaw: number;
  pitch: number;
  zoom: number;
  teleport: number;
}
const lookCache = createNodeCache<LookState>();

export const PLAYER_LOOK_NODE: NodeDefinition = {
  type: "game/player-look",
  label: "Player Look",
  category: "game",
  description:
    "Turns the view with the mouse, a gamepad's right stick, or just by walking sideways, and turns a Move Input to match, so forward is where you look. Wire Move into a Capsule Controller, Yaw / Pitch / Zoom into a Follow Camera.",
  inputs: [
    { id: "move", label: "Move (XZ)", type: "vector" },
    { id: "enabled", label: "Enabled", type: "value" },
    { id: "start", label: "Starts Facing As", type: "any" },
    { id: "turnTo", label: "Turn To Face As", type: "any" },
    { id: "turnNow", label: "Turn Now", type: "value" },
  ],
  outputs: [
    { id: "move", label: "Move (turned)", type: "vector" },
    { id: "yaw", label: "Yaw (rad)", type: "value" },
    { id: "pitch", label: "Pitch (rad)", type: "value" },
    { id: "zoom", label: "Zoom", type: "value" },
  ],
  defaultParams: { mouse: "lock", sensitivity: 1, invertY: false, startYaw: 0, startPitch: 12, minPitch: -35, maxPitch: 70, autoTurn: 1, enabled: 1, story: "" },
  paramFields: [
    { id: "mouse", label: "Mouse", kind: "select", options: ["lock", "drag"], optionLabels: ["Click to capture", "Hold and drag"] },
    { id: "sensitivity", label: "Sensitivity", kind: "number", step: 0.1 },
    { id: "invertY", label: "Invert Vertical", kind: "boolean" },
    { id: "autoTurn", label: "Turns with a Sideways Walk", kind: "number", step: 0.1 },
    { id: "startYaw", label: "Start Facing (°)", kind: "number", step: 5 },
    { id: "startPitch", label: "Start Pitch (°)", kind: "number", step: 1 },
    { id: "minPitch", label: "Lowest (°)", kind: "number", step: 5 },
    { id: "maxPitch", label: "Highest (°)", kind: "number", step: 5 },
    { id: "enabled", label: "Enabled", kind: "boolean" },
    { id: "story", label: "Story (its teleports may turn the view)", kind: "text" },
  ],
  evaluate: (inputs, params, ctx) => {
    const p = (id: string, fallback: number) => numberInput(undefined, params[id], fallback);
    const rad = THREE.MathUtils.degToRad;
    let s = lookCache.get(ctx.nodeId);
    const startYaw = placeOf(inputs.start)?.yaw ?? rad(p("startYaw", 0));
    if (!s) {
      s = { clock: {}, yaw: startYaw, pitch: rad(p("startPitch", 12)), zoom: 1, teleport: -1 };
      lookCache.set(ctx.nodeId, s);
    }
    const { dt, reset } = gameDelta(s.clock, ctx);
    if (reset || (inputs.start && !isRunning(ctx))) {
      s.yaw = startYaw;
      s.pitch = rad(p("startPitch", 12));
      s.zoom = 1;
    }
    const enabled = numberInput(inputs.enabled, params.enabled, 1) > 0.5;
    const raw = vec(inputs.move);
    if (dt > 0) {
      const look = takeLook(params.mouse !== "drag");
      if (enabled) {
        const k = 0.0024 * p("sensitivity", 1);
        const flip = params.invertY ? -1 : 1;
        s.yaw -= look.dx * k;
        s.pitch += look.dy * k * flip;
        s.zoom = Math.max(0.55, Math.min(1.9, s.zoom * (1 + look.wheel * 0.09)));
        const pad = getGamepadSnapshot(0);
        const stick = applyStickDeadzone(axisValue(pad, 2), axisValue(pad, 3), 0.15);
        s.yaw -= stick.x * 2.7 * dt;
        s.pitch += stick.y * 1.8 * dt * flip;
        // With no hand on the mouse, walking sideways brings the view round: the whole game plays on a keyboard.
        if (look.idle > 1.2 && Math.abs(stick.x) < 0.01) s.yaw -= raw.x * 1.25 * p("autoTurn", 1) * dt;
      }
      const to = params.story ? findStory(String(params.story))?.teleport : null;
      if (to && to.at !== s.teleport) {
        s.teleport = to.at;
        if (to.yaw !== null) s.yaw = to.yaw;
      }
      if (Number(inputs.turnNow) > 0.5) s.yaw = placeOf(inputs.turnTo)?.yaw ?? s.yaw;
    }
    s.pitch = Math.max(rad(p("minPitch", -35)), Math.min(rad(p("maxPitch", 70)), s.pitch));
    const move = raw.applyAxisAngle(new THREE.Vector3(0, 1, 0), s.yaw);
    if (!enabled) move.set(0, 0, 0);
    return { move, yaw: s.yaw, pitch: s.pitch, zoom: s.zoom };
  },
};

interface CameraState {
  clock: GameClock;
  target: THREE.Vector3;
  distance: number;
  fov: number;
  matrix: THREE.Matrix4;
  shot: { eye: THREE.Vector3; look: THREE.Vector3; fov: number };
  shake: number;
}
const cameraCache = createNodeCache<CameraState>();
const _ray = new THREE.Raycaster();
/** Stands in for one copy of an InstancedMesh, to be looked at alone. */
const _copy = new THREE.Mesh();

const smooth = (t: number) => t * t * (3 - 2 * t);

/** Distance to the first thing between the head and the camera, or `wanted` when the way is clear. */
function clearDistance(from: THREE.Vector3, dir: THREE.Vector3, wanted: number, field: ReturnType<typeof landscapeInput>, obstacles: readonly THREE.Object3D[]): number {
  let d = wanted;
  if (field) {
    for (let i = 1; i <= 14; i++) {
      const t = (i / 14) * wanted;
      if (from.y + dir.y * t < sampleHeight(field, from.x + dir.x * t, from.z + dir.z * t) + 0.28) {
        d = Math.max(0.6, t - wanted / 14);
        break;
      }
    }
  }
  if (obstacles.length > 0) {
    initBvhRaycast();
    _ray.set(from, dir);
    _ray.near = 0;
    _ray.far = d + 0.3;
    _ray.firstHitOnly = true;
    for (const root of obstacles) {
      if (!root.visible) continue;
      root.updateWorldMatrix(true, true);
      root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh || !mesh.visible || !mesh.geometry?.attributes?.position || isSoft(mesh)) return;
      if (mesh instanceof THREE.InstancedMesh) {
        const copies = copiesNear(mesh, new THREE.Sphere(from.clone().addScaledVector(dir, _ray.far / 2), _ray.far / 2));
        if (copies.length > 0) getBoundsTree(mesh.geometry);
        _copy.geometry = mesh.geometry;
        _copy.material = mesh.material;
        for (const world of copies) {
          _copy.matrixWorld = world;
          const hit = _ray.intersectObject(_copy, false)[0];
          if (hit) d = Math.min(d, Math.max(0.5, hit.distance - 0.3));
        }
        return;
      }
      getBoundsTree(mesh.geometry);
      const hit = _ray.intersectObject(mesh, false)[0];
      if (hit) d = Math.min(d, Math.max(0.5, hit.distance - 0.3));
      });
    }
  }
  return d;
}

export const FOLLOW_CAMERA_NODE: NodeDefinition = {
  type: "game/follow-camera",
  label: "Follow Camera",
  category: "game",
  description: "A camera on an elastic behind whoever it follows: it never goes through a hill or a wall, and widens as they run. It can hand over to another view, a Story's shot for example. Wire Matrix and FOV into a Camera.",
  inputs: [
    { id: "target", label: "Target", type: "vector" },
    { id: "yaw", label: "Yaw (rad)", type: "value" },
    { id: "pitch", label: "Pitch (rad)", type: "value" },
    { id: "zoom", label: "Zoom", type: "value" },
    { id: "speed", label: "Target Speed", type: "value" },
    { id: "shake", label: "Shake", type: "value" },
    LANDSCAPE_INPUT,
    { id: "obstacles", label: "Obstacles", type: "geometry" },
    { id: "shot", label: "Other View (Camera Matrix)", type: "matrix" },
    { id: "shotFov", label: "Other View's FOV", type: "value" },
    { id: "shotWeight", label: "Goes to It (0–1)", type: "value" },
  ],
  outputs: [
    { id: "matrix", label: "Matrix", type: "matrix" },
    { id: "fov", label: "FOV", type: "value" },
    { id: "position", label: "Position", type: "vector" },
    { id: "clear", label: "Room to Show the Player", type: "value" },
  ],
  defaultParams: { distance: 5.2, height: 0.75, shoulder: 0.35, fov: 55, lag: 0.09, shake: 0, story: "", firstPerson: false },
  paramFields: [
    { id: "firstPerson", label: "First Person (through the target's eyes)", kind: "boolean" },
    { id: "distance", label: "Distance", kind: "number", step: 0.2 },
    { id: "height", label: "Aims Above Target", kind: "number", step: 0.05 },
    { id: "shoulder", label: "Over the Shoulder", kind: "number", step: 0.05 },
    { id: "fov", label: "FOV (°)", kind: "number", step: 1 },
    { id: "lag", label: "Lag (s)", kind: "number", step: 0.01 },
    { id: "shake", label: "Shake", kind: "number", step: 0.05 },
    { id: "story", label: "Story (takes its camera shots)", kind: "text" },
  ],
  evaluate: (inputs, params, ctx) => {
    const n = (id: string, fallback: number) => numberInput(inputs[id], params[id], fallback);
    const target = vec(inputs.target);
    let s = cameraCache.get(ctx.nodeId);
    if (!s) {
      s = { clock: {}, target: target.clone(), distance: n("distance", 5.2), fov: n("fov", 55), matrix: new THREE.Matrix4(), shot: { eye: new THREE.Vector3(), look: new THREE.Vector3(), fov: 50 }, shake: 0 };
      cameraCache.set(ctx.nodeId, s);
    }
    const { dt, reset } = gameDelta(s.clock, ctx);
    if (reset || s.target.distanceTo(target) > 12) s.target.copy(target);
    const lag = Math.max(0.001, n("lag", 0.09));
    const k = 1 - Math.exp(-dt / lag);
    s.target.x += (target.x - s.target.x) * k;
    s.target.z += (target.z - s.target.z) * k;
    // Slower up and down, so steps and pebbles do not nod the horizon.
    s.target.y += (target.y - s.target.y) * (1 - Math.exp(-dt / (lag * 1.8)));
    // A fall or a flight outruns any easing: past a metre the camera is towed along.
    s.target.y = Math.max(target.y - 0.9, Math.min(target.y + 0.9, s.target.y));

    const yaw = n("yaw", 0);
    const pitch = n("pitch", 0.2);
    const zoom = n("zoom", 1);
    const back = new THREE.Vector3(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
    const right = new THREE.Vector3(Math.cos(yaw), 0, -Math.sin(yaw));
    const pivot = s.target.clone().addScaledVector(right, n("shoulder", 0.35) * Math.min(1, zoom));
    pivot.y += n("height", 0.75);
    const field = landscapeInput(inputs.landscape);
    const wanted = params.firstPerson ? 0.02 : Math.max(0.5, n("distance", 5.2) * zoom);
    const clear = params.firstPerson ? 0.02 : clearDistance(pivot, back, wanted, field, inputs.obstacles instanceof THREE.Object3D ? [inputs.obstacles] : Array.isArray(inputs.obstacles) ? inputs.obstacles.filter((o): o is THREE.Object3D => o instanceof THREE.Object3D) : []);
    // In at once, out gently: a wall must never be seen from inside.
    s.distance = clear < s.distance ? clear : s.distance + (clear - s.distance) * (1 - Math.exp(-3 * dt));
    const eye = pivot.clone().addScaledVector(back, s.distance);
    if (field) eye.y = Math.max(eye.y, sampleHeight(field, eye.x, eye.z) + 0.25);
    const run = Math.max(0, Math.min(1, (n("speed", 0) - 4) / 5));
    s.fov += (n("fov", 55) + run * 7 - s.fov) * (1 - Math.exp(-3.5 * dt));
    let fov = s.fov;
    const look = pivot.clone();

    const story: StoryRuntime | null = params.story ? findStory(String(params.story)) : null;
    const time = ctx.time ?? 0;
    if (story?.shot) {
      const shot = shotPose(story.shot, time);
      eye.copy(shot.eye);
      look.copy(shot.look);
      fov = shot.fov;
      s.shot = { eye: eye.clone(), look: look.clone(), fov };
    } else if (story?.shotReleased && time - story.shotReleased.at < story.shotReleased.blend) {
      const t = smooth(Math.max(0, (time - story.shotReleased.at) / story.shotReleased.blend));
      eye.lerpVectors(s.shot.eye, eye.clone(), t);
      look.lerpVectors(s.shot.look, look.clone(), t);
      fov = s.shot.fov + (fov - s.shot.fov) * t;
    }
    const shake = Math.max(0, n("shake", 0));
    if (shake > 0) {
      const w = (f: number, o: number) => Math.sin(time * f + o) * Math.sin(time * f * 0.63 + o * 2.1);
      eye.x += w(31, 0) * shake * 0.12;
      eye.y += w(37, 2) * shake * 0.12;
      look.x += w(29, 4) * shake * 0.16;
      look.y += w(33, 1) * shake * 0.16;
    }
    s.matrix.lookAt(eye, look, new THREE.Vector3(0, 1, 0)).setPosition(eye);
    const away = inputs.shot instanceof THREE.Matrix4 ? Math.max(0, Math.min(1, Number(inputs.shotWeight) || 0)) : 0;
    if (away > 0) {
      const other = inputs.shot as THREE.Matrix4;
      const turn = new THREE.Quaternion().setFromRotationMatrix(s.matrix).slerp(new THREE.Quaternion().setFromRotationMatrix(other), away);
      eye.lerp(new THREE.Vector3().setFromMatrixPosition(other), away);
      s.matrix.makeRotationFromQuaternion(turn).setPosition(eye);
      fov += (numberInput(inputs.shotFov, undefined, fov) - fov) * away;
    }
    // Backed into a corner, the camera would be inside the hood: better no player than that.
    return { matrix: s.matrix.clone(), fov, position: eye, clear: story?.shot || away > 0 || eye.distanceTo(pivot) > 1.05 ? 1 : 0 };
  },
};

export interface Zone {
  name: string;
  x: number;
  z: number;
  radius: number;
  /** Only within this height above the ground — the lava under a stone, not the stone. */
  top: number;
  mode: "enter" | "use";
  prompt: string;
  condition: string;
}

/** "name | x z radius [height] | enter or use | prompt | condition" */
export function parseZones(text: string): { zones: Zone[]; errors: string[] } {
  const errors: string[] = [];
  const zones: Zone[] = [];
  text.split("\n").forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith("//")) return;
    const [name, where, mode, prompt, ...condition] = line.split("|").map((c) => c.trim());
    const [x, z, radius, top] = (where ?? "").split(/\s+/).map(Number);
    if (!name || !Number.isFinite(x) || !Number.isFinite(z)) {
      errors.push(`line ${i + 1}: a zone needs "name | x z radius"`);
      return;
    }
    zones.push({ name, x, z, radius: Number.isFinite(radius) ? radius : 2, top: Number.isFinite(top) ? top : Infinity, mode: mode === "use" ? "use" : "enter", prompt: prompt ?? "", condition: condition.join("|") });
  });
  return { zones, errors };
}

const zoneCache = createNodeCache<{ clock: GameClock; text: string; zones: Zone[]; inside: Set<number>; rings: THREE.Group; used: string[] }>((s) => disposeObject3D(s.rings));

export const ZONES_NODE: NodeDefinition = {
  type: "game/zones",
  label: "Interaction Zones",
  category: "game",
  description:
    "Places where something can happen, one per line. Walking into an \"enter\" zone sends its name as an event; a \"use\" zone shows its prompt and waits for the key. The Story hears each by its name.",
  inputs: [playerInput("player", "Player"), { id: "enabled", label: "Enabled", type: "value" }, LANDSCAPE_INPUT],
  outputs: [
    { id: "geometry", label: "Rings (editor)", type: "geometry" },
    { id: "events", label: "Events", type: "any" },
    { id: "prompt", label: "Prompt", type: "text" },
    { id: "nearest", label: "Nearest Usable", type: "vector" },
    { id: "used", label: "Used", type: "value" },
  ],
  defaultParams: { zones: "door | 0 -5 2 | use | Open\nclearing | 10 10 6 | enter", story: "main", enabled: 1, active: -1 },
  paramFields: [
    { id: "zones", label: "Zones", kind: "cards", schema: "zones" },
    { id: "story", label: "Story (for the conditions)", kind: "text" },
    { id: "enabled", label: "Enabled", kind: "boolean" },
  ],
  ...scriptHandleDefs(ZONE_CARDS, "zones"),
  evaluate: (inputs, params, ctx) => {
    const text = String(params.zones ?? "");
    let s = zoneCache.get(ctx.nodeId);
    if (!s || s.text !== text) {
      const { zones, errors } = parseZones(text);
      s = { clock: s?.clock ?? {}, text, zones, inside: new Set(), rings: s?.rings ?? new THREE.Group(), used: [] };
      disposeObject3D(s.rings);
      s.rings.clear();
      s.rings.userData.nodeId = ctx.nodeId;
      for (const z of zones) {
        const ring = reachRing();
        (ring.material as THREE.LineBasicMaterial).color.set(z.mode === "use" ? 0xffcf7d : 0xa78bfa);
        ring.scale.set(z.radius, 1, z.radius);
        ring.userData.nodeId = ctx.nodeId;
        s.rings.add(ring);
      }
      setNodeIssues(ctx.nodeId, errors);
      zoneCache.set(ctx.nodeId, s);
    }
    const { dt, reset } = gameDelta(s.clock, ctx);
    if (reset) s.inside.clear();
    const field = landscapeInput(inputs.landscape);
    s.zones.forEach((z, i) => s!.rings.children[i]?.position.set(z.x, (field ? sampleHeight(field, z.x, z.z) : 0) + 0.1, z.z));
    s.rings.visible = ctx.simulationRun === false;
    const events: string[] = dt > 0 ? s.used.splice(0) : [];
    const player = inputs.player instanceof THREE.Vector3 ? inputs.player : null;
    const story = findStory(String(params.story ?? ""));
    const locked = story ? story.hud.locked : false;
    const enabled = numberInput(inputs.enabled, params.enabled, 1) > 0.5 && !locked;
    let best: Zone | null = null;
    let bestD = Infinity;
    if (player && enabled && dt > 0) {
      const above = field ? player.y - sampleHeight(field, player.x, player.z) : 0;
      for (const [i, z] of s.zones.entries()) {
        const d = Math.hypot(player.x - z.x, player.z - z.z);
        const within = d < z.radius && above < z.top && (!z.condition || !story || isTrue(z.condition, story.scope));
        if (z.mode === "use") {
          if (within && d < bestD) {
            best = z;
            bestD = d;
          }
        } else if (within && !s.inside.has(i)) {
          s.inside.add(i);
          events.push(z.name);
        } else if (!within) s.inside.delete(i);
      }
      const pick = best as Zone | null;
      if (pick && story) {
        const used = s.used;
        story.offer({ prompt: pick.prompt || "…", distance: bestD, use: () => { used.push(pick.name); } });
      }
    }
    // Told directly: no wire to draw from every zone back to the story. Once each, or one press of the key counts twice.
    for (const e of events) story?.emit(e);
    return {
      geometry: s.rings, events, prompt: best?.prompt ?? "", nearest: best ? new THREE.Vector3(best.x, player!.y, best.z) : null, used: events.length > 0 ? 1 : 0,
      __controlPoints: handlePoints(ZONE_CARDS, text, params.active, field),
    };
  },
};

export const GAME_PLAY_NODES: NodeDefinition[] = [PLAYER_LOOK_NODE, FOLLOW_CAMERA_NODE, ZONES_NODE];
