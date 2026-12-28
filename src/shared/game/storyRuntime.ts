import * as THREE from "three";
import { evalExpr, isTrue, type ExprScope, type StoryValue } from "./storyExpr";
import { readClipOrder, type ClipRequest } from "../graph/clipOrders";
import type { StoryBeat, StoryPlace, StoryProgram } from "./storyScript";

/** What the screen has to show, as plain data. The overlay draws it; nothing in here knows about the DOM. */
export interface StoryHud {
  screen: "title" | "play" | "credits";
  language: "en" | "fr";
  canContinue: boolean;
  dialog: { speaker: string; text: string; shown: number; done: boolean; style: "say" | "think" } | null;
  choice: { prompt: string; options: string[]; index: number } | null;
  letter: { title: string; paragraphs: string[] } | null;
  title: { text: string; sub: string; age: number; duration: number } | null;
  toasts: { id: number; kind: "toast" | "message"; title: string; text: string; age: number }[];
  objective: { text: string; age: number } | null;
  marker: { x: number; y: number; onScreen: boolean; distance: number; alpha: number } | null;
  prompt: string | null;
  fade: { alpha: number; color: string };
  letterbox: boolean;
  journal: { open: boolean; notes: { title: string; text: string }[]; objective: string; counters: string[] };
  credits: { lines: string[]; age: number } | null;
  locked: boolean;
}

export interface ShotKey {
  eye: THREE.Vector3;
  look: THREE.Vector3;
}

export interface StorySave {
  vars: Record<string, StoryValue>;
  seen: string[];
  notes: { title: string; text: string }[];
  objective: { text: string; place: StoryPlace | null } | null;
  position: { x: number; y: number; z: number } | null;
  /** What each clip was last told, by name: the door opened stays open. */
  clips?: [string, ClipRequest][];
  rates?: [string, { perSecond: number; min: number | null; max: number | null }][];
}

interface Thread {
  beat: StoryBeat;
  ip: number;
  /** Seconds left before the next command. */
  wait: number;
  blocked: "say" | "think" | "letter" | "choice" | "until" | null;
  until: string;
}

export interface StoryInput {
  advance: boolean;
  up: boolean;
  down: boolean;
  journal: boolean;
  start: boolean;
  resume: boolean;
  /** The key that acts on what is near, apart from the ones that turn a page. */
  use: boolean;
}

/** Something within reach that the key would act on. The nearest one gets the prompt. */
export interface StoryOffer {
  prompt: string;
  distance: number;
  use(): void;
}

export interface StoryHooks {
  sound(kind: string, pitch: number, volume: number): void;
  save(data: StorySave): void;
  /** Ground height, to stand cameras and markers on. */
  ground(x: number, z: number): number;
  /** What a setting ("sky.hour") is worth before the story touches it. */
  knob?(address: string): StoryValue | undefined;
  /** Plays or pauses every Timeline of that name. */
  clip?(name: string, request: ClipRequest): void;
}

/** Where a shot looks from, and at what, at a given time. */
export function shotPose(shot: { from: ShotKey; to: ShotKey; start: number; duration: number; fov: number }, time: number): ShotKey & { fov: number } {
  const k = shot.duration > 0 ? Math.min(1, Math.max(0, (time - shot.start) / shot.duration)) : 1;
  const t = k * k * (3 - 2 * k);
  const eye = new THREE.Vector3().lerpVectors(shot.from.eye, shot.to.eye, t);
  const look = new THREE.Vector3().lerpVectors(shot.from.look, shot.to.look, t);
  // A breath of hand-held life, never a tripod.
  eye.y += Math.sin(time * 0.7) * 0.03;
  look.x += Math.sin(time * 0.43) * 0.06;
  return { eye, look, fov: shot.fov };
}

const TEXT_SPEED = 46;
/** A slash standing alone ends a line; two in a row leave an empty one. */
const LINE_BREAK = /(?:^|\s)\/(?=\s|$)/;

export class StoryRuntime {
  vars = new Map<string, StoryValue>();
  seen = new Set<string>();
  events = new Set<string>();
  notes: { title: string; text: string }[] = [];
  hud: StoryHud;
  objectivePlace: StoryPlace | null = null;
  objectiveText = "";
  markerUntil = 0;
  position = new THREE.Vector3();
  teleport: { to: THREE.Vector3; yaw: number | null; at: number } | null = null;
  action = "none";
  shot: { from: ShotKey; to: ShotKey; start: number; duration: number; fov: number } | null = null;
  shotReleased: { at: number; blend: number } | null = null;
  private tweens = new Map<string, { from: number; to: number; start: number; duration: number }>();
  private rates = new Map<string, { perSecond: number; min: number; max: number }>();
  private clips = new Map<string, ClipRequest>();
  private fadeState = { from: 0, to: 0, start: 0, duration: 0, color: "#000000" };
  private queue: StoryBeat[] = [];
  private marks = new Map<StoryBeat, string>();
  private main: Thread | null = null;
  private side: Thread[] = [];
  private pendingEvents = new Set<string>();
  /** What the wires bring, and what they brought in between two steps: a pulse of one frame must not be missed. */
  private wired = new Map<string, StoryValue>();
  private pulses = new Map<string, StoryValue>();
  private explicitLock = false;
  private toastId = 0;
  private offers: StoryOffer[] = [];
  private linked = new Map<string, StoryValue>();
  private now = 0;
  private started = false;
  /** Beats whose condition held last frame: a repeating beat runs when it becomes true, not for as long as it is. */
  private held = new Set<string>();
  readonly scope: ExprScope = {
    get: (name) => this.vars.get(name) ?? 0,
    event: (name) => this.events.has(name),
    seen: (name) => this.seen.has(name),
  };

  constructor(readonly program: StoryProgram, private hooks: StoryHooks, private counters: string[], canContinue: boolean, titleScreen: boolean, language: "en" | "fr" = "en") {
    this.hud = {
      screen: titleScreen ? "title" : "play", language, canContinue, dialog: null, choice: null, letter: null, title: null, toasts: [], objective: null, marker: null, prompt: null,
      fade: { alpha: 0, color: "#000" }, letterbox: false, journal: { open: false, notes: this.notes, objective: "", counters: [] }, credits: null, locked: titleScreen,
    };
    for (const { name, expr } of program.initial) this.vars.set(name, evalExpr(expr, this.scope));
    const opening = program.beats.get("title");
    if (titleScreen && opening) this.launch(opening);
  }

  number(name: string): number {
    const v = this.vars.get(name);
    return typeof v === "number" ? v : Number(v) || 0;
  }

  emit(name: string): void {
    this.pendingEvents.add(name);
  }

  /** What a wire brings to an "in" of the script. */
  receive(name: string, value: StoryValue): void {
    this.wired.set(name, value);
    if (value !== 0 && value !== "") this.pulses.set(name, value);
  }

  /** Offered again every frame by whatever is near; the story picks one and shows its prompt. */
  offer(offer: StoryOffer): void {
    this.offers.push(offer);
  }

  /**
   * Tells something that is not in the script: what a node itself has to say. `mark` is a variable set to 1 as it
   * begins, not before: a game saved while it still waits its turn must not remember it as done.
   */
  tell(beat: StoryBeat, mark?: string): void {
    if (this.main?.beat === beat || this.queue.includes(beat)) {
      if (mark) this.vars.set(mark, 1);
      return;
    }
    if (mark) this.marks.set(beat, mark);
    this.queue.push(beat);
  }

  /** Told at once and beside whatever is being told: what a timeline does as it goes by. */
  aside(beat: StoryBeat): void {
    this.side.push({ beat, ip: 0, wait: 0, blocked: null, until: "" });
  }

  /** Every setting the story holds right now, by address. */
  drivenValues(): Map<string, StoryValue> {
    const out = new Map<string, StoryValue>(this.linked);
    for (const [name, value] of this.vars) if (name.includes(".")) out.set(name, value);
    return out;
  }

  /**
   * Starts in the middle, as if everything before had been played: the script is run through silently up to `name`,
   * keeping what it leaves behind — variables, notes, the objective — and none of its show.
   */
  startFrom(name: string): boolean {
    const target = this.program.beats.get(name);
    if (!target) return false;
    this.main = null;
    this.queue = [];
    this.side = [];
    this.hud.screen = "play";
    this.hud.title = null;
    this.hud.letterbox = false;
    this.started = true;
    this.shot = null;
    // Whatever scene this cuts short had begun, nothing is left to end it: its lock, its black screen, its open letter.
    this.explicitLock = false;
    this.action = "none";
    this.fadeState = { from: 0, to: 0, start: 0, duration: 0, color: "#000000" };
    this.hud.dialog = null;
    this.hud.choice = null;
    this.hud.letter = null;
    this.hud.credits = null;
    this.tweens.clear();
    const quiet: Thread = { beat: target, ip: 0, wait: 0, blocked: null, until: "" };
    for (const beat of this.program.order) {
      if (beat === target) break;
      if (beat.name === "title" || beat.name === "continue") continue;
      this.seen.add(beat.name);
      this.held.add(beat.name);
      if (beat.repeat) continue;
      for (const c of beat.commands) {
        if (c.name === "tween") {
          const [id, to] = c.text.split(/\s+/);
          this.vars.set(id, Number(to) || 0);
        } else if (c.name === "play" || c.name === "pause") this.tellClip(c.name, c.text, true);
        else if (["set", "add", "objective", "note", "rate"].includes(c.name)) this.execute(quiet, c.name, c.text);
      }
    }
    this.markerUntil = this.now + 9;
    this.launch(target);
    return true;
  }

  private tellClip(kind: "play" | "pause", text: string, settled = false): void {
    const order = readClipOrder(kind, text);
    if (!order) return;
    const { name, request } = order;
    this.clips.set(name, request);
    this.hooks.clip?.(name, settled ? { ...request, settled } : request);
  }

  private interpolate(text: string): string {
    return text.replace(/\{([^}]+)\}/g, (_, expr: string) => {
      const v = evalExpr(expr, this.scope);
      return typeof v === "number" ? String(Math.round(v * 100) / 100) : v;
    });
  }

  private launch(beat: StoryBeat): void {
    this.seen.add(beat.name);
    if (beat.side) this.side.push({ beat, ip: 0, wait: 0, blocked: null, until: "" });
    else this.queue.push(beat);
  }

  snapshot(): StorySave {
    // A variable on its way somewhere is saved as arrived: the save outlives the journey.
    const vars = Object.fromEntries(this.vars);
    // What a wire brings is the graph's to say, not the save's.
    for (const { name } of this.program.ins) delete vars[name];
    for (const [name, t] of this.tweens) vars[name] = t.to;
    // JSON has no Infinity.
    const bound = (v: number) => (Number.isFinite(v) ? v : null);
    return {
      clips: [...this.clips],
      rates: [...this.rates].map(([name, r]) => [name, { perSecond: r.perSecond, min: bound(r.min), max: bound(r.max) }]),
      vars, seen: [...this.seen], notes: [...this.notes],
      objective: this.objectiveText ? { text: this.objectiveText, place: this.objectivePlace } : null,
      position: { x: this.position.x, y: this.position.y, z: this.position.z },
    };
  }

  restore(save: StorySave): void {
    for (const [k, v] of Object.entries(save.vars)) this.vars.set(k, v);
    for (const [name, r] of save.rates ?? []) this.rates.set(name, { perSecond: r.perSecond, min: r.min ?? -Infinity, max: r.max ?? Infinity });
    for (const [name, request] of save.clips ?? []) {
      this.clips.set(name, request);
      this.hooks.clip?.(name, { ...request, settled: true });
    }
    save.seen.forEach((s) => this.seen.add(s));
    this.notes.push(...save.notes);
    if (save.objective) this.setObjective(save.objective.text, save.objective.place);
    if (save.position) this.teleport = { to: new THREE.Vector3(save.position.x, save.position.y + 0.5, save.position.z), yaw: null, at: this.now };
  }

  private setObjective(text: string, place: StoryPlace | null): void {
    this.objectiveText = text;
    this.objectivePlace = place;
    this.hud.objective = text ? { text, age: 0 } : null;
    if (text) this.markerUntil = this.now + 9;
  }

  /** Shows where to go for a while: what an echo brings back. */
  reveal(seconds: number): void {
    this.markerUntil = Math.max(this.markerUntil, this.now + seconds);
    if (this.hud.objective) this.hud.objective.age = 0;
  }

  step(time: number, dt: number, input: StoryInput, load: () => StorySave | null): void {
    this.now = time;
    const hud = this.hud;
    if (hud.screen === "title") {
      const resume = input.resume && hud.canContinue;
      if (input.start || resume) {
        const save = resume ? load() : null;
        this.main = null;
        this.queue = [];
        this.side = [];
        this.shot = null;
        this.shotReleased = { at: time, blend: 0 };
        this.explicitLock = false;
        hud.letterbox = false;
        hud.title = null;
        hud.screen = "play";
        this.hooks.sound("open", 1, 0.7);
        if (save) {
          this.restore(save);
          this.started = true;
          this.fadeState = { from: 1, to: 0, start: time, duration: 2.5, color: "#000000" };
          const back = this.program.beats.get("continue");
          if (back) this.launch(back);
        }
      }
    }
    if (hud.screen !== "title" && !this.started) {
      this.started = true;
      this.pendingEvents.add("start");
    }

    if (hud.journal.open) {
      if (input.journal || input.advance) hud.journal.open = false;
      this.finishFrame(dt);
      return;
    }
    if (input.journal && hud.screen === "play" && !this.main?.blocked && !this.shot) {
      hud.journal.open = true;
      this.hooks.sound("page", 1, 0.5);
    }

    const nearest = hud.locked ? null : this.offers.reduce<StoryOffer | null>((a, b) => (a && a.distance <= b.distance ? a : b), null);
    this.offers = [];
    hud.prompt = nearest?.prompt || null;
    if (nearest && input.use) nearest.use();

    for (const [name, value] of this.wired) this.vars.set(name, this.pulses.get(name) ?? value);
    // Nothing is told on the title screen: what happened there is still news once the game begins.
    if (hud.screen !== "title") this.pulses.clear();

    this.events = this.pendingEvents;
    this.pendingEvents = new Set();

    for (const [name, r] of this.rates) this.vars.set(name, Math.max(r.min, Math.min(r.max, this.number(name) + r.perSecond * dt)));
    for (const [name, t] of this.tweens) {
      const k = t.duration <= 0 ? 1 : Math.min(1, (time - t.start) / t.duration);
      this.vars.set(name, t.from + (t.to - t.from) * (k * k * (3 - 2 * k)));
      if (k >= 1) this.tweens.delete(name);
    }

    for (const link of this.program.links) {
      const want = evalExpr(link.expr, this.scope);
      const old = this.linked.get(link.target);
      this.linked.set(link.target, typeof want === "number" && typeof old === "number" && link.over > 0 ? old + (want - old) * (1 - Math.exp(-dt / link.over)) : want);
    }

    if (hud.screen !== "title") {
      for (const beat of this.program.order) {
        if (!beat.when) continue;
        if (!beat.repeat && this.seen.has(beat.name)) continue;
        const holds = isTrue(beat.when, this.scope);
        // An event lasts one frame, so it is its own edge; a standing condition has to let go before it counts again.
        const fresh = !this.held.has(beat.name) || beat.when.includes("event");
        if (holds) this.held.add(beat.name);
        else this.held.delete(beat.name);
        const busy = this.main?.beat === beat || this.queue.includes(beat) || this.side.some((s) => s.beat === beat);
        if (holds && fresh && !busy) this.launch(beat);
      }
    }

    // A thought makes room when something else wants to happen.
    if (this.main?.blocked === "think" && this.queue.length > 0) this.main.wait = Math.min(this.main.wait, 1.2);
    if (!this.main && this.queue.length > 0) {
      const beat = this.queue.shift()!;
      this.main = { beat, ip: 0, wait: 0, blocked: null, until: "" };
      const mark = this.marks.get(beat);
      if (mark) this.vars.set(mark, 1);
      this.marks.delete(beat);
    }
    if (this.main && !this.advance(this.main, dt, input)) this.main = null;
    this.side = this.side.filter((t) => this.advance(t, dt, { ...input, advance: false }));
    this.finishFrame(dt);
  }

  private finishFrame(dt: number): void {
    const hud = this.hud;
    const f = this.fadeState;
    const k = f.duration <= 0 ? 1 : Math.min(1, (this.now - f.start) / f.duration);
    hud.fade = { alpha: f.from + (f.to - f.from) * k, color: f.color };
    for (const t of hud.toasts) t.age += dt;
    hud.toasts = hud.toasts.filter((t) => t.age < 7.5);
    if (hud.objective) hud.objective.age += dt;
    if (hud.title) {
      hud.title.age += dt;
      if (hud.title.age > hud.title.duration) hud.title = null;
    }
    if (hud.credits) hud.credits.age += dt;
    const blocked = this.main?.blocked;
    hud.locked = hud.screen !== "play" || hud.journal.open || this.explicitLock || this.shot !== null || blocked === "say" || blocked === "letter" || blocked === "choice";
    if (hud.locked) hud.prompt = null;
    hud.journal.objective = this.objectiveText;
    hud.journal.counters = this.counters.map((c) => this.interpolate(c));
  }

  /** Runs a thread as far as it can go this frame; false once it is over. */
  private advance(t: Thread, dt: number, input: StoryInput): boolean {
    const hud = this.hud;
    if (t.blocked === "say" || t.blocked === "think") {
      const d = hud.dialog;
      if (!d) t.blocked = null;
      else {
        const before = Math.floor(d.shown / 3);
        d.shown = Math.min(d.text.length, d.shown + TEXT_SPEED * dt);
        d.done = d.shown >= d.text.length;
        if (t.blocked === "say" && !d.done && Math.floor(d.shown / 3) !== before) this.hooks.sound("text", d.speaker.length % 2 ? 1 : 1.25, 0.12);
        if (t.blocked === "say" && input.advance) {
          if (d.done) {
            hud.dialog = null;
            t.blocked = null;
          } else d.shown = d.text.length;
          input.advance = false;
        } else if (t.blocked === "think") {
          t.wait -= dt;
          if (t.wait <= 0) {
            hud.dialog = null;
            t.blocked = null;
          }
        }
      }
      if (t.blocked) return true;
    } else if (t.blocked === "letter") {
      if (!input.advance) return true;
      input.advance = false;
      hud.letter = null;
      t.blocked = null;
      this.hooks.sound("page", 0.9, 0.5);
    } else if (t.blocked === "choice") {
      const c = hud.choice;
      if (c) {
        if (input.up || input.down) {
          c.index = (c.index + (input.down ? 1 : c.options.length - 1)) % c.options.length;
          this.hooks.sound("text", 1.6, 0.3);
        }
        if (!input.advance) return true;
        input.advance = false;
        const target = [...t.beat.commands[t.ip - 1].text.matchAll(/->\s*([\p{L}\p{N}_-]+)/gu)][c.index]?.[1];
        hud.choice = null;
        t.blocked = null;
        const next = target ? this.program.beats.get(target) : undefined;
        if (next) {
          this.seen.add(next.name);
          t.beat = next;
          t.ip = 0;
        }
      } else t.blocked = null;
    } else if (t.blocked === "until") {
      if (!isTrue(t.until, this.scope)) return true;
      t.blocked = null;
    }
    if (t.wait > 0) {
      t.wait -= dt;
      if (t.wait > 0) return true;
      t.wait = 0;
    }

    // Bounded, so a script that jumps in circles stalls its story and not the machine.
    for (let guard = 0; guard < 200; guard++) {
      const c = t.beat.commands[t.ip++];
      if (!c) return false;
      this.execute(t, c.name, c.text);
      if (t.blocked || t.wait > 0) return true;
      if (t.ip > 1e6) return false;
    }
    return true;
  }

  private placeOf(raw: string): StoryPlace | null {
    const text = raw.replace(/\s+yaw\s+-?[\d.]+\s*$/, "");
    const named = text.match(/@([\p{L}_][\p{L}\p{N}_-]*)\s*$/u);
    if (named) return this.program.places.get(named[1]) ?? null;
    const at = text.match(/@\s*(-?[\d.]+)\s+(-?[\d.]+)(?:\s+(-?[\d.]+))?\s*$/);
    return at ? { x: Number(at[1]), z: Number(at[2]), up: Number(at[3]) || 0 } : null;
  }

  private execute(t: Thread, name: string, text: string): void {
    const hud = this.hud;
    const words = text.split(/\s+/);
    const seconds = (i: number, fallback: number) => {
      const v = Number(words[i]);
      return words[i] !== undefined && words[i] !== "" && Number.isFinite(v) ? v : fallback;
    };
    switch (name) {
      case "say": {
        const cut = text.indexOf(":");
        hud.dialog = { speaker: cut > 0 ? text.slice(0, cut).trim() : "", text: this.interpolate(cut > 0 ? text.slice(cut + 1).trim() : text), shown: 0, done: false, style: "say" };
        t.blocked = "say";
        break;
      }
      case "think": {
        const said = this.interpolate(text);
        hud.dialog = { speaker: "", text: said, shown: 0, done: false, style: "think" };
        t.blocked = "think";
        t.wait = 1.9 + said.length * 0.056;
        break;
      }
      case "letter": {
        const cut = text.indexOf("|");
        const body = cut >= 0 ? text.slice(cut + 1) : text;
        hud.letter = { title: cut >= 0 ? text.slice(0, cut).trim() : "", paragraphs: body.split(LINE_BREAK).map((p) => this.interpolate(p.trim())) };
        this.hooks.sound("page", 1, 0.7);
        t.blocked = "letter";
        break;
      }
      case "choice": {
        const parts = text.split("|").map((p) => p.trim());
        hud.choice = { prompt: this.interpolate(parts[0]), options: parts.slice(1).map((p) => this.interpolate(p.replace(/->.*$/, "").trim())), index: 0 };
        t.blocked = "choice";
        break;
      }
      case "title": {
        const [main, sub] = text.split("|").map((p) => this.interpolate(p.trim()));
        hud.title = { text: main, sub: sub ?? "", age: 0, duration: hud.screen === "title" ? Infinity : 6.5 };
        break;
      }
      case "note": {
        const [title, body] = text.split("|").map((p) => p.trim());
        if (!this.notes.some((n) => n.title === title)) this.notes.push({ title, text: this.interpolate(body ?? "") });
        break;
      }
      case "toast":
      case "message": {
        const [title, body] = text.split("|").map((p) => this.interpolate(p.trim()));
        hud.toasts.push({ id: ++this.toastId, kind: name, title, text: body ?? "", age: 0 });
        if (name === "message") this.hooks.sound("buzz", 1, 0.5);
        break;
      }
      case "objective":
        this.setObjective(this.interpolate(text.replace(/@.*$/, "").trim()), this.placeOf(text));
        break;
      case "sound":
        this.hooks.sound(words[0], seconds(1, 1), seconds(2, 1));
        break;
      case "wait":
        t.wait = seconds(0, 1);
        break;
      case "until":
        t.blocked = "until";
        t.until = text;
        break;
      case "fade":
        this.fadeState = { from: hud.fade.alpha, to: words[0] === "out" ? 1 : 0, start: this.now, duration: seconds(1, 1), color: words.find((w) => w.startsWith("#")) ?? this.fadeState.color };
        break;
      case "letterbox":
        hud.letterbox = words[0] !== "off";
        break;
      case "lock":
        this.explicitLock = words[0] !== "off";
        break;
      case "shot": {
        // shot x z up -> x z up ; x z up -> x z up in 8 fov 40
        const duration = Number(text.match(/\bin\s+([\d.]+)/)?.[1]) || 0;
        const fov = Number(text.match(/\bfov\s+([\d.]+)/)?.[1]) || 50;
        const keys = text.replace(/\bin\s+[\d.]+.*$/, "").replace(/\bfov\s+[\d.]+/, "").split(";").map((k) => {
          const [eye, look] = k.split("->").map((p) => {
            const [x, z, up] = p.trim().split(/\s+/).map(Number);
            return new THREE.Vector3(x || 0, Math.max(0, this.hooks.ground(x || 0, z || 0)) + (up || 0), z || 0);
          });
          return { eye, look: look ?? eye.clone().add(new THREE.Vector3(0, 0, -1)) };
        });
        this.shot = { from: keys[0], to: keys[1] ?? keys[0], start: this.now, duration, fov };
        this.shotReleased = null;
        break;
      }
      case "camera":
        this.shot = null;
        this.shotReleased = { at: this.now, blend: seconds(1, 1.5) };
        break;
      case "teleport": {
        const place = this.placeOf(text);
        if (place) {
          const yaw = text.match(/\byaw\s+(-?[\d.]+)/);
          this.teleport = { to: new THREE.Vector3(place.x, this.hooks.ground(place.x, place.z) + 1.2 + place.up, place.z), yaw: yaw ? (Number(yaw[1]) * Math.PI) / 180 : null, at: this.now };
        }
        break;
      }
      case "action":
        this.action = words[0] || "none";
        break;
      case "emit":
        this.pendingEvents.add(words[0]);
        break;
      case "goto": {
        const next = this.program.beats.get(text);
        if (next) {
          this.seen.add(next.name);
          t.beat = next;
          t.ip = 0;
        }
        break;
      }
      case "run": {
        const next = this.program.beats.get(text);
        if (next) this.launch(next);
        break;
      }
      case "forget":
        this.seen.delete(text);
        this.held.delete(text);
        break;
      case "set":
        this.tweens.delete(words[0]);
        this.vars.set(words[0], evalExpr(text.replace(/^\S+\s*/, "") || "0", this.scope));
        break;
      case "add": {
        const by = evalExpr(text.replace(/^\S+\s*/, "") || "1", this.scope);
        const old = this.vars.get(words[0]) ?? this.hooks.knob?.(words[0]) ?? (typeof by === "string" ? "" : 0);
        this.vars.set(words[0], typeof by === "string" ? String(old) + by : Number(old) + by);
        break;
      }
      case "tween":
        this.tweens.set(words[0], { from: this.vars.has(words[0]) ? this.number(words[0]) : Number(this.hooks.knob?.(words[0])) || 0, to: seconds(1, 0), start: this.now, duration: seconds(2, 1) });
        break;
      case "play":
      case "pause":
        this.tellClip(name, text);
        break;
      case "rate": {
        const per = seconds(1, 0);
        if (per === 0) this.rates.delete(words[0]);
        else this.rates.set(words[0], { perSecond: per, min: seconds(2, -Infinity), max: seconds(3, Infinity) });
        break;
      }
      case "save":
        this.hooks.save(this.snapshot());
        break;
      case "credits":
        hud.credits = text === "off" ? null : { lines: text.split(LINE_BREAK).map((l) => this.interpolate(l.trim())), age: 0 };
        hud.screen = text === "off" ? "play" : "credits";
        break;
      case "stop":
        t.ip = Infinity;
        break;
    }
  }
}

/* Stories by name ----------------------------------------------------------- */

/**
 * The stories being told, by name, so a door, a sky or a lantern can read "is the bridge down?" without a wire back
 * from the story — which would tie the graph in a knot, since the story itself listens to the door.
 */
const stories = new Map<string, { story: StoryRuntime; session: string; fallback: boolean }>();

export function publishStory(name: string, story: StoryRuntime, session = "", fallback = false): void {
  stories.set(name, { story, session, fallback });
}

/** True when the story of that name is a real Story node's, not the bare one a Player tells to have a voice at all. */
export function hasStoryNode(name: string): boolean {
  const s = stories.get(name);
  return s !== undefined && !s.fallback;
}

/** The param panel's "Play from here", followed by the scene's name. */
export const PLAY_FROM_ACTION = "story-play-from:";

/* "Play from here": asked for in the editor, picked up by the story as it next begins. */
const startRequests = new Map<string, string>();
export function requestStart(name: string, beat: string): void {
  startRequests.set(name, beat);
}
export function takeStart(name: string): string | null {
  const beat = startRequests.get(name) ?? null;
  startRequests.delete(name);
  return beat;
}

/**
 * A view that closes takes its stories off the shelf, or the next project would read the last one's on its first
 * frame. If another view is still telling it, that view puts it back on its next frame.
 */
export function withdrawSessionStories(session: string): void {
  for (const [name, entry] of stories) if (entry.session === session) stories.delete(name);
}

export function withdrawStory(name: string, story: StoryRuntime): void {
  if (stories.get(name)?.story === story) stories.delete(name);
}

export function findStory(name: string): StoryRuntime | null {
  return stories.get(name)?.story ?? null;
}
