/** What a Timeline is told by name. */
export interface ClipRequest {
  kind: "play" | "pause";
  label?: string;
  loop?: boolean;
  /** Seconds to pass from what is on screen to the sequence; the Timeline's own setting when not said. */
  fade?: number;
  /** As it is once all of it has been played: a saved game, a story started in the middle. */
  settled?: boolean;
}

/** "door open", "hero walk loop in 0.3": the Timeline, the sequence, and how. */
export function readClipOrder(kind: ClipRequest["kind"], text: string): { name: string; request: ClipRequest } | null {
  const [name = "", ...rest] = text.trim().split(/\s+/);
  if (!name) return null;
  let label = rest.join(" ");
  const request: ClipRequest = { kind, loop: false };
  // Either way round.
  for (let i = 0; i < 2; i++) {
    const fade = label.match(/(?:^|\s)in\s+(\d*\.?\d+)$/);
    if (fade && request.fade === undefined) {
      request.fade = Number(fade[1]);
      label = label.slice(0, fade.index).trim();
    }
    if (/(?:^|\s)loop$/.test(label)) {
      request.loop = true;
      label = label.slice(0, -4).trim();
    }
  }
  return { name, request: { ...request, label } };
}
