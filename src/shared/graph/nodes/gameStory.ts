import * as THREE from "three";
import { NodeDefinition } from "../types";
import { createNodeCache } from "../nodeCaches";
import { onEvalSessionDisposed } from "../evaluate";
import { growingSockets } from "../dynamicInputs";
import { numberInput } from "./object";
import { isKeyPressed } from "./keyboard";
import { buttonValue, getGamepadSnapshot } from "../gamepadRuntime";
import { parseStory, type StoryProgram } from "../../game/storyScript";
import { StoryRuntime, findStory, publishStory, takeStart, withdrawSessionStories, withdrawStory, type StorySave } from "../../game/storyRuntime";
import { evalExpr } from "../../game/storyExpr";
import { publishHud, withdrawHud } from "../../game/hudStore";
import { clickCount } from "../../game/playerInput";
import { playSound } from "../../game/sfx";
import { sampleHeight, standHeight, type LandscapeField } from "../../game/landscapeField";
import { authoredValue, publishDriven, withdrawDriven } from "../drivenParams";
import { askClips } from "../clipPlayback";
import { setNodeIssues } from "../nodeIssues";
import { placeOfEvent } from "../../game/directory";
import { LANDSCAPE_INPUT, gameDelta, isRunning, landscapeInput, playerInput, type GameClock } from "./gameShared";

const EVENT_PREFIX = "events";
const STARTER_STORY = `// Lines before the first beat: places and starting variables.
place well 0 -8
var coins 0

== hello
when start
wait 1
think Another grey morning.
objective Reach the well @well

== at_well
when event well
say Old Well: You again?
choice What do you say? | Hello -> kind | Nothing -> silent

== kind
say Old Well: That is nicer than last time.
add coins 1
toast Coin | The well gives one back.

== silent
think It is only a well.
`;

interface StoryState {
  id: string;
  clock: GameClock;
  text: string;
  program: StoryProgram;
  runtime: StoryRuntime;
  name: string;
  field: LandscapeField | null;
  keys: Record<string, boolean>;
  clicks: number;
  sounding: boolean;
}
/* Which story nodes ran in which view: when it closes, what they were holding of other nodes' settings is let go. */
const told = new Map<string, Set<string>>();
onEvalSessionDisposed((session) => {
  withdrawSessionStories(session);
  told.get(session)?.forEach((id) => withdrawDriven(id));
  told.delete(session);
});

const storyCache = createNodeCache<StoryState>((s) => {
  withdrawStory(s.name, s.runtime);
  withdrawDriven(s.id);
  withdrawHud(s.id);
});

const storageKey = (name: string) => `tsuji-game:${name}`;

function readSave(name: string): StorySave | null {
  try {
    const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(storageKey(name));
    const data = raw ? (JSON.parse(raw) as StorySave) : null;
    return data && typeof data.vars === "object" && Array.isArray(data.seen) && Array.isArray(data.notes) ? data : null;
  } catch {
    return null;
  }
}

function writeSave(name: string, data: StorySave): void {
  try {
    localStorage?.setItem(storageKey(name), JSON.stringify(data));
  } catch {
    // Private windows and full disks: the game goes on, it just will not remember.
  }
}

export const STORY_NODE: NodeDefinition = {
  type: "game/story",
  label: "Story",
  category: "game",
  description:
    "The game's script: beats that run when something happens — dialogue, letters, choices, objectives, camera shots, sounds — and the variables they change. It hears every zone, object and pickup by name, and can change any setting of any node.",
  inputs: [
    playerInput("player", "Player"),
    LANDSCAPE_INPUT,
    { id: "reveal", label: "Reveal Objective", type: "value" },
    { id: `${EVENT_PREFIX}0`, label: "Events 1", type: "any" },
  ],
  dynamicInputs: (connections) => [
    playerInput("player", "Player"),
    LANDSCAPE_INPUT,
    { id: "reveal", label: "Reveal Objective", type: "value" as const },
    ...growingSockets(connections, EVENT_PREFIX, (i) => ({ id: `${EVENT_PREFIX}${i}`, label: `Events ${i + 1}`, type: "any" as const })),
  ],
  outputs: [
    { id: "locked", label: "Player Held", type: "value" },
    { id: "text", label: "Objective", type: "text" },
    { id: "objective", label: "Objective Position", type: "vector" },
    { id: "started", label: "Started", type: "value" },
  ],
  defaultParams: { story: "main", script: STARTER_STORY, titleScreen: true, language: "en", journal: "", save: true },
  paramFields: [
    { id: "script", label: "Script", kind: "story" },
    { id: "titleScreen", label: "Title Screen", kind: "boolean" },
    { id: "language", label: "Language of the Menus", kind: "select", options: ["en", "fr"], optionLabels: ["English", "Français"] },
    { id: "save", label: "Keeps a Saved Game", kind: "boolean" },
    { id: "journal", label: "Notebook Counters (one per line)", kind: "text", multiline: true },
    { id: "story", label: "Called (when there are several)", kind: "text", group: "Advanced" },
  ],
  evaluate: (inputs, params, ctx) => {
    // Laid out in the editor, a story holds still: what it would change must stay what its author set.
    const running = isRunning(ctx);
    const text = String(params.script ?? "");
    const name = String(params.story || "main");
    const field = landscapeInput(inputs.landscape);
    let s = storyCache.get(ctx.nodeId);
    const build = (clock: GameClock): StoryState => {
      const program = parseStory(text);
      setNodeIssues(ctx.nodeId, program.errors);
      const holder: { state: StoryState | null } = { state: null };
      const keep = Boolean(params.save ?? true);
      const runtime = new StoryRuntime(
        program,
        {
          sound: (kind, pitch, volume) => {
            if (holder.state?.sounding) playSound(kind, pitch, volume);
          },
          save: (data) => keep && writeSave(name, data),
          ground: (x, z) => (holder.state?.field ? sampleHeight(holder.state.field, x, z) : 0),
          knob: authoredValue,
          clip: askClips,
        },
        String(params.journal ?? "").split("\n").map((l) => l.trim()).filter(Boolean),
        keep && readSave(name) !== null,
        Boolean(params.titleScreen ?? true),
        params.language === "fr" ? "fr" : "en",
      );
      holder.state = { id: ctx.nodeId, clock, text, program, runtime, name, field, keys: {}, clicks: clickCount(), sounding: false };
      return holder.state;
    };
    if (!s || s.text !== text || s.name !== name) {
      if (s) withdrawStory(s.name, s.runtime);
      s = build(s?.clock ?? {});
      storyCache.set(ctx.nodeId, s);
    }
    const { dt, reset } = gameDelta(s.clock, ctx);
    if (reset) {
      withdrawStory(s.name, s.runtime);
      const clock = s.clock;
      s = build(clock);
      storyCache.set(ctx.nodeId, s);
    }
    s.field = field;
    s.sounding = ctx.isPlaying === true;
    publishStory(name, s.runtime, ctx.sessionId ?? "", Boolean(params.fallback));
    const rt = s.runtime;
    if (!running) {
      withdrawDriven(ctx.nodeId);
      withdrawHud(ctx.nodeId);
      return { locked: 0, text: rt.objectiveText, objective: null, started: 0 };
    }
    const from = dt > 0 ? takeStart(name) : null;
    if (from && rt.startFrom(from)) {
      // Where that scene happens, when it waits for a place to be reached or an object to be used.
      const event = rt.program.beats.get(from)?.when?.match(/event[\s("]+([\p{L}_][\p{L}\p{N}_-]*)/u)?.[1];
      const spot = event ? placeOfEvent(event) : null;
      if (spot) rt.teleport = { to: new THREE.Vector3(spot.x, (field ? sampleHeight(field, spot.x, spot.z) : 0) + 1.2, spot.z), yaw: null, at: ctx.time ?? 0 };
    }

    if (dt > 0) {
      for (const [id, value] of Object.entries(inputs)) {
        if (id.startsWith(EVENT_PREFIX) && Array.isArray(value)) for (const e of value) rt.emit(String(e));
      }
      if (Number(inputs.reveal) > 0.5) rt.reveal(10);
      if (inputs.player instanceof THREE.Vector3) rt.position.copy(inputs.player);
      const pad = getGamepadSnapshot(0);
      const down: Record<string, boolean> = {
        go: isKeyPressed("e") || isKeyPressed("enter") || isKeyPressed("space") || buttonValue(pad, "a") > 0.5 || buttonValue(pad, "x") > 0.5,
        up: isKeyPressed("arrowup") || isKeyPressed("z") || isKeyPressed("w") || buttonValue(pad, "dpadUp") > 0.5,
        down: isKeyPressed("arrowdown") || isKeyPressed("s") || buttonValue(pad, "dpadDown") > 0.5,
        journal: isKeyPressed("tab") || buttonValue(pad, "back") > 0.5,
        resume: isKeyPressed("c") || buttonValue(pad, "y") > 0.5,
        use: isKeyPressed("e") || buttonValue(pad, "x") > 0.5,
      };
      const edge = (k: string) => down[k] && s!.keys[k] === false;
      const clicks = clickCount();
      const clicked = clicks !== s.clicks;
      rt.step(
        ctx.time ?? 0,
        dt,
        { advance: edge("go") || (clicked && rt.hud.screen !== "title"), up: edge("up"), down: edge("down"), journal: edge("journal"), start: edge("go") || clicked, resume: edge("resume"), use: edge("use") },
        () => readSave(name),
      );
      s.keys = down;
      s.clicks = clicks;
    }
    publishDriven(ctx.nodeId, rt.drivenValues());
    const session = ctx.sessionId ?? "";
    const here = told.get(session);
    if (here) here.add(ctx.nodeId);
    else told.set(session, new Set([ctx.nodeId]));

    // Where the objective is on screen, or which edge of it to point at.
    const place = rt.objectivePlace;
    const objective = place ? new THREE.Vector3(place.x, standHeight(field, place.x, place.z) + 1.6 + place.up, place.z) : null;
    rt.hud.marker = null;
    const left = rt.markerUntil - (ctx.time ?? 0);
    if (objective && left > 0 && ctx.activeCameraPose && !rt.hud.locked) {
      const view = objective.clone().applyMatrix4(ctx.activeCameraPose.matrix.clone().invert());
      const t = Math.tan((ctx.activeCameraPose.fov * Math.PI) / 360);
      const aspect = ctx.renderSize ? ctx.renderSize.width / ctx.renderSize.height : 16 / 9;
      const behind = view.z > -0.1;
      const depth = Math.max(0.1, Math.abs(view.z));
      let x = view.x / (depth * t * aspect);
      let y = view.y / (depth * t);
      const inside = !behind && Math.abs(x) < 0.92 && Math.abs(y) < 0.86;
      if (!inside) {
        if (behind) y = -Math.abs(y) - 1;
        const k = 1 / Math.max(Math.abs(x) / 0.92, Math.abs(y) / 0.86, 1e-3);
        x *= k;
        y *= k;
      }
      rt.hud.marker = { x: x * 0.5 + 0.5, y: 0.5 - y * 0.5, onScreen: inside, distance: Math.hypot(place!.x - rt.position.x, place!.z - rt.position.z), alpha: Math.min(1, left / 1.5) };
    }
    publishHud(ctx.nodeId, rt.hud);
    return { locked: rt.hud.locked ? 1 : 0, text: rt.objectiveText, objective, started: rt.hud.screen === "title" ? 0 : 1 };
  },
};

const valueCache = createNodeCache<{ clock: GameClock; value: number | undefined; teleport: number }>();

export const STORY_VALUE_NODE: NodeDefinition = {
  type: "game/story-value",
  label: "Story Value",
  category: "game",
  description:
    "Reads a Story by name: any variable or condition (\"lanterns >= 3\"), eased over time if you like. Built in: _locked, _started, _action, _teleport (its Vector, and Trigger the moment it happens), _objective.",
  inputs: [],
  outputs: [
    { id: "value", label: "Value", type: "value" },
    { id: "text", label: "Text", type: "text" },
    { id: "vector", label: "Vector", type: "vector" },
    { id: "trigger", label: "Trigger", type: "value" },
  ],
  defaultParams: { story: "main", read: "coins", smoothing: 0, multiply: 1, add: 0, fallback: 0 },
  paramFields: [
    { id: "story", label: "Story", kind: "text" },
    { id: "read", label: "Variable or Condition", kind: "text" },
    { id: "smoothing", label: "Smoothing (s)", kind: "number", step: 0.1 },
    { id: "multiply", label: "Multiply", kind: "number", step: 0.1 },
    { id: "add", label: "Add", kind: "number", step: 0.1 },
    { id: "fallback", label: "Before the Story Runs", kind: "number", step: 0.1 },
  ],
  evaluate: (_inputs, params, ctx) => {
    let s = valueCache.get(ctx.nodeId);
    if (!s) valueCache.set(ctx.nodeId, (s = { clock: {}, value: undefined, teleport: -1 }));
    const { dt, reset } = gameDelta(s.clock, ctx);
    if (reset) {
      s.value = undefined;
      s.teleport = -1;
    }
    const story = findStory(String(params.story || "main"));
    const read = String(params.read ?? "").trim();
    let raw: number | string = numberInput(undefined, params.fallback, 0);
    let vector = new THREE.Vector3();
    let trigger = 0;
    if (story) {
      switch (read) {
        case "_locked": raw = story.hud.locked ? 1 : 0; break;
        case "_started": raw = story.hud.screen === "title" ? 0 : 1; break;
        case "_action": raw = story.action; break;
        case "_objective":
          raw = story.objectivePlace ? 1 : 0;
          if (story.objectivePlace) vector.set(story.objectivePlace.x, 0, story.objectivePlace.z);
          break;
        case "_teleport":
          if (story.teleport) {
            vector = story.teleport.to.clone();
            if (story.teleport.at !== s.teleport && dt > 0) {
              s.teleport = story.teleport.at;
              trigger = 1;
            }
          }
          raw = trigger;
          break;
        default:
          raw = read ? evalExpr(read, story.scope) : 0;
      }
    }
    const wanted = (typeof raw === "number" ? raw : Number(raw) || 0) * numberInput(undefined, params.multiply, 1) + numberInput(undefined, params.add, 0);
    const smoothing = Math.max(0, numberInput(undefined, params.smoothing, 0));
    if (s.value === undefined || smoothing <= 0) s.value = wanted;
    else s.value += (wanted - s.value) * (1 - Math.exp(-dt / smoothing));
    return { value: s.value, text: String(raw), vector, trigger };
  },
};

const eventsCache = createNodeCache<{ was: Map<string, boolean> }>();

export const TRIGGERS_TO_EVENTS_NODE: NodeDefinition = {
  type: "game/events",
  label: "Triggers to Events",
  category: "game",
  description: "Turns any triggers into named events for a Story: the first wire that rises sends the first name of the list, the second the second…",
  inputs: [{ id: "in0", label: "Trigger 1", type: "value" }],
  dynamicInputs: (connections) => growingSockets(connections, "in", (i) => ({ id: `in${i}`, label: `Trigger ${i + 1}`, type: "value" as const })),
  outputs: [{ id: "events", label: "Events", type: "any" }],
  defaultParams: { names: "knock\nopened" },
  paramFields: [{ id: "names", label: "Names (one per line)", kind: "text", multiline: true }],
  evaluate: (inputs, params, ctx) => {
    let s = eventsCache.get(ctx.nodeId);
    if (!s) eventsCache.set(ctx.nodeId, (s = { was: new Map() }));
    const names = String(params.names ?? "").split("\n").map((n) => n.trim());
    const events: string[] = [];
    for (const [id, value] of Object.entries(inputs)) {
      const m = id.match(/^in(\d+)$/);
      if (!m) continue;
      const on = Number(value) > 0.5;
      if (on && !s.was.get(id) && names[Number(m[1])] && ctx.isPlaying !== false) events.push(names[Number(m[1])]);
      s.was.set(id, on);
    }
    return { events };
  },
};

export const GAME_STORY_NODES: NodeDefinition[] = [TRIGGERS_TO_EVENTS_NODE, STORY_NODE, STORY_VALUE_NODE];
