import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  CaptureViewKind,
  FalStatus,
  ViewCapture,
  availableViews,
  buildFalInput,
  captureView,
  findFalPreset,
  frameScreenRect,
  getFalKey,
  getFalModel,
  runFal,
  saveGeneratedImage,
} from "../shared/ai/falImage";
import "./ai-render-panel.css";

const PROMPT_STORAGE = "tsuji_ai_last_prompt";
// Per model: what suits plain img2img (moderate) is far too timid for the depth lock (full).
const strengthKey = (model: string) => `tsuji_ai_strength:${model}`;
const structureKey = (model: string) => `tsuji_ai_structure:${model}`;
const defaultStrength = (model: string) => (findFalPreset(model)?.usesStructure ? 1 : 0.6);
const DEFAULT_STRUCTURE = 0.6;

interface AiRenderPanelProps {
  isOpen: boolean;
  onClose: () => void;
  /** Opens Preferences on the AI tab (to enter the key). */
  onOpenSettings: () => void;
}

interface Generation {
  id: number;
  prompt: string;
  model: string;
  aligned: boolean;
  capture: ViewCapture;
  imageUrl: string;
}

type PreviewMode = "result" | "capture" | "depth" | "edges";

const VIEW_LABELS: Record<CaptureViewKind, string> = { camera: "Camera", "3d": "3D View" };

function readUnit(key: string, fallback: number): number {
  const v = Number(localStorage.getItem(key));
  return Number.isFinite(v) && v > 0 && v <= 1 ? v : fallback;
}

function statusText(status: FalStatus | null, queuePosition?: number): string {
  switch (status) {
    case "SUBMITTING":
      return "Uploading capture…";
    case "IN_QUEUE":
      return queuePosition ? `In queue (position ${queuePosition})…` : "In queue…";
    case "IN_PROGRESS":
      return "Generating…";
    case "COMPLETED":
      return "Fetching result…";
    default:
      return "";
  }
}

/**
 * Laid exactly over the frame of the pane the result was captured from, so
 * the generation can be checked against (and blended with) the live view.
 * Tracks the pane every frame — resizing the workspace keeps it in place.
 */
const ResultOverlay: React.FC<{ kind: CaptureViewKind; url: string; opacity: number }> = ({ kind, url, opacity }) => {
  const [rect, setRect] = useState<DOMRect | null>(() => frameScreenRect(kind));
  useEffect(() => {
    let raf = 0;
    let last = "";
    const tick = () => {
      const r = frameScreenRect(kind);
      const key = r ? `${r.left},${r.top},${r.width},${r.height}` : "";
      if (key !== last) {
        last = key;
        setRect(r);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [kind]);
  if (!rect) return null;
  return createPortal(
    <img
      className="ai-overlay"
      src={url}
      alt=""
      style={{ left: rect.left, top: rect.top, width: rect.width, height: rect.height, opacity }}
    />,
    document.body,
  );
};

/**
 * Floating, non-blocking panel: the views stay interactive behind it, so the
 * user can reframe the shot and hit Recapture. Stays mounted once opened
 * (TopBar keeps it), so a running request and the session's results survive
 * closing it.
 */
export const AiRenderPanel: React.FC<AiRenderPanelProps> = ({ isOpen, onClose, onOpenSettings }) => {
  const [view, setView] = useState<CaptureViewKind>("camera");
  const [views, setViews] = useState<CaptureViewKind[]>([]);
  const [capture, setCapture] = useState<ViewCapture | null>(null);
  const [prompt, setPrompt] = useState(() => localStorage.getItem(PROMPT_STORAGE) ?? "");
  const [strength, setStrength] = useState(() => readUnit(strengthKey(getFalModel()), defaultStrength(getFalModel())));
  const [structure, setStructure] = useState(() => readUnit(structureKey(getFalModel()), DEFAULT_STRUCTURE));
  const [hasKey, setHasKey] = useState(() => Boolean(getFalKey()));
  const [model, setModel] = useState(() => getFalModel());
  const [status, setStatus] = useState<FalStatus | null>(null);
  const [queuePos, setQueuePos] = useState<number | undefined>();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [history, setHistory] = useState<Generation[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [preview, setPreview] = useState<PreviewMode>("capture");
  const [overlay, setOverlay] = useState(false);
  const [overlayOpacity, setOverlayOpacity] = useState(1);
  const abortRef = useRef<AbortController | null>(null);
  const nextId = useRef(1);
  const busy = status !== null;

  const doCapture = useCallback(async (kind: CaptureViewKind) => {
    // A resize clears the WebGL buffer until the next draw — let a frame or two land first.
    await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
    const shot = await captureView(kind);
    setCapture(shot);
    setSelectedId(null);
    setPreview("capture");
    if (!shot) setError(`The ${VIEW_LABELS[kind]} is not on screen. Show it in the workspace, then Recapture.`);
    else setError(null);
  }, []);

  // Each opening: refresh settings and grab the view as it is right now.
  useEffect(() => {
    if (!isOpen) return;
    setHasKey(Boolean(getFalKey()));
    const m = getFalModel();
    setModel(m);
    setStrength(readUnit(strengthKey(m), defaultStrength(m)));
    setStructure(readUnit(structureKey(m), DEFAULT_STRUCTURE));
    const avail = availableViews();
    setViews(avail);
    const kind = avail.includes(view) ? view : avail[0] ?? view;
    setView(kind);
    if (!busy && selectedId === null) void doCapture(kind);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  // Panes come and go with the workspace toggles — keep the view buttons in step.
  useEffect(() => {
    if (!isOpen) return;
    const id = window.setInterval(() => {
      const next = availableViews();
      setViews((prev) => (prev.length === next.length && prev.every((v, i) => v === next[i]) ? prev : next));
    }, 1000);
    return () => window.clearInterval(id);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen, onClose]);

  const preset = findFalPreset(model);

  const generate = async () => {
    const key = getFalKey();
    setHasKey(Boolean(key));
    if (!key || !capture || !prompt.trim() || busy) return;
    const modelId = getFalModel();
    setModel(modelId);
    const p = findFalPreset(modelId);
    localStorage.setItem(PROMPT_STORAGE, prompt);
    localStorage.setItem(strengthKey(modelId), String(strength));
    localStorage.setItem(structureKey(modelId), String(structure));
    setError(null);
    setNotice(null);
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const shot = capture;
    try {
      const images = await runFal({
        apiKey: key,
        modelId,
        input: buildFalInput(modelId, {
          prompt: prompt.trim(),
          imageUrl: shot.image,
          depthUrl: shot.depth,
          edgesUrl: shot.edges,
          strength,
          structure,
          width: shot.width,
          height: shot.height,
        }),
        signal: ctrl.signal,
        onStatus: (s, pos) => {
          setStatus(s);
          setQueuePos(pos);
        },
      });
      const gens: Generation[] = images.map((img) => ({
        id: nextId.current++,
        prompt: prompt.trim(),
        model: modelId,
        aligned: p ? p.aligned : true,
        capture: shot,
        imageUrl: img.url,
      }));
      setHistory((h) => [...gens, ...h]);
      setSelectedId(gens[0].id);
      setPreview("result");
    } catch (e) {
      if ((e as Error).name !== "AbortError") setError((e as Error).message || String(e));
    } finally {
      abortRef.current = null;
      setStatus(null);
      setQueuePos(undefined);
    }
  };

  const cancel = () => abortRef.current?.abort();

  const selected = history.find((g) => g.id === selectedId) ?? null;
  const shownCapture = selected?.capture ?? capture;

  const save = async () => {
    if (!selected) return;
    try {
      const { frameWidth, frameHeight } = selected.capture;
      const name = await saveGeneratedImage(
        selected.imageUrl,
        "tsuji_ai_render",
        selected.aligned ? { width: frameWidth, height: frameHeight } : undefined,
      );
      if (name) setNotice(`Saved ${name}${selected.aligned ? ` (${frameWidth}×${frameHeight}, matches the view)` : ""}`);
    } catch (e) {
      setError((e as Error).message || String(e));
    }
  };

  const previewUrl =
    preview === "result" && selected
      ? selected.imageUrl
      : preview === "depth"
      ? shownCapture?.depth ?? null
      : preview === "edges"
      ? shownCapture?.edges ?? null
      : shownCapture?.image ?? null;

  // The overlay outlives the panel being closed — it's how the result is compared with the live view.
  const overlayNode =
    overlay && selected ? (
      <ResultOverlay kind={selected.capture.kind} url={selected.imageUrl} opacity={overlayOpacity} />
    ) : null;

  if (!isOpen) return overlayNode;

  return (
    <>
      {overlayNode}
      {createPortal(
        <div className="ai-panel" role="dialog" aria-label="AI Render">
          <div className="ai-panel-header">
            <span className="ai-panel-title">AI Render</span>
            <span className="ai-panel-model" title={model}>
              {preset?.label ?? model}
            </span>
            <button type="button" className="ai-panel-icon-btn" onClick={onOpenSettings} title="AI settings">
              ⚙
            </button>
            <button type="button" className="ai-panel-icon-btn" onClick={onClose} title="Close (Esc)">
              ✕
            </button>
          </div>

          {!hasKey && (
            <div className="ai-panel-banner">
              Add your fal.ai API key to start.
              <button type="button" className="ai-panel-btn" onClick={onOpenSettings}>
                Open AI settings
              </button>
            </div>
          )}

          {preset && !preset.aligned && (
            <div className="ai-panel-warn">
              This model reframes freely — its result won’t line up with the view. Pick a Depth model in AI settings for a
              superposable image.
            </div>
          )}

          {preset?.usesStructure && capture && !capture.depth && (
            <div className="ai-panel-warn">
              No depth could be rendered for this view — it will be repainted without the depth lock, so things may move.
            </div>
          )}

          <div className="ai-panel-source">
            <div className="ai-panel-segmented">
              {(["camera", "3d"] as const).map((k) => (
                <button
                  key={k}
                  type="button"
                  className={view === k ? "active" : ""}
                  disabled={busy || !views.includes(k)}
                  title={views.includes(k) ? `Capture the ${VIEW_LABELS[k]}` : `${VIEW_LABELS[k]} is not shown in the workspace`}
                  onClick={() => {
                    setView(k);
                    void doCapture(k);
                  }}
                >
                  {VIEW_LABELS[k]}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="ai-panel-btn"
              disabled={busy}
              onClick={() => {
                setViews(availableViews());
                void doCapture(view);
              }}
              title="Snapshot the view again as it is now"
            >
              Recapture
            </button>
          </div>

          <div className={`ai-panel-preview ${busy ? "is-busy" : ""}`}>
            {previewUrl ? (
              <img src={previewUrl} alt={preview} />
            ) : (
              <div className="ai-panel-empty">{preview === "depth" ? "No depth for this view" : "No capture"}</div>
            )}
            {busy && <div className="ai-panel-progress">{statusText(status, queuePos)}</div>}
            {shownCapture && !busy && (
              <span className="ai-panel-badge">
                {shownCapture.width}×{shownCapture.height}
              </span>
            )}
          </div>

          <div className="ai-panel-row">
            <div className="ai-panel-segmented ai-panel-segmented-small">
              <button type="button" className={preview === "result" ? "active" : ""} disabled={!selected} onClick={() => setPreview("result")}>
                Result
              </button>
              <button type="button" className={preview === "capture" ? "active" : ""} onClick={() => setPreview("capture")}>
                Capture
              </button>
              <button
                type="button"
                className={preview === "depth" ? "active" : ""}
                disabled={!shownCapture?.depth}
                title={shownCapture?.depth ? "The scene depth sent as structure" : "No depth could be rendered for this view"}
                onClick={() => setPreview("depth")}
              >
                Depth
              </button>
              <button
                type="button"
                className={preview === "edges" ? "active" : ""}
                disabled={!shownCapture?.edges}
                title="The contours sent as structure"
                onClick={() => setPreview("edges")}
              >
                Edges
              </button>
            </div>
          </div>

          {selected && (
            <div className="ai-panel-overlay-row">
              <label className="ai-panel-check" title="Lay the result exactly over the view it was captured from">
                <input type="checkbox" checked={overlay} onChange={(e) => setOverlay(e.target.checked)} />
                Overlay on {VIEW_LABELS[selected.capture.kind]}
              </label>
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={overlayOpacity}
                disabled={!overlay}
                onChange={(e) => setOverlayOpacity(Number(e.target.value))}
                title="Overlay opacity"
              />
              <button type="button" className="ai-panel-btn" onClick={save}>
                Save…
              </button>
            </div>
          )}

          <textarea
            className="ai-panel-prompt"
            placeholder="Describe what the view should become — style, materials, light, what to add…"
            value={prompt}
            rows={3}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation(); // keep viewport/global shortcuts out of the prompt
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                void generate();
              }
            }}
          />

          {preset?.usesStructure && (
            <label className="ai-panel-strength" title="How tightly the result follows the scene's depth">
              <span>Structure</span>
              <input
                type="range"
                min={0.3}
                max={1}
                step={0.01}
                value={structure}
                disabled={busy}
                onChange={(e) => setStructure(Number(e.target.value))}
              />
              <span className="ai-panel-strength-value">{structure.toFixed(2)}</span>
            </label>
          )}
          {preset?.usesStrength && (
            <label className="ai-panel-strength" title={preset?.usesStructure ? "How much of the view is reinvented — the depth lock keeps things in place" : "How far the result may drift from the capture — above ~0.7 things start to move"}>
              <span>Strength</span>
              <input
                type="range"
                min={0.05}
                max={1}
                step={0.01}
                value={strength}
                disabled={busy}
                onChange={(e) => setStrength(Number(e.target.value))}
              />
              <span className="ai-panel-strength-value">{strength.toFixed(2)}</span>
            </label>
          )}

          <div className="ai-panel-row">
            {busy ? (
              <button type="button" className="ai-panel-btn ai-panel-btn-primary" onClick={cancel}>
                Cancel
              </button>
            ) : (
              <button
                type="button"
                className="ai-panel-btn ai-panel-btn-primary"
                disabled={!hasKey || !capture || !prompt.trim()}
                onClick={() => void generate()}
                title="Generate (⌘/Ctrl + Enter)"
              >
                Generate
              </button>
            )}
            <span className="ai-panel-hint">⌘/Ctrl + Enter</span>
          </div>

          {error && <div className="ai-panel-error">{error}</div>}
          {notice && <div className="ai-panel-notice">{notice}</div>}

          {history.length > 0 && (
            <div className="ai-panel-history">
              {history.map((g) => (
                <button
                  key={g.id}
                  type="button"
                  className={`ai-panel-thumb ${g.id === selectedId ? "active" : ""}`}
                  onClick={() => {
                    setSelectedId(g.id);
                    setPreview("result");
                  }}
                  title={g.prompt}
                >
                  <img src={g.imageUrl} alt={g.prompt} />
                </button>
              ))}
            </div>
          )}
        </div>,
        document.body,
      )}
    </>
  );
};
