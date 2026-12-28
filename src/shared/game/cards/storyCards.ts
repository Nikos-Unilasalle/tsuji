import { readClipOrder } from "../../graph/clipOrders";
import { SOUND_EFFECT_NAMES } from "../soundNames";
import type { CardField, CardKind, CardSchema, CardValues } from "./cards";
import { num, str } from "./cards";

const T = (id: string, label: string, extra: Partial<CardField> = {}): CardField => ({ id, label, kind: "text", ...extra });
const L = (id: string, label: string, placeholder = ""): CardField => ({ id, label, kind: "long", placeholder });
const N = (id: string, label: string, step = 0.5): CardField => ({ id, label, kind: "number", step });

const after = (line: string) => line.replace(/^\S+\s*/, "");
const TALK = "#7dd3fc";
const SHOW = "#c4b5fd";
const WORLD = "#86efac";
const FLOW = "#fda4af";

/** "command A | B" */
const barred = (id: string, a: CardField, b: CardField) => ({
  fields: [a, b],
  read: (line: string): CardValues => {
    const t = after(line);
    const cut = t.indexOf("|");
    return { [a.id]: (cut >= 0 ? t.slice(0, cut) : t).trim(), [b.id]: cut >= 0 ? t.slice(cut + 1).trim() : "" };
  },
  write: (v: CardValues) => `${id} ${v[a.id]}${v[b.id] ? ` | ${v[b.id]}` : ""}`,
});
/** "command everything that follows" */
const whole = (id: string, f: CardField) => ({ fields: [f], read: (line: string): CardValues => ({ [f.id]: after(line) }), write: (v: CardValues) => `${id} ${v[f.id]}`.trim() });
/** "command word word word" */
const words = (id: string, fields: CardField[], defaults: (string | number)[]) => ({
  fields,
  read: (line: string): CardValues => {
    const w = after(line).split(/\s+/);
    return Object.fromEntries(fields.map((f, i) => [f.id, f.kind === "number" ? num(w[i], defaults[i] as number) : (w[i] || defaults[i])]));
  },
  write: (v: CardValues) => `${id} ${fields.map((f) => str(v[f.id])).join(" ")}`.trim(),
});
const short = (v: unknown, n = 46) => { const s = String(v ?? ""); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };

export const CHOICES = 4;

const KINDS: CardKind[] = [
  {
    id: "say", label: "Say", hint: "Someone speaks; the player turns the page.", group: "Talk", color: TALK, sample: () => "say Someone: Hello.",
    fields: [T("who", "Who"), L("text", "Says")],
    read: (line) => { const t = after(line); const cut = t.indexOf(":"); return { who: cut > 0 ? t.slice(0, cut).trim() : "", text: (cut > 0 ? t.slice(cut + 1) : t).trim() }; },
    write: (v) => `say ${v.who ? `${v.who}: ` : ""}${v.text}`, title: (v) => `${v.who || "—"}: ${short(v.text)}`,
  },
  { id: "think", label: "Think", hint: "A thought drifting by, without stopping the game.", group: "Talk", color: TALK, sample: () => "think What a view.", ...whole("think", L("text", "Thought")), title: (v) => short(v.text) },
  {
    id: "choice", label: "Choice", hint: "A question with answers, each leading somewhere.", group: "Talk", color: TALK, sample: () => "choice What do you say? | Yes -> yes | No -> no",
    fields: [L("prompt", "Question"), ...Array.from({ length: CHOICES }, (_, i) => [T(`a${i}`, `Answer ${i + 1}`), T(`b${i}`, "Leads to", { from: "beats" })]).flat()],
    read: (line) => {
      const [prompt, ...rest] = after(line).split("|").map((p) => p.trim());
      const v: CardValues = { prompt };
      for (let i = 0; i < CHOICES; i++) {
        const [a, b] = (rest[i] ?? "").split("->").map((p) => p.trim());
        v[`a${i}`] = a ?? "";
        v[`b${i}`] = b ?? "";
      }
      return v;
    },
    write: (v) => `choice ${v.prompt}${Array.from({ length: CHOICES }, (_, i) => (v[`a${i}`] ? ` | ${v[`a${i}`]}${v[`b${i}`] ? ` -> ${v[`b${i}`]}` : ""}` : "")).join("")}`,
    title: (v) => short(v.prompt),
  },
  { id: "letter", label: "Letter", hint: "A page to read. \" / \" starts a new paragraph.", group: "Talk", color: TALK, sample: () => "letter A letter | Dear friend, / Come and see.", ...barred("letter", T("title", "Title"), L("text", "Text")), title: (v) => short(v.title) },
  { id: "toast", label: "Notice", hint: "A small card in the corner.", group: "Talk", color: TALK, sample: () => "toast Found | An old key.", ...barred("toast", T("title", "Title"), L("text", "Text")), title: (v) => short(v.title) },
  { id: "message", label: "Phone message", hint: "Someone writes. The phone buzzes.", group: "Talk", color: TALK, sample: () => "message Sam | Where are you?", ...barred("message", T("title", "From"), L("text", "Text")), title: (v) => `${v.title}: ${short(v.text, 34)}` },
  { id: "note", label: "Notebook entry", hint: "Written down, to be read again with Tab.", group: "Talk", color: TALK, sample: () => "note The old key | Found by the well.", ...barred("note", T("title", "Title"), L("text", "Text")), title: (v) => short(v.title) },
  {
    id: "objective", label: "Objective", hint: "What to do now, and where.", group: "Talk", color: TALK, sample: () => "objective Find the well",
    fields: [L("text", "Objective"), T("place", "At place", { from: "places" })],
    read: (line) => { const t = after(line); const m = t.match(/^(.*?)\s*@(\S+)\s*$/); return { text: m ? m[1] : t, place: m ? m[2] : "" }; },
    write: (v) => `objective ${v.text}${v.place ? ` @${v.place}` : ""}`, title: (v) => short(v.text),
  },

  {
    id: "shot", label: "Camera shot", hint: "Takes the camera, still or gliding between two places.", group: "Show", color: SHOW, sample: (x, z) => `shot ${x + 6} ${z + 6} 3 -> ${x} ${z} 1`,
    fields: [L("path", "From x z up -> looking at x z up ; to…"), N("seconds", "Glides for (s)"), N("fov", "Lens (°)", 1)],
    read: (line) => { const t = after(line); return { path: t.replace(/\bin\s+[\d.]+/, "").replace(/\bfov\s+[\d.]+/, "").trim(), seconds: num(t.match(/\bin\s+([\d.]+)/)?.[1]), fov: num(t.match(/\bfov\s+([\d.]+)/)?.[1], 50) }; },
    write: (v) => `shot ${v.path}${num(v.seconds) ? ` in ${str(v.seconds)}` : ""} fov ${str(v.fov)}`, title: (v) => (num(v.seconds) ? `glides ${str(v.seconds)} s` : "still"),
  },
  {
    id: "camera", label: "Give the camera back", hint: "Returns behind the player.", group: "Show", color: SHOW, sample: () => "camera player 1.5", fields: [N("seconds", "Over (s)")],
    read: (line) => ({ seconds: num(after(line).split(/\s+/)[1], 1.5) }), write: (v) => `camera player ${str(v.seconds)}`, title: (v) => `over ${str(v.seconds)} s`,
  },
  {
    id: "fade", label: "Fade", hint: "To a colour, or back from it.", group: "Show", color: SHOW, sample: () => "fade out 1.5",
    fields: [{ id: "way", label: "Fade", kind: "select", options: ["out", "in"], optionLabels: ["To the colour", "Back to the game"] }, N("seconds", "Over (s)"), T("color", "Colour", { placeholder: "#000000" })],
    read: (line) => { const w = after(line).split(/\s+/); return { way: w[0] === "in" ? "in" : "out", seconds: num(w[1], 1), color: w.find((x) => x.startsWith("#")) ?? "" }; },
    write: (v) => `fade ${v.way} ${str(v.seconds)}${v.color ? ` ${v.color}` : ""}`, title: (v) => `${v.way === "in" ? "in" : "out"}, ${str(v.seconds)} s`,
  },
  { id: "title", label: "Big title", hint: "The name of a chapter across the screen.", group: "Show", color: SHOW, sample: () => "title Chapter One", ...barred("title", T("title", "Title"), T("text", "Under it")), title: (v) => short(v.title) },
  { id: "letterbox", label: "Cinema bars", hint: "Black bands, top and bottom.", group: "Show", color: SHOW, sample: () => "letterbox on", ...words("letterbox", [{ id: "on", label: "Bars", kind: "select", options: ["on", "off"] }], ["on"]), title: (v) => String(v.on) },
  { id: "sound", label: "Sound", hint: "One short sound.", group: "Show", color: SHOW, sample: () => "sound chime 1 0.8", ...words("sound", [{ id: "kind", label: "Sound", kind: "select", options: SOUND_EFFECT_NAMES }, N("pitch", "Pitch", 0.05), N("volume", "Volume", 0.05)], ["chime", 1, 1]), title: (v) => String(v.kind) },
  { id: "credits", label: "Credits", hint: "Lines rolling up. \" / \" between lines, # for a big one.", group: "Show", color: SHOW, sample: () => "credits #The End / Thank you", ...whole("credits", L("text", "Lines")), title: (v) => short(v.text) },

  {
    id: "tween", label: "Change a setting slowly", hint: "Any setting of any node: the hour, the mist, a light.", group: "World", color: WORLD, sample: () => "tween sky.hour 20 10",
    ...words("tween", [T("target", "Setting", { from: "knobs" }), N("to", "Becomes", 0.1), N("seconds", "Over (s)")], ["sky.hour", 0, 1]), title: (v) => `${v.target} → ${str(v.to)}`,
  },
  {
    id: "play", label: "Play a timeline", hint: "A Timeline by its name: all of it, or one of its sequences.", group: "World", color: WORLD, sample: () => "play door open",
    fields: [T("clip", "Timeline", { from: "clips" }), T("label", "Sequence (empty: all of it)", { from: "sequences" }), { id: "how", label: "Plays", kind: "select", options: ["once", "loop"], optionLabels: ["As It Is Set", "In a Loop"] }, T("fade", "Fade (s, empty: as it is set)")],
    read: (line) => { const o = readClipOrder("play", after(line)); return { clip: o?.name ?? "", label: o?.request.label ?? "", how: o?.request.loop ? "loop" : "once", fade: o?.request.fade === undefined ? "" : str(o.request.fade) }; },
    write: (v) => `play ${[v.clip, v.label, v.how === "loop" ? "loop" : "", v.fade !== "" && Number.isFinite(Number(v.fade)) ? `in ${str(v.fade)}` : ""].filter(Boolean).join(" ")}`, title: (v) => [v.clip, v.label].filter(Boolean).join(" · "),
  },
  { id: "pause", label: "Pause a timeline", hint: "It stays where it is; Play goes on from there.", group: "World", color: WORLD, sample: () => "pause door", ...whole("pause", T("clip", "Timeline", { from: "clips" })), title: (v) => String(v.clip) },
  {
    id: "set", label: "Set", hint: "A setting or a variable, at once.", group: "World", color: WORLD, sample: () => "set door 1",
    fields: [T("target", "Setting or variable", { from: "knobs" }), { id: "value", label: "Becomes", kind: "expr", from: "vars" }],
    read: (line) => { const t = after(line); return { target: t.split(/\s+/)[0] ?? "", value: t.replace(/^\S+\s*/, "") }; }, write: (v) => `set ${v.target} ${v.value}`.trim(), title: (v) => `${v.target} = ${short(v.value, 24)}`,
  },
  {
    id: "add", label: "Add", hint: "Counts: one more coin, one less life.", group: "World", color: WORLD, sample: () => "add coins 1",
    fields: [T("target", "Variable", { from: "vars" }), { id: "value", label: "Plus", kind: "expr", from: "vars" }],
    read: (line) => { const t = after(line); return { target: t.split(/\s+/)[0] ?? "", value: t.replace(/^\S+\s*/, "") || "1" }; }, write: (v) => `add ${v.target} ${v.value}`, title: (v) => `${v.target} + ${v.value}`,
  },
  {
    id: "rate", label: "Drain or fill", hint: "A variable that changes every second: cold, air, fuel.", group: "World", color: WORLD, sample: () => "rate warmth -2 0 100",
    ...words("rate", [T("target", "Variable", { from: "vars" }), N("per", "Per second", 0.1), N("min", "Not below"), N("max", "Not above")], ["warmth", 0, 0, 100]), title: (v) => `${v.target} ${num(v.per) > 0 ? "+" : ""}${str(v.per)}/s`,
  },
  {
    id: "teleport", label: "Move the player", hint: "Puts them somewhere else at once.", group: "World", color: WORLD, sample: () => "teleport @start",
    fields: [T("place", "To place", { from: "places" }), T("yaw", "Facing (°, empty: as they are)")],
    read: (line) => { const t = after(line); return { place: t.match(/@\s*(.+?)(?:\s+yaw|$)/)?.[1] ?? "", yaw: t.match(/\byaw\s+(-?[\d.]+)/)?.[1] ?? "" }; },
    write: (v) => `teleport @${v.place}${v.yaw !== "" ? ` yaw ${str(v.yaw)}` : ""}`, title: (v) => `to ${v.place}`,
  },
  { id: "action", label: "Player gesture", hint: "Sits, reaches, waves… or the name of a Biped Pose or Dance.", group: "World", color: WORLD, sample: () => "action wave", ...words("action", [T("kind", "Gesture", { from: "gestures" })], ["none"]), title: (v) => String(v.kind) },
  { id: "lock", label: "Hold the player", hint: "Until told otherwise.", group: "World", color: WORLD, sample: () => "lock on", ...words("lock", [{ id: "on", label: "Held", kind: "select", options: ["on", "off"] }], ["on"]), title: (v) => String(v.on) },

  { id: "wait", label: "Wait", hint: "A silence.", group: "Flow", color: FLOW, sample: () => "wait 1", ...words("wait", [N("seconds", "Seconds")], [1]), title: (v) => `${str(v.seconds)} s` },
  { id: "until", label: "Wait until", hint: "Holds the scene until something is true.", group: "Flow", color: FLOW, sample: () => "until coins >= 3", ...whole("until", { id: "expr", label: "Condition", kind: "expr", from: "vars" }), title: (v) => short(v.expr) },
  { id: "goto", label: "Go to a scene", hint: "Leaves this one.", group: "Flow", color: FLOW, sample: () => "goto next", ...whole("goto", T("beat", "Scene", { from: "beats" })), title: (v) => String(v.beat) },
  { id: "run", label: "Also play a scene", hint: "Without leaving this one.", group: "Flow", color: FLOW, sample: () => "run other", ...whole("run", T("beat", "Scene", { from: "beats" })), title: (v) => String(v.beat) },
  { id: "emit", label: "Send an event", hint: "As if a zone had been entered.", group: "Flow", color: FLOW, sample: () => "emit bell", ...whole("emit", T("event", "Event", { from: "events" })), title: (v) => String(v.event) },
  { id: "forget", label: "Forget a scene", hint: "So that it can happen again.", group: "Flow", color: FLOW, sample: () => "forget other", ...whole("forget", T("beat", "Scene", { from: "beats" })), title: (v) => String(v.beat) },
  { id: "save", label: "Save the game", hint: "The title screen will offer to continue here.", group: "Flow", color: FLOW, sample: () => "save", fields: [], read: () => ({}), write: () => "save", title: () => "" },
  { id: "stop", label: "End here", hint: "Skips the rest of this scene.", group: "Flow", color: FLOW, sample: () => "stop", fields: [], read: () => ({}), write: () => "stop", title: () => "" },
];

export const STORY_CARDS: CardSchema = { id: "commands", noun: "step", comment: "//", kinds: KINDS, kindOf: (line) => line.split(/\s+/)[0].toLowerCase() };

/* A story, scene by scene ------------------------------------------------------ */

export interface StoryScene {
  name: string;
  repeat: boolean;
  side: boolean;
  when: string;
  /** The steps, one per line, comments and blank lines included. */
  body: string;
}

export interface StoryDoc {
  /** What wires bring and take away, places, variables and links: what comes before the first scene. */
  ins: { name: string; value: string }[];
  outs: { name: string; value: string }[];
  places: { name: string; x: number; z: number; up: number }[];
  vars: { name: string; value: string }[];
  links: { target: string; expr: string; over: number }[];
  /** Comments of the header, kept as they are. */
  notes: string[];
  scenes: StoryScene[];
}

export function readStoryDoc(text: string): StoryDoc {
  const doc: StoryDoc = { ins: [], outs: [], places: [], vars: [], links: [], notes: [], scenes: [] };
  let scene: StoryScene | null = null;
  const bodies: string[][] = [];
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    const head = line.match(/^==\s*(\S+)\s*(.*)$/);
    if (head) {
      scene = { name: head[1], repeat: head[2].includes("[repeat]"), side: head[2].includes("[side]"), when: "", body: "" };
      doc.scenes.push(scene);
      bodies.push([]);
      continue;
    }
    if (scene) {
      const when = line.match(/^when\s+(.*)$/);
      if (when) scene.when = scene.when ? `(${scene.when}) & (${when[1]})` : when[1];
      else bodies[bodies.length - 1].push(line);
      continue;
    }
    const place = line.match(/^place\s+(\S+)\s+(-?[\d.]+)\s+(-?[\d.]+)(?:\s+(-?[\d.]+))?/);
    const variable = line.match(/^var\s+(\S+)\s*(.*)$/);
    const port = line.match(/^(in|out)\s+(\S+)\s*(.*)$/);
    const link = line.match(/^link\s+(\S+)\s+(.+?)(?:\s+over\s+([\d.]+))?$/);
    if (place) doc.places.push({ name: place[1], x: Number(place[2]), z: Number(place[3]), up: Number(place[4]) || 0 });
    else if (port) (port[1] === "in" ? doc.ins : doc.outs).push({ name: port[2], value: port[3] });
    else if (variable) doc.vars.push({ name: variable[1], value: variable[2] || "0" });
    else if (link) doc.links.push({ target: link[1], expr: link[2], over: Number(link[3]) || 0 });
    else if (line) doc.notes.push(line);
  }
  doc.scenes.forEach((s, i) => (s.body = bodies[i].join("\n").replace(/^\n+|\n+$/g, "")));
  return doc;
}

export function writeStoryDoc(doc: StoryDoc): string {
  const head = [
    ...doc.notes,
    ...doc.ins.map((p) => `in ${p.name} ${p.value}`.trim()),
    ...doc.outs.map((p) => `out ${p.name} ${p.value || "0"}`),
    ...doc.places.map((p) => `place ${p.name} ${str(p.x)} ${str(p.z)}${p.up ? ` ${str(p.up)}` : ""}`),
    ...doc.vars.map((v) => `var ${v.name} ${v.value}`),
    ...doc.links.map((l) => `link ${l.target} ${l.expr}${l.over ? ` over ${str(l.over)}` : ""}`),
  ].join("\n");
  const scenes = doc.scenes.map((s) => [`== ${s.name}${s.repeat ? " [repeat]" : ""}${s.side ? " [side]" : ""}`, s.when ? `when ${s.when}` : "", s.body].filter(Boolean).join("\n"));
  return [head, ...scenes].filter(Boolean).join("\n\n") + "\n";
}
