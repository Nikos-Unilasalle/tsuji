import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { NodeDefinition } from "../types";
import type { SocketDef } from "../sockets";
import { createNodeCache } from "../nodeCaches";
import { ClipCast } from "../clipCopies";
import { growingSockets } from "../dynamicInputs";
import { setNodeIssues } from "../nodeIssues";
import { buttonValue, getGamepadSnapshot, axisValue } from "../gamepadRuntime";
import { asColor, numberInput } from "./object";
import { isKeyPressed } from "./keyboard";
import { gameDelta, isRunning, type GameClock } from "./gameShared";
import { readCards } from "../../game/cards/cards";
import { TILE_EVENT_CARDS } from "../../game/cards/tileEventCards";
import { tellMarker } from "../../game/markerActions";
import {
  WAYS, boardScope, buildLevel, firstState, isShaded, isWon, readHappenings, readLegend, readLevels, ruleProblems, stepBoard,
  type LevelDraft, type TileCue, type TileHappenings, type TileKind, type TileLevel, type TileMove, type TileRules, type TileState,
} from "../../game/tileBoard";
import { evalExpr, isTrue } from "../../game/storyExpr";
import {
  chooserColumns, levelKey, levelPlan, moveCursor, openLevels, publishChooser, readProgress, takeChooserRequest, withdrawChooser, writeProgress,
  type ChooserLevel, type LevelProgress,
} from "../../game/levelChooser";

const LEGEND = `. | floor | floor | 0 | #d9cdb4
~ | gap | gap
# | wall | wall | 1 | #8b93a3
@ | player | player | 0 | #f472b6
o | target | mark | 0 | #38bdf8
x | crate | block | 0.8 | #d08c4a
* | crate | block | 0.8 | #d08c4a | | o`;
const LEVELS = `== First Steps
hint Push every crate onto a target.
~####~
##..##
#o.x.#
#.x@.#
##o.##
~####~
`;

interface Doing {
  kind: "walk" | "undo" | "refused" | "blocked";
  t: number;
  way: number;
  pushed: number;
  from: TileState;
  path: TileMove[];
  pushedPath: TileMove[];
  /** What the squares on the way have yet to go through. */
  cues: TileCue[];
}

/** What stands on a square: one thing, or a mark and the floor under it. */
interface Square {
  holder: THREE.Object3D;
  kind: number;
  cell: number;
  material: THREE.MeshStandardMaterial | null;
  key: string;
}

interface BoardState {
  id: string;
  group: THREE.Group;
  /** What is made here and thrown away with the level. */
  own: { dispose(): void }[];
  key: string;
  level: TileLevel | null;
  index: number;
  asked: number;
  play: TileState;
  past: TileState[];
  doing: Doing | null;
  next: number;
  held: Map<string, number>;
  /** Steps as the light shows them: between two while it turns. */
  sun: number;
  facing: number;
  wonAt: number | null;
  startedAt: number;
  /** By how many quarters the view is turned. */
  quarter: number;
  clock: GameClock;
  outbox: string[];
  /** Restart was already asked for: it takes a new impulse to ask again. */
  restartAsked: boolean;
  happens: TileHappenings;
  /** Kept once made, by square and kind: what a square turns into, it may turn back from. */
  made: Map<string, Square[]>;
  shapes: Map<TileKind, THREE.Object3D>;
  /** The kind shown on each square: it follows the player, who may still be on the way to what the rules already know. */
  shown: number[];
  /** Taken off the board, but still playing the end of its Timeline. */
  leaving: Square[];
  cast: ClipCast;
  /** The sequences set off since the last frame, by who plays them. */
  now: Map<string, string[]>;
  pieces: THREE.Object3D[];
  player: THREE.Object3D | null;
  dots: THREE.InstancedMesh | null;
  /** Whether the scene was running the last time it was looked at: a game begins when it starts to. */
  ran: boolean;
  progress: LevelProgress;
  /** The level pointed at on the screen to choose one; -1 while it is not up. */
  choosing: number;
  /** What that screen shows, and what it was made from. */
  cards: { key: string; levels: ChooserLevel[] };
}

const boardCache = createNodeCache<BoardState>((s) => {
  s.own.forEach((o) => o.dispose());
  s.cast.dispose();
  withdrawChooser(s.id);
});

/** A square of sliding is quicker than a step. */
const GLIDE = 0.55;
const reachOf = (d: Doing) => Math.max(d.path.length, d.pushedPath.length, 2) - 1;
/** How long a step takes, in paces. */
const lengthOf = (d: Doing) => 1 + (reachOf(d) - 1) * GLIDE;

const KEYS: Record<string, readonly string[]> = {
  0: ["arrowup", "w", "z"], 1: ["arrowright", "d"], 2: ["arrowdown", "s"], 3: ["arrowleft", "a", "q"], undo: ["backspace", "u"], restart: ["r"], next: ["enter", "n"], levels: ["l"],
};

const OBJECT = "object";
const objectSocket = (i: number): SocketDef => ({ id: `${OBJECT}${i}`, label: `Object ${i + 1}`, type: "geometry", owns: true });
const INPUTS: SocketDef[] = [{ id: "move", label: "Move (Vector)", type: "vector" }, { id: "enabled", label: "Enabled", type: "value" }, { id: "view", label: "View (Camera Matrix or Yaw)", type: "any" }, { id: "held", label: "Held Still", type: "value" }, { id: "restart", label: "Restart", type: "value" }, { id: "level", label: "Level", type: "value" }, { id: "wash", label: "Color Spreading (0–1)", type: "value" }];
/** What a board can say, each an output that is 1 for one frame: what the board calls it, and the socket. */
const HAPPENED: Record<string, SocketDef> = {
  start: { id: "started", label: "Level Begins", type: "value" }, step: { id: "stepped", label: "Step", type: "value" }, push: { id: "pushed", label: "Push", type: "value" }, slide: { id: "slid", label: "Slide", type: "value" },
  send: { id: "sent", label: "Sent Elsewhere", type: "value" }, refused: { id: "refused", label: "Refused by the Rule", type: "value" }, blocked: { id: "blocked", label: "Blocked", type: "value" }, undo: { id: "undone", label: "Undo", type: "value" },
};
/** One more output for each line of What Happens: `on:enter_key` says it happened, `var:keys` is what it counts. */
const ON = "on:";
const VAR = "var:";
const portsCache = new Map<string, SocketDef[]>();
function happeningPorts(happens: string): SocketDef[] {
  let known = portsCache.get(happens);
  if (!known) {
    known = [];
    for (const { kind, values } of readCards(TILE_EVENT_CARDS, happens)) {
      const port: SocketDef | null = kind?.id === "var" ? { id: `${VAR}${values.name}`, label: String(values.name), type: "value" } : kind?.id === "when" ? { id: `${ON}${values.moment}_${values.tile}`, label: `${values.moment} ${values.tile}`, type: "value" } : null;
      if (port && !known.some((p) => p.id === port.id)) known.push(port);
    }
    if (portsCache.size > 50) portsCache.clear();
    portsCache.set(happens, known);
  }
  return known;
}
const smooth = (t: number) => t * t * (3 - 2 * t);
const turnTo = (from: number, to: number, k: number) => from + Math.atan2(Math.sin(to - from), Math.cos(to - from)) * k;

/** A plain shape for a tile nothing is wired for. */
function simpleShape(kind: TileKind, own: BoardState["own"]): THREE.Object3D {
  const material = new THREE.MeshStandardMaterial({ color: kind.color, roughness: 0.75 });
  own.push(material);
  const add = (g: THREE.BufferGeometry, y: number) => {
    own.push(g);
    const m = new THREE.Mesh(g, material);
    m.position.y = y;
    m.castShadow = m.receiveShadow = true;
    return m;
  };
  if (kind.role === "floor" || kind.role === "gap") return add(new RoundedBoxGeometry(0.96, 0.3, 0.96, 2, 0.04), -0.15);
  if (kind.role === "mark") {
    const g = new THREE.Group();
    const ring = add(new THREE.RingGeometry(0.2, 0.32, 40).rotateX(-Math.PI / 2), 0.005);
    ring.castShadow = false;
    g.add(ring);
    return g;
  }
  if (kind.role === "player") {
    const h = kind.height || 0.8;
    const m = add(new THREE.CapsuleGeometry(0.24, Math.max(0.01, h - 0.48), 8, 24), h / 2);
    const nose = add(new THREE.SphereGeometry(0.07, 16, 12), h * 0.2);
    nose.position.z = 0.24;
    m.add(nose);
    return m;
  }
  const h = Math.max(0.05, kind.height || 1);
  return add(new RoundedBoxGeometry(kind.role === "wall" ? 0.98 : 0.86, h, kind.role === "wall" ? 0.98 : 0.86, 3, 0.05), h / 2);
}

export const TILE_BOARD_NODE: NodeDefinition = {
  type: "game/tile-board",
  label: "Tile Board",
  category: "game",
  description:
    "A board of squares to paint, and a game played on it step by step: walls, blocks to push, gaps, a player, undo. Say in Tiles what each letter is and which wired object it looks like; two short conditions make the rules. With no player it just lays objects out on a grid. Each thing that happens is an output, for a sound, a light or a Story.",
  inputs: [...INPUTS, objectSocket(0)],
  dynamicInputs: (connections) => [...INPUTS, ...growingSockets(connections, OBJECT, objectSocket)],
  outputs: [
    { id: "geometry", label: "Geometry", type: "geometry" },
    { id: "position", label: "Player Position", type: "vector" },
    { id: "light", label: "Light Matrix", type: "matrix" },
    { id: "lightAngle", label: "Light Angle (rad)", type: "value" },
    { id: "points", label: "Points of a Tile", type: "list" },
    { id: "steps", label: "Steps", type: "value" },
    { id: "shade", label: "Player in the Shade", type: "value" },
    { id: "value", label: "Value of a Rule", type: "value" },
    { id: "won", label: "Won", type: "value" },
    { id: "pushes", label: "Pushes", type: "value" },
    { id: "level", label: "Level", type: "value" },
    { id: "levels", label: "How Many Levels", type: "value" },
    { id: "title", label: "Level Name", type: "text" },
    { id: "hint", label: "Level Hint", type: "text" },
    ...Object.values(HAPPENED),
  ],
  // Those of What Happens, then those a wire still leaves from: renaming a line must not lose the cable.
  dynamicOutputs: (connections, _types, params) => {
    const own = happeningPorts(String(params?.happens ?? ""));
    const lost = [...new Set(connections.map((c) => c.fromSocket))].filter((id) => (id.startsWith(ON) || id.startsWith(VAR)) && !own.some((p) => p.id === id));
    return [...TILE_BOARD_NODE.outputs, ...own, ...lost.map((id): SocketDef => ({ id, label: `${id.slice(id.indexOf(":") + 1)} (not in What Happens)`, type: "value" }))];
  },
  defaultParams: {
    levels: LEVELS, level: 1, tiles: LEGEND, happens: "", valueOf: "", stepIf: "", wonIf: "crate_on_target == crate", lightTurns: 0, shadowLength: 1, showNext: true, nextColor: new THREE.Color(0x3d3a78), wash: 0, washColor: new THREE.Color(0xeaf4ff),
    pace: 0.32, hop: 0.18, afterWin: "next", nextAfter: 4, chooser: false, remember: "", fit: 0, pointsOf: "floor", location: new THREE.Vector3(0, 0, 0),
  },
  paramFields: [
    { id: "levels", label: "Levels", kind: "tile_levels" },
    { id: "level", label: "Level Shown and Started", kind: "number", step: 1 },
    { id: "tiles", label: "Tiles", kind: "cards", schema: "tiles" },
    { id: "happens", label: "What Happens", kind: "cards", schema: "tile_events" },
    { id: "stepIf", label: "A Step Is Allowed If (empty: always)", kind: "text", group: "Rules" },
    { id: "wonIf", label: "Won If (empty: never)", kind: "text", group: "Rules" },
    { id: "rulesNote", label: "Rules know: steps, pushes, row, column, shade, on_target (the player's square), crate (how many), crate_on_target, and the variables of What Happens. For example: (!on_door | keys > 0) & steps < 20", kind: "note", group: "Rules" },
    { id: "lightTurns", label: "Light Turns at Each Step (quarters)", kind: "number", step: 1, group: "Rules" },
    { id: "shadowLength", label: "Shadow Length (squares per height)", kind: "number", step: 0.25, group: "Rules" },
    { id: "afterWin", label: "Once Won", kind: "select", options: ["next", "stay"], optionLabels: ["Goes to the Next Level", "Stays There"], group: "Rules" },
    { id: "nextAfter", label: "Next Level after (s)", kind: "number", step: 0.5, group: "Rules", showIf: { afterWin: ["next"] } },
    { id: "chooser", label: "Screen to Choose a Level (L)", kind: "boolean", group: "Progress" },
    { id: "remember", label: "Remembers the Levels Won, as (a name; empty: no)", kind: "text", group: "Progress" },
    { id: "progressNote", label: "Levels open one after the other. What is remembered stays in the browser, under that name: give each game its own. A game then starts where it was left, as long as Level Shown and Started is 1 and has no wire.", kind: "note", group: "Progress" },
    { id: "showNext", label: "Dots Where the Next Step May Stand", kind: "boolean", group: "Look" },
    { id: "nextColor", label: "Dots", kind: "color", group: "Look", showIf: { showNext: [true] } },
    { id: "wash", label: "Color Spreading from the Player (0–1)", kind: "number", step: 0.05, group: "Look" },
    { id: "washColor", label: "That Color", kind: "color", group: "Look" },
    { id: "pace", label: "Seconds per Step", kind: "number", step: 0.02, group: "Look" },
    { id: "hop", label: "Hop Height", kind: "number", step: 0.02, group: "Look" },
    { id: "fit", label: "Longest Side (0: one unit per square)", kind: "number", step: 0.5, group: "Look" },
    { id: "location", label: "Location", kind: "vector", group: "Look" },
    { id: "pointsOf", label: "Points of a Tile (its name)", kind: "text", group: "Output" },
    { id: "valueOf", label: "Value of a Rule (keys, crate_on_target == crate…)", kind: "text", group: "Output" },
    { id: "timelinesNote", label: "A Timeline wired into Object 1, 2… plays apart for each copy. Name its markers: idle, walk, push, slide, send, arrive, blocked, refused, won for what moves; enter, leave, covered, uncovered, gone for squares.", kind: "note", group: "Look" },
    { id: "keysNote", label: "Arrows, WASD, ZQSD or gamepad · Backspace or U: undo · R: restart · Enter: next level once won · L: choose a level", kind: "note" },
  ],
  evaluate: (inputs, params, ctx) => {
    let s = boardCache.get(ctx.nodeId);
    if (!s) {
      s = {
        group: new THREE.Group(), own: [], key: "", level: null, index: 0, asked: NaN, play: { at: -1, steps: 0, pushes: 0, pieces: [], ground: [], vars: {} }, past: [], doing: null, next: -1, held: new Map(), sun: 0, facing: 0, wonAt: null,
        startedAt: 0, quarter: 0, clock: {}, outbox: [], restartAsked: false, happens: { vars: {}, when: [], show: [] }, made: new Map(), shapes: new Map(), shown: [], leaving: [], now: new Map(), pieces: [], player: null, dots: null,
        id: ctx.nodeId, ran: false, progress: { at: 0, won: {} }, choosing: -1, cards: { key: "", levels: [] },
        cast: new ClipCast((nodeId, steps) => tellMarker(nodeId, steps, true)),
      };
      s.group.userData.nodeId = ctx.nodeId;
      boardCache.set(ctx.nodeId, s);
    }
    const st = s;
    const n = (id: string, fallback: number) => numberInput(undefined, params[id], fallback);
    const { dt, reset } = gameDelta(st.clock, ctx);
    const running = isRunning(ctx);
    const time = ctx.time ?? 0;
    const rules: TileRules = { stepIf: String(params.stepIf ?? ""), wonIf: String(params.wonIf ?? ""), lightTurns: Math.round(n("lightTurns", 0)), shadowLength: Math.max(0, n("shadowLength", 1)), happens: st.happens };
    const levels = String(params.levels ?? "");
    const tiles = String(params.tiles ?? "");
    const happens = String(params.happens ?? "");

    /* The level ------------------------------------------------------------- */
    const asked = Math.max(1, Math.round(numberInput(inputs.level, params.level, 1)));
    if (asked !== st.asked || reset || !running) st.index = asked - 1;
    st.asked = asked;
    const { drafts, errors: unread } = readLevels(levels);
    const count = drafts.length;
    const remember = String(params.remember ?? "").trim();
    if (running && (reset || !st.ran)) {
      st.progress = remember ? readProgress(remember) : { at: 0, won: {} };
      st.choosing = -1;
      if (remember && asked === 1 && !ctx.connectedInputs?.has("level")) st.index = Math.min(st.progress.at, openLevels(drafts, st.progress.won) - 1);
    }
    st.ran = running;
    const wired = Object.keys(inputs).filter((id) => id.startsWith(OBJECT) && inputs[id] instanceof THREE.Object3D).map((id) => Number(id.slice(OBJECT.length)));
    const key = JSON.stringify([levels, tiles, st.index, wired]);
    const restart = () => {
      if (!st.level) return;
      Object.assign(st, { play: firstState(st.level, rules), past: [], doing: null, next: -1, wonAt: null, sun: 0, facing: 2, startedAt: time });
      st.now.clear();
      st.cast.restart();
      showSquares(st, wired);
      st.outbox.push("start");
    };
    const rulesKey = JSON.stringify([rules.stepIf, rules.wonIf, happens, params.valueOf]);
    /** Reads the rules again, and says what is wrong with them. */
    const readRules = (kinds: readonly TileKind[]): string[] => {
      const read = readHappenings(happens, kinds);
      st.happens = rules.happens = read.happens;
      const vars = Object.keys(read.happens.vars);
      return [...read.errors, ...ruleProblems("A Step Is Allowed If", rules.stepIf, kinds, vars), ...ruleProblems("Won If", rules.wonIf, kinds, vars), ...ruleProblems("Value of a Rule", String(params.valueOf ?? ""), kinds, vars)];
    };
    if (st.key !== key) {
      st.key = key;
      const { kinds, errors } = readLegend(tiles);
      const last = Math.max(0, drafts.length - 1);
      const built = drafts.length > 0 ? buildLevel(drafts[Math.min(st.index, last)], kinds) : { level: null, problems: ["There is no level yet"] };
      const missing = kinds.filter((k) => k.object > 0 && !wired.includes(k.object - 1)).map((k) => `Tiles, ${k.name}: nothing is wired into Object ${k.object}`);
      st.level = built.level;
      setNodeIssues(ctx.nodeId, [...errors, ...unread, ...built.problems.map((p) => `Level ${Math.min(st.index, last) + 1}: ${p}`), ...missing, ...readRules(kinds)]);
      build(st, wired, asColor(params.nextColor));
      restart();
    } else if (st.group.userData.rules !== rulesKey && st.level) {
      setNodeIssues(ctx.nodeId, readRules(st.level.kinds));
      restart();
    } else if (reset || !running) restart();
    st.group.userData.rules = rulesKey;
    const level = st.level;
    if (!running) st.outbox = [];
    if (!level) return { geometry: st.group, position: new THREE.Vector3(), light: new THREE.Matrix4(), lightAngle: 0, points: [], steps: 0, shade: 0, value: 0, won: 0, pushes: 0, level: st.index + 1, levels: 0, title: "", hint: "" };

    /* Playing --------------------------------------------------------------- */
    const pace = Math.max(0.02, n("pace", 0.32));
    const free = numberInput(inputs.enabled, undefined, 1) > 0.5 && !(Number(inputs.held) > 0.5);
    const keys = dt > 0 && running && (free || st.choosing >= 0) ? readKeys(st, inputs.move, dt) : null;
    const chooses = params.chooser === true && count > 1;
    const wasChoosing = chooses && st.choosing >= 0;
    if (!chooses) st.choosing = -1;
    else if (keys) {
      const open = openLevels(drafts, st.progress.won);
      const clicked = takeChooserRequest(ctx.nodeId);
      const pick = (to: number) => {
        st.choosing = -1;
        // The level under way is taken up as it was left.
        if (to === st.index && st.wonAt === null) return;
        if (to === st.index) restart();
        else st.index = to;
      };
      if (keys.levels || clicked?.kind === "toggle") st.choosing = wasChoosing ? -1 : Math.min(st.index, open - 1);
      else if (wasChoosing) {
        if (clicked && clicked.level < open) st.choosing = clicked.level;
        if (keys.way !== undefined) st.choosing = moveCursor(st.choosing, keys.way, chooserColumns(count), open);
        if (keys.next || clicked?.kind === "pick") {
          if (clicked?.kind !== "pick" || clicked.level < open) pick(st.choosing);
        } else if (keys.undo) st.choosing = -1;
      }
    }
    // What is pressed on that screen is not for the board, the key that closes it included.
    const pressed = free && !wasChoosing && st.choosing < 0 ? keys : null;
    st.quarter = quarterOf(inputs.view, st.quarter);
    // Up is away from whoever looks, wherever they look from.
    if (pressed?.way !== undefined) st.next = (pressed.way + 4 - st.quarter) % 4;
    /** What the squares gone through so far have to say: to the outputs, and to their own Timelines. */
    const hear = (doing: Doing, reached: number) => {
      const late = doing.cues.filter((c) => c.along + (c.moment === "leave" || c.moment === "uncovered" ? 0.5 : -0.02) > reached);
      for (const c of doing.cues) {
        if (late.includes(c)) continue;
        const tile = level.kinds[c.kind]?.name;
        if (c.heard && tile) st.outbox.push(`${c.moment}_${tile}`);
        st.now.set(squareKey(c.cell, c.kind), [c.moment]);
        if (c.becomes !== c.kind) turnSquare(st, wired, c.cell, c.becomes);
        const path = c.who === "player" ? doing.path : doing.pushedPath;
        const [here, next] = [path[c.along], path[c.along + 1]];
        if (c.moment !== "enter" && c.moment !== "covered") continue;
        const who = c.who === "player" ? "player" : `piece${doing.pushed}`;
        if (next) st.now.set(who, [next.by === "send" ? "send" : "slide"]);
        else if (here?.by === "send") st.now.set(who, ["arrive"]);
      }
      doing.cues = late;
    };
    if (st.doing && dt > 0) {
      const doing = st.doing;
      doing.t += dt / (pace * (doing.kind === "blocked" ? 0.6 : doing.kind === "refused" ? 1.6 : lengthOf(doing)));
      hear(doing, doing.t >= 1 ? Infinity : reachOf(doing) * smooth(doing.t));
      if (doing.t >= 1) {
        st.doing = null;
        if (st.wonAt !== null && doing.kind === "walk") for (const id of ["player", ...st.pieces.map((_, i) => `piece${i}`), ...st.shown.map((kind, cell) => squareKey(cell, kind))]) st.now.set(id, ["won"]);
      }
    }
    const asksRestart = Number(inputs.restart) > 0.5;
    if (pressed?.restart || (asksRestart && !st.restartAsked && dt > 0)) restart();
    else if (pressed?.undo && !st.doing && st.past.length > 0) {
      const from = st.play;
      st.play = st.past.pop()!;
      st.wonAt = null;
      st.next = -1;
      st.doing = { kind: "undo", t: 0, way: -1, pushed: -1, from, path: [], pushedPath: [], cues: [] };
      showSquares(st, wired);
      st.outbox.push("undo");
    } else if (!st.doing && st.next >= 0 && st.play.at >= 0 && st.wonAt === null) {
      const way = st.next;
      st.next = -1;
      const from = st.play;
      const step = stepBoard(level, rules, from, way);
      st.facing = way;
      st.doing = { kind: step.result, t: 0, way, pushed: step.pushed, from, path: step.path, pushedPath: step.pushedPath, cues: step.cues };
      st.now.set("player", step.result !== "walk" ? [step.result] : step.pushed >= 0 ? ["push", "walk"] : ["walk"]);
      if (step.result === "walk" && step.pushed >= 0) st.now.set(`piece${step.pushed}`, ["push"]);
      if (step.result === "walk") {
        st.past.push(from);
        st.play = step.state;
        st.outbox.push("step");
        if (step.pushed >= 0) st.outbox.push("push");
        for (const by of ["slide", "send"] as const) if ([...step.path, ...step.pushedPath].some((m) => m.by === by)) st.outbox.push(by);
        if (isWon(level, rules, step.state)) {
          st.wonAt = time + pace * lengthOf(st.doing);
          const won = levelKey(level, st.index);
          st.progress = { ...st.progress, won: { ...st.progress.won, [won]: Math.min(st.progress.won[won] ?? Infinity, step.state.steps) } };
          if (remember) writeProgress(remember, st.progress);
        }
      } else st.outbox.push(step.result);
    }
    if (!wasChoosing && st.choosing < 0 && st.wonAt !== null && params.afterWin !== "stay" && st.index + 1 < count && dt > 0 && (time - st.wonAt > Math.max(0, n("nextAfter", 4)) || (pressed?.next && time > st.wonAt))) st.index++;
    if (dt > 0) st.restartAsked = asksRestart;
    if (dt > 0 && running) {
      const at = st.wonAt !== null && params.afterWin !== "stay" ? Math.min(st.index + 1, count - 1) : st.index;
      if (at !== st.progress.at) {
        st.progress = { ...st.progress, at };
        if (remember) writeProgress(remember, st.progress);
      }
    }
    if (!chooses || !running) withdrawChooser(ctx.nodeId);
    else publishChooser(ctx.nodeId, { cursor: st.choosing, index: Math.min(st.index, count - 1), columns: chooserColumns(count), levels: cardsOf(st, drafts, levels, tiles) });
    // Said once, by the view that plays: one that only watches has nothing new to say.
    const said = new Set(dt > 0 ? st.outbox.splice(0) : []);
    const happened: Record<string, number> = {};
    for (const [event, port] of Object.entries(HAPPENED)) happened[port.id] = said.has(event) ? 1 : 0;
    for (const { id } of happeningPorts(happens)) happened[id] = id.startsWith(VAR) ? st.play.vars[id.slice(VAR.length)] ?? 0 : said.has(id.slice(ON.length)) ? 1 : 0;

    /* Drawing --------------------------------------------------------------- */
    const at = (cell: number, y = 0) => new THREE.Vector3((cell % level.width) - (level.width - 1) / 2, y, Math.floor(cell / level.width) - (level.depth - 1) / 2);
    const fit = Math.max(0, n("fit", 0));
    const scale = fit > 0 ? fit / Math.max(level.width, level.depth) : 1;
    st.group.position.copy(params.location instanceof THREE.Vector3 ? params.location : new THREE.Vector3(Number((params.location as { x?: number })?.x) || 0, Number((params.location as { y?: number })?.y) || 0, Number((params.location as { z?: number })?.z) || 0));
    st.group.scale.setScalar(scale);

    const d = st.doing;
    const k = d ? smooth(Math.min(1, d.t)) : 1;
    // Out and back: a step that is not to be.
    const lean = d && (d.kind === "refused" || d.kind === "blocked") ? Math.sin(Math.PI * Math.min(1, d.t)) * (d.kind === "refused" ? 0.34 : 0.1) : 0;
    const moving = d && (d.kind === "walk" || d.kind === "undo") ? d : null;
    const wanted = moving ? moving.from.steps + (st.play.steps - moving.from.steps) * k : st.play.steps + (d?.kind === "refused" ? lean : 0);
    st.sun = wanted;

    /** On the squares as they are seen: those of a step still being taken come when it is. */
    const seen = d?.kind === "walk" ? d.from : st.play;
    const scope = boardScope(level, rules, seen);
    const dress = (key: string, holder: THREE.Object3D, kind: TileKind, busy: boolean) => {
      const source = inputs[`${OBJECT}${kind.object - 1}`];
      if (kind.object <= 0 || !(source instanceof THREE.Object3D)) return;
      const rest = [...st.happens.show.filter((r) => r.tile === kind.name && (r.if === "" || isTrue(r.if, scope))).map((r) => r.sequence), "idle"];
      st.cast.show(key, holder, source, { now: st.now.get(key), busy, rest }, ctx);
    };
    const won = st.wonAt !== null && !d;
    const wash = Math.max(0, Math.min(1, numberInput(inputs.wash, params.wash, 0)));
    const washColor = asColor(params.washColor);
    const reach = Math.hypot(level.width, level.depth);
    const centre = at(Math.max(0, st.play.at));
    for (const f of [...st.shown.flatMap((kind, cell) => st.made.get(squareKey(cell, kind)) ?? []), ...st.leaving]) {
      dress(f.key, f.holder, level.kinds[f.kind], won);
      f.material?.color.set(level.kinds[f.kind].color).lerp(washColor, smooth(Math.max(0, Math.min(1, wash * (reach + 2) - at(f.cell).distanceTo(centre)))));
    }
    const far = d && d.kind === "walk" ? reachOf(d) * k : 0;
    /** Somewhere along the squares gone through: from one to the next, or out of one and into another. */
    const along = (path: TileMove[]): { place: THREE.Vector3; size: number } => {
      const i = Math.min(path.length - 1, Math.floor(far) + 1);
      const part = Math.max(0, Math.min(1, far - (i - 1)));
      const [a, b] = [at(path[i - 1].cell), at(path[i].cell)];
      return path[i].by === "send" ? { place: part < 0.5 ? a : b, size: Math.max(0.001, Math.abs(1 - 2 * part)) } : { place: a.lerp(b, part), size: 1 };
    };
    st.pieces.forEach((holder, i) => {
      holder.position.copy(at(st.play.pieces[i]));
      holder.scale.setScalar(1);
      if (d?.kind === "walk" && d.pushed === i) {
        const { place, size } = along(d.pushedPath);
        holder.position.copy(place);
        holder.scale.setScalar(size);
      } else if (d?.kind === "undo") holder.position.lerpVectors(at(d.from.pieces[i]), at(st.play.pieces[i]), k);
      else if (d?.pushed === i) holder.position.addScaledVector(new THREE.Vector3(WAYS[d.way].x, 0, WAYS[d.way].z), lean * 0.5);
      dress(`piece${i}`, holder, level.kinds[level.pieces[i].kind], won || d?.pushed === i);
    });
    let position = new THREE.Vector3();
    if (st.player && st.play.at >= 0) {
      position.copy(at(st.play.at));
      let squash = 1 + (d ? 0 : 0.015 * Math.sin(time * 2.6));
      let size = 1;
      if (moving) {
        if (moving.kind === "undo") position.lerpVectors(at(moving.from.at), at(st.play.at), k);
        else ({ place: position, size } = along(moving.path));
        // One hop, then the floor does the rest.
        const hop = moving.kind === "undo" ? moving.t : Math.min(1, far);
        const air = Math.sin(Math.PI * Math.min(1, hop));
        position.y = air * Math.max(0, n("hop", 0.18)) * (moving.pushed >= 0 ? 0.2 : 1);
        squash = 1 + 0.12 * Math.sin(2 * Math.PI * Math.min(1, hop));
      } else if (d) position.addScaledVector(new THREE.Vector3(WAYS[d.way].x, 0, WAYS[d.way].z), lean);
      st.player.position.copy(position);
      const turn = Math.PI - (st.facing * Math.PI) / 2;
      st.player.rotation.y = dt > 0 ? turnTo(st.player.rotation.y, turn, 1 - Math.exp(-16 * dt)) : running ? st.player.rotation.y : turn;
      st.player.scale.set(1 / Math.sqrt(squash), squash, 1 / Math.sqrt(squash)).multiplyScalar(size);
      dress("player", st.player, level.kinds[level.player], won || moving?.kind === "walk");
    }
    st.now.clear();
    st.cast.settle();
    st.leaving = st.leaving.filter((q) => {
      if (st.cast.acting(q.key)) return true;
      if (!onBoard(st, q)) q.holder.removeFromParent();
      return false;
    });
    if (st.dots) {
      const show = params.showNext !== false && rules.stepIf.trim() !== "" && st.wonAt === null && st.play.at >= 0;
      st.dots.visible = show;
      (st.dots.material as THREE.MeshBasicMaterial).color.copy(asColor(params.nextColor));
      // They come up once the step is taken.
      const grown = moving ? smooth(Math.max(0, moving.t * 2 - 1)) : 1;
      if (show) {
        const m = new THREE.Matrix4();
        st.play.ground.forEach((g, cell) => {
          const next = { ...st.play, at: cell, steps: st.play.steps + 1 };
          const on = g >= 0 && !st.play.pieces.includes(cell) && isTrue(rules.stepIf, boardScope(level, rules, next));
          const size = on ? grown : 0;
          st.dots!.setMatrixAt(cell, m.makeScale(size, 1, size).setPosition(at(cell, 0.012)));
        });
        st.dots.instanceMatrix.needsUpdate = true;
      }
    }

    const angle = (Math.PI / 2) * (level.light + rules.lightTurns * st.sun);
    const from = new THREE.Vector3(-Math.sin(angle), 1 / Math.max(0.05, rules.shadowLength), Math.cos(angle)).normalize().multiplyScalar(14).add(st.group.position);
    const world = (v: THREE.Vector3) => v.clone().multiplyScalar(scale).add(st.group.position);
    const of = String(params.pointsOf ?? "").trim().toLowerCase();
    const points = [
      ...st.play.ground.flatMap((g, cell) => (level.kinds[g]?.name === of ? [world(at(cell))] : [])),
      ...st.play.pieces.flatMap((cell, i) => (level.kinds[level.pieces[i].kind].name === of ? [world(at(cell))] : [])),
    ];
    return {
      geometry: st.group, position: world(position), light: new THREE.Matrix4().setPosition(from), lightAngle: angle, points, steps: st.play.steps, shade: st.play.at >= 0 && isShaded(level, rules, st.play) ? 1 : 0,
      value: String(params.valueOf ?? "").trim() ? evalExpr(String(params.valueOf), scope) : 0, won: won ? 1 : 0, pushes: st.play.pushes, level: st.index + 1, levels: count, title: level.name, hint: level.hint, ...happened,
    };
  },
};

/** What the screen shows of each level, made again when one is won or the board is repainted. */
function cardsOf(s: BoardState, drafts: readonly LevelDraft[], levels: string, tiles: string): ChooserLevel[] {
  const key = JSON.stringify([levels, tiles, s.progress.won]);
  if (s.cards.key !== key) {
    const { kinds } = readLegend(tiles);
    const open = openLevels(drafts, s.progress.won);
    s.cards = { key, levels: drafts.map((d, i) => ({ name: d.name, open: i < open, best: s.progress.won[levelKey(d, i)] ?? null, plan: levelPlan(d.rows, kinds) })) };
  }
  return s.cards.levels;
}

const squareKey = (cell: number, kind: number) => `${cell}:${kind}`;
const onBoard = (s: BoardState, q: Square) => (s.made.get(squareKey(q.cell, s.shown[q.cell])) ?? []).includes(q);

/** A holder in which a wired object or a plain shape stands. */
function hold(s: BoardState, wired: readonly number[], kind: TileKind): THREE.Object3D {
  const holder = new THREE.Group();
  if (kind.object <= 0 || !wired.includes(kind.object - 1)) {
    if (!s.shapes.has(kind)) s.shapes.set(kind, simpleShape(kind, s.own));
    holder.add(s.shapes.get(kind)!.clone());
  }
  s.group.add(holder);
  return holder;
}

function makeSquare(s: BoardState, wired: readonly number[], cell: number, index: number): Square[] {
  const { kinds, width, depth } = s.level!;
  const one = (kind: number, key: string): Square => {
    const holder = hold(s, wired, kinds[kind]);
    holder.position.set((cell % width) - (width - 1) / 2, 0, Math.floor(cell / width) - (depth - 1) / 2);
    const mesh = holder.children[0];
    let material: THREE.MeshStandardMaterial | null = null;
    // Each square of floor changes colour in its own time.
    if (kinds[kind].role === "floor" && mesh instanceof THREE.Mesh && mesh.material instanceof THREE.MeshStandardMaterial) {
      mesh.material = material = mesh.material.clone();
      s.own.push(material!);
    }
    return { holder, kind, cell, material, key };
  };
  const chosen = kinds.findIndex((k) => k.role === "floor" && k.symbol === kinds[index].on);
  const under = chosen >= 0 ? chosen : kinds.findIndex((k) => k.role === "floor");
  const key = squareKey(cell, index);
  // A mark is something on the floor, not instead of it.
  return [one(index, key), ...(kinds[index].role === "mark" && under >= 0 ? [one(under, `${key}:under`)] : [])];
}

/** Shows another kind of floor on a square; what was there leaves, once its Timeline has played "gone". */
function turnSquare(s: BoardState, wired: readonly number[], cell: number, kind: number, atOnce = false): void {
  const before = s.shown[cell];
  if (before === kind && s.made.has(squareKey(cell, kind))) return;
  const old = s.made.get(squareKey(cell, before)) ?? [];
  s.shown[cell] = kind;
  if (kind >= 0) {
    const key = squareKey(cell, kind);
    if (!s.made.has(key)) s.made.set(key, makeSquare(s, wired, cell, kind));
    for (const q of s.made.get(key)!) {
      s.group.add(q.holder);
      s.leaving = s.leaving.filter((l) => l !== q);
      s.cast.restart(q.key);
    }
  }
  for (const q of old) {
    const [main] = old;
    if (atOnce || q !== main || s.level!.kinds[q.kind].object <= 0) q.holder.removeFromParent();
    else {
      s.now.set(q.key, ["gone"]);
      s.leaving.push(q);
    }
  }
}

/** Every square as the rules have it, at once. */
function showSquares(s: BoardState, wired: readonly number[]): void {
  s.leaving.splice(0).forEach((q) => onBoard(s, q) || q.holder.removeFromParent());
  s.play.ground.forEach((kind, cell) => turnSquare(s, wired, cell, kind, true));
}

/** The objects of a level: a holder for each piece and the player. Its squares are made as they are shown. */
function build(s: BoardState, wired: readonly number[], dots: THREE.Color): void {
  s.own.splice(0).forEach((o) => o.dispose());
  s.cast.dispose();
  s.group.clear();
  s.made.clear();
  s.shapes.clear();
  Object.assign(s, { shown: [], leaving: [], pieces: [], player: null, dots: null });
  const level = s.level;
  if (!level) return;
  s.pieces = level.pieces.map((p) => hold(s, wired, level.kinds[p.kind]));
  if (level.start >= 0) s.player = hold(s, wired, level.kinds[level.player]);
  const disc = new THREE.CircleGeometry(0.075, 24).rotateX(-Math.PI / 2);
  const ink = new THREE.MeshBasicMaterial({ color: dots, transparent: true, opacity: 0.7, depthWrite: false });
  s.dots = new THREE.InstancedMesh(disc, ink, level.width * level.depth);
  s.dots.frustumCulled = false;
  s.dots.raycast = () => {};
  s.dots.instanceMatrix.array.fill(0);
  s.own.push(disc, ink, s.dots);
  s.group.add(s.dots);
}

/** How many quarters a view is turned by. It is not in two minds at 45°: the last answer holds a little beyond. */
function quarterOf(view: unknown, before: number): number {
  let yaw = NaN;
  if (typeof view === "number") yaw = view;
  else {
    const matrix = view instanceof THREE.Matrix4 ? view : view instanceof THREE.Object3D ? view.matrix : null;
    // Straight above, it is the top of the picture that says where up is.
    if (matrix) {
      const [back, up] = [new THREE.Vector3().setFromMatrixColumn(matrix, 2), new THREE.Vector3().setFromMatrixColumn(matrix, 1)];
      const flat = Math.hypot(back.x, back.z) > 0.05 ? back : up.negate();
      yaw = Math.atan2(flat.x, flat.z);
    }
  }
  if (!Number.isFinite(yaw)) return 0;
  const off = yaw - (before * Math.PI) / 2;
  if (Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < THREE.MathUtils.degToRad(52)) return before;
  return ((Math.round(yaw / (Math.PI / 2)) % 4) + 4) % 4;
}

/** What was just asked for; a way held down asks again after a moment. */
function readKeys(s: BoardState, move: unknown, dt: number): { way?: number; undo: boolean; restart: boolean; next: boolean; levels: boolean } {
  const pad = getGamepadSnapshot(0);
  const v = move as { x?: number; y?: number; z?: number } | undefined;
  const x = (Number(v?.x) || 0) + axisValue(pad, 0);
  const z = (Number(v?.z) || 0) + axisValue(pad, 1);
  const main = Math.max(Math.abs(x), Math.abs(z)) > 0.55 ? (Math.abs(x) > Math.abs(z) ? (x > 0 ? 1 : 3) : z > 0 ? 2 : 0) : -1;
  const button = { 0: "dpadUp", 1: "dpadRight", 2: "dpadDown", 3: "dpadLeft", undo: "b", restart: "y", next: "a", levels: "start" } as const;
  const asks = (id: keyof typeof button) => {
    const down = KEYS[id].some(isKeyPressed) || buttonValue(pad, button[id]) > 0.5 || String(main) === String(id);
    const before = s.held.get(String(id));
    if (!down) {
      s.held.delete(String(id));
      return false;
    }
    const held = before === undefined ? 0 : before + dt;
    const again = before !== undefined && id !== "restart" && id !== "next" && id !== "levels" && held > 0.38;
    s.held.set(String(id), again ? 0.38 - 0.16 : held);
    return before === undefined || again;
  };
  const way = ([0, 1, 2, 3] as const).filter(asks)[0];
  return { way, undo: asks("undo"), restart: asks("restart"), next: asks("next"), levels: asks("levels") };
}

export const GAME_TILE_NODES: NodeDefinition[] = [TILE_BOARD_NODE];
