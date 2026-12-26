import { refSlug } from "./drivenParams";
import type { Marker } from "./types";

/**
 * A Timeline's sequences: from each named marker to the next named one. Played once, a sequence arrives at that one's
 * pose — a door opening onto "open" — or stops just before it, as each is set. A marker with no name
 * — a sound on the way, a stop — does not cut one in two.
 */
export interface ClipSequence {
  /** What its Play socket goes by. The marker's own id, so that renaming it leaves the wires where they are. */
  key: string;
  label: string;
  start: number;
  /** The last frame shown. */
  end: number;
  /** How long one turn of it is, in a loop: up to the next marker, which is not shown. */
  span: number;
  loop: boolean;
  /** Whether it stops on its own last frame rather than on the next one's first. Null for the last: there is no next. */
  ownEnd: boolean | null;
}

export const markerKey = (m: Marker): string => m.id ?? refSlug(m.label ?? "");

/** `length` Infinity: every one there is, wherever the clip ends. */
export function clipSequences(markers: readonly Marker[], length: number): ClipSequence[] {
  const named = markers.filter((m) => m.label && refSlug(m.label) && m.frame < length).sort((a, b) => a.frame - b.frame);
  const taken = new Set<string>();
  const out: ClipSequence[] = [];
  named.forEach((m, i) => {
    const key = markerKey(m);
    // Two of the same name: the first answers to it.
    if (taken.has(key)) return;
    taken.add(key);
    const next = named[i + 1]?.frame;
    out.push({ key, label: m.label!, start: m.frame, end: next === undefined ? Math.max(m.frame, length - 1) : m.ownEnd ? Math.max(m.frame, next - 1) : next, span: Math.max(1, (next ?? length) - m.frame), loop: m.loop === true, ownEnd: next === undefined ? null : m.ownEnd === true });
  });
  return out;
}

export function sequenceNamed(sequences: readonly ClipSequence[], label: string): ClipSequence | undefined {
  const wanted = refSlug(label);
  return sequences.find((s) => refSlug(s.label) === wanted);
}

const PLAY = "clipPlay:";
export const sequenceSocket = (key: string): string => `${PLAY}${key}`;

/** Where a sequence is after `frames` of playing it, once or round and round: what a preview shows. */
export function sequenceFrame(s: ClipSequence, frames: number, backwards: boolean): { frame: number; ended: boolean } {
  if (s.loop) {
    const along = Math.floor(frames) % s.span;
    return { frame: backwards ? s.start + s.span - 1 - along : s.start + along, ended: false };
  }
  const reach = s.end - s.start;
  const along = Math.min(Math.floor(frames), reach);
  return { frame: backwards ? s.end - along : s.start + along, ended: frames >= reach };
}
