import { useEffect, useId, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { readStoryDoc, STORY_CARDS, writeStoryDoc, type StoryDoc, type StoryScene } from "../shared/game/cards/storyCards";
import { parseStory } from "../shared/game/storyScript";
import { namesFor } from "../shared/game/directory";
import { DragNumberInput } from "./DragNumberInput";
import { ScriptCards } from "./ScriptCards";

const WORLD = "\u0000world";
const TEXT = "\u0000text";

const describe = (s: StoryScene) => (s.when ? s.when.replace(/^event\s+start$|^start$/, "as the game begins").replace(/\bevent\s+/g, "on ").replace(/\bseen\s+/g, "after ") : "when another scene leads here");

function Names({ id, from }: { id: string; from: "vars" | "knobs" | "events" }) {
  const list = useMemo(() => (from === "events" ? [...namesFor("events").map((n) => ({ value: `event ${n.value}`, label: undefined })), ...namesFor("vars"), { value: "start" }] : namesFor(from)), [from]);
  return <datalist id={id}>{list.map((n) => <option key={n.value} value={n.value}>{"label" in n ? n.label : undefined}</option>)}</datalist>;
}

interface StoryEditorProps {
  text: string;
  onChange: (text: string) => void;
  onClose: () => void;
  onPlayFrom: (scene: string) => void;
}

/**
 * The whole story on one page: its scenes on the left, the steps of the open one on the right, and a button to play
 * from there. The places, variables and links of the world have a page of their own.
 */
export function StoryEditor({ text, onChange, onClose, onPlayFrom }: StoryEditorProps) {
  const doc = useMemo(() => readStoryDoc(text), [text]);
  const errors = useMemo(() => parseStory(text).errors, [text]);
  const [page, setPage] = useState<string>(() => doc.scenes[0]?.name ?? WORLD);
  const [active, setActive] = useState(-1);
  const [filter, setFilter] = useState("");
  const ids = { events: useId(), vars: useId(), knobs: useId() };
  const scene = doc.scenes.find((s) => s.name === page);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      // The editor behind has shortcuts on bare letters; nothing typed here is meant for it.
      e.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onClose]);

  const write = (next: Partial<StoryDoc>) => onChange(writeStoryDoc({ ...doc, ...next }));
  const editScene = (patch: Partial<StoryScene>) => scene && write({ scenes: doc.scenes.map((s) => (s === scene ? { ...s, ...patch } : s)) });
  const open = (name: string) => {
    setPage(name);
    setActive(-1);
  };
  const addScene = () => {
    let n = doc.scenes.length + 1;
    while (doc.scenes.some((s) => s.name === `scene_${n}`)) n++;
    const at = scene ? doc.scenes.indexOf(scene) + 1 : doc.scenes.length;
    const fresh: StoryScene = { name: `scene_${n}`, repeat: false, side: false, when: "", body: "think Something new." };
    write({ scenes: [...doc.scenes.slice(0, at), fresh, ...doc.scenes.slice(at)] });
    open(fresh.name);
  };
  const rename = (to: string) => {
    const name = to.replace(/[^\p{L}\p{N}_-]/gu, "_");
    if (!scene || !name || doc.scenes.some((s) => s !== scene && s.name === name)) return;
    // Whoever led here still does.
    const from = scene.name;
    const refs = new RegExp(`(->\\s*|\\bseen\\s+|^\\s*(?:goto|run|forget)\\s+)${from}(?![\\p{L}\\p{N}_-])`, "gmu");
    write({ scenes: doc.scenes.map((s) => ({ ...s, name: s === scene ? name : s.name, when: s.when.replace(refs, `$1${name}`), body: s.body.replace(refs, `$1${name}`) })) });
    setPage(name);
  };
  const shown = doc.scenes.filter((s) => !filter || `${s.name} ${s.when} ${s.body}`.toLowerCase().includes(filter.toLowerCase()));

  return createPortal(
    <div className="story-veil" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="story-editor" role="dialog" aria-label="Story">
        <Names id={ids.events} from="events" /><Names id={ids.vars} from="vars" /><Names id={ids.knobs} from="knobs" />
        <div className="story-bar">
          <h2>Story</h2>
          <button type="button" disabled={!scene} onClick={() => scene && onPlayFrom(scene.name)} title="Plays the game as if everything before this scene had happened">▶ Play from here</button>
          <button type="button" onClick={onClose}>Done</button>
        </div>
        <div className="story-body">
          <div className="story-side">
            <input className="param-text-input" placeholder="Find in the story" value={filter} onChange={(e) => setFilter(e.target.value)} />
            <div className="story-scenes">
              <button type="button" className={`story-scene${page === WORLD ? " on" : ""}`} onClick={() => open(WORLD)}><b>Wires, places, variables</b><small>What the scenes speak of</small></button>
              {shown.map((s) => (
                <button key={s.name} type="button" className={`story-scene${page === s.name ? " on" : ""}`} onClick={() => open(s.name)}>
                  <b>{s.name}</b><span className="story-tag">{[s.repeat && "repeats", s.side && "beside"].filter(Boolean).join(" · ")}</span><small>{describe(s)}</small>
                </button>
              ))}
              <button type="button" className={`story-scene${page === TEXT ? " on" : ""}`} onClick={() => open(TEXT)}><b>Everything as text</b><small>To copy, paste or search</small></button>
            </div>
            <button type="button" style={{ margin: 8 }} onClick={addScene}>+ Add scene</button>
          </div>
          <div className="story-main">
            {errors.length > 0 && <div className="story-errors">{errors.slice(0, 6).map((e) => <div key={e}>{e}</div>)}</div>}
            {page === TEXT && <textarea className="param-text-input" style={{ width: "100%", height: "85%", fontFamily: "ui-monospace, monospace", boxSizing: "border-box" }} spellCheck={false} value={text} onChange={(e) => onChange(e.target.value)} />}
            {scene && (
              <>
                <div className="story-meta">
                  <span>Name</span>
                  <input key={scene.name} className="param-text-input" defaultValue={scene.name} onBlur={(e) => e.target.value !== scene.name && rename(e.target.value)} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />
                  <span>Happens when</span>
                  <input className="param-text-input" list={ids.events} placeholder="start, event door, coins >= 3 & !seen hello" value={scene.when} onChange={(e) => editScene({ when: e.target.value })} />
                  <span />
                  <div className="story-checks">
                    <label><input type="checkbox" checked={scene.repeat} onChange={(e) => editScene({ repeat: e.target.checked })} /> Can happen again</label>
                    <label title="It runs beside whatever is being told, instead of waiting its turn"><input type="checkbox" checked={scene.side} onChange={(e) => editScene({ side: e.target.checked })} /> Beside the main story</label>
                  </div>
                </div>
                <ScriptCards schema={STORY_CARDS} text={scene.body} active={active} onChange={(body, line) => { setActive(line); if (body !== scene.body) editScene({ body }); }} />
                <div style={{ marginTop: 22 }}><button type="button" onClick={() => { write({ scenes: doc.scenes.filter((s) => s !== scene) }); open(WORLD); }}>Delete this scene</button></div>
              </>
            )}
            {page === WORLD && (
              <>
                <h3>Wires</h3>
                <p>What comes in is a socket on the left of the node, read like a variable. What goes out is a variable with a socket on the right: wire it to a light, a door, a sound.</p>
                {(["ins", "outs"] as const).map((side) => (
                  <div key={side} style={{ marginBottom: 10 }}>
                    <div className="story-table" style={{ gridTemplateColumns: "40px 1fr 1fr auto" }}>
                      {doc[side].map((p, i) => {
                        const set = (patch: Partial<typeof p>) => write({ [side]: doc[side].map((q, k) => (k === i ? { ...q, ...patch } : q)) });
                        return [
                          <span key={`s${i}`}>{side === "ins" ? "In" : "Out"}</span>,
                          <input key={`n${i}`} className="param-text-input" value={p.name} onChange={(e) => set({ name: e.target.value.replace(/[^\p{L}\p{N}_]+/gu, "_") })} />,
                          <input key={`v${i}`} className="param-text-input" title={side === "ins" ? "Worth this until the wire says otherwise" : "Starts as"} value={p.value} placeholder="0" onChange={(e) => set({ value: e.target.value })} />,
                          <button key={`d${i}`} type="button" onClick={() => write({ [side]: doc[side].filter((_, k) => k !== i) })}>Delete</button>,
                        ];
                      })}
                    </div>
                    <button type="button" style={{ marginTop: 6 }} onClick={() => write({ [side]: [...doc[side], { name: `${side === "ins" ? "in" : "out"}_${doc[side].length + 1}`, value: "0" }] })}>{side === "ins" ? "+ Add in" : "+ Add out"}</button>
                  </div>
                ))}
                <h3>Places</h3>
                <p>Spots with a name, for objectives and for moving the player.</p>
                <div className="story-table" style={{ gridTemplateColumns: "1fr 90px 90px auto" }}>
                  {doc.places.map((p, i) => {
                    const set = (patch: Partial<typeof p>) => write({ places: doc.places.map((q, k) => (k === i ? { ...q, ...patch } : q)) });
                    return [
                      <input key={`n${i}`} className="param-text-input" value={p.name} onChange={(e) => set({ name: e.target.value.replace(/\s+/g, "_") })} />,
                      <DragNumberInput key={`x${i}`} step={0.5} value={p.x} onChange={(x) => set({ x })} />, <DragNumberInput key={`z${i}`} step={0.5} value={p.z} onChange={(z) => set({ z })} />,
                      <button key={`d${i}`} type="button" onClick={() => write({ places: doc.places.filter((_, k) => k !== i) })}>Delete</button>,
                    ];
                  })}
                </div>
                <button type="button" style={{ marginTop: 6 }} onClick={() => write({ places: [...doc.places, { name: `place_${doc.places.length + 1}`, x: 0, z: 0, up: 0 }] })}>+ Add place</button>
                <h3>Variables</h3>
                <p>What the story remembers, and what it starts as.</p>
                <div className="story-table" style={{ gridTemplateColumns: "1fr 1fr auto" }}>
                  {doc.vars.map((v, i) => {
                    const set = (patch: Partial<typeof v>) => write({ vars: doc.vars.map((q, k) => (k === i ? { ...q, ...patch } : q)) });
                    return [
                      <input key={`n${i}`} className="param-text-input" value={v.name} onChange={(e) => set({ name: e.target.value.replace(/\s+/g, "_") })} />,
                      <input key={`v${i}`} className="param-text-input" value={v.value} onChange={(e) => set({ value: e.target.value })} />,
                      <button key={`d${i}`} type="button" onClick={() => write({ vars: doc.vars.filter((_, k) => k !== i) })}>Delete</button>,
                    ];
                  })}
                </div>
                <button type="button" style={{ marginTop: 6 }} onClick={() => write({ vars: [...doc.vars, { name: `var_${doc.vars.length + 1}`, value: "0" }] })}>+ Add variable</button>
                <h3>Links</h3>
                <p>A setting of a node that follows the story all the time: a lamp's glow that is <code>lit * 2</code>, a fog that thickens with <code>fear</code>.</p>
                <div className="story-table" style={{ gridTemplateColumns: "1fr 1fr 80px auto" }}>
                  {doc.links.map((l, i) => {
                    const set = (patch: Partial<typeof l>) => write({ links: doc.links.map((q, k) => (k === i ? { ...q, ...patch } : q)) });
                    return [
                      <input key={`t${i}`} className="param-text-input" list={ids.knobs} placeholder="lamp.glow" value={l.target} onChange={(e) => set({ target: e.target.value.replace(/\s+/g, "-") })} />,
                      <input key={`e${i}`} className="param-text-input" list={ids.vars} placeholder="lit * 2" value={l.expr} onChange={(e) => set({ expr: e.target.value })} />,
                      <DragNumberInput key={`o${i}`} step={0.1} value={l.over} onChange={(over) => set({ over })} />,
                      <button key={`d${i}`} type="button" onClick={() => write({ links: doc.links.filter((_, k) => k !== i) })}>Delete</button>,
                    ];
                  })}
                </div>
                <button type="button" style={{ marginTop: 6 }} onClick={() => write({ links: [...doc.links, { target: "sky.mist", expr: "0", over: 0 }] })}>+ Add link</button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/** In the panel: what the story holds, and the way in. */
export function StoryField({ text, onChange, onPlayFrom }: { text: string; onChange: (text: string) => void; onPlayFrom: (scene: string) => void }) {
  const [open, setOpen] = useState(false);
  const doc = useMemo(() => readStoryDoc(text), [text]);
  return (
    <div className="story-open">
      <button type="button" onClick={() => setOpen(true)}>Open the story editor</button>
      <span>{doc.scenes.length} scene{doc.scenes.length === 1 ? "" : "s"}, {doc.places.length} place{doc.places.length === 1 ? "" : "s"}, {doc.vars.length} variable{doc.vars.length === 1 ? "" : "s"}</span>
      {open && <StoryEditor text={text} onChange={onChange} onClose={() => setOpen(false)} onPlayFrom={(s) => { setOpen(false); onPlayFrom(s); }} />}
    </div>
  );
}
