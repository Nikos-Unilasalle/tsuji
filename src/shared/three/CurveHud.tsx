import type { ReactNode } from "react";
import { HudBar, HudColumnSeparator, HudSeparator, HudToolColumn } from "./HudToolbars";
import type { NodeInstance } from "../graph/types";

/**
 * The curve palette: tools on the points of the path being edited (Curve
 * from Points, or the node it feeds — Curve to Mesh, Curve Deform...), and a
 * bar for the curve's own shape (Closed, Type). The tools act through the
 * viewport, which owns the picked points; the bar writes the node's params.
 */

export type CurveOp = "selectAll" | "subdivide" | "extrude" | "delete";

/** What the palette needs to know about the edited path, mirrored out of the viewport's frame loop. */
export interface CurveEditInfo {
  /** The node that owns the points (the one whose params the bar edits). */
  nodeId: string;
  count: number;
  /** Points picked in the viewport, the last one active. */
  selection: number[];
  /** False while the points come wired in: they can be moved, not added or removed. */
  editable: boolean;
}

const icon = (children: ReactNode) => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    {children}
  </svg>
);

const TOOLS: { op: Exclude<CurveOp, "selectAll">; title: string; glyph: ReactNode; minPicked: number }[] = [
  {
    op: "subdivide",
    title: "Subdivide — a new point in the middle of each segment between picked points (or after a lone one)",
    minPicked: 1,
    glyph: (
      <>
        <path d="M4 18 C 8 6, 16 6, 20 18" />
        <circle cx="4" cy="18" r="2" fill="currentColor" />
        <circle cx="20" cy="18" r="2" fill="currentColor" />
        <circle cx="12" cy="9" r="2.4" />
      </>
    ),
  },
  {
    op: "extrude",
    title: "Extrude — a new point past the picked end, or after the picked point (E: it follows the mouse until you click)",
    minPicked: 1,
    glyph: (
      <>
        <path d="M4 20 C 6 14, 9 12, 12 11" />
        <circle cx="4" cy="20" r="2" fill="currentColor" />
        <path d="M13 11 L 20 4" strokeDasharray="2 2.5" />
        <path d="M15 4h5v5" />
      </>
    ),
  },
  {
    op: "delete",
    title: "Delete the picked points (X / Delete) — a curve keeps at least two",
    minPicked: 1,
    glyph: (
      <>
        <path d="M4 7h16" />
        <path d="M9 7V4h6v3" />
        <path d="M6 7l1 13h10l1-13" />
        <path d="M10 11v5M14 11v5" />
      </>
    ),
  },
];

const CURVE_TYPES = [
  { id: "catmull", label: "Smooth", title: "Catmull-Rom: passes through every point" },
  { id: "bezier", label: "Bézier", title: "Bézier: the points in between pull the curve" },
  { id: "linear", label: "Linear", title: "Straight segments from point to point" },
] as const;

export function CurveHud({
  info,
  node,
  maxRows,
  left,
  onOp,
  onParams,
}: {
  info: CurveEditInfo;
  /** The points' node, for the bar (Closed, Type); null if it is gone. */
  node: NodeInstance | null;
  maxRows: number;
  left: number;
  onOp: (op: CurveOp) => void;
  onParams: (params: Record<string, unknown>, nodeId: string) => void;
}) {
  const picked = info.selection.filter((i) => i >= 0 && i < info.count).length;
  const allPicked = picked === info.count && info.count > 0;
  // Curve from Points carries Closed and Type; a Curve to Mesh editing its own fallback list does not.
  const ownsShape = node?.type === "curve/from_points";
  const closed = Boolean(node?.params.closed);
  const type = String(node?.params.type ?? "catmull");

  return (
    <>
      <HudToolColumn maxRows={maxRows} left={left}>
        <button
          type="button"
          className={`viewport-hud-button ${allPicked ? "viewport-hud-button-active" : ""}`}
          onClick={() => onOp("selectAll")}
          title={allPicked ? "Pick none" : "Pick every point"}
        >
          {icon(
            <>
              <rect x="3" y="3" width="18" height="18" rx="2" strokeDasharray="3 2.5" />
              <circle cx="8" cy="15" r="1.8" fill="currentColor" />
              <circle cx="12" cy="9" r="1.8" fill="currentColor" />
              <circle cx="16" cy="14" r="1.8" fill="currentColor" />
            </>,
          )}
        </button>
        <HudColumnSeparator />
        {TOOLS.map((tool) => {
          const disabled = !info.editable || picked < tool.minPicked;
          return (
            <button
              key={tool.op}
              type="button"
              className="viewport-hud-button"
              disabled={disabled}
              onClick={() => onOp(tool.op)}
              title={!info.editable ? `${tool.title} — not while the points come wired in (they can only be moved)` : tool.title}
            >
              {icon(tool.glyph)}
            </button>
          );
        })}
      </HudToolColumn>
      <HudBar>
        {ownsShape && node && (
          <>
            <button
              type="button"
              className={`viewport-hud-button ${closed ? "viewport-hud-button-active" : ""}`}
              style={{ width: "auto", padding: "0 10px" }}
              onClick={() => onParams({ closed: !closed }, node.id)}
              title="Closed: the last point joins the first"
            >
              Closed
            </button>
            <HudSeparator />
            {CURVE_TYPES.map((t) => (
              <button
                key={t.id}
                type="button"
                className={`viewport-hud-button ${type === t.id ? "viewport-hud-button-active" : ""}`}
                style={{ width: "auto", padding: "0 10px" }}
                onClick={() => onParams({ type: t.id }, node.id)}
                title={t.title}
              >
                {t.label}
              </button>
            ))}
            <HudSeparator />
          </>
        )}
        <span style={{ fontSize: 11, color: "#94a3b8" }}>
          {picked > 0 ? `${picked} / ${info.count} points` : `${info.count} points — click one, Shift+click or Shift+drag for several`}
        </span>
      </HudBar>
    </>
  );
}
