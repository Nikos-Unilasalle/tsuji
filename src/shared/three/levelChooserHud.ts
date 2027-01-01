import { askChooser, type ChooserLevel, type LevelChooser, type LevelPlan } from "../game/levelChooser";

const LABELS = {
  en: { levels: "Levels", steps: (n: number) => (n === 1 ? "1 step" : `${n} steps`), fresh: "not won yet", locked: "closed", won: (n: number, of: number) => `${n} of ${of} won`, choose: "choose", play: "play", back: "back", enter: "Enter" },
  fr: { levels: "Niveaux", steps: (n: number) => `${n} pas`, fresh: "à gagner", locked: "fermé", won: (n: number, of: number) => `${n} sur ${of} gagnés`, choose: "choisir", play: "jouer", back: "retour", enter: "Entrée" },
} as const;

const SVG = "http://www.w3.org/2000/svg";

function el(parent: Element, className: string, tag = "div"): HTMLElement {
  const e = document.createElement(tag);
  if (className) e.className = className;
  parent.appendChild(e);
  return e;
}

/** A level seen from above: its floor, what stands on it, and a little of the shade it casts. */
function drawPlan(plan: LevelPlan, open: boolean): SVGSVGElement {
  const svg = document.createElementNS(SVG, "svg");
  const side = Math.max(plan.width, plan.depth);
  svg.setAttribute("viewBox", `${(plan.width - side) / 2 - 0.1} ${(plan.depth - side) / 2 - 0.1} ${side + 0.2} ${side + 0.2}`);
  svg.setAttribute("class", "gh-plan");
  const add = (tag: string, attributes: Record<string, string | number>) => {
    const e = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attributes)) e.setAttribute(k, String(v));
    svg.appendChild(e);
  };
  const box = (x: number, y: number, size: number, r: number, fill: string, more: Record<string, string | number> = {}) => add("rect", { x: x + (1 - size) / 2, y: y + (1 - size) / 2, width: size, height: size, rx: r, fill, ...more });
  // A closed level keeps its secret: only its outline shows.
  if (!open) {
    for (const s of plan.squares) box(s.x, s.z, 0.9, 0.1, "#fff", { "fill-opacity": 0.09 });
    return svg;
  }
  for (const s of plan.squares) if (s.floor) box(s.x, s.z, 0.94, 0.08, s.floor);
  for (const { x, z, on } of plan.squares) {
    if (!on) continue;
    if (on.role === "mark") {
      add("circle", { cx: x + 0.5, cy: z + 0.5, r: 0.27, fill: on.color, stroke: "#fff", "stroke-opacity": 0.75, "stroke-width": 0.08 });
    } else if (on.role === "player") {
      add("circle", { cx: x + 0.5, cy: z + 0.56, r: 0.32, fill: "#000", "fill-opacity": 0.28 });
      add("circle", { cx: x + 0.5, cy: z + 0.5, r: 0.31, fill: on.color, stroke: "#1b2030", "stroke-width": 0.07 });
    } else {
      // The taller it is, the further its top stands out.
      const lift = Math.min(0.3, on.height * 0.2);
      const size = on.role === "wall" ? 0.88 : 0.76;
      box(x + 0.05, z + 0.1, size, 0.1, "#000", { "fill-opacity": 0.28 });
      box(x, z, size, 0.1, on.color);
      box(x, z, size, 0.1, "#000", { "fill-opacity": 0.3 });
      box(x, z - lift, size, 0.1, on.color);
    }
  }
  return svg;
}

/** The screen to choose a level, and the small button that brings it up. Built once; it touches the page only when something changed. */
export function buildChooser(root: HTMLElement) {
  const button = el(root, "gh-levels-button");
  const veil = el(root, "gh-veil gh-levels gh-hidden");
  const panel = el(veil, "gh-levels-panel");
  let node = "";
  let cards: HTMLElement[] = [];
  let drawn: { levels: readonly ChooserLevel[]; language: string } | null = null;
  let marked = "";
  button.setAttribute("role", "button");
  button.addEventListener("click", () => askChooser(node, { kind: "toggle" }));
  // Beside the levels is a way out too.
  veil.addEventListener("click", (e) => e.target === veil && askChooser(node, { kind: "toggle" }));

  return (nodeId: string, chooser: LevelChooser, language: "en" | "fr") => {
    node = nodeId;
    const t = LABELS[language];
    const up = chooser.cursor >= 0;
    if (drawn?.levels !== chooser.levels || drawn.language !== language) {
      drawn = { levels: chooser.levels, language };
      marked = "";
      button.replaceChildren();
      button.append(t.levels);
      el(button, "gh-key", "span").textContent = "L";
      panel.replaceChildren();
      const head = el(panel, "gh-levels-head");
      el(head, "gh-levels-title").textContent = t.levels;
      el(head, "gh-levels-count").textContent = t.won(chooser.levels.filter((l) => l.best !== null).length, chooser.levels.length);
      const grid = el(panel, "gh-levels-grid");
      grid.style.gridTemplateColumns = `repeat(${chooser.columns}, minmax(0, 1fr))`;
      cards = chooser.levels.map((level, i) => {
        const card = el(grid, `gh-level${level.open ? "" : " gh-level-closed"}`);
        card.appendChild(drawPlan(level.plan, level.open));
        el(card, "gh-level-number").textContent = String(i + 1);
        el(card, "gh-level-name").textContent = level.open ? level.name || `${i + 1}` : "· · ·";
        el(card, `gh-level-best${level.best === null ? "" : " gh-level-won"}`).textContent = !level.open ? t.locked : level.best === null ? t.fresh : t.steps(level.best);
        if (level.open) {
          card.setAttribute("role", "button");
          card.addEventListener("pointermove", () => !card.classList.contains("gh-level-on") && askChooser(node, { kind: "point", level: i }));
          card.addEventListener("click", () => askChooser(node, { kind: "pick", level: i }));
        }
        return card;
      });
      const foot = el(panel, "gh-levels-foot");
      for (const [keys, label] of [["← ↑ ↓ →", t.choose], [t.enter, t.play], ["L", t.back]]) {
        const part = el(foot, "", "span");
        el(part, "gh-key", "span").textContent = keys;
        part.append(label);
      }
    }
    const mark = `${chooser.cursor}|${chooser.index}`;
    if (mark === marked) return;
    marked = mark;
    veil.classList.toggle("gh-hidden", !up);
    button.classList.toggle("gh-hidden", up);
    cards.forEach((card, i) => {
      card.classList.toggle("gh-level-on", i === chooser.cursor);
      card.classList.toggle("gh-level-here", i === chooser.index);
    });
    if (up) cards[chooser.cursor]?.scrollIntoView({ block: "nearest" });
  };
}
