import { askClips } from "../graph/clipPlayback";
import { setNodeIssues } from "../graph/nodeIssues";
import { playSound } from "./sfx";
import { findStory } from "./storyRuntime";
import { parseInline } from "./storyScript";

/**
 * What a marker says as a Timeline's playhead goes by, in the Story's own words: a sound, an event, a setting turned.
 * With a story in the scene (a Story, or the one every Player has), it is the story that does it. Without one, a
 * timeline is still an animation: its sounds are heard and it can play other timelines.
 */
export function tellMarker(nodeId: string, steps: string, sounding: boolean): void {
  const { beat, errors } = parseInline(steps);
  if (errors.length > 0) return setNodeIssues(nodeId, errors.map((e) => `Marker, ${e}`));
  const story = findStory("main");
  if (story) return story.aside(beat);
  for (const { name, text } of beat.commands) {
    const [first, ...rest] = text.split(/\s+/).filter(Boolean);
    if (name === "sound") {
      if (sounding) playSound(first ?? "none", Number(rest[0] ?? 1), Number(rest[1] ?? 1));
    } else if (name === "play" || name === "pause") {
      const loop = rest[rest.length - 1] === "loop";
      if (first) askClips(first, { kind: name, label: (loop ? rest.slice(0, -1) : rest).join(" "), loop });
    } else setNodeIssues(nodeId, [`Marker: "${name}" needs a Story or a Player in the scene`]);
  }
}
