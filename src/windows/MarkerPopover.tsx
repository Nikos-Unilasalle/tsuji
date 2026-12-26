import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { MARKER_CARDS } from "../shared/game/cards/markerCards";
import type { Marker } from "../shared/graph/types";
import { ScriptCards } from "./ScriptCards";
import "./marker-popover.css";

interface MarkerPopoverProps {
  marker: Marker;
  /** Where the marker is on screen; the panel opens above it. */
  x: number;
  y: number;
  onRename: (label: string) => void;
  onActions: (then: string) => void;
  onDelete: () => void;
  onClose: () => void;
}

/** A Timeline's marker, opened: its name, and what happens when the playhead gets there. */
export function MarkerPopover({ marker, x, y, onRename, onActions, onDelete, onClose }: MarkerPopoverProps) {
  const [active, setActive] = useState(-1);
  const root = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const outside = (e: PointerEvent) => !root.current?.contains(e.target as Node) && close.current();
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      close.current();
    };
    window.addEventListener("pointerdown", outside, true);
    window.addEventListener("keydown", escape, true);
    return () => {
      window.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("keydown", escape, true);
    };
  }, []);

  return createPortal(
    <div
      ref={root} className="marker-popover" onMouseDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} onContextMenu={(e) => e.stopPropagation()}
      style={{ left: Math.max(170, Math.min(window.innerWidth - 170, x)), bottom: window.innerHeight - y + 12, maxHeight: y - 24 }}>
      <div className="marker-popover-head">
        <span>Marker at frame {marker.frame}</span>
        <button type="button" onClick={onDelete}>Delete</button>
        <button type="button" aria-label="Close" onClick={onClose}>×</button>
      </div>
      <input
        className="param-text-input" autoFocus={!marker.label} placeholder="Name (to play or go to it)" value={marker.label ?? ""}
        onChange={(e) => onRename(e.target.value)} onKeyDown={(e) => { e.stopPropagation(); if (e.key === "Enter") onClose(); }}
      />
      <div className="marker-popover-title">When the playhead gets here</div>
      <ScriptCards schema={MARKER_CARDS} text={marker.then ?? ""} active={active} onChange={(text, line) => { setActive(line); if (text !== (marker.then ?? "")) onActions(text); }} />
    </div>,
    document.body,
  );
}
