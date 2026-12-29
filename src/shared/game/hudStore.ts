import type { StoryHud } from "./storyRuntime";

/** What the Story nodes want on screen, for the overlay to draw. Written at evaluation, read by requestAnimationFrame. */
const huds = new Map<string, { hud: StoryHud; at: number }>();
const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

export function publishHud(nodeId: string, hud: StoryHud): void {
  huds.set(nodeId, { hud, at: now() });
}

export function withdrawHud(nodeId: string): void {
  huds.delete(nodeId);
}

/** The HUD being evaluated right now: one nobody has refreshed for a while belongs to a closed project. */
export function currentHud(): StoryHud | null {
  let best: { hud: StoryHud; at: number } | null = null;
  for (const h of huds.values()) if (now() - h.at < 600 && (!best || h.at > best.at)) best = h;
  return best?.hud ?? null;
}
