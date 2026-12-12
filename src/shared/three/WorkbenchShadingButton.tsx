import { useEffect, useRef, useState } from "react";
import type { WorkbenchSettings } from "./workbenchShading";

interface Props {
  settings: WorkbenchSettings;
  onChange: (next: WorkbenchSettings) => void;
  /** The render-light preview is on: the settings don't show right now. */
  inactive: boolean;
}

/**
 * HUD button + popover for the editor's normal-mode shading: Cavity (Screen
 * type, Ridge / Valley like Blender's Solid mode) and the cheap AO.
 */
export function WorkbenchShadingButton({ settings, onChange, inactive }: Props) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const set = (patch: Partial<WorkbenchSettings>) => onChange({ ...settings, ...patch });
  const active = settings.cavity || settings.ao;

  const slider = (label: string, key: "ridge" | "valley") => (
    <label className="workbench-shading-row">
      <span>{label}</span>
      <input
        type="range"
        min={0}
        max={2.5}
        step={0.05}
        value={settings[key]}
        disabled={!settings.cavity}
        onChange={(e) => set({ [key]: Number(e.target.value) })}
        onDoubleClick={() => set({ [key]: 1 })}
      />
      <span className="workbench-shading-value">{settings[key].toFixed(3)}</span>
    </label>
  );

  return (
    <div className="workbench-shading" ref={rootRef}>
      <button
        type="button"
        className={`viewport-hud-button ${active && !inactive ? "viewport-hud-button-active" : ""}`}
        onClick={() => setOpen((o) => !o)}
        title="Viewport shading — Cavity & Ambient Occlusion (normal mode)"
      >
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 3a9 9 0 0 0 0 18z" fill="currentColor" opacity="0.45" />
        </svg>
      </button>
      {open && (
        <div className="workbench-shading-popover" onPointerDown={(e) => e.stopPropagation()}>
          <label className="workbench-shading-check">
            <input type="checkbox" checked={settings.cavity} onChange={(e) => set({ cavity: e.target.checked })} />
            <span>Cavity</span>
            <span className="workbench-shading-type">Screen</span>
          </label>
          {slider("Ridge", "ridge")}
          {slider("Valley", "valley")}
          <label className="workbench-shading-check">
            <input type="checkbox" checked={settings.ao} onChange={(e) => set({ ao: e.target.checked })} />
            <span>Ambient Occlusion</span>
          </label>
          {inactive && (
            <div className="workbench-shading-note">Render lighting preview is on — these apply in normal mode.</div>
          )}
        </div>
      )}
    </div>
  );
}
