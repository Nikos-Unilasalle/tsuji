import { useEffect, useMemo, useState } from "react";
import { MAX_SIDE, WAYS, buildLevel, readHappenings, readLegend, readLevels, solveBoard, writeLevels, type LevelDraft, type TileRules, type TileSolution } from "../shared/game/tileBoard";
import "./tile-levels-editor.css";

type Verdict = TileSolution | "none" | "deep" | null;

/** The levels of a board: one at a time, painted with the tiles of the same node. Says at once whether it can be won. */
export function TileLevelsEditor({ params, onChange }: { params: Record<string, unknown>; onChange: (patch: Record<string, unknown>) => void }) {
  const text = String(params.levels ?? "");
  const tiles = String(params.tiles ?? "");
  const [asText, setAsText] = useState(false);
  const [brush, setBrush] = useState<string | null>(null);
  const [painting, setPainting] = useState(false);
  const [verdict, setVerdict] = useState<Verdict>(null);
  const [shown, setShown] = useState(false);
  const kinds = useMemo(() => readLegend(tiles).kinds, [tiles]);
  const drafts = useMemo(() => readLevels(text).drafts, [text]);
  const index = Math.max(0, Math.min(drafts.length - 1, Math.round(Number(params.level) || 1) - 1));
  const draft: LevelDraft | undefined = drafts[index];
  const width = Math.max(1, ...(draft?.rows.map((r) => [...r].length) ?? []));
  const paint = kinds.find((k) => k.symbol === brush) ?? kinds[0];
  const floor = kinds.find((k) => k.role === "floor")?.symbol ?? ".";
  const gap = kinds.find((k) => k.role === "gap")?.symbol ?? floor;
  const said = String(params.happens ?? "");
  const happens = useMemo(() => readHappenings(said, kinds).happens, [said, kinds]);
  const rules: TileRules = { stepIf: String(params.stepIf ?? ""), wonIf: String(params.wonIf ?? ""), lightTurns: Number(params.lightTurns) || 0, shadowLength: Number(params.shadowLength ?? 1), happens };
  const rulesKey = JSON.stringify(rules);
  const built = useMemo(() => (draft ? buildLevel(draft, kinds) : null), [draft, kinds]);

  useEffect(() => {
    setVerdict(null);
    setShown(false);
    const { level, problems } = built ?? { level: null, problems: [] };
    if (!level || problems.length > 0 || level.start < 0 || !rules.wonIf.trim()) return;
    // Once the brush rests: looking at every position takes a moment on a large board.
    const id = setTimeout(() => setVerdict(solveBoard(level, rules)), 250);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [built, rulesKey]);

  const write = (next: LevelDraft[], at = index) => onChange({ levels: writeLevels(next), level: at + 1 });
  const edit = (patch: Partial<LevelDraft>) => draft && write(drafts.map((d, i) => (i === index ? { ...d, ...patch } : d)));
  const grid = () => (draft?.rows ?? []).map((r) => [...r].concat(Array(width).fill(gap)).slice(0, width));
  const put = (x: number, y: number) => {
    if (!paint) return;
    const cells = grid();
    if (cells[y][x] === paint.symbol) return;
    // There is one player: painting it elsewhere moves it.
    if (paint.role === "player") cells.forEach((row) => row.forEach((c, i) => kinds.find((k) => k.symbol === c)?.role === "player" && (row[i] = floor)));
    cells[y][x] = paint.symbol;
    edit({ rows: cells.map((r) => r.join("")) });
  };
  const resize = (w: number, h: number) => {
    const cells = grid();
    edit({ rows: Array.from({ length: h }, (_, y) => Array.from({ length: w }, (_, x) => cells[y]?.[x] ?? floor).join("")) });
  };
  const add = () => {
    const player = kinds.find((k) => k.role === "player")?.symbol ?? floor;
    const rows = Array.from({ length: 5 }, (_, y) => (y === 2 ? floor.repeat(2) + player + floor.repeat(2) : floor.repeat(5)));
    write([...drafts, { name: `Level ${drafts.length + 1}`, hint: "", light: 0, rows }], drafts.length);
  };

  const problem = built?.problems[0];
  const say = problem ?? (!rules.wonIf.trim() || built?.level?.start === -1 ? "" : verdict === null ? "Looking for a way…" : verdict === "none" ? "It cannot be won" : verdict === "deep" ? "Too many positions to look at them all" : `Won in ${verdict.steps.length} steps at best, ${verdict.ways === 1 ? "one way only" : `${verdict.ways} ways`}`);
  return (
    <div className="cards tile-levels" onPointerUp={() => setPainting(false)} onPointerLeave={() => setPainting(false)}>
      <div className="cards-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={!asText} onClick={() => setAsText(false)}>Paint</button>
        <button type="button" role="tab" aria-selected={asText} onClick={() => setAsText(true)}>Text</button>
      </div>
      {asText ? (
        <textarea className="param-text-input param-textarea cards-text" rows={14} spellCheck={false} value={text} onChange={(e) => onChange({ levels: e.target.value })} onKeyDown={(e) => e.stopPropagation()} />
      ) : (
        <>
          <div className="tile-levels-row">
            {drafts.map((d, i) => <button key={i} type="button" aria-pressed={i === index} title={d.name} onClick={() => onChange({ level: i + 1 })}>{i + 1}</button>)}
            <button type="button" className="cards-add" onClick={add}>+ New level</button>
          </div>
          {draft && (
            <>
              <input type="text" className="param-text-input" aria-label="Name" placeholder="Name" value={draft.name} onChange={(e) => edit({ name: e.target.value })} onKeyDown={(e) => e.stopPropagation()} />
              <input type="text" className="param-text-input" aria-label="Hint" placeholder="Hint" value={draft.hint} onChange={(e) => edit({ hint: e.target.value })} onKeyDown={(e) => e.stopPropagation()} />
              <div className="tile-levels-row" role="radiogroup" aria-label="Brush">
                {kinds.map((k) => (
                  <button key={k.symbol} type="button" role="radio" aria-checked={k === paint} title={k.name} onClick={() => setBrush(k.symbol)}>
                    <span className="tile-levels-swatch" style={{ background: k.role === "gap" ? "transparent" : k.color }} />{k.role === "wall" || k.role === "block" ? `${k.symbol} ` : ""}{k.name}
                  </button>
                ))}
              </div>
              <div className="tile-levels-grid" style={{ gridTemplateColumns: `repeat(${width}, minmax(0, 1fr))`, maxWidth: width * 40 }}>
                {grid().flatMap((row, y) => row.map((c, x) => {
                  const k = kinds.find((t) => t.symbol === c);
                  const flat = !k || k.role === "gap" || k.role === "floor";
                  return (
                    <button
                      key={`${x},${y}`} type="button" aria-label={`${k?.name ?? "unknown"}, column ${x + 1}, row ${y + 1}`} className={k?.role === "gap" ? "tile-levels-gap" : ""}
                      style={k && k.role !== "gap" ? { background: k.color } : undefined}
                      onPointerDown={(e) => { e.currentTarget.releasePointerCapture?.(e.pointerId); setPainting(true); put(x, y); }}
                      onPointerEnter={() => painting && put(x, y)} onClick={() => put(x, y)}
                    >{flat ? (k ? "" : "?") : c}</button>
                  );
                }))}
              </div>
              <div className="tile-levels-row">
                <span>Columns</span>
                <button type="button" aria-label="One column less" disabled={width <= 1} onClick={() => resize(width - 1, draft.rows.length)}>−</button>
                <button type="button" aria-label="One column more" disabled={width >= MAX_SIDE} onClick={() => resize(width + 1, draft.rows.length)}>+</button>
                <span>Rows</span>
                <button type="button" aria-label="One row less" disabled={draft.rows.length <= 1} onClick={() => resize(width, draft.rows.length - 1)}>−</button>
                <button type="button" aria-label="One row more" disabled={draft.rows.length >= MAX_SIDE} onClick={() => resize(width, draft.rows.length + 1)}>+</button>
                <label>Shadows start <select value={draft.light} onChange={(e) => edit({ light: Number(e.target.value) })}>{WAYS.map((w, i) => <option key={w.name} value={i}>{w.arrow} {w.name}</option>)}</select></label>
              </div>
              {say && <div className={`tile-levels-verdict${problem || verdict === "none" ? " tile-levels-bad" : ""}`} role="status">{say}</div>}
              <div className="tile-levels-row">
                {verdict && typeof verdict === "object" && <button type="button" onClick={() => setShown((v) => !v)}>{shown ? "Hide the solution" : "Show the solution"}</button>}
                <button type="button" onClick={() => write([...drafts.slice(0, index + 1), { ...draft, name: `${draft.name} (copy)` }, ...drafts.slice(index + 1)], index + 1)}>Copy level</button>
                <button type="button" disabled={drafts.length <= 1} onClick={() => write(drafts.filter((_, i) => i !== index), Math.max(0, index - 1))}>Delete level</button>
              </div>
              {shown && verdict && typeof verdict === "object" && <div className="tile-levels-solution">{verdict.steps.map((w) => WAYS[w].arrow).join(" ")}</div>}
            </>
          )}
        </>
      )}
    </div>
  );
}
