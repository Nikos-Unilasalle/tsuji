/**
 * Lines of text, seen as cards.
 *
 * The Game nodes keep what they are told as text, one thing per line: short, easy to copy, to read back, to generate.
 * Nobody should have to learn how to write it. A schema says what each kind of line is made of, so a panel can show it
 * as a card with named fields and the view can hang handles on it — and the line is rewritten from there. The text
 * stays the only thing saved, and the other way to edit it.
 */

export type CardValue = string | number | boolean;
export type CardValues = Record<string, CardValue>;

export interface CardField {
  id: string;
  label: string;
  /** `path` is a list of points, edited in the view. `expr` is a condition or a small formula. */
  kind: "number" | "text" | "long" | "select" | "color" | "boolean" | "expr" | "path";
  step?: number;
  options?: readonly string[];
  optionLabels?: readonly string[];
  placeholder?: string;
  /** Names worth offering while typing: beats, places, events, variables, sounds, settings… */
  from?: "beats" | "places" | "events" | "vars" | "sounds" | "knobs" | "biomes" | "notes" | "gestures" | "clips" | "markers" | "sequences";
}

export interface CardHandle {
  x: number;
  z: number;
  move(x: number, z: number): CardValues;
}

export interface CardKind {
  id: string;
  label: string;
  /** What it does, for the add menu. */
  hint: string;
  color: string;
  /** Section of the add menu. */
  group?: string;
  fields: readonly CardField[];
  /** A fresh line, placed around (x, z). */
  sample(x: number, z: number): string;
  read(line: string): CardValues | null;
  write(values: CardValues): string;
  title(values: CardValues): string;
  handles?(values: CardValues): CardHandle[];
}

export interface CardSchema {
  id: string;
  /** What one of them is called: "feature", "zone". */
  noun: string;
  comment: string;
  kinds: readonly CardKind[];
  kindOf(line: string): string | null;
}

export interface Card {
  /** Index of the line in the text. */
  line: number;
  text: string;
  kind: CardKind | null;
  values: CardValues;
  comment: boolean;
}

export function readCards(schema: CardSchema, text: string): Card[] {
  const out: Card[] = [];
  text.split("\n").forEach((raw, line) => {
    const t = raw.trim();
    if (!t) return;
    if (t.startsWith(schema.comment)) {
      out.push({ line, text: t.slice(schema.comment.length).trim(), kind: null, values: {}, comment: true });
      return;
    }
    const id = schema.kindOf(t);
    const kind = schema.kinds.find((k) => k.id === id) ?? null;
    const values = kind?.read(t) ?? null;
    out.push({ line, text: t, kind: values ? kind : null, values: values ?? {}, comment: false });
  });
  return out;
}

const lines = (text: string) => (text === "" ? [] : text.split("\n"));

export function replaceLine(text: string, line: number, next: string): string {
  const l = lines(text);
  l[line] = next;
  return l.join("\n");
}

export function removeLine(text: string, line: number): string {
  const l = lines(text);
  l.splice(line, 1);
  return l.join("\n");
}

/** Adds after `after`, or at the end when it is −1. */
export function insertLine(text: string, after: number, next: string): { text: string; line: number } {
  const l = lines(text);
  while (after < 0 && l.length > 0 && l[l.length - 1].trim() === "") l.pop();
  const at = after < 0 ? l.length : after + 1;
  l.splice(at, 0, next);
  return { text: l.join("\n"), line: at };
}

/** Swaps a card with the one above (−1) or below (+1), whatever blank lines lie between. */
export function moveCard(schema: CardSchema, text: string, line: number, by: -1 | 1): { text: string; line: number } {
  const cards = readCards(schema, text);
  const i = cards.findIndex((c) => c.line === line);
  const other = cards[i + by];
  if (i < 0 || !other) return { text, line };
  const l = lines(text);
  [l[line], l[other.line]] = [l[other.line], l[line]];
  return { text: l.join("\n"), line: other.line };
}

/* Handles in the view --------------------------------------------------------- */

export interface HandleRef {
  line: number;
  index: number;
  x: number;
  z: number;
}

/**
 * The handles a script shows: one on every card that has a place, all of them on the active one — a river's every
 * bend only matters while it is that river being drawn.
 */
export function scriptHandles(schema: CardSchema, text: string, active: number): HandleRef[] {
  const out: HandleRef[] = [];
  for (const c of readCards(schema, text)) {
    const hs = c.kind?.handles?.(c.values) ?? [];
    (c.line === active ? hs : hs.slice(0, 1)).forEach((h, index) => out.push({ line: c.line, index, x: h.x, z: h.z }));
  }
  return out;
}

export function dragHandle(schema: CardSchema, text: string, active: number, index: number, x: number, z: number): { text: string; line: number } | null {
  const ref = scriptHandles(schema, text, active)[index];
  if (!ref) return null;
  const card = readCards(schema, text).find((c) => c.line === ref.line);
  const h = card?.kind?.handles?.(card.values)[ref.index];
  if (!card?.kind || !h) return null;
  return { text: replaceLine(text, ref.line, card.kind.write(h.move(round(x), round(z)))), line: ref.line };
}

export const round = (v: number, digits = 1): number => {
  const k = 10 ** digits;
  return Math.round(v * k) / k;
};
export const num = (v: unknown, fallback = 0): number => {
  const n = Number(v);
  return v !== "" && v !== undefined && Number.isFinite(n) ? n : fallback;
};
/** A number as one would write it: no trailing zeros, no float dust. */
export const str = (v: CardValue | undefined): string => (typeof v === "number" ? String(round(v, 3)) : String(v ?? ""));

export interface PathPoint {
  x: number;
  z: number;
  rest: string;
}
export function readPath(text: CardValue): PathPoint[] {
  return String(text ?? "").split(",").map((p) => p.trim().split(/\s+/)).filter((p) => p.length >= 2 && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1])))
    .map((p) => ({ x: Number(p[0]), z: Number(p[1]), rest: p.slice(2).join(" ") }));
}
export const writePath = (points: PathPoint[]): string => points.map((p) => [str(p.x), str(p.z), p.rest].filter(Boolean).join(" ")).join(", ");

export function pathHandles(id: string) {
  return (v: CardValues): CardHandle[] => {
    const points = readPath(v[id]);
    return points.map((p, i) => ({ x: p.x, z: p.z, move: (x, z) => ({ ...v, [id]: writePath(points.map((q, k) => (k === i ? { ...q, x, z } : q))) }) }));
  };
}
export const spotHandle = (v: CardValues): CardHandle[] => [{ x: num(v.x), z: num(v.z), move: (x, z) => ({ ...v, x, z }) }];
