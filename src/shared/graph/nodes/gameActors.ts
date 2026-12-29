import * as THREE from "three";
import { NodeDefinition, ParamFieldDef } from "../types";
import { createNodeCache, disposeNodeCaches } from "../nodeCaches";
import { asColor, numberInput } from "./object";
import { animateAvatar, createAvatar, dressAvatar, type AvatarAction, type AvatarRig } from "../../game/avatar";
import { buildTunnel } from "../../game/tunnel";
import { readQuadrupedBody, stepQuadrupedFigure } from "../../game/quadrupedFigure";
import { SPECIES, createCreature, poseCreature, steerCreature, type CreatureMode, type CreatureRig, type Species } from "../../game/creature";
import { sampleHeight } from "../../game/landscapeField";
import { syncedClone } from "./syncedClone";
import { pathHandleDefs, pathPoints, placeHandleDefs } from "./gameHandles";
import { carriesHuman, hideNamedPoses, stepHumanFigure } from "../../game/humanFigure";
import { GAIT_PRESETS, GAIT_PRESET_KEYS } from "../ik/gaitPresets";
import { isRunning, placeOf, walkGround, CURVE_INPUT, LANDSCAPE_INPUT, curvePath, pathKey, gameDelta, landscapeInput, playerInput, vec, type GameClock } from "./gameShared";

const tunnelCache = createNodeCache<{ mesh: THREE.Mesh<THREE.BufferGeometry, THREE.MeshPhongMaterial>; key: string; uniforms: { uInner: { value: THREE.Color }; uGlow: { value: number } } }>((s) => {
  s.mesh.geometry.dispose();
  s.mesh.material.dispose();
});

export const CAVE_TUNNEL_NODE: NodeDefinition = {
  type: "modeling/cave-tunnel",
  label: "Cave Tunnel",
  category: "modeling",
  pure: true,
  description: "The vault of a cave, following a list of points or a curve you drew, and open underneath. Set it over a river bed dug by a curve of a Terrain to walk inside a hill or a glacier.",
  inputs: [CURVE_INPUT, LANDSCAPE_INPUT, { id: "visible", label: "Visible", type: "value" }, { id: "glow", label: "Inner Glow", type: "value" }],
  outputs: [{ id: "geometry", label: "Geometry", type: "geometry" }],
  defaultParams: {
    points: "0 0 4, 6 -10 5, 0 -22 4", radius: 4, roughness: 0.25, seed: 1, arc: 220, thickness: 1.2, lift: 0.4, outer: new THREE.Color(0xdcebf5), inner: new THREE.Color(0x3aa0d8), glow: 0.35, shininess: 60, visible: 1,
  },
  paramFields: [
    { id: "points", label: "Points (x z radius, …)", kind: "text", multiline: true },
    { id: "arc", label: "Arc (°)", kind: "number", step: 5 },
    { id: "lift", label: "Axis above the Ground", kind: "number", step: 0.1 },
    { id: "thickness", label: "Thickness", kind: "number", step: 0.1 },
    { id: "radius", label: "Radius along a Curve", kind: "number", step: 0.5 },
    { id: "roughness", label: "Roughness", kind: "number", step: 0.05 },
    { id: "seed", label: "Seed", kind: "number", step: 1 },
    { id: "outer", label: "Outside", kind: "color", group: "Look" },
    { id: "inner", label: "Inside", kind: "color", group: "Look" },
    { id: "glow", label: "Light through the Walls", kind: "number", step: 0.05, group: "Look" },
    { id: "shininess", label: "Shine", kind: "number", step: 5, group: "Look" },
    { id: "visible", label: "Visible", kind: "boolean" },
  ],
  ...pathHandleDefs("points"),
  evaluate: (inputs, params, ctx) => {
    const n = (id: string, fallback: number) => numberInput(inputs[id], params[id], fallback);
    const field = landscapeInput(inputs.landscape);
    const path = curvePath(inputs.curve);
    const key = `${path ? `${pathKey(path)}|${n("radius", 4)}` : params.points}|${n("arc", 220)}|${n("lift", 0.4)}|${n("thickness", 1.2)}|${n("roughness", 0.25)}|${n("seed", 1)}|${field?.signature ?? ""}`;
    let s = tunnelCache.get(ctx.nodeId);
    if (!s || s.key !== key) {
      const points = (path ? path.map((p) => [p.x, p.z, n("radius", 4), p.y]) : String(params.points ?? "").split(/[,\n]/).map((p) => p.trim().split(/\s+/).map(Number)).filter((p) => p.length >= 2 && p.every(Number.isFinite)))
        .map(([x, z, r, y]) => ({ x, z, r: r ?? 4, y: (field ? sampleHeight(field, x, z) : path ? y : 0) + n("lift", 0.4) }));
      const geometry = buildTunnel(points, n("roughness", 0.25), n("seed", 1), THREE.MathUtils.degToRad(n("arc", 220)), n("thickness", 1.2));
      if (s) {
        s.mesh.geometry.dispose();
        s.mesh.geometry = geometry;
        s.key = key;
      } else {
        const uniforms = { uInner: { value: new THREE.Color() }, uGlow: { value: 0 } };
        const material = new THREE.MeshPhongMaterial({ side: THREE.DoubleSide, specular: 0x888888 });
        material.onBeforeCompile = (shader) => {
          Object.assign(shader.uniforms, uniforms);
          shader.vertexShader = shader.vertexShader.replace("#include <common>", "#include <common>\nattribute float aInner; varying float vInner; varying vec3 vTP;").replace("#include <begin_vertex>", "#include <begin_vertex>\nvInner = aInner; vTP = position;");
          shader.fragmentShader = shader.fragmentShader
            .replace("#include <common>", "#include <common>\nvarying float vInner; varying vec3 vTP; uniform vec3 uInner; uniform float uGlow;")
            .replace("#include <color_fragment>", "#include <color_fragment>\nfloat layers = 0.5 + 0.5 * sin(vTP.y * 7.0 + sin(vTP.x * 0.7) * 1.4 + sin(vTP.z * 0.9) * 1.2);\ndiffuseColor.rgb = mix(diffuseColor.rgb, uInner * (0.75 + 0.35 * layers), vInner);")
            .replace(
              "#include <emissivemap_fragment>",
              // Ice glows where it is thin: toward the edges of what you see, and overhead.
              "#include <emissivemap_fragment>\n{ float rim = pow(1.0 - abs(dot(normalize(vNormal), normalize(vViewPosition))), 1.6); totalEmissiveRadiance += uInner * uGlow * vInner * (0.45 + rim * 1.1) * (0.7 + 0.5 * layers); }",
            );
        };
        const mesh = new THREE.Mesh(geometry, material);
        mesh.receiveShadow = true;
        mesh.castShadow = true;
        mesh.userData.nodeId = ctx.nodeId;
        s = { mesh, key, uniforms };
        tunnelCache.set(ctx.nodeId, s);
      }
    }
    s.mesh.material.color.copy(asColor(params.outer));
    // Dull stone and wet ice are the same slider: how tight the highlight is, and how strong.
    s.mesh.material.specular.setScalar(Math.min(0.5, n("shininess", 60) / 200));
    s.mesh.material.shininess = Math.max(0, n("shininess", 60));
    s.uniforms.uInner.value.copy(asColor(params.inner));
    s.uniforms.uGlow.value = Math.max(0, n("glow", 0.35));
    s.mesh.visible = n("visible", 1) > 0.5;
    return { geometry: s.mesh, __controlPoints: path ? [] : pathPoints(String(params.points ?? ""), field) };
  },
};

interface AvatarState {
  id: string;
  rig: AvatarRig;
  clock: GameClock;
  yaw: number;
  steps: number;
  /** Where it was put last frame, to walk it there when it is moved. */
  placedAt?: THREE.Vector3;
  velocity: THREE.Vector3;
}
const avatarCache = createNodeCache<AvatarState>((s) => {
  s.rig.root.traverse((o) => o instanceof THREE.Mesh && o.geometry.dispose());
  s.rig.material.dispose();
  disposeNodeCaches([`${s.id}#figure`]);
});
/** Which figure, and how it walks: the same choice on a Player and on a Person. */
export const FIGURE_PARAMS = { figure: "hiker", gait: "natural" };
export const FIGURE_FIELDS: ParamFieldDef[] = [
  { id: "figure", label: "Figure", kind: "select", options: ["hiker", "human"], optionLabels: ["Hiker (simple)", "Human (Biped Motion)"] },
  { id: "gait", label: "Way of Walking", kind: "select", options: [...GAIT_PRESET_KEYS], optionLabels: GAIT_PRESET_KEYS.map((k) => GAIT_PRESETS[k].label), showIf: { figure: ["human"] } },
];
export const CHARACTER_INPUT = { id: "character", label: "Character", type: "geometry" as const, owns: true };

const ACTIONS: AvatarAction[] = ["none", "reach", "strike", "sit", "phone", "wave", "cold"];

export const AVATAR_NODE: NodeDefinition = {
  type: "game/avatar",
  label: "Person",
  category: "game",
  description:
    "Somebody standing in the world, in the clothes you choose: a friend to meet, a guard at a door. Drag them in the view. (The Player has its own.) Wire Position and Velocity to make them walk. The Human figure also walks wherever its place is moved, by a story for example. Wire a Skin, a Human Skeleton, a Biped Motion or a Biped Dance into Character for a body of your own, or a Quadruped Motion for four legs.",
  inputs: [
    CHARACTER_INPUT,
    LANDSCAPE_INPUT,
    playerInput("player", "Player"),
    { id: "position", label: "Position", type: "vector" },
    { id: "velocity", label: "Velocity", type: "vector" },
    { id: "grounded", label: "Grounded", type: "value" },
    { id: "slump", label: "Slump (0–1)", type: "value" },
    { id: "action", label: "Action", type: "text" },
    { id: "facing", label: "Look Toward", type: "vector" },
    { id: "visible", label: "Visible", type: "value" },
    { id: "start", label: "Starts Facing As", type: "any" },
    { id: "resting", label: "Wants to Stand Still", type: "value" },
  ],
  outputs: [
    { id: "geometry", label: "Geometry", type: "geometry" },
    { id: "head", label: "Head Position", type: "vector" },
    { id: "yaw", label: "Facing (rad)", type: "value" },
    { id: "step", label: "Footfall", type: "value" },
  ],
  defaultParams: {
    location: new THREE.Vector3(0, 0, 0), looksAtPlayer: true, velocity: new THREE.Vector3(0, 0, 0), grounded: 1, slump: 0, action: "none", visible: 1, capsuleHeight: 1.8, size: 1, turn: 0, backpack: true, ...FIGURE_PARAMS,
    coat: new THREE.Color(0xe8b22a), trim: new THREE.Color(0x2b2f36), trousers: new THREE.Color(0x3a4656), boots: new THREE.Color(0x4b3527), hat: new THREE.Color(0xb23a34), skin: new THREE.Color(0xeab893), hair: new THREE.Color(0x4a2c1c), pack: new THREE.Color(0x2f6f73),
  },
  paramFields: [
    { id: "location", label: "Stands At (Y: above the ground)", kind: "vector" },
    ...FIGURE_FIELDS,
    { id: "looksAtPlayer", label: "Turns to the Player", kind: "boolean" },
    { id: "action", label: "Action", kind: "select", options: ACTIONS, optionLabels: ["None", "Reach Down", "Strike", "Sit", "Phone", "Wave", "Cold"] },
    { id: "slump", label: "Slump (0–1)", kind: "number", step: 0.05 },
    { id: "size", label: "Size", kind: "number", step: 0.05 },
    { id: "capsuleHeight", label: "Capsule Height (feet = position − half)", kind: "number", step: 0.1 },
    { id: "turn", label: "Facing at Rest (°)", kind: "number", step: 5 },
    { id: "visible", label: "Visible", kind: "boolean" },
    { id: "backpack", label: "Backpack", kind: "boolean", group: "Clothes" },
    { id: "coat", label: "Coat", kind: "color", group: "Clothes" },
    { id: "trim", label: "Trim", kind: "color", group: "Clothes" },
    { id: "trousers", label: "Trousers", kind: "color", group: "Clothes" },
    { id: "boots", label: "Boots", kind: "color", group: "Clothes" },
    { id: "hat", label: "Hat, Gloves & Scarf", kind: "color", group: "Clothes" },
    { id: "pack", label: "Backpack Color", kind: "color", group: "Clothes" },
    { id: "skin", label: "Skin", kind: "color", group: "Clothes" },
    { id: "hair", label: "Hair", kind: "color", group: "Clothes" },
  ],
  ...placeHandleDefs("location"),
  evaluate: (inputs, params, ctx) => {
    let s = avatarCache.get(ctx.nodeId);
    // Told where to start by a pose, it has its back to whoever looks that way: a camera's −Z is its +Z.
    const facing = placeOf(inputs.start)?.yaw;
    const rest = facing !== undefined && facing !== null ? facing + Math.PI : THREE.MathUtils.degToRad(numberInput(undefined, params.turn, 0));
    if (!s) {
      s = { id: ctx.nodeId, rig: createAvatar(), clock: {}, yaw: rest, steps: 0, velocity: new THREE.Vector3() };
      s.rig.root.userData.nodeId = ctx.nodeId;
      avatarCache.set(ctx.nodeId, s);
    }
    const colors = { coat: asColor(params.coat), trim: asColor(params.trim), trousers: asColor(params.trousers), boots: asColor(params.boots), hat: asColor(params.hat), skin: asColor(params.skin), hair: asColor(params.hair), pack: asColor(params.pack) };
    const backpack = Boolean(params.backpack ?? true);
    const wired = inputs.character instanceof THREE.Object3D ? inputs.character : null;
    // A body wired in with bones of its own is there to be moved by them, whatever the figure chosen.
    const human = params.figure === "human" || carriesHuman(wired) || readQuadrupedBody(wired) !== null;
    const { dt, reset } = gameDelta(s.clock, ctx);
    let velocity = vec(inputs.velocity, vec(params.velocity));
    const placed = !(inputs.position instanceof THREE.Vector3);
    const field = landscapeInput(inputs.landscape);
    const position = vec(inputs.position, vec(params.location));
    if (placed) position.y += (field ? sampleHeight(field, position.x, position.z) : 0) + numberInput(undefined, params.capsuleHeight, 1.8) / 2;
    if (reset || (inputs.start && !isRunning(ctx))) s.yaw = rest;
    const yawWas = s.yaw;
    if (human && placed && velocity.lengthSq() < 1e-9) {
      if (reset || !s.placedAt) s.velocity.set(0, 0, 0);
      else if (dt > 0) {
        const moved = position.clone().sub(s.placedAt).divideScalar(dt).setY(0);
        // Further than anybody runs is being put somewhere else.
        s.velocity.lerp(moved.length() > 12 ? moved.set(0, 0, 0) : moved, 1 - Math.exp(-14 * dt));
      }
      if (reset || dt > 0 || !s.placedAt) s.placedAt = position.clone();
      velocity = s.velocity.clone();
    }
    const speed = Math.hypot(velocity.x, velocity.z);
    const near = inputs.player instanceof THREE.Vector3 ? Math.hypot(inputs.player.x - position.x, inputs.player.z - position.z) : Infinity;
    let wanted: number | null = null;
    if (speed > 0.25) wanted = Math.atan2(velocity.x, velocity.z);
    else if (inputs.facing instanceof THREE.Vector3 && inputs.facing.distanceToSquared(position) > 0.05) wanted = Math.atan2(inputs.facing.x - position.x, inputs.facing.z - position.z);
    else if (placed) wanted = params.looksAtPlayer !== false && near < 9 ? Math.atan2((inputs.player as THREE.Vector3).x - position.x, (inputs.player as THREE.Vector3).z - position.z) : rest;
    if (wanted !== null && dt > 0) {
      const d = Math.atan2(Math.sin(wanted - s.yaw), Math.cos(wanted - s.yaw));
      s.yaw += d * (1 - Math.exp(-11 * dt));
    }
    const action = String(inputs.action !== undefined ? inputs.action : params.action);
    const size = Math.max(0.05, numberInput(undefined, params.size, 1));
    const visible = numberInput(inputs.visible, params.visible, 1) > 0.5;
    const feet = new THREE.Vector3(position.x, position.y - numberInput(undefined, params.capsuleHeight, 1.8) / 2, position.z);
    const slump = Math.max(0, Math.min(1, numberInput(inputs.slump, params.slump, 0)));
    const grounded = numberInput(inputs.grounded, params.grounded, 1) > 0.5;
    const animal = readQuadrupedBody(wired);
    if (animal) {
      const turned = s.yaw - yawWas;
      const figure = stepQuadrupedFigure(
        `${ctx.nodeId}#animal`,
        animal,
        {
          body: new THREE.Matrix4().compose(feet, new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), s.yaw), new THREE.Vector3(size, size, size)),
          velocity: speed < 0.12 || (Number(inputs.resting) > 0.5 && speed < 0.6) ? velocity.clone().setX(0).setZ(0) : velocity,
          yawRate: dt > 0 ? Math.atan2(Math.sin(turned), Math.cos(turned)) / dt : 0, grounded, ground: grounded ? (walkGround(field, feet) ?? undefined) : undefined,
          doing: action === "sit" ? { sit: 1 } : action === "reach" ? { graze: 1 } : undefined, now: ctx.time ?? 0, dt,
        },
        reset,
        ctx,
      );
      figure.object.traverse((o) => void (o.userData.nodeId = ctx.nodeId));
      figure.object.visible = visible;
      const { skeleton } = animal.data;
      const head = figure.result.positions[skeleton.joint.head].clone().multiplyScalar(size).applyAxisAngle(new THREE.Vector3(0, 1, 0), s.yaw).add(feet);
      const stepped = figure.steps > s.steps && speed > 0.4 ? 1 : 0;
      s.steps = figure.steps;
      return { geometry: figure.object, head, yaw: s.yaw, step: stepped, __controlPoints: [feet] };
    }
    if (human) {
      hideNamedPoses(isRunning(ctx));
      const figure = stepHumanFigure(
        `${ctx.nodeId}#figure`,
        wired,
        { feet, yaw: s.yaw, size, velocity, grounded, resting: Number(inputs.resting) > 0.5, ground: grounded ? walkGround(field, feet) : null, slump, action, gait: String(params.gait), colors, backpack, time: ctx.time ?? 0, dt, reset },
        ctx,
      );
      figure.object.traverse((o) => void (o.userData.nodeId = ctx.nodeId));
      figure.object.visible = visible;
      const stepped = figure.steps > s.steps && speed > 0.4 ? 1 : 0;
      s.steps = figure.steps;
      return { geometry: figure.object, head: figure.head, hand: figure.hand, yaw: s.yaw, step: stepped, __controlPoints: [feet] };
    }
    dressAvatar(s.rig, colors, backpack, ctx.nodeId);
    animateAvatar(
      s.rig,
      {
        speed,
        grounded,
        verticalSpeed: velocity.y,
        slump,
        action: (ACTIONS as string[]).includes(action) ? (action as AvatarAction) : "none",
      },
      ctx.time ?? 0,
      dt,
    );
    const root = s.rig.root;
    root.position.copy(feet);
    root.rotation.set(0, s.yaw, 0);
    root.scale.setScalar(size);
    root.visible = visible;
    const step = s.rig.steps !== s.steps ? 1 : 0;
    s.steps = s.rig.steps;
    let geometry: THREE.Object3D = root;
    if (wired) {
      wired.matrixAutoUpdate = false;
      wired.matrix.makeRotationY(s.yaw).scale(new THREE.Vector3(size, size, size)).setPosition(feet);
      wired.matrixWorldNeedsUpdate = true;
      wired.visible = visible;
      geometry = wired;
    }
    return { geometry, head: new THREE.Vector3(position.x, root.position.y + 1.55 * size, position.z), yaw: s.yaw, step, __controlPoints: [feet] };
  },
};

interface HerdState {
  group: THREE.Group;
  rigs: CreatureRig[];
  key: string;
  clock: GameClock;
  placed: boolean;
  /** Copies of the wired body, one per animal. */
  bodies: THREE.Object3D[];
}
const creatureCache = createNodeCache<HerdState>((s) => disposeNodeCaches(s.rigs.map((_, i) => `${String(s.group.userData.nodeId)}#animal${i}`)));
const MODES: CreatureMode[] = ["wander", "follow", "lead", "stay"];

/** The wired object in place of the built-in body: a hop at each stride, since nobody knows where its legs are. */
function wearBody(rig: CreatureRig, copies: THREE.Object3D[], i: number, object: THREE.Object3D | null): void {
  const holder = rig.worn ?? new THREE.Group();
  if (!object) {
    if (rig.worn && rig.ownParts) {
      rig.root.clear();
      rig.root.add(...rig.ownParts);
      rig.ownParts = undefined;
      rig.worn = undefined;
    }
    return;
  }
  if (!rig.worn) {
    rig.ownParts = [...rig.root.children];
    rig.root.clear();
    rig.root.add(holder);
    rig.worn = holder;
  }
  const copy = syncedClone(copies, i, object);
  if (copy.parent !== holder) {
    holder.clear();
    holder.add(copy);
  }
  rig.root.matrixAutoUpdate = true;
  holder.position.y = Math.abs(Math.sin(rig.phase)) * Math.min(0.12, rig.speed * 0.04);
}

export const CREATURE_NODE: NodeDefinition = {
  type: "game/creature",
  label: "Animals",
  category: "game",
  description:
    "Foxes, sheep or horses that live on a Terrain, or any ground: grazing around a home, trotting behind a friend, or running ahead to show the way to a goal and waiting there to be caught up. They walk, trot, gallop, jump and fall as Quadruped Motion does it. Wire a Quadruped Motion (or a Skin on one) into Body for an animal of your own; any other object hops along, facing +Z.",
  inputs: [
    { id: "geometry", label: "Body", type: "geometry", owns: true },
    LANDSCAPE_INPUT,
    playerInput("friend", "Friend (Player)"),
    { id: "goal", label: "Goal", type: "vector" },
    { id: "mode", label: "Mode", type: "text" },
    { id: "jump", label: "Jump", type: "value" },
    { id: "visible", label: "Visible", type: "value" },
  ],
  outputs: [
    { id: "geometry", label: "Geometry", type: "geometry" },
    { id: "position", label: "Position (first)", type: "vector" },
    { id: "distance", label: "Nearest Distance to Friend", type: "value" },
  ],
  defaultParams: {
    species: "fox", mode: "wander", count: 1, home: new THREE.Vector3(0, 0, 0), range: 12, distance: 6, shy: 0, seaLevel: 0, size: 1, seed: 1, jump: 0, visible: 1,
    colorA: new THREE.Color(0xd9d5cf), colorB: new THREE.Color(0xffffff), variety: 0.15,
  },
  paramFields: [
    { id: "species", label: "Species", kind: "select", options: SPECIES, optionLabels: ["Fox", "Sheep", "Horse"] },
    { id: "mode", label: "Mode", kind: "select", options: MODES, optionLabels: ["Wander", "Follow the Friend", "Lead to the Goal", "Stay"] },
    { id: "count", label: "Count", kind: "number", step: 1 },
    { id: "home", label: "Home (X, Z)", kind: "vector" },
    { id: "range", label: "Range around Home", kind: "number", step: 1 },
    { id: "distance", label: "Distance Kept", kind: "number", step: 0.5 },
    { id: "shy", label: "Runs Off Within (0 = tame)", kind: "number", step: 0.5 },
    { id: "seaLevel", label: "Water Level", kind: "number", step: 0.5 },
    { id: "size", label: "Size", kind: "number", step: 0.1 },
    { id: "seed", label: "Seed", kind: "number", step: 1 },
    { id: "jump", label: "Jump Now", kind: "boolean" },
    { id: "visible", label: "Visible", kind: "boolean" },
    { id: "colorA", label: "Coat", kind: "color", group: "Look" },
    { id: "colorB", label: "Belly, Mane, Tail Tip", kind: "color", group: "Look" },
    { id: "variety", label: "Variety", kind: "number", step: 0.05, group: "Look" },
  ],
  ...placeHandleDefs("home"),
  evaluate: (inputs, params, ctx) => {
    const species = (SPECIES.includes(params.species as Species) ? params.species : "fox") as Species;
    const count = Math.max(1, Math.min(60, Math.floor(numberInput(undefined, params.count, 1))));
    const seed = Math.floor(numberInput(undefined, params.seed, 1));
    const home = vec(params.home);
    const range = Math.max(0, numberInput(undefined, params.range, 12));
    const colorA = asColor(params.colorA);
    const colorB = asColor(params.colorB);
    const field = landscapeInput(inputs.landscape);
    const key = [species, count, seed, home.toArray().join(), range, colorA.getHexString(), colorB.getHexString(), params.variety, field?.signature ?? ""].join("|");
    let s = creatureCache.get(ctx.nodeId);
    if (!s || s.key !== key) {
      const group = s?.group ?? new THREE.Group();
      group.clear();
      group.userData.nodeId = ctx.nodeId;
      const variety = Math.max(0, numberInput(undefined, params.variety, 0.15));
      const rigs = Array.from({ length: count }, (_, i) => {
        const shade = 1 + (((i * 0.618) % 1) - 0.5) * 2 * variety * (count > 1 ? 1 : 0);
        // A few shades, not one per animal: they share their geometry.
        const step = Math.round(shade * 8) / 8;
        const rig = createCreature(species, colorA.clone().multiplyScalar(step), colorB, seed * 100 + i, ctx.nodeId);
        const a = rig.random() * Math.PI * 2;
        const d = count > 1 ? Math.sqrt(rig.random()) * range : 0;
        rig.home.copy(home);
        rig.position.set(home.x + Math.cos(a) * d, 0, home.z + Math.sin(a) * d);
        rig.position.y = field ? sampleHeight(field, rig.position.x, rig.position.z) : home.y;
        rig.yaw = rig.random() * Math.PI * 2;
        rig.wait = rig.random() * 6;
        group.add(rig.root);
        return rig;
      });
      s = { group, rigs, key, clock: s?.clock ?? {}, placed: true, bodies: [] };
      creatureCache.set(ctx.nodeId, s);
    }
    const { dt, reset } = gameDelta(s.clock, ctx);
    const wired = inputs.geometry instanceof THREE.Object3D ? inputs.geometry : null;
    const body = readQuadrupedBody(wired);
    const jump = numberInput(inputs.jump, params.jump, 0) > 0.5;
    const mode = String(inputs.mode !== undefined ? inputs.mode : params.mode);
    const friend = inputs.friend instanceof THREE.Vector3 ? inputs.friend : null;
    const size = Math.max(0.05, numberInput(undefined, params.size, 1));
    let nearest = Infinity;
    const visible = numberInput(inputs.visible, params.visible, 1) > 0.5;
    s.group.visible = visible;
    for (const [i, rig] of s.rigs.entries()) {
      const far = friend ? Math.hypot(friend.x - rig.position.x, friend.z - rig.position.z) : 0;
      // Out of sight beyond the haze: nobody will notice they stopped chewing.
      rig.root.visible = far < 190;
      if (visible && (far < 190 || mode === "follow" || mode === "lead")) {
        const move = steerCreature(
          rig,
          {
            species, mode: (MODES as string[]).includes(mode) ? (mode as CreatureMode) : "wander", field, friend, goal: inputs.goal instanceof THREE.Vector3 ? inputs.goal : null, range,
            distance: numberInput(undefined, params.distance, 6), shy: numberInput(undefined, params.shy, 0), seaLevel: numberInput(undefined, params.seaLevel, 0),
            size, jump, way: body?.way, hip: body?.data.skeleton.hipHeight,
          },
          ctx.time ?? 0,
          dt,
        );
        if (body) {
          const figure = stepQuadrupedFigure(`${ctx.nodeId}#animal${i}`, body, move, reset, ctx).object;
          figure.traverse((o) => void (o.userData.nodeId = ctx.nodeId));
          if (rig.root.children[0] !== figure || rig.root.children.length !== 1) {
            rig.ownParts ??= [...rig.root.children];
            rig.root.clear();
            rig.root.add(figure);
          }
          rig.root.matrixAutoUpdate = false;
          rig.root.matrix.identity();
          rig.worn = undefined;
        } else {
          if (rig.ownParts && !rig.worn) {
            rig.root.clear();
            rig.root.add(...rig.ownParts);
            rig.ownParts = undefined;
          }
          if (wired) {
            rig.root.position.copy(rig.position);
            rig.root.rotation.set(0, rig.yaw, 0);
            rig.root.scale.setScalar(size);
          } else poseCreature(rig, species, move);
          wearBody(rig, s.bodies, i, wired);
        }
      }
      nearest = Math.min(nearest, far);
    }
    return { geometry: s.group, position: s.rigs[0].position.clone(), distance: Number.isFinite(nearest) ? nearest : 0, __controlPoints: [new THREE.Vector3(home.x, field ? sampleHeight(field, home.x, home.z) : 0, home.z)] };
  },
};

export const GAME_ACTOR_NODES: NodeDefinition[] = [CAVE_TUNNEL_NODE, AVATAR_NODE, CREATURE_NODE];
