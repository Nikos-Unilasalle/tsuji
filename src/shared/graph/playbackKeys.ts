import { NodeInstance } from "./types";
import { asMoveLayout, layoutKeys } from "./nodes/input";

/**
 * Which keys the running graph has claimed, so playback can take them back
 * from the editor's shortcuts.
 *
 * The collision is unavoidable and gets worse the more the engine can do: a
 * character walks on ZQSD, and in this editor S is the scale gizmo, Z is the
 * front view, D removes a curve point and Space toggles playback. Pressing S
 * to walk backwards would put the gizmo into scale mode behind the scene the
 * author is trying to drive.
 *
 * The rule is narrow on purpose — a shortcut is suppressed only when **all**
 * of these hold:
 *
 * - playback is running, and
 * - a Keyboard node in the current graph is actually listening for that key.
 *
 * So a graph with no Keyboard nodes keeps every shortcut while playing, and a
 * stopped graph keeps every shortcut regardless of what it listens for. The
 * editor only ever loses the keys the scene is genuinely using, and only while
 * the scene is running.
 */

/**
 * How each node type declares the keys it listens for.
 *
 * A registry rather than a hardcoded check, because the first version knew
 * only about `io/keyboard` — and the moment Move Input replaced those nodes in
 * every demo, the whole mechanism silently stopped working: the scene was
 * reading ZQSD while the editor still thought nobody was. Any future node that
 * reads the keyboard has to be added here, and that is the point of the list
 * being one obvious place rather than a condition buried in a loop.
 */
const KEY_CLAIMERS: Record<string, (params: Record<string, unknown>) => unknown[]> = {
  "io/keyboard": (params) => [params.key],
  // Named in gameStory.ts and gamePlay.ts; written out so this module does not import the whole game.
  "game/story": () => ["e", "enter", "space", "tab", "c", "arrowup", "arrowdown"],
  "game/player": () => ["z", "q", "s", "d", "w", "a", "arrowup", "arrowdown", "arrowleft", "arrowright", "space", "shift", "e"],
  "game/tile-board": () => ["z", "q", "s", "d", "w", "a", "arrowup", "arrowdown", "arrowleft", "arrowright", "backspace", "u", "r", "enter", "n"],
  "game/behavior": (params) => [params.crouchKey ?? "c", ...String(params.actions ?? "").split("\n").map((line) => line.split("|")[1]?.trim() ?? "")].filter(Boolean),
  "game/pulse": (params) => [params.key ?? "f"],
  "io/move-input": (params) => {
    const keys = layoutKeys(asMoveLayout(params.layout), [
      String(params.forwardKey ?? ""),
      String(params.backKey ?? ""),
      String(params.leftKey ?? ""),
      String(params.rightKey ?? ""),
    ]);
    return [
      ...keys.forward,
      ...keys.back,
      ...keys.left,
      ...keys.right,
      params.jumpKey,
      params.sprintKey,
    ];
  },
};

let claimedKeys: ReadonlySet<string> = new Set();
let playbackActive = false;

/**
 * Normalises a key name the way the Keyboard node stores it — see
 * `isKeyPressed` in nodes/keyboard.ts, which lowercases both `e.key` and
 * `e.code` into one set.
 */
export function normalizeKeyName(name: unknown): string {
  const raw = String(name ?? "").toLowerCase();
  // The one name with two spellings: `e.key` is " " while `e.code` is "space",
  // and authors write either. Tested before trimming, or the space bar trims
  // away to nothing and never matches.
  if (raw === " ") return "space";
  return raw.trim();
}

/** Every key the graph's input nodes are listening for. */
export function collectKeyboardBindings(nodes: readonly NodeInstance[] | undefined | null): Set<string> {
  const keys = new Set<string>();
  if (!nodes) return keys;

  for (const node of nodes) {
    const claim = KEY_CLAIMERS[node.type];
    if (!claim) continue;
    for (const raw of claim(node.params ?? {})) {
      const key = normalizeKeyName(raw);
      if (key) keys.add(key);
    }
  }
  return keys;
}

export function setGraphKeyBindings(keys: Iterable<string>): void {
  const normalized = new Set<string>();
  for (const key of keys) {
    const name = normalizeKeyName(key);
    if (name) normalized.add(name);
  }
  claimedKeys = normalized;
}

/**
 * Shift + Space resets the simulations even while a scene has claimed Space, since a modified key is never reserved.
 * A scene that claims both, though, uses them together: Move Input's sprint and jump, where running and jumping at
 * once is the whole point. While such a scene runs the chord is its own, and Reset stays on its button.
 */
export function isResetChordClaimed(): boolean {
  return playbackActive && claimedKeys.has("space") && claimedKeys.has("shift");
}

export function getGraphKeyBindings(): ReadonlySet<string> {
  return claimedKeys;
}

const playbackListeners = new Set<(active: boolean) => void>();

export function setPlaybackActive(active: boolean): void {
  if (active === playbackActive) return;
  playbackActive = active;
  for (const listener of playbackListeners) listener(active);
}

/**
 * Called on Play and on Stop, whether or not anything is evaluating the graph: a viewport with no 3D, 2D or camera view
 * on screen is suspended, and what it last told the world (a playing song) would otherwise outlive the Stop.
 */
export function onPlaybackActiveChange(listener: (active: boolean) => void): () => void {
  playbackListeners.add(listener);
  return () => playbackListeners.delete(listener);
}

export function isPlaybackActive(): boolean {
  return playbackActive;
}

/** Only the fields the reservation test reads. */
export type KeyEventLike = Pick<KeyboardEvent, "key" | "code"> &
  Partial<Pick<KeyboardEvent, "shiftKey" | "altKey" | "ctrlKey" | "metaKey">>;

/**
 * True when this event's key is one the graph listens for.
 *
 * Both `key` and `code` are tested because the Keyboard node accepts either
 * spelling: "a" and "keya" both name the same physical key, and on an AZERTY
 * layout they are not the same letter — an author who wrote "q" means the
 * letter, one who wrote "keyq" means the position.
 */
export function isKeyClaimedByGraph(event: KeyEventLike): boolean {
  if (claimedKeys.size === 0) return false;

  const key = normalizeKeyName(event.key);
  const code = normalizeKeyName(event.code);
  return claimedKeys.has(key) || claimedKeys.has(code);
}

/**
 * The single check every editor shortcut makes before acting: is the scene
 * currently using this key?
 *
 * **A chord is never reserved.** A Keyboard node listens for a plain key, so
 * the scene claims the plain key and the editor keeps every combination built
 * on it. Without that split, a graph whose character jumps on Space would also
 * swallow Shift+Space — which is Reset Simulations, the one command you most
 * want while a simulation is running away from you.
 */
export function isKeyReservedForPlayback(event: KeyEventLike): boolean {
  if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return false;
  return playbackActive && isKeyClaimedByGraph(event);
}
