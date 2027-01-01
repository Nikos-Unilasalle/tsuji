import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DEFAULT_REGISTRY } from "../shared/graph/nodes";
import { findRenderNode } from "../shared/graph/nodes/render";
import { collectKeyboardBindings, setGraphKeyBindings, setPlaybackActive } from "../shared/graph/playbackKeys";
import { rehydrateFileNodesFromDisk } from "../shared/graph/rehydrateFiles";
import { rehydrateGraphParams } from "../shared/graph/rehydrateParams";
import { setPackedFiles } from "../shared/graph/browserFiles";
import { withActiveCamera } from "../shared/graph/activeCamera";
import { consumeCameraHandoffRequest } from "../shared/graph/cameraHandoffStore";
import { consumeCanvasSwitchRequest } from "../shared/graph/canvasSwitchStore";
import { findView2DNodeId } from "../shared/graph/nodes/view2d";
import { onSimulationReset } from "../shared/graph/simulationEpoch";
import { setSaveScope } from "../shared/saveScope";
import { askTitle, downloadProject, linkOptions, megabytes, playedProject, projectTitle, resolveLink } from "../shared/sharedProject";
import { deserializeProject } from "../shared/graph/storage";
import type { Graph } from "../shared/graph/types";
import { wantsPointerLock } from "../shared/game/playerInput";
import { Viewport } from "../shared/three/Viewport";
import "./play-window.css";

export function openPlayWindow(file: string): void {
  window.location.hash = `#/play/${file}`;
  window.location.reload();
}

const T = { loading: "The land is taking shape…", fetching: "Loading", opening: "Opening…", from: "Shared from", untitled: "A Tsuji project", play: "Play", empty: "There is nothing in this project", failed: "This project could not be opened", paused: "Paused", resume: "Click to resume", full: "Full screen", edit: "See the graph" };

/** The project's own timeline, when it has one: how many frames go round. */
function timelineOf(graph: Graph): number {
  const render = findRenderNode(graph);
  if (!render || Number(render.params.timelineEnabled ?? 1) === 0) return 0;
  const count = Math.round(Number(render.params.frameCount));
  return count > 0 ? count : 120;
}

/** The 2D Render node, in a project that wires nothing into its 3D one. */
function flatOutput(graph: Graph): string | undefined {
  const render = findRenderNode(graph);
  return render && graph.connections.some((c) => c.toNode === render.id && c.toSocket === "geometry") ? undefined : findView2DNodeId(graph);
}

/**
 * A project by itself, full window, with nothing of the editor around it: a game with its camera, its sound and its
 * story, an animation going round its timeline, a 2D picture, a song. One of Tsuji's own, or anybody's from a link.
 * Losing the mouse (Esc) or the window pauses; a click takes it back.
 */
export function PlayWindow() {
  const [canvases, setCanvases] = useState<Graph[] | null>(null);
  const [active, setActive] = useState(0);
  const graph = canvases?.[active] ?? null;
  const [frame, setFrame] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState("");
  const [ready, setReady] = useState(false);
  /** The moment the game started counting from — taken when the graph is there, not while it was loading. */
  const [epochMs, setEpochMs] = useState(0);
  const played = useMemo(() => playedProject(window.location.hash), []);
  /** Somebody else's project waits for a click: one sees whose it is, and a browser lets no sound out before one. */
  const [started, setStarted] = useState(played?.kind !== "link");
  const [paused, setPaused] = useState(false);
  const hadPointer = useRef(false);
  const host = useMemo(() => {
    try {
      return played?.kind === "link" ? resolveLink(played.link, linkOptions()).host : "";
    } catch {
      return "";
    }
  }, [played]);
  const [title, setTitle] = useState(() => (played?.kind === "link" ? projectTitle(played.link) : ""));

  useEffect(() => {
    if (!played) {
      setError(window.location.hash);
      return;
    }
    const stop = new AbortController();
    const gone = () => stop.signal.aborted;
    const read = async (): Promise<string> => {
      if (played.kind === "demo") {
        const r = await fetch(`demos/${played.file}`, { signal: stop.signal });
        if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
        return r.text();
      }
      const from = resolveLink(played.link, linkOptions());
      setSaveScope(from.identity);
      void askTitle(from, stop.signal).then((name) => name && !gone() && setTitle(name));
      return downloadProject(from, (loaded, total) => !gone() && setProgress(total ? `${megabytes(loaded)} of ${megabytes(total)}` : megabytes(loaded)), stop.signal);
    };
    void read()
      .then(async (text) => {
        if (gone()) return;
        const project = deserializeProject(text);
        if (project.canvases.every((c) => c.nodes.length === 0)) throw new Error(T.empty);
        setPackedFiles(project.files);
        // Their models, pictures and sounds: the nodes only name them.
        await Promise.all(project.canvases.map((c) => rehydrateFileNodesFromDisk(c)));
        if (gone()) return;
        setProgress("");
        // One frame on screen first: building a landscape holds the page for a second or two.
        requestAnimationFrame(() => setTimeout(() => {
          if (gone()) return;
          setEpochMs(Date.now());
          setActive(project.activeCanvas);
          setCanvases(project.canvases.map((c) => rehydrateGraphParams(c, DEFAULT_REGISTRY)));
        }, 60));
      })
      .catch((e: Error) => !gone() && setError(e.message));
    return () => stop.abort();
  }, [played]);

  const lock = useRef(false);
  useEffect(() => {
    if (paused) lock.current = wantsPointerLock();
  }, [paused]);

  const playing = graph !== null && started && !paused;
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
    setStarted(true);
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

  // What a node asks of the page around it, which it cannot reach by itself.
  const onEvaluated = useCallback(() => {
    setReady(true);
    const canvas = consumeCanvasSwitchRequest();
    if (canvas !== null) {
      setActive(canvas);
      setFrame(0);
    }
    const camera = consumeCameraHandoffRequest();
    if (camera !== null) setCanvases((all) => all?.map((c) => withActiveCamera(c, camera)) ?? null);
  }, []);
  useEffect(() => onSimulationReset(() => setFrame(0)), []);
  const frames = graph ? timelineOf(graph) : 0;
  return (
    <div className="play-window">
      {graph && (
        <Viewport
          graph={graph}
          registry={DEFAULT_REGISTRY}
          renderNodeId={findRenderNode(graph)?.id ?? ""}
          view2DNodeId={flatOutput(graph)}
          epochMs={epochMs}
          outputMode
          exclusive
          isPlaying={playing}
          onEvaluatedResults={onEvaluated}
          currentFrame={frames > 0 ? Math.min(frame, frames - 1) : -1}
          totalFrames={frames}
          onFrameChange={frames > 0 ? setFrame : undefined}
          keyframesEnabled={false}
        />
      )}
      <div className={`play-loading${ready && !error ? " play-loading-done" : ""}`}>
        {/* A shared project's title comes up in the same place: these words leave at once, and only the dark fades. */}
        {(!host || !ready || error) && (
          <>
            <div>{error ? `${T.failed}: ${error}` : progress ? `${T.fetching} ${progress}` : host ? T.opening : T.loading}</div>
            {host && <div className="play-from">{`${T.from} ${host}`}</div>}
          </>
        )}
      </div>
      {ready && !started && !error && (
        <div className="play-pause play-start" onClick={resume}>
          <div className="play-pause-title">{title || T.untitled}</div>
          <div className="play-from">{`${T.from} ${host}`}</div>
          <button className="play-start-button">{`▶ ${T.play}`}</button>
        </div>
      )}
      {paused && started && (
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
