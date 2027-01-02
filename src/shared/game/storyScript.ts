import { compileExpr } from "./storyExpr";

/**
 * A story as text. Beats start with "== name"; a beat runs when all its "when" lines hold, once, unless it is marked
 * [repeat]. [side] beats run beside whatever is being told instead of waiting their turn.
 */

export interface StoryCommand {
  name: string;
  /** Everything after the command word. */
  text: string;
  line: number;
}

export interface StoryBeat {
  name: string;
  when: string | null;
  repeat: boolean;
  side: boolean;
  commands: StoryCommand[];
}

export interface StoryPlace {
  x: number;
  z: number;
  /** Height above the ground. */
  up: number;
  /** "place well" alone: it is wherever the object wired to this name is, asked again each time. */
  wire?: string;
}

/** A socket of the Story node, declared in the script's header. */
export interface StoryPort {
  name: string;
  type: "value" | "text";
}

export interface StoryProgram {
  /** "in name": what a wire brings. Read like a variable, never written. */
  ins: StoryPort[];
  /** "out name 0": a variable a wire can take away. */
  outs: StoryPort[];
  /** "place name", with no coordinates: the places a wire gives. */
  wiredPlaces: string[];
  beats: Map<string, StoryBeat>;
  order: StoryBeat[];
  places: Map<string, StoryPlace>;
  initial: { name: string; expr: string }[];
  errors: string[];
}

export const STORY_COMMANDS = new Set([
  "say", "think", "letter", "choice", "title", "note", "toast", "message", "objective", "sound", "wait", "until", "fade", "letterbox", "lock", "shot",
  "camera", "teleport", "action", "emit", "goto", "run", "set", "add", "tween", "rate", "save", "credits", "stop", "forget", "play", "pause",
]);

/** The commands whose argument starts with a variable and goes on with an expression. */
const ASSIGNMENTS = new Set(["set", "add"]);
/** Those that change the variable they start with. */
const WRITES = new Set(["set", "add", "tween", "rate"]);
const PORT = /^(in|out)\s+([\p{L}_][\p{L}\p{N}_]*)(?:\s+(.*))?$/u;

const WIRED_PLACE = /^place\s+([\p{L}_][\p{L}\p{N}_-]*)$/iu;

type StoryPorts = Pick<StoryProgram, "ins" | "outs" | "wiredPlaces">;
const portsCache = new Map<string, StoryPorts>();

/** The sockets a script asks for, without reading the rest of it: asked every frame, for every wire. */
export function storyPorts(source: string): StoryPorts {
  let known = portsCache.get(source);
  if (!known) {
    known = { ins: [], outs: [], wiredPlaces: [] };
    for (const raw of source.split("\n")) {
      const line = raw.trim();
      if (line.startsWith("==")) break;
      const place = line.match(WIRED_PLACE)?.[1];
      if (place && !known.wiredPlaces.includes(place)) known.wiredPlaces.push(place);
      const m = line.match(PORT);
      const list = m?.[1] === "in" ? known.ins : known.outs;
      if (m && !list.some((p) => p.name === m[2])) list.push({ name: m[2], type: m[3]?.startsWith('"') ? "text" : "value" });
    }
    if (portsCache.size > 50) portsCache.clear();
    portsCache.set(source, known);
  }
  return known;
}

export function parseStory(source: string): StoryProgram {
  const program: StoryProgram = { ...storyPorts(source), beats: new Map(), order: [], places: new Map(), initial: [], errors: [] };
  const declared = new Set<string>();
  const declare = (id: string, at: number) => {
    if (declared.has(id)) program.errors.push(`line ${at}: "${id}" is declared twice`);
    declared.add(id);
  };
  let beat: StoryBeat | null = null;
  const check = (expr: string, line: number) => {
    try {
      compileExpr(expr);
    } catch (e) {
      program.errors.push(`line ${line}: ${(e as Error).message} in "${expr}"`);
    }
  };

  source.split("\n").forEach((raw, i) => {
    const line = raw.trim();
    const at = i + 1;
    if (!line || line.startsWith("//")) return;
    const head = line.match(/^==\s*([\p{L}\p{N}_-]+)\s*((?:\[\w+\]\s*)*)$/u);
    if (head) {
      beat = { name: head[1], when: null, repeat: head[2].includes("[repeat]"), side: head[2].includes("[side]"), commands: [] };
      if (program.beats.has(beat.name)) program.errors.push(`line ${at}: a second beat called "${beat.name}"`);
      program.beats.set(beat.name, beat);
      program.order.push(beat);
      return;
    }
    const space = line.search(/\s/);
    const name = (space < 0 ? line : line.slice(0, space)).toLowerCase();
    const text = space < 0 ? "" : line.slice(space + 1).trim();
    if (!beat) {
      if (name === "place") {
        const [id, x, z, up] = text.split(/\s+/);
        const wire = line.match(WIRED_PLACE)?.[1];
        if (wire) program.places.set(wire, { x: 0, z: 0, up: 0, wire });
        else if (!id || !Number.isFinite(Number(x)) || !Number.isFinite(Number(z))) program.errors.push(`line ${at}: place needs a name alone, to wire an object to it, or a name, x and z`);
        else program.places.set(id, { x: Number(x), z: Number(z), up: Number(up) || 0 });
      } else if (name === "var") {
        const cut = text.search(/\s/);
        const id = cut < 0 ? text : text.slice(0, cut);
        const expr = cut < 0 ? "0" : text.slice(cut + 1).trim();
        check(expr, at);
        declare(id, at);
        program.initial.push({ name: id, expr });
      } else if (name === "in" || name === "out") {
        const port = line.match(PORT);
        if (!port) program.errors.push(`line ${at}: "${name}" needs a name made of letters, digits and _`);
        else {
          const expr = port[3] || "0";
          check(expr, at);
          declare(port[2], at);
          program.initial.push({ name: port[2], expr });
        }
      } else if (name === "link") program.errors.push(`line ${at}: "link" is gone: declare an "out", and wire it to that setting`);
      else program.errors.push(`line ${at}: "${name}" before the first beat`);
      return;
    }
    if (name === "when") {
      const condition = text === "start" ? "event start" : text;
      check(condition, at);
      beat.when = beat.when ? `(${beat.when}) & (${condition})` : condition;
      return;
    }
    if (!STORY_COMMANDS.has(name)) {
      program.errors.push(`line ${at}: no command called "${name}"`);
      return;
    }
    if (ASSIGNMENTS.has(name)) check(text.replace(/^\S+\s*/, "") || "0", at);
    if (name === "until") check(text, at);
    beat.commands.push({ name, text, line: at });
  });

  const ins = new Set(program.ins.map((p) => p.name));
  for (const b of program.order) {
    for (const c of b.commands) {
      const written = c.text.split(/\s+/)[0];
      if (WRITES.has(c.name) && written.includes(".")) program.errors.push(`line ${c.line}: "${written}" is a setting of another node: declare an "out", and wire it there`);
      else if (WRITES.has(c.name) && ins.has(written)) program.errors.push(`line ${c.line}: "${written}" comes from a wire, the story cannot change it`);
      const targets = c.name === "goto" || c.name === "run" || c.name === "forget" ? [c.text] : c.name === "choice" ? [...c.text.matchAll(/->\s*([\p{L}\p{N}_-]+)/gu)].map((m) => m[1]) : [];
      for (const t of targets) if (!program.beats.has(t)) program.errors.push(`line ${c.line}: no beat called "${t}"`);
      if (c.name === "teleport" || c.name === "objective") {
        const place = c.text.replace(/\s+yaw\s+-?[\d.]+\s*$/, "").match(/@([\p{L}_][\p{L}\p{N}_-]*)\s*$/u)?.[1];
        if (place && !program.places.has(place)) program.errors.push(`line ${c.line}: no place called "${place}"`);
      }
    }
  }
  return program;
}

let inlineCount = 0;
const inlineCache = new Map<string, { beat: StoryBeat; errors: string[] }>();

/** Commands written on a node rather than in a story ("say Old man: Hello"), as a beat of their own. */
export function parseInline(text: string): { beat: StoryBeat; errors: string[] } {
  let known = inlineCache.get(text);
  if (!known) {
    const program = parseStory(`== inline${++inlineCount}\n${text}`);
    // A goto may well name a beat of the real story: only that story can tell.
    known = { beat: program.order[0], errors: program.errors.filter((e) => !/no (beat|place) called/.test(e)).map((e) => e.replace(/^line (\d+)/, (_, n) => `line ${Number(n) - 1}`)) };
    if (inlineCache.size > 500) inlineCache.clear();
    inlineCache.set(text, known);
  }
  return known;
}
