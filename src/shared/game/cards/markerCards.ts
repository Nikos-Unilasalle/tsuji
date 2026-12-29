import type { CardKind, CardSchema } from "./cards";
import { STORY_CARDS } from "./storyCards";

const CLIP = "#f472b6";

const OWN: CardKind[] = [
  { id: "stop", label: "Stop here", hint: "The timeline waits on this frame until it is played again.", group: "This timeline", color: CLIP, fields: [], sample: () => "stop", read: () => ({}), write: () => "stop", title: () => "" },
  {
    id: "goto", label: "Go to a marker", hint: "It goes on playing from there.", group: "This timeline", color: CLIP, sample: () => "goto start",
    fields: [{ id: "label", label: "Marker", kind: "text", from: "markers" }],
    read: (line) => ({ label: line.replace(/^\S+\s*/, "") }), write: (v) => `goto ${v.label}`, title: (v) => String(v.label),
  },
];

/** What happens at a marker: the Story's steps, where "stop" and "go to" speak of the timeline rather than of a scene. */
export const MARKER_CARDS: CardSchema = {
  ...STORY_CARDS, id: "marker", noun: "action", kinds: [...OWN, ...STORY_CARDS.kinds.filter((k) => !OWN.some((o) => o.id === k.id))],
};
