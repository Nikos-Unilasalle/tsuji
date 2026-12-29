import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_REGISTRY } from "../shared/graph/nodes";
import { findRenderNodeId } from "../shared/graph/nodes/render";
import { collectKeyboardBindings, setGraphKeyBindings, setPlaybackActive } from "../shared/graph/playbackKeys";
import { rehydrateFileNodesFromDisk } from "../shared/graph/rehydrateFiles";
import { rehydrateGraphParams } from "../shared/graph/rehydrateParams";
import { deserializeProject } from "../shared/graph/storage";
import type { Graph } from "../shared/graph/types";
import { wantsPointerLock } from "../shared/game/playerInput";
import { Viewport } from "../shared/three/Viewport";
import "./play-window.css";

/** `#/play/<file>` — a demo from public/demos, by file name only, so the address can never point anywhere else. */
export function playedFile(hash: string): string | null {
  const m = decodeURIComponent(hash).match(/^#\/play\/([\w.-]+\.tsuji)$/);
  return m ? m[1] : null;
}

export function openPlayWindow(file: string): void {
  window.location.hash = `#/play/${file}`;
  window.location.reload();
}

const T = { loading: "The land is taking shape…", failed: "This project could not be opened", paused: "Paused", resume: "Click to resume", full: "Full screen", edit: "See the graph" };

/**
 * A project played as a game: its camera, its sound and its story, full window, with nothing of the editor around it.
 * Losing the mouse (Esc) or the window pauses; a click takes it back.
 */
export function PlayWindow() {
  const [graph, setGraph] = useState<Graph | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  /** The moment the game started counting from — taken when the graph is there, not while it was loading. */
  const [epochMs, setEpochMs] = useState(0);
  const [paused, setPaused] = useState(false);
  const hadPointer = useRef(false);
  const file = useMemo(() => playedFile(window.location.hash), []);

  useEffect(() => {
    if (!file) {
      setError(window.location.hash);
      return;
    }
    let gone = false;
    void fetch(`demos/${file}`)
      .then((r) => {
        if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
        return r.text();
      })
      .then(async (text) => {
        if (gone) return;
        const project = deserializeProject(text);
        const canvas = project.canvases[project.activeCanvas] ?? project.canvases[0];
        // Its models, pictures and sounds: the file only names them.
        await rehydrateFileNodesFromDisk(canvas);
        if (gone) return;
        // One frame on screen first: building a landscape holds the page for a second or two.
        requestAnimationFrame(() => setTimeout(() => {
          if (gone) return;
          setEpochMs(Date.now());
          setGraph(rehydrateGraphParams(canvas, DEFAULT_REGISTRY));
        }, 60));
      })
      .catch((e: Error) => !gone && setError(e.message));
    return () => {
      gone = true;
    };
  }, [file]);

  const lock = useRef(false);
  useEffect(() => {
    if (paused) lock.current = wantsPointerLock();
  }, [paused]);

  const playing = graph !== null && !paused;
  useEffect(() => {
    if (graph) setGraphKeyBindings(collectKeyboardBindings(graph.nodes));
    setPlaybackActive(playing);
  }, [graph, playing]);

  useEffect(() => {
    // The page itself must not scroll, tab away or click a button because the player jumped.
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey && !e.metaKey && !e.altKey && ["Space", "Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Quote", "Slash"].includes(e.code)) e.preventDefault();
    };
    const onLock = () => {
      if (document.pointerLockElement) {
        hadPointer.current = true;
        setPaused(false);
      } else if (hadPointer.current) {
        hadPointer.current = false;
        setPaused(true);
      }
    };
    const onHide = () => document.hidden && setPaused(true);
    window.addEventListener("keydown", onKey);
    document.addEventListener("pointerlockchange", onLock);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerlockchange", onLock);
      document.removeEventListener("visibilitychange", onHide);
    };
  }, []);

  const resume = useCallback(() => {
    setPaused(false);
    // A scene one drags, or that has no use for the mouse, leaves it to the player.
    const canvas = lock.current ? document.querySelector(".play-window canvas") : null;
    if (canvas instanceof HTMLCanvasElement) {
      try {
        void Promise.resolve(canvas.requestPointerLock()).catch(() => {});
      } catch {
        /* not available: dragging turns the view */
      }
    }
  }, []);
  const fullscreen = () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void document.documentElement.requestFullscreen().catch(() => {});
  };
  const edit = () => {
    window.location.hash = "";
    window.location.reload();
  };

  // For driving the game from the outside while working on it: tests, captures, a console.
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    void import("../shared/game/storyRuntime").then((m) => {
      (window as unknown as { __game?: unknown }).__game = { story: (name = "main") => m.findStory(name) };
    });
  }, []);

  const renderNodeId = graph ? findRenderNodeId(graph) : undefined;
  const onEvaluated = useCallback(() => setReady(true), []);
  return (
    <div className="play-window">
      {graph && renderNodeId && (
        <Viewport graph={graph} registry={DEFAULT_REGISTRY} renderNodeId={renderNodeId} epochMs={epochMs} outputMode exclusive isPlaying={playing} onEvaluatedResults={onEvaluated} keyframesEnabled={false} />
      )}
      <div className={`play-loading${ready ? " play-loading-done" : ""}`}>{error ? `${T.failed}: ${error}` : T.loading}</div>
      {paused && (
        <div className="play-pause" onClick={resume}>
          <div className="play-pause-title">{T.paused}</div>
          <div>{T.resume}</div>
          <div className="play-pause-buttons" onClick={(e) => e.stopPropagation()}>
            <button onClick={fullscreen}>{T.full}</button>
            <button onClick={edit}>{T.edit}</button>
          </div>
        </div>
      )}
    </div>
  );
}
