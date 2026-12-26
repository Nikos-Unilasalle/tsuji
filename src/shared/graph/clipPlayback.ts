import type { ClipRequest } from "./clipOrders";
import { clipSequences, sequenceNamed } from "./clipSequences";
import { liveGraph, nodeRef, refSlug } from "./drivenParams";
import { GROUP_TYPE, walkNodes } from "./groups";
import { setNodeIssues } from "./nodeIssues";
import { createNodeCache } from "./nodeCaches";
import { openClipId, reportClipFrame } from "./playheadStore";
import type { ClipFade, ClipPose, EvalContext, Graph, Marker, NodeInstance } from "./types";

/**
 * Local timelines, the way Flash had them: a group whose inside runs on a playhead of its own.
 *
 * Everything in the group — the object, its skeleton, its modifiers — reads its keyframes at the clip's frame instead of
 * the project's (nodes/group.ts hands it down as `ctx.currentFrame`). Continuous time (`ctx.time`) stays the project's:
 * a loop would otherwise rewind every simulation inside it.
 *
 * This file owns the playheads. Three things move one: the clock, its own inputs, and whoever calls it by name (a Story).
 */

export const CLIP_PLAYS = ["loop", "once", "pingpong"] as const;
export type ClipPlays = (typeof CLIP_PLAYS)[number];

export interface ClipSettings {
  /** In frames. The last one is `length - 1`, as on the project's timeline. */
  length: number;
  plays: ClipPlays;
  /** Runs by itself; otherwise it waits at its start until something plays it. */
  autoplay: boolean;
  /** 1 is normal, negative runs backwards. */
  speed: number;
  /** The marker the Play input starts from. Empty: the whole clip. */
  playFrom: string;
  /** Seconds to pass from what is on screen to a sequence that starts. 0: at once. */
  fade: number;
  markers: readonly Marker[];
}

export function isClip(node: Pick<NodeInstance, "type" | "params" | "subgraph"> | undefined): boolean {
  return node?.type === GROUP_TYPE && node.subgraph !== undefined && Number(node.params.timeline ?? 0) > 0;
}

export function clipLength(params: Record<string, unknown>): number {
  const n = Math.round(Number(params.clipLength));
  return Number.isFinite(n) && n > 0 ? n : 60;
}

/** Where the clip is between: a sequence of it (from a marker to the next), or all of it. */
interface Region {
  start: number;
  /** The last frame shown. */
  end: number;
  /** How far before a loop comes round: the frame after the last. */
  span: number;
  /** The sequence it is, when it is one. */
  label?: string;
}

export type { ClipRequest } from "./clipOrders";

interface ClipState {
  last?: number;
  epoch?: number;
  driver?: string;
  drivenAt?: number;
  pos: number;
  region: Region | null;
  /** Set by `play … loop`, whatever the clip does by itself. */
  loop: boolean;
  /** -1 on the way back of a ping-pong. */
  way: 1 | -1;
  playing: boolean;
  finished: boolean;
  /** Something other than the clock has moved it: it no longer simply follows the project. */
  touched: boolean;
  prevPlay: boolean;
  prevStop: boolean;
  /** The sequences whose own Play input is on. */
  prevSequences: Set<string>;
  lastGoto: number | undefined;
  parentFrame: number | undefined;
  /** Stopped by a marker, not by its end: Play goes on from there. */
  held: boolean;
  /** Just put on a frame by something other than passing it: a marker there has yet to be heard. */
  landed: boolean;
  /** Just sent off by Play: the marker there is heard, but cannot hold it back. */
  sentOff: boolean;
  /** On its way from another pose to the one its playhead is at. */
  fade: { from: ClipPose; elapsed: number; duration: number } | null;
  /** Told to pause: a fade under way waits too. */
  paused: boolean;
  wasPlaying: boolean;
  wasOpen: boolean;
  request: ClipRequest | null;
}

const clips = createNodeCache<ClipState>();

function stateOf(nodeId: string): ClipState {
  let s = clips.get(nodeId);
  if (!s) clips.set(nodeId, (s = freshState()));
  return s;
}

const freshState = (): ClipState => ({
      pos: 0, region: null, loop: false, way: 1, playing: false, finished: false, touched: false, prevPlay: false, prevStop: false, prevSequences: new Set(),
      lastGoto: undefined, parentFrame: undefined, held: false, landed: false, sentOff: false, fade: null, paused: false, wasPlaying: false, wasOpen: false, request: null,
});

const REWIND = 0.5;
const MAX_STEP = 0.25;
/** Adding up sixtieths never lands exactly on a frame. */
const NUDGE = 1e-4;
const wall = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
const mod = (v: number, n: number) => ((v % n) + n) % n;
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

function whole(c: ClipSettings): Region {
  return { start: 0, end: Math.max(0, c.length - 1), span: Math.max(1, c.length) };
}

/** Where `frames` of playing from the start of a region lead, as if nothing had come in between. */
function placeAt(region: Region, plays: ClipPlays, frames: number, backwards: boolean): { pos: number; way: 1 | -1; ended: boolean } {
  const reach = region.end - region.start;
  if (plays === "loop") {
    const along = mod(backwards ? region.span - 1 - frames : frames, region.span);
    return { pos: region.start + along, way: 1, ended: false };
  }
  if (plays === "once") {
    const along = Math.min(frames, reach);
    return { pos: backwards ? region.end - along : region.start + along, way: 1, ended: frames >= reach };
  }
  if (reach <= 0) return { pos: region.start, way: 1, ended: false };
  const turn = mod(frames, reach * 2);
  const along = turn <= reach ? turn : reach * 2 - turn;
  return { pos: backwards ? region.end - along : region.start + along, way: turn < reach ? 1 : -1, ended: false };
}

const ruleOf = (s: ClipState, c: ClipSettings): ClipPlays => (s.loop ? "loop" : s.region ? "once" : c.plays);

function begin(s: ClipState, c: ClipSettings): void {
  const at = placeAt(s.region ?? whole(c), ruleOf(s, c), 0, c.speed < 0);
  s.pos = at.pos;
  s.way = 1;
  s.finished = false;
}

/** Fades begun before the last had ended, each from where the other was: beyond so many, the oldest hardly shows. */
const MOST_FADES = 4;

function poseOf(s: ClipState, c: ClipSettings): ClipPose {
  const fade = fadeOf(s);
  return fade ? { frame: frameOf(s, c), fade } : { frame: frameOf(s, c) };
}

function fadeOf(s: ClipState): ClipFade | undefined {
  if (!s.fade) return undefined;
  const t = clamp(s.fade.elapsed / s.fade.duration, 0, 1);
  return { from: s.fade.from, weight: t * t * (3 - 2 * t) };
}

const shorten = (pose: ClipPose, left = MOST_FADES): ClipPose =>
  pose.fade && left > 0 ? { frame: pose.frame, fade: { ...pose.fade, from: shorten(pose.fade.from, left - 1) } } : { frame: pose.frame };

function play(nodeId: string, s: ClipState, c: ClipSettings, label: string, loop: boolean, fade = c.fade): void {
  const region = label ? (sequenceNamed(clipSequences(c.markers, c.length), label) ?? null) : null;
  setNodeIssues(nodeId, label && !region ? [`No marker called "${label}" on this timeline`] : []);
  if (label && !region) return;
  s.touched = true;
  loop ||= region?.loop ?? false;
  // Paused on the way, it goes on from there. A sequence asked for by name always starts at its marker.
  const resumes = !region && !loop && (!s.finished || s.held);
  if (!resumes) {
    const from = poseOf(s, c);
    s.region = region;
    s.loop = loop;
    begin(s, c);
    s.sentOff = true;
    // From what is on screen, a fade cut short included; nowhere to go when it is there already.
    s.fade = fade > 0 && (from.fade || from.frame !== frameOf(s, c)) ? { from: shorten(from), elapsed: 0, duration: fade } : null;
  }
  s.paused = false;
  s.held = false;
  s.landed = false;
  s.finished = false;
  s.playing = true;
}

function obey(nodeId: string, s: ClipState, c: ClipSettings, r: ClipRequest): void {
  if (r.kind === "pause") {
    s.touched = true;
    s.playing = false;
    s.paused = true;
    return;
  }
  play(nodeId, s, c, r.label ?? "", r.loop === true, r.fade);
  if (!r.settled || ruleOf(s, c) !== "once" || !s.playing) return;
  // As it was left, and nothing said again on the way.
  s.sentOff = false;
  s.fade = null;
  s.pos = placeAt(s.region ?? whole(c), "once", Infinity, c.speed < 0).pos;
  s.playing = false;
  s.finished = true;
}

/** As the project's playhead has it: what a clip nobody has touched shows when one scrubs. */
function follow(s: ClipState, c: ClipSettings, frame: number): void {
  s.region = null;
  s.loop = false;
  s.touched = false;
  s.fade = null;
  s.paused = false;
  s.held = false;
  s.sentOff = false;
  s.landed = c.autoplay;
  const at = placeAt(whole(c), c.plays, c.autoplay ? Math.max(0, frame) * Math.abs(c.speed) : 0, c.speed < 0);
  s.pos = at.pos;
  s.way = at.way;
  s.finished = c.autoplay && at.ended;
  s.playing = c.autoplay && !s.finished;
}

/** A marker's steps: those that move the playhead are done here, the others handed out (`said`). `flow` false: only the others. */
function fire(nodeId: string, s: ClipState, c: ClipSettings, m: Marker, said: string[], flow: boolean): void {
  const rest: string[] = [];
  for (const line of (m.then ?? "").split("\n").map((l) => l.trim())) {
    if (!line || line.startsWith("//")) continue;
    const word = line.split(/\s+/)[0].toLowerCase();
    if (word === "stop") {
      if (!flow) continue;
      s.playing = false;
      s.held = true;
      s.region = null;
      s.loop = false;
    } else if (word === "goto") {
      if (!flow) continue;
      const label = line.slice(word.length).trim();
      const to = c.markers.find((k) => k.label && refSlug(k.label) === refSlug(label));
      setNodeIssues(nodeId, to ? [] : [`No marker called "${label}" on this timeline`]);
      if (to) {
        jump(s, Math.min(to.frame, c.length - 1));
        s.landed = true;
      }
    } else rest.push(line);
  }
  if (rest.length > 0) said.push(rest.join("\n"));
}

/** Markers may send one another round in circles: so many a frame, no more. */
const MOST_STEPS = 24;

/** Moves the playhead by `frames`, stopping at every marker with something to say on the way: none is skipped, however fast. */
function move(nodeId: string, s: ClipState, c: ClipSettings, frames: number, said: string[]): void {
  let left = Math.abs(frames);
  const sign = frames < 0 ? -1 : 1;
  const acting = c.markers.filter((m) => m.then?.trim() && m.frame < c.length);
  const at = (frame: number) => acting.find((m) => m.frame === frame);
  for (let n = 0; n < MOST_STEPS && s.playing; n++) {
    if (s.landed) {
      s.landed = false;
      const here = at(s.pos);
      if (here) {
        fire(nodeId, s, c, here, said, true);
        continue;
      }
    }
    const region = s.region ?? whole(c);
    const rule = ruleOf(s, c);
    const way = rule === "pingpong" ? sign * s.way : sign;
    const edge = way > 0 ? (rule === "loop" ? region.start + region.span : region.end) : region.start;
    const toEdge = Math.max(0, (edge - s.pos) * way);
    let next: Marker | null = null;
    for (const m of acting) {
      const far = (m.frame - s.pos) * way;
      // A loop comes round just before the marker that ends it.
      if (far <= NUDGE || far > toEdge + NUDGE || (rule === "loop" && way > 0 && far > toEdge - NUDGE)) continue;
      if (!next || far < (next.frame - s.pos) * way) next = m;
    }
    const toNext = next ? (next.frame - s.pos) * way : Infinity;
    if (next && toNext <= left + NUDGE) {
      left = Math.max(0, left - toNext);
      s.pos = next.frame;
      fire(nodeId, s, c, next, said, true);
    } else if (rule === "loop" ? (way > 0 ? toEdge <= left + NUDGE : toEdge < left - NUDGE) : toEdge <= left + NUDGE) {
      left = Math.max(0, left - toEdge);
      if (rule === "loop") {
        s.pos = way > 0 ? region.start : region.start + region.span;
        s.landed = way > 0;
      } else {
        s.pos = edge;
        if (rule === "once") {
          s.playing = false;
          s.finished = true;
        } else if (region.end <= region.start) return;
        else s.way = s.way === 1 ? -1 : 1;
      }
    } else {
      s.pos += left * way;
      return;
    }
    if (left <= 0 && !s.landed && !(rule === "once" && s.playing && Math.abs(s.pos - edge) <= NUDGE)) return;
  }
}

export interface ClipInputs {
  play?: unknown;
  /** The Play input of a sequence, by its key. */
  sequence?(key: string): unknown;
  stop?: unknown;
  /** Undefined when nothing is wired. */
  goTo?: unknown;
}

export interface ClipFrame {
  frame: number;
  playing: boolean;
  finished: boolean;
  fade?: ClipFade;
  /** The marker last passed. */
  label: string;
  /** What the markers passed since the last time ask for, beyond the playhead: steps in the Story's words. */
  said: string[];
}

const isOn = (v: unknown) => (typeof v === "boolean" ? v : Number(v) > 0.5);

/** One evaluation of a clip: moves its playhead on and says where it is. */
export function advanceClip(nodeId: string, c: ClipSettings, inputs: ClipInputs, ctx: EvalContext): ClipFrame {
  const at = advance(nodeId, stateOf(nodeId), c, inputs, ctx, openClipId() === nodeId);
  if (openClipId() === nodeId) reportClipFrame(nodeId, Math.floor(at.frame + NUDGE));
  return at;
}

/** A playhead of its own for one copy of a Timeline's object: the same clip, played apart from it (clipCopies.ts). */
export interface ClipPlayer {
  ask(request: ClipRequest): void;
  advance(c: ClipSettings, ctx: EvalContext): ClipFrame;
  /** The sequence it is in, "" when none. */
  sequence(): string;
  /** That sequence goes round until told otherwise. */
  loops(): boolean;
}

export function createClipPlayer(nodeId: string): ClipPlayer {
  const s = freshState();
  return {
    ask: (request) => void (s.request = request),
    advance: (c, ctx) => advance(nodeId, s, c, {}, ctx, false),
    sequence: () => s.region?.label ?? "",
    loops: () => s.loop,
  };
}

function advance(nodeId: string, s: ClipState, c: ClipSettings, inputs: ClipInputs, ctx: EvalContext, open: boolean): ClipFrame {
  const session = ctx.sessionId ?? "";
  // Several viewports may evaluate the same graph; only one moves the clip on. An export never waits its turn.
  const watching = !ctx.capturing && s.driver !== undefined && s.driver !== session && wall() - (s.drivenAt ?? 0) < 400;
  const said: string[] = [];
  if (!watching) {
    s.driver = session;
    s.drivenAt = wall();
    step(nodeId, s, c, inputs, ctx, said, open);
  }
  const shown = frameOf(s, c);
  let label = "";
  let at = -1;
  for (const m of c.markers) if (m.frame <= shown + NUDGE && m.frame > at) [at, label] = [m.frame, m.label ?? ""];
  return { frame: shown, playing: s.playing, finished: s.finished, fade: fadeOf(s), label, said };
}

/** Whole frames at normal speed, as the project's own; in between when slowed down, or slow motion would stutter. */
function frameOf(s: ClipState, c: ClipSettings): number {
  const pos = clamp(s.pos, 0, Math.max(0, c.length - NUDGE));
  return Math.abs(c.speed) < 1 && s.playing ? pos : Math.floor(pos + NUDGE);
}

function step(nodeId: string, s: ClipState, c: ClipSettings, inputs: ClipInputs, ctx: EvalContext, said: string[], open: boolean): void {
  const time = Number.isFinite(ctx.time) ? ctx.time : 0;
  const epoch = ctx.simulationEpoch ?? 0;
  const reset = s.last === undefined || time < s.last - REWIND || s.epoch !== epoch;
  const dt = reset ? 0 : clamp(time - s.last!, 0, MAX_STEP);
  s.last = time;
  s.epoch = epoch;
  const running = ctx.isPlaying !== false;
  const parentFrame = ctx.currentFrame;
  const scrubbed = !running && !s.wasPlaying && parentFrame !== s.parentFrame;
  // Its own timeline is on screen: the author's hand is on this playhead, not on the project's.
  if (reset ? !open || running : !open && !running && (scrubbed || s.wasOpen)) {
    follow(s, c, parentFrame ?? 0);
    s.prevPlay = s.prevStop = false;
    s.prevSequences.clear();
    s.lastGoto = undefined;
  }
  s.parentFrame = parentFrame;
  s.wasOpen = open;

  // Play, with a clip open, is how one watches it: even a clip that waits to be told.
  if (running && !s.wasPlaying && open && !s.playing) {
    s.touched = true;
    if (s.finished || s.pos >= (s.region ?? whole(c)).end) {
      s.region = null;
      s.loop = false;
      begin(s, c);
    }
    s.playing = true;
    s.held = s.landed = s.paused = false;
    s.sentOff = true;
  }
  s.wasPlaying = running;

  if (s.request) {
    const r = s.request;
    s.request = null;
    obey(nodeId, s, c, r);
  }
  if (running) {
    const wantsPlay = isOn(inputs.play);
    const wantsStop = isOn(inputs.stop);
    if (wantsStop && !s.prevStop) obey(nodeId, s, c, { kind: "pause" });
    if (wantsPlay && !s.prevPlay) play(nodeId, s, c, c.playFrom, false);
    if (inputs.sequence) {
      for (const q of clipSequences(c.markers, c.length)) {
        const on = isOn(inputs.sequence(q.key));
        if (on && !s.prevSequences.has(q.key)) play(nodeId, s, c, q.label, false);
        if (on) s.prevSequences.add(q.key);
        else s.prevSequences.delete(q.key);
      }
    }
    s.prevPlay = wantsPlay;
    s.prevStop = wantsStop;
  }
  const goTo = inputs.goTo === undefined ? NaN : Number(inputs.goTo);
  if (Number.isFinite(goTo) && (goTo !== s.lastGoto) && !(open && !running)) {
    s.lastGoto = goTo;
    jump(s, clamp(goTo, 0, Math.max(0, c.length - 1)));
  }
  // Its own time, not the clip's: a sequence shorter than the fade still arrives.
  if (s.fade && running && !s.paused && (s.fade.elapsed += dt) >= s.fade.duration) s.fade = null;
  if (!running || !s.playing || dt <= 0) return;
  if (s.sentOff) {
    s.sentOff = false;
    const here = c.markers.find((m) => m.then && m.frame === s.pos);
    if (here) fire(nodeId, s, c, here, said, false);
  }
  if (c.speed !== 0) move(nodeId, s, c, dt * (Number(ctx.fps) || 30) * c.speed, said);
}

function jump(s: ClipState, frame: number): void {
  s.touched = true;
  s.held = s.landed = s.sentOff = false;
  s.fade = null;
  s.finished = false;
  s.region = null;
  s.loop = false;
  s.pos = frame;
}

/** The author's hand on the clip's own timeline. */
export function scrubClip(nodeId: string, frame: number): void {
  jump(stateOf(nodeId), Math.max(0, frame));
  reportClipFrame(nodeId, Math.max(0, frame));
}

/** The whole frame a clip is at. */
export function clipFrameNow(nodeId: string): number {
  return Math.max(0, Math.floor((clips.get(nodeId)?.pos ?? 0) + NUDGE));
}

/** One clip, by its node: the author playing a sequence of it. */
export function askClip(nodeId: string, request: ClipRequest): void {
  stateOf(nodeId).request = request;
}

/** By name, as a Story says it: every clip called so. False when there is none. */
export function askClips(ref: string, request: ClipRequest): boolean {
  const live = liveGraph();
  if (!live) return false;
  const wanted = refSlug(ref);
  let found = false;
  for (const n of walkNodes(live.graph)) {
    if (!isClip(n) || (nodeRef(n) !== wanted && n.id.toLowerCase() !== wanted)) continue;
    stateOf(n.id).request = request;
    found = true;
  }
  return found;
}

/** The clip a node lives in, the innermost; null for the project's own timeline. */
export function clipHolding(graph: Graph, nodeId: string): string | null {
  const search = (g: Graph, clip: string | null): string | null | undefined => {
    for (const n of g.nodes) {
      if (n.id === nodeId) return clip;
      const found = n.subgraph ? search(n.subgraph, isClip(n) ? n.id : clip) : undefined;
      if (found !== undefined) return found;
    }
    return undefined;
  };
  return search(graph, null) ?? null;
}

/** The nodes keyed on one timeline: this graph's and its plain groups', but not those of a clip inside, which has its own. */
export function nodesOnTimeline(graph: Graph): NodeInstance[] {
  return graph.nodes.flatMap((n) => (n.subgraph && !isClip(n) ? [n, ...nodesOnTimeline(n.subgraph)] : [n]));
}

/** The frame a node's keys are read and written at, given the project's. */
export function frameForNode(graph: Graph, nodeId: string | null | undefined, projectFrame: number): number {
  const clip = nodeId ? clipHolding(graph, nodeId) : null;
  return clip ? clipFrameNow(clip) : projectFrame;
}
