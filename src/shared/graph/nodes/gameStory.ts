import * as THREE from "three";
import type { Graph, NodeDefinition } from "../types";
import type { SocketDef } from "../sockets";
import { createNodeCache } from "../nodeCaches";
import { onEvalSessionDisposed } from "../evaluate";
import { isKeyPressed } from "./keyboard";
import { buttonValue, getGamepadSnapshot } from "../gamepadRuntime";
import { objectMiddle } from "../objectPosition";
import { parseStory, storyPorts, type StoryPlace, type StoryProgram } from "../../game/storyScript";
import { StoryRuntime, shotPose, publishStory, takeStart, withdrawSessionStories, withdrawStory, type StorySave } from "../../game/storyRuntime";
import { publishHud, withdrawHud } from "../../game/hudStore";
import { clickCount } from "../../game/playerInput";
import { scopedName } from "../../saveScope";
import { playSound } from "../../game/sfx";
import { sampleHeight, standHeight, type LandscapeField } from "../../game/landscapeField";
import { liveGraph } from "../nodeNames";
import { walkNodes } from "../groups";
import { forgetSavedSession, giveValuesBack, valuesToSave } from "../savedValues";
import { askClips } from "../clipPlayback";
import { setNodeIssues } from "../nodeIssues";
import { sentEvents } from "../../game/directory";
import { LANDSCAPE_INPUT, gameDelta, isRunning, landscapeInput, placeOf, playerInput, type GameClock } from "./gameShared";

/** The sockets the script asks for: "in key" is `in:key`, "out open 0" is `out:open`, "place well" is `place:well`. */
const IN = "in:";
const OUT = "out:";
const PLACE = "place:";

/**
 * Those the script declares, then those it no longer does but that still hold a wire: renaming a line must not lose
 * the cable plugged into it.
 */
function scriptSockets(declared: { name: string; type: SocketDef["type"]; label?: string }[], prefix: string, wired: Iterable<string>): SocketDef[] {
  const sockets: SocketDef[] = declared.map((p) => ({ id: prefix + p.name, label: p.label ?? p.name, type: p.type }));
  for (const id of new Set(wired)) if (id.startsWith(prefix) && !sockets.some((s) => s.id === id)) sockets.push({ id, label: `${id.slice(prefix.length)} (not in the script)`, type: "any" });
  return sockets;
}
/** Labelled as the script calls them: "@well". */
const placeSockets = (names: string[], wired: Iterable<string>) => scriptSockets(names.map((name) => ({ name, label: `@${name}`, type: "any" })), PLACE, wired);

/** Where an object, a position or a pose wired to a place is, or null while nothing comes. */
function wiredPlace(value: unknown, field: LandscapeField | null): StoryPlace | null {
  const found = value instanceof THREE.Object3D ? objectMiddle(value) : placeOf(value);
  if (!found) return null;
  const { x, y, z } = found.at;
  return { x, z, up: Math.max(0, ("bottom" in found ? found.bottom : y) - standHeight(field, x, z)) };
}

const STARTER_STORY = `// Lines before the first beat: places and starting variables.
in at_well
place well 0 -8
var coins 0

== hello
when start
wait 1
think Another grey morning.
objective Reach the well @well

== the_well
when at_well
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
  /** Where the place a wire gives is now. */
  place: (name: string) => StoryPlace | null;
  /** The render loop it was last told in. */
  session: string;
  /** The graph last searched for who sends the events the script waits for, and those nobody does. */
  heardIn?: Graph;
  unheard: string[];
  /** The last view a shot showed, to come back from. */
  view: { matrix: THREE.Matrix4; fov: number };
}
onEvalSessionDisposed((session) => {
  withdrawSessionStories(session);
  forgetSavedSession(session);
});

const storyCache = createNodeCache<StoryState>((s) => {
  withdrawStory(s.name, s.runtime);
  withdrawHud(s.id);
});

const storageKey = (name: string) => `tsuji-game:${scopedName(name)}`;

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
    "The game's script: beats that run when something happens — dialogue, letters, choices, objectives, camera shots, sounds — and the variables they change. What it hears and what it changes are wires: write \"in knock\" and \"out open 0\" at the top of the script, and it has those sockets. \"place well\" is one too: the object wired to it is where @well is.",
  inputs: [
    playerInput("player", "Player"),
    LANDSCAPE_INPUT,
    { id: "reveal", label: "Reveal Objective", type: "value" },
  ],
  dynamicInputs: (connections, _types, params) => [
    ...scriptSockets(storyPorts(String(params?.script ?? "")).ins, IN, connections.map((c) => c.toSocket)),
    ...placeSockets(storyPorts(String(params?.script ?? "")).wiredPlaces, connections.map((c) => c.toSocket)),
    playerInput("player", "Player"),
    LANDSCAPE_INPUT,
    { id: "reveal", label: "Reveal Objective", type: "value" as const },
  ],
  outputs: [
    { id: "locked", label: "Player Held", type: "value", offers: "story:held" },
    { id: "action", label: "Gesture Asked For", type: "text" },
    { id: "text", label: "Objective", type: "text" },
    { id: "objective", label: "Objective Position", type: "vector" },
    { id: "started", label: "Started", type: "value" },
    { id: "teleport", label: "Teleport To", type: "any", offers: "story:teleport" },
    { id: "teleported", label: "Teleport Now", type: "value", offers: "story:teleported" },
    { id: "shot", label: "Shot (Camera Matrix)", type: "matrix", offers: "story:shot" },
    { id: "shotFov", label: "Shot FOV", type: "value", offers: "story:shotFov" },
    { id: "shotWeight", label: "In a Shot (0–1)", type: "value", offers: "story:shotWeight" },
  ],
  dynamicOutputs: (connections, _types, params) => [...scriptSockets(storyPorts(String(params?.script ?? "")).outs, OUT, connections.map((c) => c.fromSocket)), ...STORY_NODE.outputs],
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
      const holder: { state: StoryState | null } = { state: null };
      const keep = Boolean(params.save ?? true);
      const runtime = new StoryRuntime(
        program,
        {
          sound: (kind, pitch, volume) => {
            if (holder.state?.sounding) playSound(kind, pitch, volume);
          },
          save: (data) => {
            if (!keep) return;
            const graph = liveGraph()?.graph;
            const there = new Set(graph ? walkNodes(graph).map((n) => n.id) : []);
            writeSave(name, { ...data, values: valuesToSave(holder.state?.session ?? "", (id) => there.has(id)) });
          },
          ground: (x, z) => (holder.state?.field ? sampleHeight(holder.state.field, x, z) : 0),
          place: (at) => holder.state?.place(at) ?? null,
          clip: askClips,
        },
        String(params.journal ?? "").split("\n").map((l) => l.trim()).filter(Boolean),
        keep && readSave(name) !== null,
        Boolean(params.titleScreen ?? true),
        params.language === "fr" ? "fr" : "en",
      );
      holder.state = { id: ctx.nodeId, clock, text, program, runtime, name, field, keys: {}, clicks: clickCount(), sounding: false, place: () => null, session: ctx.sessionId ?? "", unheard: [], view: { matrix: new THREE.Matrix4(), fov: 50 } };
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
    s.place = (at) => wiredPlace(inputs[PLACE + at], field);
    s.sounding = ctx.isPlaying === true;
    s.session = ctx.sessionId ?? "";
    publishStory(name, s.runtime, ctx.sessionId ?? "");
    const rt = s.runtime;
    const { ins, outs, wiredPlaces } = s.program;
    const orphans = [
      ...[...(ctx.connectedInputs ?? [])].filter((id) => id.startsWith(IN) && !ins.some((p) => IN + p.name === id)).map((id) => `a wire goes to "${id.slice(IN.length)}": the script has no such "in"`),
      ...[...(ctx.connectedInputs ?? [])].filter((id) => id.startsWith(PLACE) && !wiredPlaces.includes(id.slice(PLACE.length))).map((id) => `a wire goes to "@${id.slice(PLACE.length)}": the script has no "place ${id.slice(PLACE.length)}" without coordinates`),
      ...wiredPlaces.filter((p) => !ctx.connectedInputs?.has(PLACE + p)).map((p) => `nothing says where "${p}" is: wire an object to @${p}, or write its x and z`),
      ...[...(ctx.connectedOutputs ?? [])].filter((id) => id.startsWith(OUT) && !outs.some((p) => OUT + p.name === id)).map((id) => `a wire leaves from "${id.slice(OUT.length)}": the script has no such "out"`),
    ];
    const graph = liveGraph()?.graph;
    if (s.heardIn !== graph) {
      s.heardIn = graph;
      const sent = sentEvents();
      const awaited = s.program.order.flatMap((b) => [...(b.when ?? "").matchAll(/\bevent\s+"?([\p{L}\p{N}_-]+)/gu)].map((m) => m[1]));
      s.unheard = [...new Set(awaited)].filter((e) => e !== "start" && !sent.has(e)).map((e) => `nothing sends the event "${e}": declare "in ${e}" to hear it by a wire, and write "when ${e}"`);
    }
    setNodeIssues(ctx.nodeId, orphans.length + s.unheard.length > 0 ? [...s.program.errors, ...s.unheard, ...orphans] : s.program.errors);
    const taken = () => Object.fromEntries(outs.map((p) => [OUT + p.name, rt.vars.get(p.name) ?? 0]));
    if (!running) {
      withdrawHud(ctx.nodeId);
      return { locked: 0, action: "none", text: rt.objectiveText, objective: null, started: 0, teleport: null, teleported: 0, shot: s.view.matrix, shotFov: s.view.fov, shotWeight: 0, ...taken() };
    }
    const from = dt > 0 ? takeStart(name) : null;
    if (from) rt.startFrom(from);

    // Not from a view that only watches: the one that tells the story has already heard it.
    if (dt > 0 || reset) {
      for (const p of ins) {
        const value = inputs[IN + p.name];
        rt.receive(p.name, typeof value === "string" ? value : typeof value === "boolean" ? Number(value) : Number(value) || 0);
      }
    }
    if (dt > 0) {
      if (Number(inputs.reveal) > 0.5) rt.reveal(10);
      if (inputs.player instanceof THREE.Vector3) rt.position.copy(inputs.player);
      const pad = getGamepadSnapshot(0);
      const down: Record<string, boolean> = {
        go: isKeyPressed("e") || isKeyPressed("enter") || isKeyPressed("space") || buttonValue(pad, "a") > 0.5 || buttonValue(pad, "x") > 0.5,
        up: isKeyPressed("arrowup") || isKeyPressed("z") || isKeyPressed("w") || buttonValue(pad, "dpadUp") > 0.5,
        down: isKeyPressed("arrowdown") || isKeyPressed("s") || buttonValue(pad, "dpadDown") > 0.5,
        journal: isKeyPressed("tab") || buttonValue(pad, "back") > 0.5,
        resume: isKeyPressed("c") || buttonValue(pad, "y") > 0.5,
      };
      const edge = (k: string) => down[k] && s!.keys[k] === false;
      const clicks = clickCount();
      const clicked = clicks !== s.clicks;
      rt.step(
        ctx.time ?? 0,
        dt,
        { advance: edge("go") || (clicked && rt.hud.screen !== "title"), up: edge("up"), down: edge("down"), journal: edge("journal"), start: edge("go") || clicked, resume: edge("resume") },
        () => {
          const save = readSave(name);
          if (save) giveValuesBack(Array.isArray(save.values) ? save.values : []);
          return save;
        },
      );
      s.keys = down;
      s.clicks = clicks;
    }

    // Where the objective is on screen, or which edge of it to point at.
    const place = rt.objectivePlace?.wire ? s.place(rt.objectivePlace.wire) : rt.objectivePlace;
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
    const now = ctx.time ?? 0;
    let shotWeight = 0;
    if (rt.shot) {
      const view = shotPose(rt.shot, now);
      s.view = { matrix: new THREE.Matrix4().lookAt(view.eye, view.look, new THREE.Vector3(0, 1, 0)).setPosition(view.eye), fov: view.fov };
      shotWeight = 1;
    } else if (rt.shotReleased && rt.shotReleased.blend > 0) shotWeight = 1 - THREE.MathUtils.smoothstep(now, rt.shotReleased.at, rt.shotReleased.at + rt.shotReleased.blend);
    // A place alone, or a pose when the script also says which way to face.
    const to = rt.teleport;
    const teleport = to ? (to.yaw === null ? to.to.clone() : new THREE.Matrix4().makeRotationY(to.yaw).setPosition(to.to)) : null;
    return { locked: rt.hud.locked ? 1 : 0, action: rt.action, text: rt.objectiveText, objective, started: rt.hud.screen === "title" ? 0 : 1, teleport, teleported: to && dt > 0 && to.at === now ? 1 : 0, shot: s.view.matrix, shotFov: s.view.fov, shotWeight, ...taken() };
  },
};

export const GAME_STORY_NODES: NodeDefinition[] = [STORY_NODE];
