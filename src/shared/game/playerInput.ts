import { isPlaybackActive } from "../graph/playbackKeys";

/**
 * Mouse look and clicks, gathered between two frames. Listeners are installed once, on first use, and only act while
 * a scene that asked for them is running — the editor keeps its mouse the rest of the time.
 */

let installed = false;
let dx = 0;
let dy = 0;
let wheel = 0;
let clicks = 0;
let doubles = 0;
let dragging = false;
let wantsLock = false;
let lastAsked = 0;
let lastMove = 0;
const now = () => performance.now();

const onScene = (target: EventTarget | null) => target instanceof HTMLCanvasElement || (target instanceof HTMLElement && target.closest("[data-game-surface]") !== null);
const live = () => isPlaybackActive() && now() - lastAsked < 500;

function install(): void {
  if (installed || typeof window === "undefined") return;
  installed = true;
  window.addEventListener("pointerdown", (e) => {
    if (!live() || !onScene(e.target)) return;
    clicks++;
    dragging = true;
    const canvas = e.target instanceof HTMLCanvasElement ? e.target : document.querySelector("canvas");
    if (wantsLock && canvas && document.pointerLockElement !== canvas) {
      // Refused in some webviews: dragging still turns the view, so nothing is lost.
      try {
        void Promise.resolve(canvas.requestPointerLock()).catch(() => {});
      } catch {
        /* not available */
      }
    }
  });
  window.addEventListener("pointerup", () => (dragging = false));
  window.addEventListener("blur", () => (dragging = false));
  window.addEventListener("mousemove", (e) => {
    if (!live() || !(dragging || document.pointerLockElement)) return;
    // One browser now and then reports a jump of hundreds of pixels as the lock engages.
    if (Math.abs(e.movementX) > 300 || Math.abs(e.movementY) > 300) return;
    dx += e.movementX;
    dy += e.movementY;
    lastMove = now();
  });
  window.addEventListener("wheel", (e) => {
    if (!live()) return;
    if (document.pointerLockElement) wheel += Math.sign(e.deltaY);
    // A trackpad sends many small ones: each counts for what it is.
    else if (!wantsLock && onScene(e.target)) wheel += Math.max(-1, Math.min(1, e.deltaY / 100));
  }, { passive: true });
  window.addEventListener("dblclick", (e) => {
    if (live() && onScene(e.target)) doubles++;
  });
}

export interface LookDelta {
  dx: number;
  dy: number;
  wheel: number;
  /** Seconds since the mouse last turned the view. */
  idle: number;
  /** Clicked twice since the last time. */
  double: boolean;
}

/** Whether the scene being played turns its view with a captured mouse, rather than by dragging or not at all. */
export const wantsPointerLock = (): boolean => wantsLock && now() - lastAsked < 60_000;

export function takeLook(lock: boolean): LookDelta {
  if (typeof window === "undefined") return { dx: 0, dy: 0, wheel: 0, idle: 99, double: false };
  install();
  lastAsked = now();
  wantsLock = lock;
  const out = { dx, dy, wheel, idle: (now() - lastMove) / 1000, double: doubles > 0 };
  dx = 0;
  dy = 0;
  wheel = 0;
  doubles = 0;
  return out;
}

export function clickCount(): number {
  if (typeof window === "undefined") return 0;
  install();
  lastAsked = now();
  return clicks;
}
