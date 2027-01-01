import React, { useEffect, useRef, useState } from "react";
import "./share-menu.css";

/** What an export captures: the Render node's 3D frame, the 2D Render node's texture at its native size, or the Music
 * Viewer drawn full frame at the Render node's size. */
export type ExportSource = "3d" | "2d" | "music";

export interface ShareMenuProps {
  isOutputOpen: boolean;
  onToggleOutput: () => void;
  /** Only shown when the graph has a `view2d` node — nothing for that window to display otherwise. */
  hasView2DNode?: boolean;
  /** The graph has a Music Viewer: it can be filmed instead of the 3D view. */
  hasMusicViewer?: boolean;
  isView2DOpen?: boolean;
  onToggleView2D?: () => void;
  /** Absent hides the row entirely — e.g. no Render node to read frame count/fps from. */
  onExportVideo?: (source: ExportSource) => void;
  onExportSequence?: (source: ExportSource) => void;
  isExporting?: boolean;
  exportMode?: "video" | "sequence" | null;
  /** 0-1. */
  exportProgress?: number;
  /** Absent hides the row entirely — e.g. an empty graph, nothing to schematize. */
  onExportGraphSvg?: () => void;
  /** Opens the steps that lead to an address anyone can open the project at. */
  onShareLink?: () => void;
}

/**
 * The ways a graph leaves the app — the projector window, video file,
 * or image sequence — behind one button.
 *
 * They sat in the toolbar as peers of Timeline and Shortcuts, which put two
 * end-of-session actions in the middle of a row otherwise made of things you
 * touch constantly. Grouping them also gives Export somewhere to live
 * when there is no Render node: the row disappears instead of the whole
 * toolbar reflowing.
 */
export const ShareMenu: React.FC<ShareMenuProps> = ({
  isOutputOpen,
  onToggleOutput,
  hasView2DNode = false,
  hasMusicViewer = false,
  isView2DOpen = false,
  onToggleView2D,
  onExportVideo,
  onExportSequence,
  isExporting = false,
  exportMode = null,
  exportProgress = 0,
  onExportGraphSvg,
  onShareLink,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [source, setSource] = useState<ExportSource>("3d");
  const sources: ExportSource[] = ["3d", ...(hasView2DNode ? (["2d"] as const) : []), ...(hasMusicViewer ? (["music"] as const) : [])];
  const activeSource: ExportSource = sources.includes(source) ? source : "3d";
  const [panelPos, setPanelPos] = useState<{ top: number; right: number } | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  const toggleOpen = () => {
    if (!isOpen && rootRef.current) {
      const rect = rootRef.current.getBoundingClientRect();
      setPanelPos({
        top: rect.bottom + 6,
        right: Math.max(12, window.innerWidth - rect.right),
      });
    }
    setIsOpen((v) => !v);
  };

  useEffect(() => {
    if (!isOpen) return;
    const onPointerDown = (e: MouseEvent | PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setIsOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setIsOpen(false);
    };
    const onScrollOrResize = () => setIsOpen(false);

    window.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onScrollOrResize);
    window.addEventListener("scroll", onScrollOrResize, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onScrollOrResize);
      window.removeEventListener("scroll", onScrollOrResize, true);
    };
  }, [isOpen]);

  return (
    <div className="share-menu-root" ref={rootRef}>
      <button
        className={`top-bar-button top-bar-button-share${isOpen || isOutputOpen ? " top-bar-button-output-active" : ""}`}
        onClick={toggleOpen}
        title="Share a link, fullscreen output and export"
      >
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="18" cy="5" r="3" />
          <circle cx="6" cy="12" r="3" />
          <circle cx="18" cy="19" r="3" />
          <line x1="8.6" y1="10.5" x2="15.4" y2="6.5" />
          <line x1="8.6" y1="13.5" x2="15.4" y2="17.5" />
        </svg>
        {isExporting ? `Export… ${Math.round(exportProgress * 100)}%` : "Share"}
      </button>

      {isOpen && (
        <div
          className="share-menu-panel"
          style={panelPos ? { top: panelPos.top, right: panelPos.right } : { top: 44, right: 12 }}
        >
          <button
            type="button"
            className={`share-menu-item${isOutputOpen ? " is-active" : ""}`}
            onClick={() => {
              onToggleOutput();
              setIsOpen(false);
            }}
          >
            <span className="share-menu-item-label">{isOutputOpen ? "Close Output" : "Output"}</span>
            <span className="share-menu-item-desc">
              {isOutputOpen ? "Closes the external output window." : "Fullscreen projection on external monitor or projector."}
            </span>
          </button>

          {onShareLink && (
            <button
              type="button"
              className="share-menu-item"
              onClick={() => {
                onShareLink();
                setIsOpen(false);
              }}
            >
              <span className="share-menu-item-label">Share a Link</span>
              <span className="share-menu-item-desc">Put the project online: a game, an animation, anything. Whoever has the link opens it in a browser.</span>
            </button>
          )}

          {hasView2DNode && onToggleView2D && (
            <button
              type="button"
              className={`share-menu-item${isView2DOpen ? " is-active" : ""}`}
              onClick={() => {
                onToggleView2D();
                setIsOpen(false);
              }}
            >
              <span className="share-menu-item-label">{isView2DOpen ? "Close 2D Render" : "2D Render"}</span>
              <span className="share-menu-item-desc">
                {isView2DOpen ? "Closes the 2D Render window." : "Show the 2D Render node's texture in its own window."}
              </span>
            </button>
          )}

          {sources.length > 1 && (onExportVideo || onExportSequence) && (
            <div className="share-menu-source" role="radiogroup" aria-label="Export source">
              <span className="share-menu-source-label">Export source</span>
              <div className="share-menu-source-options">
                {sources.map((value) => (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={activeSource === value}
                    className={`share-menu-source-option${activeSource === value ? " is-active" : ""}`}
                    disabled={isExporting}
                    onClick={() => setSource(value)}
                  >
                    {value === "3d" ? "3D Render" : value === "2d" ? "2D Render" : "Music Viewer"}
                  </button>
                ))}
              </div>
            </div>
          )}

          {onExportVideo && (
            <button
              type="button"
              className="share-menu-item"
              disabled={isExporting}
              onClick={() => {
                onExportVideo(activeSource);
                setIsOpen(false);
              }}
            >
              <span className="share-menu-item-label">
                {isExporting && exportMode === "video" ? `Exporting Video… ${Math.round(exportProgress * 100)}%` : "Export Video"}
              </span>
              <span className="share-menu-item-desc">
                {activeSource === "music"
                  ? "The Music Viewer full frame with the song, frame by frame (MP4, fallback to WebM)."
                  : "Render the timeline frame-by-frame (MP4, fallback to WebM)."}
              </span>
            </button>
          )}

          {onExportSequence && (
            <button
              type="button"
              className="share-menu-item"
              disabled={isExporting}
              onClick={() => {
                onExportSequence(activeSource);
                setIsOpen(false);
              }}
            >
              <span className="share-menu-item-label">
                {isExporting && exportMode === "sequence" ? `Exporting Sequence… ${Math.round(exportProgress * 100)}%` : "Export PNG Sequence"}
              </span>
              <span className="share-menu-item-desc">
                {activeSource === "2d"
                  ? "Lossless PNGs at the 2D texture's native size, with alpha, packaged as a ZIP."
                  : "Lossless frame-by-frame PNG sequence packaged as a ZIP."}
              </span>
            </button>
          )}

          {onExportGraphSvg && (
            <button
              type="button"
              className="share-menu-item"
              onClick={() => {
                onExportGraphSvg();
                setIsOpen(false);
              }}
            >
              <span className="share-menu-item-label">Export Graph (SVG)</span>
              <span className="share-menu-item-desc">
                Vector schematic of the node graph as it's laid out — for docs, not a screenshot.
              </span>
            </button>
          )}
        </div>
      )}
    </div>
  );
};
