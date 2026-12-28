import { liveGraph, nodeRef, refSlug } from "../graph/drivenParams";
import { isClip } from "../graph/clipPlayback";
import { clipSequences } from "../graph/clipSequences";
import { openClipId } from "../graph/playheadStore";
import { walkNodes } from "../graph/groups";
import type { NodeInstance } from "../graph/types";
import { BUILTIN_BIOMES, LANDSCAPE_CARDS, PICKUP_CARDS, ZONE_CARDS } from "./cards/worldCards";
import { num, readCards } from "./cards/cards";
import { TILE_EVENT_CARDS } from "./cards/tileEventCards";
import { readStoryDoc } from "./cards/storyCards";
import { SOUND_EFFECT_NAMES } from "./soundNames";

/** Every name a game has given to something, for the panels to offer instead of asking to remember them. */

function gameNodes(): NodeInstance[] {
  const live = liveGraph();
  return live ? walkNodes(live.graph) : [];
}

const param = (n: NodeInstance, id: string): unknown => n.params[id] ?? liveGraph()?.registry.get(n.type)?.defaultParams[id];

interface EventSource {
  name: string;
  x: number;
  z: number;
}

const boardLines = (n: NodeInstance, kind: string) => readCards(TILE_EVENT_CARDS, String(param(n, "happens") ?? "")).filter((c) => c.kind?.id === kind).map((c) => c.values);

/** What can be heard, and where from. */
export function eventSources(): EventSource[] {
  const out: EventSource[] = [];
  for (const n of gameNodes()) {
    const at = (id: string) => {
      const v = param(n, id) as { x?: number; z?: number } | undefined;
      return { x: Number(v?.x) || 0, z: Number(v?.z) || 0 };
    };
    if (n.type === "game/thing") out.push({ name: nodeRef(n), ...at("location") });
    else if (n.type === "game/zones") for (const c of readCards(ZONE_CARDS, String(param(n, "zones")))) c.kind && out.push({ name: String(c.values.name), x: num(c.values.x), z: num(c.values.z) });
    else if (n.type === "game/pickups") for (const c of readCards(PICKUP_CARDS, String(param(n, "items")))) c.kind && out.push({ name: String(c.values.name), x: num(c.values.x), z: num(c.values.z) });
    else if (n.type === "game/unseen-mover") out.push({ name: String(param(n, "event")), ...at("start") });
    else if (n.type === "game/plume" && param(n, "event")) out.push({ name: String(param(n, "event")), ...at("location") });
    else if (n.type === "game/pulse") out.push({ name: String(param(n, "event")), x: NaN, z: NaN });
    else if (n.type === "game/tile-board") for (const what of ["start", "step", "push", "slide", "send", "refused", "blocked", "undo", "won", ...boardLines(n, "when").map((v) => `${v.moment}_${v.tile}`)]) out.push({ name: `${refSlug(nodeRef(n))}_${what}`, x: NaN, z: NaN });
    else if (n.type === "game/events") for (const name of String(param(n, "names")).split("\n")) if (name.trim()) out.push({ name: name.trim(), x: NaN, z: NaN });
  }
  return out;
}

export function placeOfEvent(name: string): { x: number; z: number } | null {
  const e = eventSources().find((s) => (s.name === name || refSlug(s.name) === refSlug(name)) && Number.isFinite(s.x));
  return e ? { x: e.x, z: e.z } : null;
}

const KNOB_KINDS = new Set(["number", "boolean", "color", "select", "vector", "text"]);

/** Every setting a story can turn: "sky.hour", with the label its own panel gives it. */
export function knobs(): { address: string; label: string }[] {
  const live = liveGraph();
  if (!live) return [];
  const out = new Map<string, string>();
  for (const n of walkNodes(live.graph)) {
    const def = live.registry.get(n.type);
    if (!def || n.type === "game/story" || n.type === "utility/frame") continue;
    const ref = nodeRef(n);
    for (const f of def.paramFields ?? []) {
      if (!KNOB_KINDS.has(f.kind) || f.id === "story") continue;
      const name = String(n.params.name || def.label);
      if (f.kind === "vector") for (const axis of ["x", "y", "z"]) out.set(`${ref}.${f.id}.${axis}`, `${name} · ${f.label} ${axis.toUpperCase()}`);
      else out.set(`${ref}.${f.id}`, `${name} · ${f.label}`);
    }
  }
  return [...out].map(([address, label]) => ({ address, label }));
}

export type NameSource = "beats" | "places" | "events" | "vars" | "sounds" | "knobs" | "biomes" | "notes" | "gestures" | "clips" | "markers" | "sequences";

/** Suggestions for a field that names something. */
export function namesFor(source: NameSource): { value: string; label?: string }[] {
  const stories = () => gameNodes().filter((n) => n.type === "game/story").map((n) => readStoryDoc(String(param(n, "script") ?? "")));
  const unique = (list: string[]) => [...new Set(list.filter(Boolean))].map((value) => ({ value }));
  switch (source) {
    case "knobs":
      return knobs().map((k) => ({ value: k.address, label: k.label }));
    case "events":
      return unique(eventSources().map((e) => e.name));
    case "beats":
      return unique(stories().flatMap((d) => d.scenes.map((s) => s.name)));
    case "places":
      return unique(stories().flatMap((d) => d.places.map((p) => p.name)));
    case "vars":
      return unique(stories().flatMap((d) => [...d.ins, ...d.outs, ...d.vars].map((v) => v.name).concat(d.scenes.map((s) => `seen ${s.name}`))).concat(gameNodes().filter((n) => n.type === "game/tile-board").flatMap((n) => boardLines(n, "var").map((v) => `${refSlug(nodeRef(n))}_${v.name}`))));
    case "sounds":
      return unique([...SOUND_EFFECT_NAMES]);
    case "sequences":
      return gameNodes().filter(isClip).flatMap((n) => clipSequences(n.subgraph?.markers ?? [], Infinity).map((s) => ({ value: s.label, label: nodeRef(n) })));
    case "markers": {
      // Those of the timeline on screen: the only place one is asked for.
      const open = openClipId();
      return unique((gameNodes().find((n) => n.id === open)?.subgraph?.markers ?? []).map((m) => m.label ?? ""));
    }
    case "clips":
      return unique(gameNodes().filter(isClip).map(nodeRef));
    case "gestures":
      return unique(["none", "reach", "strike", "sit", "phone", "wave", "cold", ...gameNodes().filter((n) => n.type === "game/behavior").flatMap((n) => String(param(n, "actions") ?? "").split("\n").map((l) => l.split("|")[0].trim())), ...gameNodes().filter((n) => (n.type === "rig/biped-pose" || n.type === "rig/biped-dance") && n.params.name).map((n) => nodeRef(n))]);
    case "biomes":
      return unique([...BUILTIN_BIOMES, ...gameNodes().filter((n) => n.type === "game/landscape").flatMap((n) => readCards(LANDSCAPE_CARDS, String(param(n, "features"))).filter((c) => c.kind?.id === "biome").map((c) => String(c.values.name)))]);
    default:
      return [];
  }
}
