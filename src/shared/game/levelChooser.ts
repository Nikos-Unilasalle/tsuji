import { scopedName } from "../saveScope";
import type { TileRole } from "./cards/tileCards";
import type { LevelDraft, TileKind } from "./tileBoard";

/**
 * How far one has come in a board of several levels, and the screen to choose one from.
 *
 * The board owns both: it says here what is to be drawn, and takes from here what was clicked. The overlay draws it.
 */

export interface LevelProgress {
  /** The level one was at, from 0. */
  at: number;
  /** The fewest steps each level was won in, by its name: levels may be moved around, or others put between them. */
  won: Record<string, number>;
}

export const levelKey = (draft: Pick<LevelDraft, "name">, index: number): string => draft.name || `#${index + 1}`;

/** How many levels are open: up to the one after the last that was won. */
export function openLevels(drafts: readonly Pick<LevelDraft, "name">[], won: LevelProgress["won"]): number {
  let open = 1;
  drafts.forEach((d, i) => {
    if (won[levelKey(d, i)] !== undefined) open = i + 2;
  });
  return Math.max(1, Math.min(drafts.length, open));
}

const storageKey = (name: string) => `tsuji-levels:${scopedName(name)}`;

export function readProgress(name: string): LevelProgress {
  try {
    const raw = typeof localStorage === "undefined" ? null : localStorage.getItem(storageKey(name));
    const data = raw ? (JSON.parse(raw) as Partial<LevelProgress> | null) : null;
    const won = Object.entries(data?.won ?? {}).filter(([, steps]) => Number.isFinite(steps));
    return { at: Math.max(0, Math.round(Number(data?.at)) || 0), won: Object.fromEntries(won) };
  } catch {
    return { at: 0, won: {} };
  }
}

export function writeProgress(name: string, progress: LevelProgress): void {
  try {
    localStorage?.setItem(storageKey(name), JSON.stringify(progress));
  } catch {
    // Private windows and full disks: the game goes on, it just will not remember.
  }
}

/** One square of a level seen from above, as small as a stamp. */
export interface PlanSquare {
  x: number;
  z: number;
  /** The colour of the floor; null over a gap. */
  floor: string | null;
  /** What stands there. */
  on: { role: TileRole; color: string; height: number } | null;
}

export interface LevelPlan {
  width: number;
  depth: number;
  squares: PlanSquare[];
}

export function levelPlan(rows: readonly string[], kinds: readonly TileKind[]): LevelPlan {
  const first = kinds.find((k) => k.role === "floor");
  const squares = rows.flatMap((row, z) =>
    [...row].flatMap((symbol, x): PlanSquare[] => {
      const kind = kinds.find((k) => k.symbol === symbol);
      if (!kind || kind.role === "gap") return [];
      if (kind.role === "floor") return [{ x, z, floor: kind.color, on: null }];
      const under = kinds.find((k) => k.role === "floor" && k.symbol === kind.on) ?? first;
      return [{ x, z, floor: under?.color ?? null, on: { role: kind.role, color: kind.color, height: kind.height } }];
    }),
  );
  return { width: Math.max(1, ...rows.map((r) => r.length)), depth: Math.max(1, rows.length), squares };
}

export interface ChooserLevel {
  name: string;
  open: boolean;
  /** The fewest steps it was won in, or null. */
  best: number | null;
  plan: LevelPlan;
}

export interface LevelChooser {
  /** The level the cursor is on while the screen is up; -1 when it is not. */
  cursor: number;
  /** The level being played. */
  index: number;
  columns: number;
  levels: readonly ChooserLevel[];
}

export const chooserColumns = (count: number): number => (count <= 5 ? count : count <= 12 ? Math.ceil(count / 2) : 6);

/** Where the cursor goes: never onto a level that is not open yet. */
export function moveCursor(cursor: number, way: number, columns: number, open: number): number {
  if (way === 1) return Math.min(open - 1, cursor + 1);
  if (way === 3) return Math.max(0, cursor - 1);
  if (way === 0) return cursor - columns >= 0 ? cursor - columns : cursor;
  const rowBelow = (Math.floor(cursor / columns) + 1) * columns;
  return rowBelow < open ? Math.min(open - 1, cursor + columns) : cursor;
}

/** What a click asks for: the screen up or down, or a level. */
export type ChooserRequest = { kind: "toggle" } | { kind: "point"; level: number } | { kind: "pick"; level: number };

const shown = new Map<string, { chooser: LevelChooser; at: number }>();
const asked = new Map<string, ChooserRequest>();
const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

export function publishChooser(nodeId: string, chooser: LevelChooser): void {
  shown.set(nodeId, { chooser, at: now() });
}

export function withdrawChooser(nodeId: string): void {
  shown.delete(nodeId);
  asked.delete(nodeId);
}

/** The one being played right now: what nobody has refreshed for a while belongs to a closed project. Long enough for a slow machine, where a button that goes out between two frames cannot be clicked. */
export function currentChooser(): { nodeId: string; chooser: LevelChooser } | null {
  let best: { nodeId: string; chooser: LevelChooser; at: number } | null = null;
  for (const [nodeId, s] of shown) if (now() - s.at < 2500 && (!best || s.at > best.at)) best = { nodeId, ...s };
  return best;
}

export function askChooser(nodeId: string, request: ChooserRequest): void {
  // Passing over another level must not make one forget a click.
  if (request.kind === "point" && asked.has(nodeId)) return;
  asked.set(nodeId, request);
}

export function takeChooserRequest(nodeId: string): ChooserRequest | null {
  const request = asked.get(nodeId) ?? null;
  asked.delete(nodeId);
  return request;
}
