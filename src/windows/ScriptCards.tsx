import { useId, useState } from "react";
import {
  insertLine, moveCard, readCards, readPath, removeLine, replaceLine, writePath, type CardField, type CardKind, type CardSchema, type CardValue, type CardValues,
} from "../shared/game/cards/cards";
import { KITBASH_CARDS, LANDSCAPE_CARDS, PICKUP_CARDS, ZONE_CARDS } from "../shared/game/cards/worldCards";
import { ACTION_CARDS } from "../shared/game/cards/actionCards";
import { TILE_CARDS } from "../shared/game/cards/tileCards";
import { TILE_EVENT_CARDS } from "../shared/game/cards/tileEventCards";
import { STORY_CARDS } from "../shared/game/cards/storyCards";
import { namesFor } from "../shared/game/directory";
import { ColorPickerInput } from "./ColorPickerInput";
import { DragNumberInput } from "./DragNumberInput";
import "./script-cards.css";

export const CARD_SCHEMAS: Record<string, CardSchema> = {
  landscape: LANDSCAPE_CARDS, zones: ZONE_CARDS, pickups: PICKUP_CARDS, kitbash: KITBASH_CARDS, commands: STORY_CARDS, actions: ACTION_CARDS, tiles: TILE_CARDS, tile_events: TILE_EVENT_CARDS,
};

/** Asking for names walks the whole graph: once when a field opens, not at every render. */
function SuggestInput({ value, from, placeholder, onChange }: { value: string; from?: CardField["from"]; placeholder?: string; onChange: (v: string) => void }) {
  const id = useId();
  const [names, setNames] = useState<{ value: string; label?: string }[]>([]);
  // As it is being typed: a line is tidied as it is written, and would swallow the space one has just put.
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <>
      <input
        type="text" className="param-text-input" value={draft ?? value} placeholder={placeholder} list={from ? id : undefined} spellCheck={from === undefined}
        onFocus={() => from && setNames(namesFor(from))} onBlur={() => setDraft(null)} onChange={(e) => { setDraft(e.target.value); onChange(e.target.value); }} onKeyDown={(e) => e.stopPropagation()}
      />
      {from && names.length > 0 && (
        <datalist id={id}>
          {names.map((n) => <option key={n.value} value={n.value}>{n.label}</option>)}
        </datalist>
      )}
    </>
  );
}

function PathField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const points = readPath(value);
  const extend = () => {
    const a = points[points.length - 1] ?? { x: 0, z: 0, rest: "" };
    const b = points[points.length - 2] ?? { x: a.x - 10, z: a.z };
    onChange(writePath([...points, { x: a.x + (a.x - b.x) * 0.6, z: a.z + (a.z - b.z) * 0.6, rest: "" }]));
  };
  return (
    <div className="cards-path">
      <span>{points.length} points — drag them in the 3D view</span>
      <button type="button" onClick={extend}>+ Point</button>
      <button type="button" disabled={points.length <= 2} onClick={() => onChange(writePath(points.slice(0, -1)))}>− Last</button>
    </div>
  );
}

function FieldInput({ field, value, onChange }: { field: CardField; value: CardValue; onChange: (v: CardValue) => void }) {
  switch (field.kind) {
    case "number":
      return <DragNumberInput value={Number(value) || 0} step={field.step ?? 1} onChange={onChange} />;
    case "boolean":
      return <input type="checkbox" checked={Boolean(value)} onChange={(e) => onChange(e.target.checked)} />;
    case "color":
      return <ColorPickerInput value={String(value)} onChange={(v: unknown) => onChange(typeof v === "string" ? v : `#${(v as { getHexString(): string }).getHexString()}`)} />;
    case "select":
      return (
        <select value={String(value)} onChange={(e) => onChange(e.target.value)}>
          {(field.options ?? []).map((o, i) => <option key={o} value={o}>{field.optionLabels?.[i] ?? o}</option>)}
        </select>
      );
    case "long":
      return <textarea className="param-text-input param-textarea" rows={3} value={String(value ?? "")} placeholder={field.placeholder} onChange={(e) => onChange(e.target.value.replace(/\n/g, " "))} onKeyDown={(e) => e.stopPropagation()} />;
    case "path":
      return <PathField value={String(value)} onChange={onChange} />;
    default:
      return <SuggestInput value={String(value ?? "")} from={field.from} placeholder={field.placeholder} onChange={onChange} />;
  }
}

/** The kinds one can add, by section, each with a word on what it does. */
export function AddMenu({ schema, onPick }: { schema: CardSchema; onPick: (kind: CardKind) => void }) {
  const [open, setOpen] = useState(false);
  if (schema.kinds.length === 1) {
    return <button type="button" className="cards-add" onClick={() => onPick(schema.kinds[0])}>+ Add {schema.noun}</button>;
  }
  const groups = [...new Set(schema.kinds.map((k) => k.group ?? ""))];
  return (
    <div className="cards-add-wrap">
      <button type="button" className="cards-add" aria-expanded={open} onClick={() => setOpen((o) => !o)}>{open ? "Close" : `+ Add ${schema.noun}`}</button>
      {open && (
        <div className="cards-menu">
          {groups.map((g) => (
            <div key={g} className="cards-menu-group">
              {g && <div className="cards-menu-title">{g}</div>}
              {schema.kinds.filter((k) => (k.group ?? "") === g).map((k) => (
                <button key={k.id} type="button" className="cards-menu-item" title={k.hint} onClick={() => { onPick(k); setOpen(false); }}>
                  <span className="cards-dot" style={{ background: k.color }} />{k.label}
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

interface ScriptCardsProps {
  schema: CardSchema;
  text: string;
  /** Line of the open card, −1 for none. */
  active: number;
  onChange: (text: string, active: number) => void;
  /** Where a new card goes, in the world. */
  center?: { x: number; z: number };
}

/** A text of one thing per line, as a list of cards: the open one shows its fields. The text itself is one click away. */
export function ScriptCards({ schema, text, active, onChange, center = { x: 0, z: 0 } }: ScriptCardsProps) {
  const [asText, setAsText] = useState(false);
  const cards = readCards(schema, text);
  const open = cards.find((c) => c.line === active);

  const add = (kind: CardKind) => {
    const r = insertLine(text, open ? active : -1, kind.sample(center.x, center.z));
    onChange(r.text, r.line);
  };
  const edit = (values: CardValues) => open?.kind && onChange(replaceLine(text, open.line, open.kind.write(values)), open.line);
  const move = (by: -1 | 1) => {
    const r = moveCard(schema, text, active, by);
    onChange(r.text, r.line);
  };

  return (
    <div className="cards">
      <div className="cards-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={!asText} onClick={() => setAsText(false)}>Cards</button>
        <button type="button" role="tab" aria-selected={asText} onClick={() => setAsText(true)}>Text</button>
      </div>
      {asText ? (
        <textarea className="param-text-input param-textarea cards-text" rows={12} spellCheck={false} value={text} onChange={(e) => onChange(e.target.value, active)} onKeyDown={(e) => e.stopPropagation()} />
      ) : (
        <>
          <div className="cards-list">
            {cards.length === 0 && <div className="cards-empty">Nothing yet. Add a first {schema.noun} below.</div>}
            {cards.map((c) => (
              <div key={c.line} className={`cards-card${c.line === active ? " cards-open" : ""}${!c.kind && !c.comment ? " cards-bad" : ""}`}>
                <button type="button" className="cards-head" aria-expanded={c.line === active} onClick={() => onChange(text, c.line === active ? -1 : c.line)}>
                  {c.comment ? <span className="cards-comment">{c.text || "—"}</span> : (
                    <>
                      <span className="cards-dot" style={{ background: c.kind?.color ?? "#ef4444" }} />
                      <span className="cards-kind">{c.kind?.label ?? "Not understood"}</span>
                      <span className="cards-title">{c.kind ? (c.kind.title(c.values) === c.kind.label ? "" : c.kind.title(c.values)) : c.text}</span>
                    </>
                  )}
                </button>
                {c.line === active && (
                  <div className="cards-body">
                    {c.kind ? c.kind.fields.map((f) => (
                      <label key={f.id} className={`cards-field${f.kind === "long" || f.kind === "path" ? " cards-field-wide" : ""}`}>
                        <span>{f.label}</span>
                        <FieldInput field={f} value={c.values[f.id]} onChange={(v) => edit({ ...c.values, [f.id]: v })} />
                      </label>
                    )) : (
                      <input className="param-text-input" value={c.comment ? `${schema.comment} ${c.text}` : c.text} onChange={(e) => onChange(replaceLine(text, c.line, e.target.value), c.line)} onKeyDown={(e) => e.stopPropagation()} />
                    )}
                    <div className="cards-tools">
                      <button type="button" title="Move up" disabled={cards[0]?.line === c.line} onClick={() => move(-1)}>↑</button>
                      <button type="button" title="Move down" disabled={cards[cards.length - 1]?.line === c.line} onClick={() => move(1)}>↓</button>
                      <button type="button" title="Duplicate" onClick={() => { const r = insertLine(text, c.line, text.split("\n")[c.line]); onChange(r.text, r.line); }}>Copy</button>
                      <button type="button" title="Delete" onClick={() => onChange(removeLine(text, c.line), -1)}>Delete</button>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
          <AddMenu schema={schema} onPick={add} />
        </>
      )}
    </div>
  );
}
