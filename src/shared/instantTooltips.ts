/**
 * Hover tooltips that show at once, for every `title` in the app.
 *
 * The browser's own `title` tooltip waits the better part of a second before
 * appearing, and nothing lets a page shorten that. So the title is taken off
 * the element the pointer enters (kept in `data-tip`, which also keeps it
 * readable to the next hover) and drawn here instead, immediately. React
 * writing a new title while it's hovered — a toggle's label flipping on
 * click — is picked up and taken off again, so the native one never gets its
 * turn.
 *
 * A tip that opens with the name of what it is about ("Subdivide — …",
 * "Closed: …", "Translate / Move (G)") shows that name in the colour of a
 * node's Color input (see `tipHead`), so the eye finds it first.
 */

import { SOCKET_COLOR } from "./graph/sockets";

const OFFSET_PX = 8;

/** What can end a tip's name: a dash, a colon, an opening bracket. */
const HEAD_SEPARATORS = [" — ", " – ", ": ", " ("];
const HEAD_MAX_CHARS = 48;
const HEAD_MAX_WORDS = 6;
/** Before a bracket a name is shorter: "Translate / Move (G)", not "Paint the selection (vertex colours)". */
const BRACKET_HEAD_MAX_WORDS = 3;

/**
 * The name a tip opens with and the rest of it, or null when it opens with a
 * sentence instead. The name is what comes before the first separator, kept
 * short enough to be a name; the rest keeps the separator.
 */
export function tipHead(text: string): { head: string; rest: string } | null {
  const firstLine = text.split("\n")[0];
  let at = -1;
  let sep = "";
  for (const s of HEAD_SEPARATORS) {
    const i = firstLine.indexOf(s);
    if (i > 0 && (at < 0 || i < at)) {
      at = i;
      sep = s;
    }
  }
  if (at < 0) return null;
  const head = text.slice(0, at);
  const words = head.trim().split(/\s+/).filter((w) => w !== "/").length;
  const maxWords = sep === " (" ? BRACKET_HEAD_MAX_WORDS : HEAD_MAX_WORDS;
  if (head.trim() === "" || head.length > HEAD_MAX_CHARS || words > maxWords) return null;
  return { head, rest: text.slice(at) };
}
const EDGE_MARGIN_PX = 6;

let installed = false;

export function initInstantTooltips(doc: Document = document): void {
  if (installed) return;
  installed = true;

  const tip = doc.createElement("div");
  tip.className = "instant-tooltip";
  tip.setAttribute("role", "tooltip");
  tip.hidden = true;
  doc.body.appendChild(tip);

  // The hovered element, watched for a new title for as long as the pointer
  // is on it — clicked (tip put away) or not.
  let anchor: HTMLElement | SVGElement | null = null;
  let dismissed = false;
  const observer = new MutationObserver(() => {
    if (anchor && adoptTitle(anchor) && !dismissed) show(anchor);
  });

  /**
   * Moves the element's title into data-tip; true when there was a new one.
   * An icon button's title is often its only name, so it becomes the
   * aria-label too, unless the element names itself.
   */
  function adoptTitle(el: Element): boolean {
    const title = el.getAttribute("title");
    if (title === null) return false;
    const label = el.getAttribute("aria-label");
    if (label === null || label === el.getAttribute("data-tip")) el.setAttribute("aria-label", title);
    el.removeAttribute("title");
    el.setAttribute("data-tip", title);
    return true;
  }

  function show(el: Element) {
    const text = el.getAttribute("data-tip");
    if (!text) {
      hide();
      return;
    }
    const split = tipHead(text);
    if (split) {
      const name = doc.createElement("span");
      name.className = "instant-tooltip-name";
      name.style.color = SOCKET_COLOR.color;
      name.textContent = split.head;
      tip.replaceChildren(name, doc.createTextNode(split.rest));
    } else {
      tip.textContent = text;
    }
    tip.hidden = false;
    const rect = el.getBoundingClientRect();
    const width = tip.offsetWidth;
    const height = tip.offsetHeight;
    const viewW = doc.documentElement.clientWidth;
    const viewH = doc.documentElement.clientHeight;
    // Below the element, centred on it; above it when there's no room below.
    let top = rect.bottom + OFFSET_PX;
    if (top + height > viewH - EDGE_MARGIN_PX) top = rect.top - OFFSET_PX - height;
    let left = rect.left + rect.width / 2 - width / 2;
    left = Math.max(EDGE_MARGIN_PX, Math.min(left, viewW - width - EDGE_MARGIN_PX));
    tip.style.top = `${Math.max(EDGE_MARGIN_PX, top)}px`;
    tip.style.left = `${left}px`;
  }

  function hide() {
    tip.hidden = true;
    dismissed = true;
  }

  function release() {
    tip.hidden = true;
    observer.disconnect();
    anchor = null;
  }

  doc.addEventListener(
    "pointerover",
    (e) => {
      const target = e.target instanceof Element ? e.target.closest("[title], [data-tip]") : null;
      const el = target instanceof HTMLElement || target instanceof SVGElement ? target : null;
      if (el === anchor) return;
      release();
      if (!el) return;
      adoptTitle(el);
      anchor = el;
      dismissed = false;
      observer.observe(el, { attributes: true, attributeFilter: ["title", "data-tip"] });
      show(el);
    },
    true,
  );
  // Leaving the window, pressing, typing or scrolling all put it away.
  doc.addEventListener("pointerout", (e) => {
    if (!e.relatedTarget) release();
  });
  doc.addEventListener("pointerdown", hide, true);
  doc.addEventListener("keydown", hide, true);
  doc.addEventListener("wheel", hide, { capture: true, passive: true });
  doc.defaultView?.addEventListener("blur", release);
}
