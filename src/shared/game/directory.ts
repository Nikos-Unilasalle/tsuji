import { liveGraph, nodeRef } from "../graph/nodeNames";
import { isClip } from "../graph/clipPlayback";
import { clipSequences } from "../graph/clipSequences";
import { openClipId } from "../graph/playheadStore";
import { walkNodes } from "../graph/groups";
import type { NodeInstance } from "../graph/types";
import { readStoryDoc } from "./cards/storyCards";
import { SOUND_EFFECT_NAMES } from "./soundNames";

/** Every name a game has given to something, for the panels to offer instead of asking to remember them. */

function gameNodes(): NodeInstance[] {
  const live = liveGraph();
  return live ? walkNodes(live.graph) : [];
}

const param = (n: NodeInstance, id: string): unknown => n.params[id] ?? liveGraph()?.registry.get(n.type)?.defaultParams[id];

/** The events told by the stories themselves and by the markers of Timelines: "emit bell". */
export function sentEvents(): Set<string> {
  const told = gameNodes().flatMap((n) => [n.type === "game/story" ? String(param(n, "script") ?? "") : "", ...(n.subgraph?.markers ?? []).map((m) => m.then ?? "")]);
  return new Set(told.flatMap((text) => [...text.matchAll(/^\s*emit\s+(\S+)/gm)].map((m) => m[1])));
}

export type NameSource = "beats" | "places" | "events" | "vars" | "sounds" | "notes" | "gestures" | "clips" | "markers" | "sequences";

/** Suggestions for a field that names something. */
export function namesFor(source: NameSource): { value: string; label?: string }[] {
  const stories = () => gameNodes().filter((n) => n.type === "game/story").map((n) => readStoryDoc(String(param(n, "script") ?? "")));
  const unique = (list: string[]) => [...new Set(list.filter(Boolean))].map((value) => ({ value }));
  switch (source) {
    case "events":
      return unique([...sentEvents()]);
    case "beats":
      return unique(stories().flatMap((d) => d.scenes.map((s) => s.name)));
    case "places":
      return unique(stories().flatMap((d) => d.places.map((p) => p.name)));
    case "vars":
      return unique(stories().flatMap((d) => [...d.ins, ...d.outs, ...d.vars].map((v) => v.name).concat(d.scenes.map((s) => `seen ${s.name}`))));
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
      return unique(["none", "reach", "strike", "sit", "phone", "wave", "cold", ...gameNodes().filter((n) => (n.type === "rig/biped-pose" || n.type === "rig/biped-dance") && n.params.name).map((n) => nodeRef(n))]);
    default:
      return [];
  }
}
