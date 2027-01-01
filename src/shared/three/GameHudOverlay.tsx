import { useEffect, useRef } from "react";
import { currentHud } from "../game/hudStore";
import { currentChooser } from "../game/levelChooser";
import type { StoryHud } from "../game/storyRuntime";
import { buildChooser } from "./levelChooserHud";
import "./gameHud.css";

const LABELS = {
  en: { start: "Begin", resume: "Continue", next: "E ▸", close: "close", journal: "Notebook", now: "Now", controls: "Move: WASD, ZQSD or arrows · Look: mouse · Run: Shift · Jump: Space · Act: E · Listen: F · Notebook: Tab", empty: "Blank pages.", enter: "Enter", or: "or" },
  fr: { start: "Commencer", resume: "Reprendre", next: "E ▸", close: "refermer", journal: "Carnet", now: "En ce moment", controls: "Marcher : ZQSD ou flèches · Regarder : souris · Courir : Maj · Sauter : Espace · Agir : E · Écouter : F · Carnet : Tab", empty: "Des pages blanches.", enter: "Entrée", or: "ou" },
} as const;

function el(parent: HTMLElement, className: string, tag = "div"): HTMLElement {
  const e = document.createElement(tag);
  e.className = className;
  parent.appendChild(e);
  return e;
}

function key(parent: HTMLElement, label: string): void {
  el(parent, "gh-key", "span").textContent = label;
}

/** The parts of the HUD, built once; each remembers what it last showed and touches the page only when that changed. */
function buildHud(root: HTMLElement) {
  const bars = [el(root, "gh-bar gh-bar-top"), el(root, "gh-bar gh-bar-bottom")];
  const marker = el(root, "gh-marker gh-hidden");
  el(marker, "gh-marker-dot");
  const markerLabel = el(marker, "gh-marker-label");
  const objective = el(root, "gh-objective gh-hidden");
  const fade = el(root, "gh-fade");
  const title = el(root, "gh-title gh-hidden");
  const titleText = el(title, "gh-title-text");
  const titleSub = el(title, "gh-title-sub");
  const credits = el(root, "gh-credits gh-hidden");
  const roll = el(credits, "gh-credits-roll");
  const toasts = el(root, "gh-toasts");
  const dialog = el(root, "gh-dialog gh-hidden");
  const speaker = el(dialog, "gh-speaker");
  const text = el(dialog, "gh-text");
  const said = el(text, "", "span");
  const ghost = el(text, "gh-ghost", "span");
  const next = el(dialog, "gh-next");
  const choice = el(root, "gh-choice gh-hidden");
  const menu = el(root, "gh-menu gh-hidden");
  const letter = el(root, "gh-veil gh-hidden");
  const page = el(letter, "gh-page");
  const journal = el(root, "gh-veil gh-journal gh-hidden");
  const book = el(journal, "gh-page");
  const toastElements = new Map<number, HTMLElement>();
  const last = new Map<string, string>();

  const changed = (name: string, value: string) => {
    if (last.get(name) === value) return false;
    last.set(name, value);
    return true;
  };
  const show = (name: string, e: HTMLElement, on: boolean) => {
    if (changed(`show:${name}`, on ? "1" : "0")) e.classList.toggle("gh-hidden", !on);
  };
  void bars;

  return (hud: StoryHud) => {
    const t = LABELS[hud.language];
    if (changed("root", `${hud.letterbox}|${hud.screen}`)) {
      root.classList.toggle("gh-boxed", hud.letterbox);
      root.classList.toggle("gh-title-screen", hud.screen === "title");
    }
    if (changed("fade", `${hud.fade.alpha.toFixed(3)}${hud.fade.color}`)) {
      fade.style.background = hud.fade.color;
      fade.style.opacity = hud.fade.alpha.toFixed(3);
    }

    const m = hud.marker;
    show("marker", marker, m !== null);
    if (m) {
      marker.style.left = `${(m.x * 100).toFixed(2)}%`;
      marker.style.top = `${(m.y * 100).toFixed(2)}%`;
      marker.style.opacity = m.alpha.toFixed(2);
      const far = m.distance < 6 ? "" : `${Math.round(m.distance / 5) * 5} m`;
      if (changed("far", far)) markerLabel.textContent = far;
    }
    const o = hud.objective;
    show("objective", objective, o !== null && o.age < 11 && !hud.locked);
    if (o && changed("objective", o.text)) objective.textContent = o.text;

    const h = hud.title;
    show("title", title, h !== null);
    if (h) {
      if (changed("title", `${h.text}|${h.sub}`)) {
        titleText.textContent = h.text;
        titleSub.textContent = h.sub;
      }
      const out = Number.isFinite(h.duration) ? Math.min(1, (h.duration - h.age) / 1.4) : 1;
      title.style.opacity = Math.max(0, Math.min(1, h.age / 1.8, out)).toFixed(3);
    }

    const d = hud.dialog;
    show("dialog", dialog, d !== null);
    if (d) {
      if (changed("dialog", `${d.style}|${d.speaker}`)) {
        dialog.className = `gh-dialog gh-dialog-${d.style}`;
        speaker.textContent = d.speaker;
      }
      const n = Math.floor(d.shown);
      if (changed("said", `${n}|${d.text}`)) {
        said.textContent = d.text.slice(0, n);
        // The rest is laid out but unseen, so no word jumps to the next line as it is written.
        ghost.textContent = d.text.slice(n);
      }
      if (changed("next", `${d.style === "say" && d.done}`)) next.textContent = d.style === "say" && d.done ? t.next : "";
    }

    const c = hud.choice;
    show("choice", choice, c !== null);
    if (c && changed("choice", `${c.prompt}|${c.index}|${c.options.join("|")}`)) {
      choice.replaceChildren();
      el(choice, "gh-choice-prompt").textContent = c.prompt;
      c.options.forEach((label, i) => (el(choice, `gh-option${i === c.index ? " gh-option-on" : ""}`).textContent = label));
    }

    show("menu", menu, hud.screen === "title");
    if (hud.screen === "title" && changed("menu", `${hud.canContinue}|${hud.language}`)) {
      menu.replaceChildren();
      const line = el(menu, "");
      key(line, t.enter);
      line.append(t.start);
      if (hud.canContinue) {
        const second = el(menu, "");
        key(second, "C");
        second.append(t.resume);
      }
      el(menu, "gh-controls").textContent = t.controls;
    }

    show("letter", letter, hud.letter !== null);
    if (hud.letter && changed("letter", JSON.stringify(hud.letter))) {
      page.replaceChildren();
      if (hud.letter.title) el(page, "", "h2").textContent = hud.letter.title;
      for (const p of hud.letter.paragraphs) el(page, "", "p").textContent = p;
      const foot = el(page, "gh-page-foot");
      key(foot, "E");
      foot.append(` ${t.close}`);
    }

    const j = hud.journal;
    show("journal", journal, j.open);
    if (j.open && changed("journal", JSON.stringify([j.objective, j.counters, j.notes]))) {
      book.replaceChildren();
      el(book, "", "h2").textContent = t.journal;
      const cols = el(book, "gh-journal-cols");
      const left = el(cols, "");
      el(left, "", "h3").textContent = t.now;
      el(left, "", "p").textContent = j.objective || "…";
      for (const line of j.counters) el(left, "", "p").textContent = line;
      const notes = el(cols, "gh-notes");
      if (j.notes.length === 0) el(notes, "gh-note").textContent = t.empty;
      // The newest pages, as many as fit.
      for (const n of j.notes.slice(-9).reverse()) {
        const e = el(notes, "gh-note");
        el(e, "", "b").textContent = n.title;
        e.append(` — ${n.text}`);
      }
      const foot = el(book, "gh-page-foot");
      key(foot, "Tab");
      foot.append(` ${t.close}`);
    }

    const alive = new Set(hud.toasts.map((x) => x.id));
    for (const [id, e] of toastElements) {
      if (alive.has(id)) continue;
      e.remove();
      toastElements.delete(id);
    }
    for (const x of hud.toasts) {
      let e = toastElements.get(x.id);
      if (!e) {
        e = el(toasts, `gh-toast gh-toast-${x.kind}`);
        el(e, "gh-toast-title").textContent = x.title;
        el(e, "gh-toast-text").textContent = x.text;
        toastElements.set(x.id, e);
      }
      const k = Math.max(0, Math.min(1, x.age / 0.35, (7.5 - x.age) / 0.6));
      e.style.opacity = k.toFixed(2);
      e.style.transform = `translateX(${((1 - k) * 2).toFixed(2)}em)`;
    }

    show("credits", credits, hud.credits !== null);
    if (hud.credits) {
      if (changed("credits", hud.credits.lines.join("|"))) {
        roll.replaceChildren();
        for (const line of hud.credits.lines) {
          const big = line.startsWith("#");
          el(roll, big ? "gh-big" : "").textContent = big ? line.slice(1).trim() : line;
        }
      }
      const travel = root.clientHeight + roll.clientHeight * 0.62;
      const y = Math.min(travel, hud.credits.age * root.clientHeight * 0.075);
      roll.style.transform = `translateY(${-y.toFixed(1)}px)`;
    }
  };
}

/** Draws what a Story node wants on screen — dialogue, prompts, letters — and a Tile Board's levels, over the camera view, in the render frame. */
export function GameHudOverlay({ frame }: { frame: { x: number; y: number; width: number; height: number } }) {
  const ref = useRef<HTMLDivElement>(null);
  const levels = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = ref.current;
    const over = levels.current;
    if (!root || !over) return;
    root.replaceChildren();
    over.replaceChildren();
    const drawLevels = buildChooser(over);
    const draw = buildHud(root);
    let id = 0;
    const tick = () => {
      const hud = currentHud();
      root.style.display = hud ? "block" : "none";
      if (hud) draw(hud);
      const playing = currentChooser();
      over.style.display = playing ? "block" : "none";
      if (playing) drawLevels(playing.nodeId, playing.chooser, hud?.language ?? "en");
      id = requestAnimationFrame(tick);
    };
    id = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(id);
  }, []);
  const size = Math.max(9, Math.min(frame.height / 42, frame.width / 62));
  const style = { left: frame.x, top: frame.y, width: frame.width, height: frame.height, fontSize: size };
  return (
    <>
      <div ref={ref} className="game-hud" style={style} />
      <div ref={levels} className="game-hud" style={style} />
    </>
  );
}
