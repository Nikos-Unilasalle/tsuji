import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  CaptureViewKind,
  FalStatus,
  availableViews,
  buildFalInput,
  captureView,
  findFalPreset,
  getFalKey,
  getFalModel,
  runFal,
  saveGeneratedImage,
} from "../shared/ai/falImage";
import "./ai-render-panel.css";

const PROMPT_STORAGE = "tsuji_ai_last_prompt";
const STRENGTH_STORAGE = "tsuji_ai_strength";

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
  source: string;
  imageUrl: string;
}

const VIEW_LABELS: Record<CaptureViewKind, string> = { camera: "Camera", "3d": "3D View" };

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
 * Floating, non-blocking panel: the views stay interactive behind it, so the
 * user can reframe the shot and hit Recapture. Stays mounted once opened
 * (TopBar keeps it), so a running request and the session's results survive
 * closing it.
 */
export const AiRenderPanel: React.FC<AiRenderPanelProps> = ({ isOpen, onClose, onOpenSettings }) => {
  const [view, setView] = useState<CaptureViewKind>("camera");
  const [views, setViews] = useState<CaptureViewKind[]>([]);
  const [capture, setCapture] = useState<string | null>(null);
  const [prompt, setPrompt] = useState(() => localStorage.getItem(PROMPT_STORAGE) ?? "");
  const [strength, setStrength] = useState(() => {
    const v = Number(localStorage.getItem(STRENGTH_STORAGE));
    return Number.isFinite(v) && v > 0 && v <= 1 ? v : 0.85;
  });
  const [hasKey, setHasKey] = useState(() => Boolean(getFalKey()));
  const [model, setModel] = useState(() => getFalModel());
  const [status, setStatus] = useState<FalStatus | null>(null);
  const [queuePos, setQueuePos] = useState<number | undefined>();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [history, setHistory] = useState<Generation[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [showOriginal, setShowOriginal] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const nextId = useRef(1);
  const busy = status !== null;

  const doCapture = useCallback(async (kind: CaptureViewKind) => {
    // A resize clears the WebGL buffer until the next draw — let a frame or two land first.
    await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
    const shot = captureView(kind);
    setCapture(shot);
    setShowOriginal(false);
    if (!shot) setError(`The ${VIEW_LABELS[kind]} is not on screen. Show it in the workspace, then Recapture.`);
    else setError(null);
  }, []);

  // Each opening: refresh settings and grab the view as it is right now.
  useEffect(() => {
    if (!isOpen) return;
    setHasKey(Boolean(getFalKey()));
    setModel(getFalModel());
    const avail = availableViews();
    setViews(avail);
    const kind = avail.includes(view) ? view : avail[0] ?? view;
    setView(kind);
    if (!busy) void doCapture(kind);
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

  const generate = async () => {
    const key = getFalKey();
    setHasKey(Boolean(key));
    if (!key || !capture || !prompt.trim() || busy) return;
    const modelId = getFalModel();
    setModel(modelId);
    localStorage.setItem(PROMPT_STORAGE, prompt);
    localStorage.setItem(STRENGTH_STORAGE, String(strength));
    setError(null);
    setNotice(null);
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    try {
      const images = await runFal({
        apiKey: key,
        modelId,
        input: buildFalInput(modelId, prompt.trim(), capture, strength),
        signal: ctrl.signal,
        onStatus: (s, pos) => {
          setStatus(s);
          setQueuePos(pos);
        },
      });
      const gens = images.map((img) => ({
        id: nextId.current++,
        prompt: prompt.trim(),
        model: modelId,
        source: capture,
        imageUrl: img.url,
      }));
      setHistory((h) => [...gens, ...h]);
      setSelectedId(gens[0].id);
      setShowOriginal(false);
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
  const preset = findFalPreset(model);
  const usesStrength = preset ? preset.usesStrength : false;

  const save = async () => {
    if (!selected) return;
    try {
      const name = await saveGeneratedImage(selected.imageUrl);
      if (name) setNotice(`Saved ${name}`);
    } catch (e) {
      setError((e as Error).message || String(e));
    }
  };

  if (!isOpen) return null;

  const shown = selected && !showOriginal ? selected.imageUrl : selected && showOriginal ? selected.source : capture;

  return createPortal(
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
                setSelectedId(null);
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
            setSelectedId(null);
            void doCapture(view);
          }}
          title="Snapshot the view again as it is now"
        >
          Recapture
        </button>
      </div>

      <div className={`ai-panel-preview ${busy ? "is-busy" : ""}`}>
        {shown ? <img src={shown} alt={selected && !showOriginal ? "AI result" : "Captured view"} /> : <div className="ai-panel-empty">No capture</div>}
        {busy && <div className="ai-panel-progress">{statusText(status, queuePos)}</div>}
        {selected && !busy && (
          <span className="ai-panel-badge">{showOriginal ? "Original" : "AI result"}</span>
        )}
      </div>

      {selected && (
        <div className="ai-panel-row">
          <button
            type="button"
            className="ai-panel-btn"
            onPointerDown={() => setShowOriginal(true)}
            onPointerUp={() => setShowOriginal(false)}
            onPointerLeave={() => setShowOriginal(false)}
            title="Hold to compare with the captured view"
          >
            Hold to compare
          </button>
          <button type="button" className="ai-panel-btn" onClick={save}>
            Save image…
          </button>
          <button type="button" className="ai-panel-btn" onClick={() => setSelectedId(null)} title="Back to the current capture">
            Back to capture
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

      {usesStrength && (
        <label className="ai-panel-strength">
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
                setShowOriginal(false);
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
  );
};
