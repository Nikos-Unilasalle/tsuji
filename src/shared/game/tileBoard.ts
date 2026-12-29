import { compileExpr, evalExpr, isTrue, type ExprScope } from "./storyExpr";
import { readCards } from "./cards/cards";
import { TILE_CARDS, type TileMotion, type TileRole } from "./cards/tileCards";
import { TILE_EVENT_CARDS, type TileMoment } from "./cards/tileEventCards";

/**
 * A board of squares played one step at a time, apart from anything drawn. What the squares are is a legend, what may be
 * done is two conditions written by the author: nothing here knows which game it is.
 */

/** The four ways a step, a shadow or a push can go. */
export const WAYS = [
  { x: 0, z: -1, name: "north", arrow: "↑" },
  { x: 1, z: 0, name: "east", arrow: "→" },
  { x: 0, z: 1, name: "south", arrow: "↓" },
  { x: -1, z: 0, name: "west", arrow: "←" },
] as const;
export const MAX_SIDE = 24;

export interface TileKind {
  symbol: string;
  /** As the rules call it. */
  name: string;
  role: TileRole;
  height: number;
  color: string;
  /** Which wired object it looks like, from 1; 0 for a simple shape. */
  object: number;
  on: string;
  /** Slides whoever comes onto it on, or sends them to another square. */
  motion: TileMotion;
  /** The name of the tile it sends to; empty for the next of its own kind. */
  to: string;
}

const slug = (name: string) => name.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "_");

export function readLegend(text: string): { kinds: TileKind[]; errors: string[] } {
  const kinds: TileKind[] = [];
  const errors: string[] = [];
  for (const c of readCards(TILE_CARDS, text)) {
    if (c.comment) continue;
    if (!c.kind) errors.push(`Tiles, line ${c.line + 1}: "${c.text}" is not a tile`);
    else if (kinds.some((k) => k.symbol === c.values.symbol)) errors.push(`Tiles: two of them are drawn "${c.values.symbol}"`);
    else kinds.push({ ...(c.values as unknown as TileKind), name: slug(String(c.values.name)), to: slug(String(c.values.to)) });
  }
  for (const k of kinds) if (k.to && !kinds.some((t) => t.name === k.to && isGround(t))) errors.push(`Tiles, ${k.name}: no floor is called "${k.to}"`);
  return { kinds, errors };
}

const isGround = (k: TileKind) => k.role === "floor" || k.role === "mark";

/* What happens ---------------------------------------------------------------- */

export interface TileHappening {
  moment: TileMoment;
  tile: string;
  if: string;
  set: { name: string; to: string }[];
  /** The name of the tile the square turns into; empty when it stays. */
  becomes: string;
}

export interface TileHappenings {
  /** The board's own numbers, as they start. */
  vars: Readonly<Record<string, number>>;
  when: TileHappening[];
  show: { tile: string; sequence: string; if: string }[];
}

export function readHappenings(text: string, kinds: readonly TileKind[]): { happens: TileHappenings; errors: string[] } {
  const vars: Record<string, number> = {};
  const happens: TileHappenings = { vars, when: [], show: [] };
  const errors: string[] = [];
  const cards = readCards(TILE_EVENT_CARDS, text).filter((c) => !c.comment);
  const at = (line: number) => `What Happens, line ${line + 1}`;
  for (const { kind, values: v, line } of cards) {
    if (kind?.id !== "var") continue;
    const name = String(v.name);
    if (ruleNames(kinds).includes(name)) errors.push(`${at(line)}: "${name}" already means something on this board`);
    else vars[name] = Number(v.value) || 0;
  }
  const names = Object.keys(vars);
  for (const { kind, values: v, line, text: said } of cards) {
    if (!kind) errors.push(`${at(line)}: "${said}" is not understood`);
    if (!kind || kind.id === "var") continue;
    const tile = String(v.tile);
    if (!kinds.some((k) => k.name === tile)) errors.push(`${at(line)}: no tile is called "${tile}"`);
    errors.push(...ruleProblems(at(line), String(v.if), kinds, names));
    if (kind.id === "show") {
      happens.show.push({ tile, sequence: String(v.sequence), if: String(v.if) });
      continue;
    }
    const set: TileHappening["set"] = [];
    for (const part of String(v.set).split(";").map((p) => p.trim()).filter(Boolean)) {
      const m = part.match(/^([\p{L}_][\p{L}\p{N}_]*)\s*=(?!=)\s*(.+)$/u);
      const name = m?.[1].toLowerCase() ?? "";
      if (!m) errors.push(`${at(line)}: "${part}" is not a change, such as keys = keys + 1`);
      else if (!names.includes(name)) errors.push(`${at(line)}: there is no variable called "${name}"`);
      else {
        const wrong = ruleProblems(at(line), m[2], kinds, names);
        errors.push(...wrong);
        if (wrong.length === 0) set.push({ name, to: m[2] });
      }
    }
    const becomes = String(v.becomes);
    if (becomes && !kinds.some((k) => k.name === becomes && (isGround(k) || k.role === "gap"))) errors.push(`${at(line)}: no floor or gap is called "${becomes}"`);
    happens.when.push({ moment: v.moment as TileMoment, tile, if: String(v.if), set, becomes });
  }
  return { happens, errors };
}

/* Levels as text -------------------------------------------------------------- */

/** A level while it is being drawn: one character per square. */
export interface LevelDraft {
  name: string;
  hint: string;
  /** Where shadows fall before the first step: an index into WAYS. */
  light: number;
  rows: string[];
}

export function readLevels(text: string): { drafts: LevelDraft[]; errors: string[] } {
  const drafts: LevelDraft[] = [];
  const errors: string[] = [];
  text.split("\n").forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith("//")) return;
    if (line.startsWith("==") || drafts.length === 0) drafts.push({ name: "", hint: "", light: 0, rows: [] });
    const level = drafts[drafts.length - 1];
    const word = line.match(/^(hint|shadows)(?:\s+(.*))?$/);
    if (line.startsWith("==")) level.name = line.replace(/^=+\s*/, "");
    else if (word?.[1] === "hint") level.hint = word[2] ?? "";
    else if (word) {
      level.light = WAYS.findIndex((w) => w.name === word[2]);
      if (level.light < 0) {
        level.light = 0;
        errors.push(`Levels, line ${i + 1}: shadows fall north, east, south or west`);
      }
    } else level.rows.push(line.replace(/\s/g, ""));
  });
  return { drafts, errors };
}

export function writeLevels(drafts: readonly LevelDraft[]): string {
  return drafts
    .map((d) => [`== ${d.name}`, ...(d.hint ? [`hint ${d.hint}`] : []), ...(d.light ? [`shadows ${WAYS[d.light].name}`] : []), ...d.rows].join("\n"))
    .join("\n\n") + "\n";
}

export interface TileLevel {
  name: string;
  hint: string;
  light: number;
  width: number;
  depth: number;
  kinds: readonly TileKind[];
  /** The kind of floor of each square, -1 where there is none. */
  ground: number[];
  /** Where the player starts, -1 on a board nobody walks. */
  start: number;
  player: number;
  /** Walls and blocks. */
  pieces: { cell: number; kind: number }[];
}

export function buildLevel(draft: LevelDraft, kinds: readonly TileKind[]): { level: TileLevel | null; problems: string[] } {
  const rows = draft.rows.map((r) => [...r]);
  const depth = rows.length;
  const width = Math.max(0, ...rows.map((r) => r.length));
  if (depth === 0) return { level: null, problems: ["It has no squares yet"] };
  if (depth > MAX_SIDE || width > MAX_SIDE) return { level: null, problems: [`It is larger than ${MAX_SIDE} × ${MAX_SIDE}`] };
  const problems = new Set<string>();
  const floor = kinds.findIndex((k) => k.role === "floor");
  const under = (k: TileKind) => {
    const on = kinds.findIndex((o) => o.symbol === k.on && (o.role === "floor" || o.role === "mark"));
    return on >= 0 ? on : floor;
  };
  const level: TileLevel = { name: draft.name, hint: draft.hint, light: draft.light, width, depth, kinds, ground: [], start: -1, player: -1, pieces: [] };
  for (let cell = 0; cell < width * depth; cell++) {
    const symbol = rows[Math.floor(cell / width)][cell % width];
    const i = kinds.findIndex((k) => k.symbol === symbol);
    if (i < 0) {
      if (symbol !== undefined) problems.add(`Nothing in Tiles is drawn "${symbol}"`);
      level.ground.push(-1);
      continue;
    }
    const kind = kinds[i];
    level.ground.push(kind.role === "gap" ? -1 : kind.role === "floor" || kind.role === "mark" ? i : under(kind));
    if (kind.role === "wall" || kind.role === "block") level.pieces.push({ cell, kind: i });
    if (kind.role === "player") {
      if (level.start >= 0) problems.add("It has several players");
      else Object.assign(level, { start: cell, player: i });
    }
  }
  return { level, problems: [...problems] };
}

/* Rules --------------------------------------------------------------------- */

export interface TileRules {
  /** What must be true of the square stepped on, once the step is taken. Empty: any will do. */
  stepIf: string;
  wonIf: string;
  /** Quarter turns the light makes at each step. */
  lightTurns: number;
  /** How far a shadow goes, in squares per square of height. */
  shadowLength: number;
  happens?: TileHappenings;
}

export interface TileState {
  at: number;
  steps: number;
  pushes: number;
  /** Where each piece stands, in the level's order. */
  pieces: readonly number[];
  /** The kind of floor of each square, as it has become. */
  ground: readonly number[];
  vars: Readonly<Record<string, number>>;
}

export const firstState = (level: TileLevel, rules?: TileRules): TileState => ({
  at: level.start, steps: 0, pushes: 0, pieces: level.pieces.map((p) => p.cell), ground: level.ground, vars: rules?.happens?.vars ?? {},
});

/** Where shadows fall after so many steps: an index into WAYS. */
export const shadowWay = (level: TileLevel, rules: TileRules, steps: number): number => (((level.light + Math.round(rules.lightTurns) * steps) % 4) + 4) % 4;

export function isShaded(level: TileLevel, rules: TileRules, state: TileState, cell = state.at, steps = state.steps): boolean {
  const { x, z } = WAYS[shadowWay(level, rules, steps)];
  return state.pieces.some((p, i) => {
    const dx = (cell % level.width) - (p % level.width);
    const dz = Math.floor(cell / level.width) - Math.floor(p / level.width);
    const far = dx * x + dz * z;
    return (x === 0 ? dx === 0 : dz === 0) && far >= 1 && far <= level.kinds[level.pieces[i].kind].height * rules.shadowLength + 1e-6;
  });
}

/** What the rules can speak of, in this state. */
export function boardScope(level: TileLevel, rules: TileRules, state: TileState): ExprScope {
  const underfoot = level.kinds[state.ground[state.at]]?.name;
  const get = (raw: string): number => {
    const name = raw.toLowerCase();
    if (name in state.vars) return state.vars[name];
    switch (name) {
      case "steps": return state.steps;
      case "pushes": return state.pushes;
      case "column": return (state.at % level.width) + 1;
      case "row": return Math.floor(state.at / level.width) + 1;
      case "shade": return isShaded(level, rules, state) ? 1 : 0;
    }
    if (name.startsWith("on_")) return underfoot === name.slice(3) ? 1 : 0;
    const cut = name.indexOf("_on_");
    const piece = cut < 0 ? name : name.slice(0, cut);
    const ground = cut < 0 ? null : name.slice(cut + 4);
    let count = 0;
    state.pieces.forEach((cell, i) => {
      if (level.kinds[level.pieces[i].kind].name === piece && (ground === null || level.kinds[state.ground[cell]]?.name === ground)) count++;
    });
    if (count === 0 && ground === null) state.ground.forEach((g) => (count += level.kinds[g]?.name === piece ? 1 : 0));
    return count;
  };
  return { get, event: () => false, seen: () => false };
}

/** Names a rule may use, for the panel and for telling a typing mistake. */
export function ruleNames(kinds: readonly TileKind[]): string[] {
  const floors = [...new Set(kinds.filter((k) => k.role === "floor" || k.role === "mark").map((k) => k.name))];
  const pieces = [...new Set(kinds.filter((k) => k.role === "wall" || k.role === "block").map((k) => k.name))];
  return ["steps", "pushes", "column", "row", "shade", ...floors.map((f) => `on_${f}`), ...floors, ...pieces, ...pieces.flatMap((p) => floors.map((f) => `${p}_on_${f}`))];
}

export function ruleProblems(label: string, rule: string, kinds: readonly TileKind[], vars: readonly string[] = []): string[] {
  try {
    compileExpr(rule);
  } catch (e) {
    return [`${label}: ${(e as Error).message}`];
  }
  const known = new Set([...ruleNames(kinds), ...vars]);
  const used = rule.replace(/"[^"]*"/g, "").match(/[\p{L}_][\p{L}\p{N}_.-]*(?!\s*\(|[\p{L}\p{N}_.-])/gu) ?? [];
  return [...new Set(used)].filter((n) => !known.has(n.toLowerCase())).map((n) => `${label}: nothing is called "${n}"`);
}

const holds = (rule: string, level: TileLevel, rules: TileRules, state: TileState) => isTrue(rule, boardScope(level, rules, state));
export const isWon = (level: TileLevel, rules: TileRules, state: TileState): boolean => state.at >= 0 && rules.wonIf.trim() !== "" && holds(rules.wonIf, level, rules, state);

/* Playing ------------------------------------------------------------------- */

function neighbour(level: TileLevel, state: Pick<TileState, "ground">, cell: number, way: number): number {
  const x = (cell % level.width) + WAYS[way].x;
  const z = Math.floor(cell / level.width) + WAYS[way].z;
  if (cell < 0 || x < 0 || z < 0 || x >= level.width || z >= level.depth) return -1;
  const next = z * level.width + x;
  return state.ground[next] >= 0 ? next : -1;
}

/** How one gets from a square to the next. */
export interface TileMove {
  cell: number;
  by: "step" | "slide" | "send";
}

/** Something a square has been through, for whoever shows it: `along` counts squares from the start of the step. */
export interface TileCue {
  along: number;
  /** Who is on their way: the player, or the piece pushed. */
  who: "player" | "piece";
  moment: TileMoment;
  cell: number;
  /** The kind of the square at that moment, and what it is from then on. */
  kind: number;
  becomes: number;
  /** Whether a line of What Happens was about it. */
  heard: boolean;
}

export interface TileStep {
  /** `refused`: there is room, but the author's rule says no. */
  result: "walk" | "refused" | "blocked";
  state: TileState;
  /** The piece pushed, or that would have been. */
  pushed: number;
  /** The squares gone through, the first being where one was. */
  path: TileMove[];
  /** The same for the piece pushed. */
  pushedPath: TileMove[];
  cues: TileCue[];
}

export function stepBoard(level: TileLevel, rules: TileRules, before: TileState, way: number): TileStep {
  const none = { state: before, path: [], pushedPath: [], cues: [] };
  const first = neighbour(level, before, before.at, way);
  if (first < 0) return { ...none, result: "blocked", pushed: -1 };
  const pushed = before.pieces.indexOf(first);
  let state: TileState = { ...before, steps: before.steps + 1, pushes: before.pushes + (pushed >= 0 ? 1 : 0) };
  const cues: TileCue[] = [];
  const kindAt = (cell: number) => level.kinds[state.ground[cell]] as TileKind | undefined;

  const happen = (who: TileCue["who"], moment: TileMoment, cell: number, along: number) => {
    const kind = state.ground[cell];
    const tile = level.kinds[kind]?.name;
    let heard = false;
    for (const h of rules.happens?.when ?? []) {
      if (h.moment !== moment || h.tile !== tile || (h.if.trim() && !holds(h.if, level, rules, state))) continue;
      heard = true;
      for (const { name, to } of h.set) state = { ...state, vars: { ...state.vars, [name]: Number(evalExpr(to, boardScope(level, rules, state))) || 0 } };
      if (!h.becomes) continue;
      const next = level.kinds.findIndex((k) => k.name === h.becomes && (isGround(k) || k.role === "gap"));
      if (next >= 0) state = { ...state, ground: state.ground.map((g, i) => (i !== cell ? g : level.kinds[next].role === "gap" ? -1 : next)) };
    }
    cues.push({ who, moment, cell, along, kind, becomes: state.ground[cell], heard });
  };

  /** Goes on from the first square for as long as the floor carries it: down the ice, then through to where it is sent. */
  const travel = (who: TileCue["who"], from: number, to: number, put: (cell: number) => TileState, allowed: () => boolean): TileMove[] => {
    const path: TileMove[] = [{ cell: from, by: "step" }];
    const [enter, leave] = who === "player" ? (["enter", "leave"] as const) : (["covered", "uncovered"] as const);
    const go = (cell: number, by: TileMove["by"]): TileKind | null => {
      const last = path[path.length - 1].cell;
      const was = state;
      state = put(cell);
      if (!allowed()) {
        state = was;
        return null;
      }
      happen(who, leave, last, path.length - 1);
      const kind = kindAt(cell)!;
      path.push({ cell, by });
      happen(who, enter, cell, path.length - 1);
      return kind;
    };
    let on = go(to, "step");
    while (on?.motion === "slide") {
      const next = neighbour(level, state, path[path.length - 1].cell, way);
      if (next < 0 || next === state.at || state.pieces.includes(next)) break;
      on = go(next, "slide");
    }
    if (on?.motion === "send") {
      const here = path[path.length - 1].cell;
      const wanted = on.to || on.name;
      const size = state.ground.length;
      for (let i = 1; i < size; i++) {
        const cell = (here + i) % size;
        if (kindAt(cell)?.name !== wanted) continue;
        if (cell !== state.at && !state.pieces.includes(cell)) go(cell, "send");
        break;
      }
    }
    return path;
  };

  let pushedPath: TileMove[] = [];
  if (pushed >= 0) {
    const beyond = neighbour(level, before, first, way);
    if (level.kinds[level.pieces[pushed].kind].role !== "block" || beyond < 0 || before.pieces.includes(beyond)) return { ...none, result: "blocked", pushed: -1 };
    pushedPath = travel("piece", first, beyond, (cell) => ({ ...state, pieces: state.pieces.map((p, i) => (i === pushed ? cell : p)) }), () => true);
  }
  const path = travel("player", before.at, first, (cell) => ({ ...state, at: cell }), () => rules.stepIf.trim() === "" || holds(rules.stepIf, level, rules, state));
  return path.length > 1 ? { result: "walk", state, pushed, path, pushedPath, cues } : { ...none, result: "refused", pushed };
}

/* Solving ------------------------------------------------------------------- */

export interface TileSolution {
  /** The shortest way to win, as indices into WAYS. */
  steps: number[];
  /** How many ways are just as short. */
  ways: number;
  /** How many different positions were looked at. */
  positions: number;
}

/** Looks at every position that can be reached, nearest first; "deep" when there are more than `limit`. */
export function solveBoard(level: TileLevel, rules: TileRules, limit = 30000): TileSolution | "none" | "deep" {
  interface Seen { state: TileState; ways: number; depth: number; from: Seen | null; way: number }
  // Two moments are the same position unless a rule counts, and blocks of a kind are interchangeable.
  const told = (rules.happens?.when ?? []).flatMap((h) => [h.if, ...h.set.map((c) => c.to)]);
  const counts = /\b(steps|pushes)\b/i.test([rules.stepIf, rules.wonIf, ...told].join(" "));
  const changed = (s: TileState) => (s.ground === level.ground ? "" : s.ground.map((g, i) => (g === level.ground[i] ? "" : `${i}:${g};`)).join(""));
  const key = (s: TileState) =>
    `${s.at}|${shadowWay(level, rules, s.steps)}|${s.pieces.map((p, i) => `${level.pieces[i].kind}:${p}`).sort().join()}|${changed(s)}|${Object.values(s.vars).join()}${counts ? `|${s.steps}|${s.pushes}` : ""}`;
  const first: Seen = { state: firstState(level, rules), ways: 1, depth: 0, from: null, way: -1 };
  const seen = new Map([[key(first.state), first]]);
  const queue = [first];
  let end: Seen | null = null;
  let ways = 0;
  for (let i = 0; i < queue.length; i++) {
    const here = queue[i];
    if (end && here.depth > end.depth) break;
    if (isWon(level, rules, here.state)) {
      end ??= here;
      ways += here.ways;
      continue;
    }
    if (queue.length > limit) return "deep";
    for (let way = 0; way < 4; way++) {
      const step = stepBoard(level, rules, here.state, way);
      if (step.result !== "walk") continue;
      const k = key(step.state);
      const known = seen.get(k);
      if (known) {
        if (known.depth === here.depth + 1) known.ways += here.ways;
        continue;
      }
      const next: Seen = { state: step.state, ways: here.ways, depth: here.depth + 1, from: here, way };
      seen.set(k, next);
      queue.push(next);
    }
  }
  if (!end) return "none";
  const steps: number[] = [];
  for (let s: Seen | null = end; s?.from; s = s.from) steps.unshift(s.way);
  return { steps, ways, positions: queue.length };
}
