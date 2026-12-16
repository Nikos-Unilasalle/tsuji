/**
 * A tab opened before a redeploy still runs the old entry script, whose lazy
 * chunks (three-motionbricks, rapier, …) carry hashes the new deploy no longer
 * serves: the first dynamic import of one then fails with "error loading
 * dynamically imported module". Vite reports those failures as
 * `vite:preloadError`; reloading picks up the current index.html and its
 * chunks. The document survives the reload through the autosave (App.tsx).
 *
 * Guarded so a chunk that is genuinely missing from the current deploy can't
 * loop the page: at most one reload per RELOAD_WINDOW_MS.
 */
const KEY = "tsuji.staleDeployReloadAt";
const RELOAD_WINDOW_MS = 30_000;

export function installStaleDeployReload(): void {
  if (!import.meta.env.PROD) return;
  window.addEventListener("vite:preloadError", (event) => {
    const last = Number(sessionStorage.getItem(KEY) ?? 0);
    if (Date.now() - last < RELOAD_WINDOW_MS) return; // already tried: let the error surface
    sessionStorage.setItem(KEY, String(Date.now()));
    console.warn("[deploy] A lazy chunk failed to load, the page is from an older deploy: reloading.", event);
    window.location.reload();
  });
}
