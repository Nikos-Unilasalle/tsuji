import { useEffect, useMemo, useRef, useState } from "react";
import { CATEGORY_COLOR } from "../shared/graph/categories";
import { CanvasMatch, searchCanvas } from "../shared/graph/searchCanvas";
import { Graph, NodeRegistry } from "../shared/graph/types";
import "./canvas-search.css";

interface CanvasSearchProps {
  /** The whole canvas, whatever group is open. */
  graph: Graph;
  registry: NodeRegistry;
  currentPath: string[];
  onGoTo: (match: CanvasMatch) => void;
  onClose: () => void;
}

const MAX_SHOWN = 60;

/** Find a node on the canvas (Ctrl+F): the list stays open while the view goes from one result to the next. */
export function CanvasSearch({ graph, registry, currentPath, onGoTo, onClose }: CanvasSearchProps) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  /** Enter goes to the highlighted result first, and only then to the next one. */
  const [visited, setVisited] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const activeRef = useRef<HTMLButtonElement>(null);

  // The order must not shuffle under the reader when a result opens another level: it is fixed when the words change.
  const pathRef = useRef(currentPath);
  pathRef.current = currentPath;
  const [searchedFrom, setSearchedFrom] = useState(currentPath);
  const matches = useMemo(() => searchCanvas(graph, registry, query, searchedFrom), [graph, registry, query, searchedFrom]);
  const shown = matches.slice(0, MAX_SHOWN);
  const active = Math.min(index, shown.length - 1);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);
  // Braces, not a bare expression: scrollIntoView returns a promise in recent browsers, which React would take for a cleanup.
  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const goTo = (i: number) => {
    if (shown.length === 0) return;
    const at = (i + shown.length) % shown.length;
    setIndex(at);
    setVisited(true);
    onGoTo(shown[at]);
  };

  return (
    <div
      className="canvas-search"
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
        else if (e.key === "ArrowDown") goTo(visited ? active + 1 : active);
        else if (e.key === "ArrowUp") goTo(active - 1);
        else if (e.key === "Enter") goTo(e.shiftKey ? active - 1 : visited ? active + 1 : active);
        else return;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <div className="canvas-search-bar">
        <input
          ref={inputRef}
          type="text"
          className="canvas-search-input"
          placeholder="Find a node: name, kind, text…"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setIndex(0);
            setVisited(false);
            setSearchedFrom(pathRef.current);
          }}
        />
        {query.trim() !== "" && <span className="canvas-search-count">{matches.length === 0 ? "0" : `${active + 1}/${matches.length}`}</span>}
        <button type="button" className="canvas-search-close" onClick={onClose} title="Close (Esc)">
          ×
        </button>
      </div>
      {query.trim() !== "" && (
        <div className="canvas-search-list">
          {shown.length === 0 && <div className="canvas-search-empty">Nothing on this canvas matches “{query.trim()}”</div>}
          {shown.map((m, i) => (
            <button
              key={m.nodeId}
              ref={i === active ? activeRef : undefined}
              type="button"
              className={"canvas-search-item" + (i === active ? " active" : "")}
              onClick={() => goTo(i)}
            >
              <span className="canvas-search-dot" style={{ background: m.category ? CATEGORY_COLOR[m.category] : "#6b7280" }} />
              <span className="canvas-search-text">
                <span className="canvas-search-title">
                  {m.title}
                  {m.kind && <span className="canvas-search-kind">{m.kind}</span>}
                </span>
                {m.found && (
                  <span className="canvas-search-found">
                    {m.found.field}: {m.found.text}
                  </span>
                )}
                {m.trail.length > 0 && <span className="canvas-search-trail">in {m.trail.join(" / ")}</span>}
              </span>
            </button>
          ))}
          {matches.length > shown.length && <div className="canvas-search-empty">{matches.length - shown.length} more — add a word to narrow it down</div>}
        </div>
      )}
    </div>
  );
}
