import { createNodeCache } from "../nodeCaches";
import { isExportAudioCapturing, recordMusicFrame } from "../../audio/exportAudioCapture";
import { growingSockets } from "../dynamicInputs";
import { NodeDefinition, ParamFieldDef } from "../types";
import { numberInput } from "./object";
import { MusicEngineHandle, musicEngineFor, releaseMusicEngine } from "../../music/engine/bridge";
import {
  DEFAULT_FX,
  MusicDescription,
  MusicValue,
  TrackDescription,
  alignSections,
  clockOf,
  isTrack,
  orderOf,
  sequenceOf,
} from "../../music/engine/description";
import { FmOperatorPatch, FmPatch } from "../../music/dsp/fm";
import { FM_PRESETS, FM_PRESET_NAMES, fmPreset, fmVoicePreset } from "../../music/dsp/presets";
import { fmAlgorithm } from "../../music/dsp/algorithms";
import { GB_DUTIES, GB_PRESET_NAMES, GbChannel, GbPatch, gbPreset } from "../../music/dsp/gameboy";
import { SID_PRESET_NAMES, SidPatch, sidPreset } from "../../music/dsp/sid";
import { WAVETABLE_PRESETS, WAVETABLE_PRESET_NAMES, WavetablePatch, WavetableType, FilterType as WtFilterType } from "../../music/dsp/wavetable";
import { GRANULAR_PRESETS, GRANULAR_PRESET_NAMES, GranularPatch, GrainSource, GranularFilterType } from "../../music/dsp/granular";
import { ARP_MODES, ARP_RATES, ArpMode, ArpRate, ArpSettings, DEFAULT_ARP } from "../../music/seq/arp";
import { CHORD_NAMES, ChordName } from "../../music/seq/chords";
import { parsePattern, stepWords } from "../../music/seq/notation";
import { BankLayout, MAX_ORDER, SongOrder, bankLayout, isBank, parseOrder, splitBank } from "../../music/seq/order";
import { FELUCCA_PHRASES, phraseSteps } from "../../music/seq/phrases";
import { Cell, Clock, Sequence, notesSoundingAt, notesStartingIn, stepAt, transposeSequence } from "../../music/seq/sequencer";

/**
 * The music nodes (see docs/music-nodes-mvp.md). Every one of them describes; only Music Out plays.
 *
 *   Clock → (Order List) → Pattern → (Arp) → FM Voice / Game Boy Voice / SID Voice / Drum Kit → Music Out
 *                                      └→ Note Probe → anything in the scene
 *
 * All of them pass one socket type, `music`, carrying a clock, a sequence or a track (description.ts). A node reads
 * the shape it wants from it: a Pattern takes its clock from whatever is wired in, a voice takes the sequence, Music
 * Out takes tracks — and a bare sequence wired straight into Music Out plays on the default electric piano.
 */

const DEFAULT_CLOCK: Clock = { bpm: 120, swing: 0, stepsPerBeat: 4 };
/** Note Probe reads the sequence at this rate: any rate gives the same steps and notes, this one avoids rounding. */
const PROBE_RATE = 48_000;

const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

// ── Clock ──────────────────────────────────────────────────────────────────

export const MUSIC_CLOCK_NODE: NodeDefinition = {
  type: "music/clock",
  label: "Clock",
  category: "music",
  pure: true,
  inputs: [
    { id: "bpm", label: "BPM", type: "value" },
    { id: "swing", label: "Swing", type: "value" },
  ],
  outputs: [
    { id: "clock", label: "Clock", type: "music" },
    { id: "bpm", label: "BPM", type: "value" },
  ],
  defaultParams: { bpm: 120, swing: 0, stepsPerBeat: "4" },
  paramFields: [
    { id: "bpm", label: "BPM", kind: "number", step: 1 },
    { id: "swing", label: "Swing (0 straight – 1 = 75/25)", kind: "number", step: 0.05 },
    {
      id: "stepsPerBeat",
      label: "Steps per Beat",
      kind: "select",
      options: ["2", "3", "4", "6", "8", "12", "16", "24"],
      optionLabels: [
        "2 (eighths)",
        "3 (eighth triplets)",
        "4 (sixteenths)",
        "6 (sixteenth triplets)",
        "8 (32nds)",
        "12 (32nd triplets)",
        "16 (64ths)",
        "24 (tracker ticks: a converted .xm / .mod keeps its groove)",
      ],
    },
  ],
  evaluate: (inputs, params) => {
    const clock: Clock = {
      bpm: clamp(numberInput(inputs.bpm, params.bpm, 120), 20, 400),
      swing: clamp(numberInput(inputs.swing, params.swing, 0), 0, 1),
      stepsPerBeat: clamp(Math.round(Number(params.stepsPerBeat) || 4), 1, 48),
    };
    const out: MusicValue = { kind: "clock", clock };
    return { clock: out, bpm: clock.bpm };
  },
};

// ── Order List ─────────────────────────────────────────────────────────────

/**
 * A tracker's order list (seq/order.ts): which of the Patterns' numbered patterns play when, and how long each number
 * is — the same for every track wired after it, as a tracker's pattern is a slice of time across all its channels.
 */
export const MUSIC_ORDER_NODE: NodeDefinition = {
  type: "music/order",
  label: "Order List",
  category: "music",
  pure: true,
  inputs: [{ id: "clock", label: "Clock", type: "music" }],
  outputs: [{ id: "clock", label: "Clock", type: "music" }],
  defaultParams: { order: "0 1 0 2", length: "16", lengths: "" },
  paramFields: [
    { id: "order", label: "Order — the pattern numbers, in play order (0 1 0 2: a Pattern's text has them | between)", kind: "text" },
    { id: "length", label: "Pattern Length (steps — 16 a bar)", kind: "number", step: 16 },
    { id: "lengths", label: "Own Lengths — one per pattern number, from 0 (blank or 0: the Pattern Length)", kind: "text" },
  ],
  evaluate: (inputs, params) => {
    const order: SongOrder = {
      list: parseOrder(String(params.order ?? "")),
      lengths: String(params.lengths ?? "")
        .split(/[\s,;]+/)
        .filter((w) => w !== "")
        .slice(0, MAX_ORDER)
        .map((w) => clamp(Math.round(Number(w) || 0), 0, 16384)),
      length: clamp(Math.round(Number(params.length) || 16), 1, 16384),
    };
    const out: MusicValue = { kind: "clock", clock: clockOf(inputs.clock) ?? DEFAULT_CLOCK, order };
    return { clock: out };
  },
};

// ── Pattern ────────────────────────────────────────────────────────────────

const CHORD_OVERRIDES = ["as written", ...CHORD_NAMES];

/**
 * A Pattern's text → the steps the song plays. One pattern: `length` steps. A bank (`|` between its patterns), or any
 * text with an Order List before it: its numbered patterns laid end to end in the order's order, each cut or padded
 * to its number's length — or, with no order, each once in turn.
 */
export function patternCells(text: string, length: number, order: SongOrder | null): { cells: (Cell | null)[]; bank: BankLayout | null } {
  if (!order && !isBank(text)) return { cells: parsePattern(text, length), bank: null };
  const sections = splitBank(text);
  const words = sections.map(stepWords);
  const bank = bankLayout(
    words.map((w) => w.length),
    length,
    order,
  );
  const parsed = new Map<number, (Cell | null)[]>();
  const cells: (Cell | null)[] = [];
  bank.list.forEach((k) => {
    let p = parsed.get(k);
    if (!p) {
      p = parsePattern(sections[k] ?? "", bank.lengths[k]);
      parsed.set(k, p);
    }
    for (const c of p) cells.push(c);
  });
  if (cells.length === 0) cells.push(null);
  return { cells, bank };
}

export const MUSIC_PATTERN_NODE: NodeDefinition = {
  type: "music/pattern",
  label: "Pattern",
  category: "music",
  pure: true,
  inputs: [
    { id: "clock", label: "Clock", type: "music" },
    { id: "transpose", label: "Transpose", type: "value" },
    { id: "chord", label: "Chord (0 as written, 1–11)", type: "value" },
    { id: "velocity", label: "Velocity ×", type: "value" },
  ],
  outputs: [{ id: "sequence", label: "Sequence", type: "music" }],
  defaultParams: {
    steps: "C4:maj7 . . . . . . . A3:min7/1 . . . . . . . F3:maj7/1 . . . . . . . G3:7 . . . . . . .",
    length: "32",
    transpose: 0,
    chord: "as written",
    velocity: 1,
    seed: 0,
  },
  paramFields: [
    {
      id: "steps",
      label: "Steps — one word per step: C4:maj7 . off A3:min7/1@0.6~2!GLD12 (kick snare hat… for drums); | between numbered patterns, for an Order List",
      kind: "text",
    },
    { id: "length", label: "Length (steps — 16 a bar, up to 16384)", kind: "number", step: 16 },
    {
      id: "phrase",
      label: "Load Phrase (Felucca's factory phrases, by Leo Kuroshita / Hügelton — replaces the steps)",
      kind: "select",
      options: ["—", ...FELUCCA_PHRASES.map((p) => p.name)],
      optionLabels: ["—", ...FELUCCA_PHRASES.map((p) => `${p.name} · ${p.hint}`)],
      presets: Object.fromEntries(FELUCCA_PHRASES.map((p) => [p.name, { steps: phraseSteps(p), length: "16" }])),
    },
    { id: "transpose", label: "Transpose (semitones)", kind: "number", step: 1 },
    { id: "chord", label: "Force Chord", kind: "select", options: CHORD_OVERRIDES },
    { id: "velocity", label: "Velocity ×", kind: "number", step: 0.05 },
    { id: "seed", label: "Seed (chance, random arp)", kind: "number", step: 1 },
  ],
  evaluate: (inputs, params) => {
    // Up to 16384: a whole song can be one long pattern (KAWA QUEST is 416 steps, a converted .mod thousands).
    const length = clamp(Math.round(Number(params.length) || 16), 1, 16384);
    const transpose = Math.round(numberInput(inputs.transpose, params.transpose, 0));
    const velScale = clamp(numberInput(inputs.velocity, params.velocity, 1), 0, 2);
    // A wired chord number picks from the list; unwired, the param's choice.
    const chordIndex = inputs.chord !== undefined ? Math.round(Number(inputs.chord)) : CHORD_OVERRIDES.indexOf(String(params.chord));
    const forced: ChordName | null = chordIndex >= 1 && chordIndex <= CHORD_NAMES.length ? CHORD_NAMES[chordIndex - 1] : null;

    const { cells, bank } = patternCells(String(params.steps ?? ""), length, orderOf(inputs.clock));
    const steps = cells.map((c): Cell | null => {
      if (!c || c.note === "off") return c;
      const cell: Cell = { ...c, note: clamp(c.note + transpose, 0, 127) };
      if (forced) cell.chord = forced;
      if (velScale !== 1) {
        cell.velocity = clamp((c.velocity ?? 0.8) * velScale, 0, 1);
        if (c.addVelocity) cell.addVelocity = c.addVelocity.map((v) => clamp(v * velScale, 0, 1));
      }
      return cell;
    });
    const seq: Sequence = {
      clock: clockOf(inputs.clock) ?? DEFAULT_CLOCK,
      pattern: { length: steps.length, steps },
      seed: Math.round(Number(params.seed) || 0),
      ...(bank ? { bank } : {}),
    };
    const out: MusicValue = { kind: "sequence", seq };
    return { sequence: out };
  },
};

// ── Arp ────────────────────────────────────────────────────────────────────

export const MUSIC_ARP_NODE: NodeDefinition = {
  type: "music/arp",
  label: "Arp",
  category: "music",
  pure: true,
  inputs: [
    { id: "sequence", label: "Sequence", type: "music" },
    { id: "octaves", label: "Octaves", type: "value" },
    { id: "gate", label: "Gate", type: "value" },
    { id: "on", label: "On", type: "value" },
  ],
  outputs: [{ id: "sequence", label: "Sequence", type: "music" }],
  defaultParams: { on: true, mode: "up", rate: "1/16", triplet: false, octaves: 1, gate: 0.8, sync: "grid" },
  paramFields: [
    { id: "on", label: "On", kind: "boolean" },
    { id: "mode", label: "Mode", kind: "select", options: [...ARP_MODES], optionLabels: ["Up", "Down", "Up-Down", "Down-Up", "As Played", "Random"] },
    { id: "rate", label: "Rate", kind: "select", options: [...ARP_RATES] },
    { id: "triplet", label: "Triplets", kind: "boolean" },
    { id: "octaves", label: "Octaves (1–4)", kind: "number", step: 1 },
    { id: "gate", label: "Gate (0.1–1)", kind: "number", step: 0.05 },
    { id: "sync", label: "Sync", kind: "select", options: ["grid", "retrigger"], optionLabels: ["On the grid", "Restart with each chord"] },
  ],
  evaluate: (inputs, params) => {
    const seq = sequenceOf(inputs.sequence);
    if (!seq) return { sequence: null };
    const on = inputs.on !== undefined ? Number(inputs.on) > 0 : Boolean(params.on ?? true);
    if (!on) return { sequence: { kind: "sequence", seq: { ...seq, arp: null } } satisfies MusicValue };
    const arp: ArpSettings = {
      mode: (ARP_MODES as readonly string[]).includes(String(params.mode)) ? (params.mode as ArpMode) : DEFAULT_ARP.mode,
      rate: (ARP_RATES as readonly string[]).includes(String(params.rate)) ? (params.rate as ArpRate) : DEFAULT_ARP.rate,
      triplet: Boolean(params.triplet),
      octaves: clamp(Math.round(numberInput(inputs.octaves, params.octaves, 1)), 1, 4),
      gate: clamp(numberInput(inputs.gate, params.gate, 0.8), 0.05, 1),
      sync: params.sync === "retrigger" ? "retrigger" : "grid",
    };
    const out: MusicValue = { kind: "sequence", seq: { ...seq, arp } };
    return { sequence: out };
  },
};

// ── Sends (FM Voice, Drum Kit) ─────────────────────────────────────────────

const SEND_INPUTS = [
  { id: "delaySend", label: "Delay Send", type: "value" as const },
  { id: "reverbSend", label: "Reverb Send", type: "value" as const },
];
const SEND_FIELDS: ParamFieldDef[] = [
  { id: "delaySend", label: "Delay Send (dub echo, set on Music Out)", kind: "number", step: 0.05, group: "Sends" },
  { id: "reverbSend", label: "Reverb Send", kind: "number", step: 0.05, group: "Sends" },
];
/** A switch param: the panel's checkbox writes 1 or 0, a file or a script may hold true or false. */
const isOn = (v: unknown): boolean => v === true || (typeof v === "number" && v > 0);

/** The sends, and the solo (left out of the description unless on, so a song without one describes as before). */
function sendsOf(inputs: Record<string, unknown>, params: Record<string, unknown>) {
  return {
    delaySend: clamp(numberInput(inputs.delaySend, params.delaySend, 0), 0, 1),
    reverbSend: clamp(numberInput(inputs.reverbSend, params.reverbSend, 0), 0, 1),
    ...(isOn(params.solo) ? { solo: true } : {}),
    ...(isOn(params.live) ? { live: { transpose: Math.round(Number(params.transpose) || 0) } } : {}),
  };
}
const SOLO_FIELD: ParamFieldDef = { id: "solo", label: "Solo (when any voice is soloed, only the soloed ones play)", kind: "boolean" };
const LIVE_FIELD: ParamFieldDef = { id: "live", label: "MIDI Play (the keyboard plays this voice — no sequence needed)", kind: "boolean" };

/** A voice played from the keyboard with nothing wired: a silent sequence, so it still has a track to play on. */
function liveOnly(params: Record<string, unknown>): Sequence | null {
  return isOn(params.live) ? { clock: { bpm: 120, swing: 0, stepsPerBeat: 4 }, pattern: { length: 16, steps: [] } } : null;
}

// ── FM Voice ───────────────────────────────────────────────────────────────

const OP_FIELDS: { key: keyof FmOperatorPatch; label: string; step: number }[] = [
  { key: "ratio", label: "Ratio", step: 0.5 },
  { key: "detune", label: "Detune (cents)", step: 1 },
  { key: "level", label: "Level", step: 0.05 },
  { key: "velocitySens", label: "Velocity Sensitivity", step: 0.1 },
  { key: "attack", label: "Attack (s)", step: 0.01 },
  { key: "decay", label: "Decay (s)", step: 0.05 },
  { key: "sustain", label: "Sustain", step: 0.05 },
  { key: "release", label: "Release (s)", step: 0.05 },
];

/** Everything a preset sets on the voice: its patch's flat params, and its voice count and transposition. */
function presetParams(name: string): Record<string, unknown> {
  const p = fmVoicePreset(name);
  return { ...patchParams(p.patch), voices: p.voices, transpose: p.transpose };
}

/** The flat params a patch is edited as: algorithm, feedback, op1_ratio … op4_release. */
function patchParams(p: FmPatch): Record<string, unknown> {
  const out: Record<string, unknown> = { algorithm: String(p.algorithm), feedback: p.feedback };
  p.ops.forEach((op, k) => OP_FIELDS.forEach((f) => (out[`op${k + 1}_${f.key}`] = op[f.key])));
  return out;
}

function patchFromParams(params: Record<string, unknown>, base: FmPatch): FmPatch {
  const ops = base.ops.map((op, k) => {
    const o = { ...op };
    for (const f of OP_FIELDS) o[f.key] = numberInput(undefined, params[`op${k + 1}_${f.key}`], op[f.key]);
    return o;
  }) as FmPatch["ops"];
  return {
    algorithm: clamp(Math.round(Number(params.algorithm) || base.algorithm), 1, 8),
    feedback: clamp(numberInput(undefined, params.feedback, base.feedback), 0, 1),
    ops,
  };
}

const OP_PARAM_FIELDS: ParamFieldDef[] = [0, 1, 2, 3].flatMap((k) =>
  OP_FIELDS.map((f) => ({ id: `op${k + 1}_${f.key}`, label: f.label, kind: "number" as const, step: f.step, group: `Operator ${k + 1}` })),
);

export const MUSIC_FM_VOICE_NODE: NodeDefinition = {
  type: "music/fm-voice",
  label: "FM Voice",
  category: "music",
  pure: true,
  inputs: [
    { id: "sequence", label: "Sequence", type: "music" },
    { id: "level", label: "Level", type: "value" },
    { id: "pan", label: "Pan", type: "value" },
    { id: "brightness", label: "Brightness ×", type: "value" },
    { id: "mute", label: "Mute", type: "value" },
    ...SEND_INPUTS,
  ],
  outputs: [{ id: "track", label: "Track", type: "music" }],
  defaultParams: { preset: "E. Piano", voices: 8, transpose: 0, level: 0.8, pan: 0, brightness: 1, mute: false, solo: false, live: false, delaySend: 0, reverbSend: 0, ...patchParams(FM_PRESETS["E. Piano"]) },
  // A voice saved with a preset name but no operator settings (a hand-written or generated file) gets that preset's
  // settings, not the E. Piano defaults the missing keys would otherwise be filled with.
  upgradeParams: (params) => (params.preset !== undefined && params.op1_ratio === undefined ? { ...presetParams(String(params.preset)), ...params } : params),
  paramFields: [
    {
      id: "preset",
      label: "Preset (loads every setting below) — Felucca and SLOOP sounds after ours",
      kind: "select",
      options: FM_PRESET_NAMES,
      presets: Object.fromEntries(FM_PRESET_NAMES.map((n) => [n, presetParams(n)])),
    },
    { id: "level", label: "Level", kind: "number", step: 0.05 },
    { id: "pan", label: "Pan (−1 left, 1 right)", kind: "number", step: 0.1 },
    { id: "brightness", label: "Brightness × (scales the modulators)", kind: "number", step: 0.1 },
    { id: "voices", label: "Voices (1–16, 1 = mono)", kind: "number", step: 1 },
    { id: "transpose", label: "Transpose (semitones)", kind: "number", step: 1 },
    { id: "mute", label: "Mute", kind: "boolean" },
    SOLO_FIELD,
    LIVE_FIELD,
    ...SEND_FIELDS,
    {
      id: "algorithm",
      label: "Algorithm",
      kind: "select",
      options: ["1", "2", "3", "4", "5", "6", "7", "8"],
      optionLabels: ["1 · 4→3→2→1", "2 · (3+4)→2→1", "3 · (3→2)+4→1", "4 · (4→3)+2→1", "5 · 4→3, 2→1", "6 · 4→1,2,3", "7 · 4→3, 2, 1", "8 · 1, 2, 3, 4"],
      group: "Patch",
    },
    { id: "feedback", label: "Feedback (operator 4)", kind: "number", step: 0.05, group: "Patch" },
    ...OP_PARAM_FIELDS,
  ],
  evaluate: (inputs, params, ctx) => {
    const wired = sequenceOf(inputs.sequence) ?? liveOnly(params);
    if (!wired) return { track: null };
    const seq = transposeSequence(wired, Math.round(Number(params.transpose) || 0));
    const patch = patchFromParams(params, fmPreset(params.preset));
    // Brightness scales what the modulators do (the timbre), leaving the carriers' loudness alone.
    const brightness = clamp(numberInput(inputs.brightness, params.brightness, 1), 0, 4);
    if (brightness !== 1) {
      const carriers = new Set(fmAlgorithm(patch.algorithm).carriers);
      patch.ops = patch.ops.map((op, k) => (carriers.has(k) ? op : { ...op, level: clamp(op.level * brightness, 0, 1) })) as FmPatch["ops"];
    }
    const track: TrackDescription = {
      id: ctx.nodeId,
      kind: "fm",
      voices: clamp(Math.round(Number(params.voices) || 8), 1, 16),
      patch,
      seq,
      level: clamp(numberInput(inputs.level, params.level, 0.8), 0, 2),
      pan: clamp(numberInput(inputs.pan, params.pan, 0), -1, 1),
      mute: inputs.mute !== undefined ? Number(inputs.mute) > 0 : Boolean(params.mute),
      ...sendsOf(inputs, params),
    };
    return { track };
  },
};

// ── Game Boy Voice ─────────────────────────────────────────────────────────

const GB_CHANNELS: GbChannel[] = ["pulse", "wave", "noise", "kit"];

/** Everything a Game Boy preset sets: its patch as flat params, and its voices. */
function gbPresetParams(name: string): Record<string, unknown> {
  const { patch, voices } = gbPreset(name);
  return { ...gbPatchParams(patch), voices };
}

function gbPatchParams(p: GbPatch): Record<string, unknown> {
  return {
    channel: p.channel,
    duty: String(p.duty * 100),
    wave: p.wave,
    noiseShort: p.noiseShort,
    volume: p.volume,
    envelope: p.envelope,
    sweep: p.sweep,
    sweepShift: p.sweepShift,
    release: p.release,
    macroVol: p.macroVol,
    macroArp: p.macroArp,
    macroDuty: p.macroDuty,
    macroPitch: p.macroPitch,
    tickRate: String(p.tickRate),
  };
}

/** The Macros group, shared by the chip voices: what each macro sets, with its range. */
const MACRO_HELP = "one value a tick; | loop · / release (held: stops there; the note-off goes on)";

/**
 * One of the DMG's channels, as LSDJ plays them (dsp/gameboy.ts): two pulses, the wave and the noise — and a kit,
 * Game Boy drums on the Drum Kit's notes (36 kick, 38 snare, 42 hat…).
 */
export const MUSIC_GAMEBOY_NODE: NodeDefinition = {
  type: "music/gameboy",
  label: "Game Boy Voice",
  category: "music",
  pure: true,
  inputs: [
    { id: "sequence", label: "Sequence", type: "music" },
    { id: "level", label: "Level", type: "value" },
    { id: "pan", label: "Pan", type: "value" },
    { id: "duty", label: "Duty (0–3: 12.5 25 50 75 %)", type: "value" },
    { id: "mute", label: "Mute", type: "value" },
    ...SEND_INPUTS,
  ],
  outputs: [{ id: "track", label: "Track", type: "music" }],
  defaultParams: { preset: "Pulse 50 · Lead", transpose: 0, level: 0.8, pan: 0, mute: false, solo: false, live: false, delaySend: 0, reverbSend: 0, ...gbPresetParams("Pulse 50 · Lead") },
  // A voice saved with a preset name and nothing else (a generated file) gets that preset.
  upgradeParams: (params) => (params.preset !== undefined && params.channel === undefined ? { ...gbPresetParams(String(params.preset)), ...params } : params),
  paramFields: [
    {
      id: "preset",
      label: "Preset (loads every setting below)",
      kind: "select",
      options: GB_PRESET_NAMES,
      presets: Object.fromEntries(GB_PRESET_NAMES.map((n) => [n, gbPresetParams(n)])),
    },
    { id: "level", label: "Level", kind: "number", step: 0.05 },
    { id: "pan", label: "Pan (−1 left, 1 right)", kind: "number", step: 0.1 },
    { id: "voices", label: "Voices (1–8; the Game Boy's channels are 1)", kind: "number", step: 1 },
    { id: "transpose", label: "Transpose (semitones)", kind: "number", step: 1 },
    { id: "mute", label: "Mute", kind: "boolean" },
    SOLO_FIELD,
    LIVE_FIELD,
    ...SEND_FIELDS,
    {
      id: "channel",
      label: "Channel",
      kind: "select",
      options: GB_CHANNELS,
      optionLabels: ["Pulse (square, duty, sweep)", "Wave (32 × 4 bits)", "Noise (LFSR)", "Kit (drums: kick snare hat…)"],
      group: "Sound",
    },
    { id: "duty", label: "Duty (pulse)", kind: "select", options: ["12.5", "25", "50", "75"], optionLabels: ["12.5 %", "25 %", "50 %", "75 %"], group: "Sound" },
    { id: "wave", label: "Wave (32 hex digits, 0 bottom – F top)", kind: "text", group: "Sound" },
    { id: "noiseShort", label: "Short Noise (7-bit: metallic)", kind: "boolean", group: "Sound" },
    { id: "volume", label: "Volume (0–15, × velocity)", kind: "number", step: 1, group: "Envelope" },
    { id: "envelope", label: "Envelope (−7 fade … 0 hold … 7 swell: a step every n/64 s)", kind: "number", step: 1, group: "Envelope" },
    { id: "release", label: "Release (s, after the note)", kind: "number", step: 0.01, group: "Envelope" },
    { id: "sweep", label: "Sweep (pulse: −7 down … 7 up, a step every n/128 s; 0 off)", kind: "number", step: 1, group: "Sweep" },
    { id: "sweepShift", label: "Sweep Shift (1 big – 7 tiny)", kind: "number", step: 1, group: "Sweep" },
    { id: "macroVol", label: `Volume Macro (0–15: replaces the envelope) — ${MACRO_HELP}`, kind: "text", group: "Macros" },
    { id: "macroArp", label: "Arpeggio Macro (semitones: 0 | 0 4 7 is a major chord)", kind: "text", group: "Macros" },
    { id: "macroDuty", label: "Duty Macro (pulse: 0–3 = 12.5 25 50 75 %)", kind: "text", group: "Macros" },
    { id: "macroPitch", label: "Pitch Macro (cents: | 0 10 20 10 0 -10 -20 -10 is a vibrato)", kind: "text", group: "Macros" },
    { id: "tickRate", label: "Tick Rate", kind: "select", options: ["50", "60"], optionLabels: ["50 Hz (PAL)", "60 Hz (NTSC)"], group: "Macros" },
  ],
  evaluate: (inputs, params, ctx) => {
    const wired = sequenceOf(inputs.sequence) ?? liveOnly(params);
    if (!wired) return { track: null };
    const seq = transposeSequence(wired, Math.round(Number(params.transpose) || 0));
    const base = gbPreset(params.preset).patch;
    const channel = (GB_CHANNELS as string[]).includes(String(params.channel)) ? (params.channel as GbChannel) : base.channel;
    const dutyIndex = inputs.duty !== undefined ? clamp(Math.round(Number(inputs.duty)), 0, 3) : -1;
    const duty = dutyIndex >= 0 ? GB_DUTIES[dutyIndex] : (GB_DUTIES as readonly number[]).includes(Number(params.duty) / 100) ? Number(params.duty) / 100 : base.duty;
    const num = (k: keyof GbPatch, lo: number, hi: number) => clamp(Math.round(numberInput(undefined, params[k], base[k] as number)), lo, hi);
    const gb: GbPatch = {
      channel,
      duty,
      wave: typeof params.wave === "string" ? params.wave : base.wave,
      noiseShort: params.noiseShort !== undefined ? Boolean(params.noiseShort) : base.noiseShort,
      volume: num("volume", 0, 15),
      envelope: num("envelope", -7, 7),
      sweep: num("sweep", -7, 7),
      sweepShift: num("sweepShift", 1, 7),
      release: clamp(numberInput(undefined, params.release, base.release), 0.001, 4),
      macroVol: typeof params.macroVol === "string" ? params.macroVol : base.macroVol,
      macroArp: typeof params.macroArp === "string" ? params.macroArp : base.macroArp,
      macroDuty: typeof params.macroDuty === "string" ? params.macroDuty : base.macroDuty,
      macroPitch: typeof params.macroPitch === "string" ? params.macroPitch : base.macroPitch,
      tickRate: clamp(Math.round(Number(params.tickRate) || base.tickRate), 10, 1000),
    };
    const track: TrackDescription = {
      id: ctx.nodeId,
      kind: "gb",
      voices: clamp(Math.round(Number(params.voices) || 1), 1, 8),
      gb,
      seq,
      level: clamp(numberInput(inputs.level, params.level, 0.8), 0, 2),
      pan: clamp(numberInput(inputs.pan, params.pan, 0), -1, 1),
      mute: inputs.mute !== undefined ? Number(inputs.mute) > 0 : Boolean(params.mute),
      ...sendsOf(inputs, params),
    };
    return { track };
  },
};

// ── SID Voice ──────────────────────────────────────────────────────────────

const SID_WAVES = [
  { id: "triangle", bit: 0x10, label: "Triangle" },
  { id: "saw", bit: 0x20, label: "Sawtooth" },
  { id: "pulse", bit: 0x40, label: "Pulse" },
  { id: "noise", bit: 0x80, label: "Noise" },
  { id: "ring", bit: 0x04, label: "Ring Mod (triangle)" },
  { id: "sync", bit: 0x02, label: "Hard Sync" },
] as const;

function sidPresetParams(name: string): Record<string, unknown> {
  const { patch: p, voices } = sidPreset(name);
  const out: Record<string, unknown> = { voices };
  for (const w of SID_WAVES) out[w.id] = (p.waveform & w.bit) !== 0;
  for (const k of ["pulseWidth", "pwSpeed", "pwLow", "pwHigh", "attack", "decay", "sustain", "release", "ringRatio", "syncRatio", "filter", "lowPass", "bandPass", "highPass", "cutoff", "resonance", "volume", "macroWave", "macroArp", "macroPulse", "macroCutoff", "macroPitch"] as const)
    out[k] = p[k];
  out.model = p.model;
  out.tickRate = String(p.tickRate);
  return out;
}

/**
 * A Commodore 64 SID voice, GoatTracker-style (dsp/sid.ts): the four waveforms (combined as the chip does), ring and
 * sync, the chip's ADSR rates, PWM, the resonant 6581 / 8580 filter — and macros, GoatTracker's tables.
 */
export const MUSIC_SID_NODE: NodeDefinition = {
  type: "music/sid",
  label: "SID Voice",
  category: "music",
  pure: true,
  inputs: [
    { id: "sequence", label: "Sequence", type: "music" },
    { id: "level", label: "Level", type: "value" },
    { id: "pan", label: "Pan", type: "value" },
    { id: "cutoff", label: "Cutoff (0–2047)", type: "value" },
    { id: "pulseWidth", label: "Pulse Width (0–4095)", type: "value" },
    { id: "mute", label: "Mute", type: "value" },
    ...SEND_INPUTS,
  ],
  outputs: [{ id: "track", label: "Track", type: "music" }],
  defaultParams: { preset: "Saw Lead", transpose: 0, level: 0.8, pan: 0, mute: false, solo: false, live: false, delaySend: 0, reverbSend: 0, ...sidPresetParams("Saw Lead") },
  upgradeParams: (params) => (params.preset !== undefined && params.attack === undefined ? { ...sidPresetParams(String(params.preset)), ...params } : params),
  paramFields: [
    {
      id: "preset",
      label: "Preset (loads every setting below)",
      kind: "select",
      options: SID_PRESET_NAMES,
      presets: Object.fromEntries(SID_PRESET_NAMES.map((n) => [n, sidPresetParams(n)])),
    },
    { id: "level", label: "Level", kind: "number", step: 0.05 },
    { id: "pan", label: "Pan (−1 left, 1 right)", kind: "number", step: 0.1 },
    { id: "voices", label: "Voices (1–8; a SID voice is 1)", kind: "number", step: 1 },
    { id: "transpose", label: "Transpose (semitones)", kind: "number", step: 1 },
    { id: "mute", label: "Mute", kind: "boolean" },
    SOLO_FIELD,
    LIVE_FIELD,
    ...SEND_FIELDS,
    ...SID_WAVES.map((w) => ({ id: w.id, label: w.label, kind: "boolean" as const, group: "Waveform" })),
    { id: "pulseWidth", label: "Pulse Width (0–4095, 2048 square)", kind: "number", step: 64, group: "Waveform" },
    { id: "ringRatio", label: "Ring Modulator Pitch (× the note)", kind: "number", step: 0.01, group: "Waveform" },
    { id: "syncRatio", label: "Sync: Voice Pitch (× the note, above 1)", kind: "number", step: 0.05, group: "Waveform" },
    { id: "pwSpeed", label: "PWM Speed (width a tick; 0 off)", kind: "number", step: 4, group: "Pulse Modulation" },
    { id: "pwLow", label: "PWM Low", kind: "number", step: 64, group: "Pulse Modulation" },
    { id: "pwHigh", label: "PWM High", kind: "number", step: 64, group: "Pulse Modulation" },
    { id: "attack", label: "Attack (0–15: 2 ms … 8 s)", kind: "number", step: 1, group: "ADSR" },
    { id: "decay", label: "Decay (0–15: 6 ms … 24 s)", kind: "number", step: 1, group: "ADSR" },
    { id: "sustain", label: "Sustain (0–15)", kind: "number", step: 1, group: "ADSR" },
    { id: "release", label: "Release (0–15: 6 ms … 24 s)", kind: "number", step: 1, group: "ADSR" },
    { id: "filter", label: "Filter On", kind: "boolean", group: "Filter" },
    { id: "model", label: "Chip", kind: "select", options: ["6581", "8580"], optionLabels: ["6581 (warm, driven)", "8580 (clean, even)"], group: "Filter" },
    { id: "cutoff", label: "Cutoff (0–2047)", kind: "number", step: 16, group: "Filter" },
    { id: "resonance", label: "Resonance (0–15)", kind: "number", step: 1, group: "Filter" },
    { id: "lowPass", label: "Low Pass", kind: "boolean", group: "Filter" },
    { id: "bandPass", label: "Band Pass", kind: "boolean", group: "Filter" },
    { id: "highPass", label: "High Pass", kind: "boolean", group: "Filter" },
    { id: "volume", label: "Volume (0–15)", kind: "number", step: 1, group: "Filter" },
    { id: "macroWave", label: `Wave Macro (hex control bytes: 41 pulse 21 saw 11 tri 81 noise, +4 ring +2 sync; 40 = gate off) — ${MACRO_HELP}`, kind: "text", group: "Macros" },
    { id: "macroArp", label: "Arpeggio Macro (semitones)", kind: "text", group: "Macros" },
    { id: "macroPulse", label: "Pulse Macro (width 0–4095)", kind: "text", group: "Macros" },
    { id: "macroCutoff", label: "Cutoff Macro (0–2047)", kind: "text", group: "Macros" },
    { id: "macroPitch", label: "Pitch Macro (cents)", kind: "text", group: "Macros" },
    { id: "tickRate", label: "Tick Rate", kind: "select", options: ["50", "60"], optionLabels: ["50 Hz (PAL C64)", "60 Hz (NTSC)"], group: "Macros" },
  ],
  evaluate: (inputs, params, ctx) => {
    const wired = sequenceOf(inputs.sequence) ?? liveOnly(params);
    if (!wired) return { track: null };
    const seq = transposeSequence(wired, Math.round(Number(params.transpose) || 0));
    const base = sidPreset(params.preset).patch;
    let waveform = 0;
    for (const w of SID_WAVES) if (params[w.id] !== undefined ? Boolean(params[w.id]) : (base.waveform & w.bit) !== 0) waveform |= w.bit;
    const num = (k: keyof SidPatch, lo: number, hi: number, input?: unknown) => clamp(numberInput(input, params[k], base[k] as number), lo, hi);
    const int = (k: keyof SidPatch, lo: number, hi: number) => Math.round(num(k, lo, hi));
    const bool = (k: keyof SidPatch) => (params[k] !== undefined ? Boolean(params[k]) : (base[k] as boolean));
    const text = (k: keyof SidPatch) => (typeof params[k] === "string" ? (params[k] as string) : (base[k] as string));
    const sid: SidPatch = {
      waveform,
      pulseWidth: Math.round(num("pulseWidth", 0, 4095, inputs.pulseWidth)),
      pwSpeed: num("pwSpeed", -4095, 4095),
      pwLow: int("pwLow", 0, 4095),
      pwHigh: int("pwHigh", 0, 4095),
      attack: int("attack", 0, 15),
      decay: int("decay", 0, 15),
      sustain: int("sustain", 0, 15),
      release: int("release", 0, 15),
      ringRatio: num("ringRatio", 0.01, 16),
      syncRatio: num("syncRatio", 1, 16),
      filter: bool("filter"),
      lowPass: bool("lowPass"),
      bandPass: bool("bandPass"),
      highPass: bool("highPass"),
      cutoff: num("cutoff", 0, 2047, inputs.cutoff),
      resonance: int("resonance", 0, 15),
      model: params.model === "8580" ? "8580" : params.model === "6581" ? "6581" : base.model,
      volume: int("volume", 0, 15),
      macroWave: text("macroWave"),
      macroArp: text("macroArp"),
      macroPulse: text("macroPulse"),
      macroCutoff: text("macroCutoff"),
      macroPitch: text("macroPitch"),
      tickRate: clamp(Math.round(Number(params.tickRate) || base.tickRate), 10, 1000),
    };
    const track: TrackDescription = {
      id: ctx.nodeId,
      kind: "sid",
      voices: clamp(Math.round(Number(params.voices) || 1), 1, 8),
      sid,
      seq,
      level: clamp(numberInput(inputs.level, params.level, 0.8), 0, 2),
      pan: clamp(numberInput(inputs.pan, params.pan, 0), -1, 1),
      mute: inputs.mute !== undefined ? Number(inputs.mute) > 0 : Boolean(params.mute),
      ...sendsOf(inputs, params),
    };
    return { track };
  },
};

// ── Drum Kit ───────────────────────────────────────────────────────────────

export const MUSIC_DRUM_KIT_NODE: NodeDefinition = {
  type: "music/drum-kit",
  label: "Drum Kit",
  category: "music",
  pure: true,
  inputs: [
    { id: "sequence", label: "Sequence", type: "music" },
    { id: "level", label: "Level", type: "value" },
    { id: "pan", label: "Pan", type: "value" },
    { id: "tune", label: "Tune", type: "value" },
    { id: "decay", label: "Decay ×", type: "value" },
    { id: "mute", label: "Mute", type: "value" },
    ...SEND_INPUTS,
  ],
  outputs: [{ id: "track", label: "Track", type: "music" }],
  defaultParams: { level: 0.9, pan: 0, tune: 0, decay: 1, mute: false, solo: false, live: false, delaySend: 0, reverbSend: 0 },
  paramFields: [
    {
      id: "help",
      label: "Pattern words: kick snare clap hat openhat tomlow tomhigh (or GM notes 36 38 39 42 46 45 50)",
      kind: "note",
    },
    { id: "level", label: "Level", kind: "number", step: 0.05 },
    { id: "pan", label: "Pan (−1 left, 1 right)", kind: "number", step: 0.1 },
    { id: "tune", label: "Tune (semitones)", kind: "number", step: 1 },
    { id: "decay", label: "Decay ×", kind: "number", step: 0.1 },
    { id: "mute", label: "Mute", kind: "boolean" },
    SOLO_FIELD,
    LIVE_FIELD,
    ...SEND_FIELDS,
  ],
  evaluate: (inputs, params, ctx) => {
    const seq = sequenceOf(inputs.sequence) ?? liveOnly(params);
    if (!seq) return { track: null };
    const track: TrackDescription = {
      id: ctx.nodeId,
      kind: "drums",
      seq: { ...seq, arp: null },
      drums: { tune: clamp(numberInput(inputs.tune, params.tune, 0), -24, 24), decay: clamp(numberInput(inputs.decay, params.decay, 1), 0.1, 4) },
      level: clamp(numberInput(inputs.level, params.level, 0.9), 0, 2),
      pan: clamp(numberInput(inputs.pan, params.pan, 0), -1, 1),
      mute: inputs.mute !== undefined ? Number(inputs.mute) > 0 : Boolean(params.mute),
      ...sendsOf(inputs, params),
    };
    return { track };
  },
};

// ── Wavetable Voice (Shrub-style) ──────────────────────────────────────────

const WT_TABLES: WavetableType[] = ["analog", "formant", "spectral", "sub_crush"];
const WT_FILTER_TYPES: WtFilterType[] = ["lowpass", "bandpass", "highpass", "off"];

function wtPresetParams(name: string): Record<string, unknown> {
  const patch = WAVETABLE_PRESETS[name] ?? WAVETABLE_PRESETS["Deep Sub"];
  return { ...patch };
}

export const MUSIC_WAVETABLE_NODE: NodeDefinition = {
  type: "music/wavetable-voice",
  label: "Wavetable Voice",
  category: "music",
  pure: true,
  inputs: [
    { id: "sequence", label: "Sequence", type: "music" },
    { id: "wtPos", label: "WT Pos", type: "value" },
    { id: "sub", label: "Sub Level", type: "value" },
    { id: "cutoff", label: "Cutoff", type: "value" },
    { id: "resonance", label: "Resonance", type: "value" },
    { id: "drive", label: "Drive", type: "value" },
    { id: "level", label: "Level", type: "value" },
    { id: "pan", label: "Pan", type: "value" },
    { id: "mute", label: "Mute", type: "value" },
    ...SEND_INPUTS,
  ],
  outputs: [{ id: "track", label: "Track", type: "music" }],
  defaultParams: {
    preset: "Deep Sub",
    voices: 8,
    transpose: 0,
    level: 0.8,
    pan: 0,
    mute: false,
    solo: false,
    live: false,
    delaySend: 0,
    reverbSend: 0,
    ...WAVETABLE_PRESETS["Deep Sub"],
  },
  upgradeParams: (params) =>
    params.preset !== undefined && params.wtPos === undefined ? { ...wtPresetParams(String(params.preset)), ...params } : params,
  paramFields: [
    {
      id: "preset",
      label: "Preset (loads patch settings below)",
      kind: "select",
      options: WAVETABLE_PRESET_NAMES,
      presets: Object.fromEntries(WAVETABLE_PRESET_NAMES.map((n) => [n, wtPresetParams(n)])),
    },
    { id: "level", label: "Level", kind: "number", step: 0.05 },
    { id: "pan", label: "Pan (−1 left, 1 right)", kind: "number", step: 0.1 },
    { id: "voices", label: "Voices (1–16)", kind: "number", step: 1 },
    { id: "transpose", label: "Transpose (semitones)", kind: "number", step: 1 },
    { id: "mute", label: "Mute", kind: "boolean" },
    SOLO_FIELD,
    LIVE_FIELD,
    ...SEND_FIELDS,
    {
      id: "table",
      label: "Wavetable",
      kind: "select",
      options: WT_TABLES,
      optionLabels: ["Analog (Sine → Tri → Saw → Pulse)", "Formant (Vowels A → O → U → E → I)", "Spectral (Inharmonic Chime / Metal)", "Sub Crush (Saturated Foldback Bass)"],
      group: "Oscillators",
    },
    { id: "wtPos", label: "WT Position (0–1 morph)", kind: "number", step: 0.05, group: "Oscillators" },
    { id: "sub", label: "Sub-Oscillator Level", kind: "number", step: 0.05, group: "Oscillators" },
    { id: "subOctave", label: "Sub Octave Down", kind: "select", options: ["1", "2"], optionLabels: ["−1 Octave", "−2 Octaves"], group: "Oscillators" },
    { id: "unison", label: "Unison (1–7 detuned)", kind: "number", step: 1, group: "Oscillators" },
    { id: "detune", label: "Detune (cents)", kind: "number", step: 1, group: "Oscillators" },
    {
      id: "filterType",
      label: "Filter Type",
      kind: "select",
      options: WT_FILTER_TYPES,
      optionLabels: ["Lowpass (24 dB SVF)", "Bandpass", "Highpass", "Bypass (Off)"],
      group: "Filter & Drive",
    },
    { id: "cutoff", label: "Cutoff (Hz)", kind: "number", step: 50, group: "Filter & Drive" },
    { id: "resonance", label: "Resonance (0–0.98)", kind: "number", step: 0.02, group: "Filter & Drive" },
    { id: "drive", label: "Drive / Analog Saturation (0–3)", kind: "number", step: 0.1, group: "Filter & Drive" },
    { id: "filterEnv", label: "Filter Env Amount (−1 to 1)", kind: "number", step: 0.05, group: "Filter & Drive" },
    { id: "attack", label: "Attack (s)", kind: "number", step: 0.01, group: "Envelope" },
    { id: "decay", label: "Decay (s)", kind: "number", step: 0.05, group: "Envelope" },
    { id: "sustain", label: "Sustain (0–1)", kind: "number", step: 0.05, group: "Envelope" },
    { id: "release", label: "Release (s)", kind: "number", step: 0.05, group: "Envelope" },
  ],
  evaluate: (inputs, params, ctx) => {
    const wired = sequenceOf(inputs.sequence) ?? liveOnly(params);
    if (!wired) return { track: null };
    const seq = transposeSequence(wired, Math.round(Number(params.transpose) || 0));
    const base = WAVETABLE_PRESETS[String(params.preset)] ?? WAVETABLE_PRESETS["Deep Sub"];
    const table = WT_TABLES.includes(params.table as WavetableType) ? (params.table as WavetableType) : base.table;
    const filterType = WT_FILTER_TYPES.includes(params.filterType as WtFilterType) ? (params.filterType as WtFilterType) : base.filterType;
    const subOctave = params.subOctave === "2" || params.subOctave === 2 ? 2 : 1;

    const wavetable: WavetablePatch = {
      table,
      wtPos: clamp(numberInput(inputs.wtPos, params.wtPos, base.wtPos), 0, 1),
      sub: clamp(numberInput(inputs.sub, params.sub, base.sub), 0, 1),
      subOctave,
      unison: clamp(Math.round(numberInput(undefined, params.unison, base.unison)), 1, 7),
      detune: clamp(numberInput(undefined, params.detune, base.detune), 0, 50),
      filterType,
      cutoff: clamp(numberInput(inputs.cutoff, params.cutoff, base.cutoff), 20, 20000),
      resonance: clamp(numberInput(inputs.resonance, params.resonance, base.resonance), 0, 0.98),
      drive: clamp(numberInput(inputs.drive, params.drive, base.drive), 0, 3),
      filterEnv: clamp(numberInput(undefined, params.filterEnv, base.filterEnv), -1, 1),
      attack: clamp(numberInput(undefined, params.attack, base.attack), 0.001, 4),
      decay: clamp(numberInput(undefined, params.decay, base.decay), 0.001, 4),
      sustain: clamp(numberInput(undefined, params.sustain, base.sustain), 0, 1),
      release: clamp(numberInput(undefined, params.release, base.release), 0.001, 4),
    };

    const track: TrackDescription = {
      id: ctx.nodeId,
      kind: "wavetable",
      voices: clamp(Math.round(Number(params.voices) || 8), 1, 16),
      wavetable,
      seq,
      level: clamp(numberInput(inputs.level, params.level, 0.8), 0, 2),
      pan: clamp(numberInput(inputs.pan, params.pan, 0), -1, 1),
      mute: inputs.mute !== undefined ? Number(inputs.mute) > 0 : Boolean(params.mute),
      ...sendsOf(inputs, params),
    };
    return { track };
  },
};

// ── Granular Voice (Pure Generative Clouds) ────────────────────────────────

const GRANULAR_SOURCES: GrainSource[] = ["pulsar", "chirp", "formant", "micro_fm", "noise"];
const GRANULAR_FILTER_TYPES: GranularFilterType[] = ["lowpass", "bandpass", "highpass", "off"];

function granularPresetParams(name: string): Record<string, unknown> {
  const patch = GRANULAR_PRESETS[name] ?? GRANULAR_PRESETS["Abyssal Drone"];
  return { ...patch };
}

export const MUSIC_GRANULAR_NODE: NodeDefinition = {
  type: "music/granular-voice",
  label: "Granular Voice",
  category: "music",
  pure: true,
  inputs: [
    { id: "sequence", label: "Sequence", type: "music" },
    { id: "density", label: "Density", type: "value" },
    { id: "grainSize", label: "Grain Size", type: "value" },
    { id: "spray", label: "Spray", type: "value" },
    { id: "pitchSpray", label: "Pitch Spray", type: "value" },
    { id: "subLevel", label: "Sub Drone", type: "value" },
    { id: "cutoff", label: "Cutoff", type: "value" },
    { id: "resonance", label: "Resonance", type: "value" },
    { id: "level", label: "Level", type: "value" },
    { id: "pan", label: "Pan", type: "value" },
    { id: "mute", label: "Mute", type: "value" },
    ...SEND_INPUTS,
  ],
  outputs: [{ id: "track", label: "Track", type: "music" }],
  defaultParams: {
    preset: "Abyssal Drone",
    voices: 4,
    transpose: 0,
    level: 0.8,
    pan: 0,
    mute: false,
    solo: false,
    live: false,
    delaySend: 0,
    reverbSend: 0,
    ...GRANULAR_PRESETS["Abyssal Drone"],
  },
  upgradeParams: (params) =>
    params.preset !== undefined && params.density === undefined ? { ...granularPresetParams(String(params.preset)), ...params } : params,
  paramFields: [
    {
      id: "preset",
      label: "Preset (loads patch settings below)",
      kind: "select",
      options: GRANULAR_PRESET_NAMES,
      presets: Object.fromEntries(GRANULAR_PRESET_NAMES.map((n) => [n, granularPresetParams(n)])),
    },
    { id: "level", label: "Level", kind: "number", step: 0.05 },
    { id: "pan", label: "Pan (−1 left, 1 right)", kind: "number", step: 0.1 },
    { id: "voices", label: "Voices (1–8)", kind: "number", step: 1 },
    { id: "transpose", label: "Transpose (semitones)", kind: "number", step: 1 },
    { id: "mute", label: "Mute", kind: "boolean" },
    SOLO_FIELD,
    LIVE_FIELD,
    ...SEND_FIELDS,
    {
      id: "grainSource",
      label: "Grain Waveform",
      kind: "select",
      options: GRANULAR_SOURCES,
      optionLabels: ["Pulsar (Sine Micro-burst)", "Chirp (Frequency Sweep)", "Formant (Resonant Acoustic Pulse)", "Micro FM (2-Op Mineral Burst)", "Noise Burst"],
      group: "Grain Cloud",
    },
    { id: "density", label: "Density (grains/s)", kind: "number", step: 5, group: "Grain Cloud" },
    { id: "grainSize", label: "Grain Size (s)", kind: "number", step: 0.01, group: "Grain Cloud" },
    { id: "spray", label: "Time Spray (0 steady – 1 stochastic)", kind: "number", step: 0.05, group: "Grain Cloud" },
    { id: "pitchSpray", label: "Pitch Scatter (cents)", kind: "number", step: 1, group: "Grain Cloud" },
    { id: "formantFreq", label: "Formant / Resonance Freq (Hz)", kind: "number", step: 50, group: "Grain Cloud" },
    { id: "subLevel", label: "Sub Drone (oceanic fundamental)", kind: "number", step: 0.05, group: "Grain Cloud" },
    {
      id: "filterType",
      label: "Filter Type",
      kind: "select",
      options: GRANULAR_FILTER_TYPES,
      optionLabels: ["Lowpass (24 dB SVF)", "Bandpass", "Highpass", "Bypass (Off)"],
      group: "Filter",
    },
    { id: "cutoff", label: "Cutoff (Hz)", kind: "number", step: 50, group: "Filter" },
    { id: "resonance", label: "Resonance (0–0.98)", kind: "number", step: 0.02, group: "Filter" },
    { id: "filterEnv", label: "Filter Env Amount (−1 to 1)", kind: "number", step: 0.05, group: "Filter" },
    { id: "attack", label: "Attack (s)", kind: "number", step: 0.05, group: "Envelope" },
    { id: "decay", label: "Decay (s)", kind: "number", step: 0.05, group: "Envelope" },
    { id: "sustain", label: "Sustain (0–1)", kind: "number", step: 0.05, group: "Envelope" },
    { id: "release", label: "Release (s)", kind: "number", step: 0.05, group: "Envelope" },
  ],
  evaluate: (inputs, params, ctx) => {
    const wired = sequenceOf(inputs.sequence) ?? liveOnly(params);
    if (!wired) return { track: null };
    const seq = transposeSequence(wired, Math.round(Number(params.transpose) || 0));
    const base = GRANULAR_PRESETS[String(params.preset)] ?? GRANULAR_PRESETS["Abyssal Drone"];
    const grainSource = GRANULAR_SOURCES.includes(params.grainSource as GrainSource) ? (params.grainSource as GrainSource) : base.grainSource;
    const filterType = GRANULAR_FILTER_TYPES.includes(params.filterType as GranularFilterType) ? (params.filterType as GranularFilterType) : base.filterType;

    const granular: GranularPatch = {
      grainSource,
      density: clamp(numberInput(inputs.density, params.density, base.density), 2, 350),
      grainSize: clamp(numberInput(inputs.grainSize, params.grainSize, base.grainSize), 0.005, 0.3),
      spray: clamp(numberInput(inputs.spray, params.spray, base.spray), 0, 1),
      pitchSpray: clamp(numberInput(inputs.pitchSpray, params.pitchSpray, base.pitchSpray), 0, 120),
      formantFreq: clamp(numberInput(undefined, params.formantFreq, base.formantFreq), 100, 6000),
      subLevel: clamp(numberInput(inputs.subLevel, params.subLevel, base.subLevel), 0, 1),
      filterType,
      cutoff: clamp(numberInput(inputs.cutoff, params.cutoff, base.cutoff), 20, 20000),
      resonance: clamp(numberInput(inputs.resonance, params.resonance, base.resonance), 0, 0.98),
      filterEnv: clamp(numberInput(undefined, params.filterEnv, base.filterEnv), -1, 1),
      attack: clamp(numberInput(undefined, params.attack, base.attack), 0.001, 4),
      decay: clamp(numberInput(undefined, params.decay, base.decay), 0.001, 4),
      sustain: clamp(numberInput(undefined, params.sustain, base.sustain), 0, 1),
      release: clamp(numberInput(undefined, params.release, base.release), 0.001, 4),
    };

    const track: TrackDescription = {
      id: ctx.nodeId,
      kind: "granular",
      voices: clamp(Math.round(Number(params.voices) || 4), 1, 8),
      granular,
      seq,
      level: clamp(numberInput(inputs.level, params.level, 0.8), 0, 2),
      pan: clamp(numberInput(inputs.pan, params.pan, 0), -1, 1),
      mute: inputs.mute !== undefined ? Number(inputs.mute) > 0 : Boolean(params.mute),
      ...sendsOf(inputs, params),
    };
    return { track };
  },
};

// ── Note Probe ─────────────────────────────────────────────────────────────

/** Where the song is, in frames: the playhead — or, in a scene without a timeline (a game), the running clock. */
function songFrame(ctx: { currentFrame?: number; time: number }, fps: number): number {
  const frame = ctx.currentFrame ?? 0;
  return frame < 0 ? ctx.time * fps : frame;
}

/**
 * Note Probe — what a sequence is playing right now, as values for the scene: computed from the sequence and the
 * playhead, not listened to, so it is exact and the same in an export.
 */
export const MUSIC_NOTE_PROBE_NODE: NodeDefinition = {
  type: "music/note-probe",
  label: "Note Probe",
  category: "music",
  inputs: [
    { id: "music", label: "Sequence / Track", type: "music" },
    { id: "startFrame", label: "Start Frame", type: "value" },
    { id: "decay", label: "Envelope Decay (s)", type: "value" },
  ],
  outputs: [
    { id: "gate", label: "Gate", type: "value" },
    { id: "trigger", label: "Trigger", type: "value" },
    { id: "pitch", label: "Pitch (MIDI)", type: "value" },
    { id: "pitch01", label: "Pitch 0–1", type: "value" },
    { id: "velocity", label: "Velocity", type: "value" },
    { id: "envelope", label: "Envelope", type: "value" },
    { id: "count", label: "Notes Sounding", type: "value" },
    { id: "step", label: "Step", type: "value" },
    { id: "notes", label: "Notes", type: "list" },
  ],
  defaultParams: { startFrame: 0, decay: 0.3 },
  paramFields: [
    { id: "startFrame", label: "Start Frame (match Music Out's)", kind: "number", step: 1 },
    { id: "decay", label: "Envelope Decay (s)", kind: "number", step: 0.05 },
  ],
  evaluate: (inputs, params, ctx) => {
    const seq = sequenceOf(inputs.music);
    const fps = Math.max(1, Number(ctx.fps) || 30);
    const startFrame = Math.round(numberInput(inputs.startFrame, params.startFrame, 0));
    const t = Math.round((songFrame(ctx, fps) - startFrame) / fps * PROBE_RATE);
    const silent = { gate: 0, trigger: 0, pitch: 0, pitch01: 0, velocity: 0, envelope: 0, count: 0, step: -1, notes: [] as number[] };
    if (!seq || t < 0) return silent;
    const sounding = notesSoundingAt(seq, PROBE_RATE, t);
    // Struck since the previous frame: (t − one frame, t].
    const struck = notesStartingIn(seq, PROBE_RATE, t - Math.round(PROBE_RATE / fps) + 1, t + 1);
    const step = stepAt(seq.clock, PROBE_RATE, t);
    if (sounding.length === 0) return { ...silent, trigger: struck.length > 0 ? 1 : 0, step };
    const lowest = sounding[0];
    const latestOn = Math.max(...sounding.map((e) => e.on));
    const decay = Math.max(0.005, numberInput(inputs.decay, params.decay, 0.3));
    return {
      gate: 1,
      trigger: struck.length > 0 ? 1 : 0,
      pitch: lowest.note,
      pitch01: lowest.note / 127,
      velocity: Math.max(...sounding.map((e) => e.velocity)),
      envelope: Math.exp(-(t - latestOn) / PROBE_RATE / decay),
      count: sounding.length,
      step,
      notes: [...new Set(sounding.map((e) => e.note))],
    };
  },
};

// ── Music Out ──────────────────────────────────────────────────────────────

/**
 * Music Out — plays the music tracks wired into it, in step with the timeline.
 *
 * The graph describes, the engine plays: each frame this node gathers the track descriptions, hands them to its
 * AudioWorklet engine (posted only when they change), and tells it where the playhead is. The engine keeps its own
 * sample-exact clock and only jumps when the playhead is further than 80 ms away — a seek, a loop of the timeline —
 * so the frame rate never reaches the sound.
 *
 * The song's step 0 sits on Start Frame. Before it, and while the timeline is paused, nothing new is struck; what
 * was sounding rings out.
 */

const TRACK_PREFIX = "track";
const TOLERANCE_SECONDS = 0.08;

/**
 * The engines live in bridge.ts, by node id: this cache only lets a deleted node's engine go. Kept there, not here,
 * so that a hot reload of this file in dev finds the engine it had instead of leaving it connected and making another.
 */
const owned = createNodeCache<string>((nodeId) => releaseMusicEngine(nodeId));

function engineFor(nodeId: string): MusicEngineHandle {
  owned.set(nodeId, nodeId);
  return musicEngineFor(nodeId);
}

/** When an export last captured a frame: the live engine stays quiet meanwhile (as the Audio Player does). */
let lastCaptureAt = -Infinity;
const nowMs = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
/** One render loop at a time drives an engine: whichever drove it last keeps it while it keeps driving. */
const drivers = new Map<string, { id: string; at: number }>();

/**
 * The tracks wired in, in socket order. A track wired twice plays twice, under its own id each time; a bare sequence
 * plays on the default electric piano.
 */
export function gatherTracks(inputs: Record<string, unknown>, nodeId = "out"): TrackDescription[] {
  const keys = Object.keys(inputs)
    .filter((k) => k.startsWith(TRACK_PREFIX))
    .sort((a, b) => Number(a.slice(TRACK_PREFIX.length)) - Number(b.slice(TRACK_PREFIX.length)));
  const tracks: TrackDescription[] = [];
  const used = new Map<string, number>();
  for (const k of keys) {
    const v = inputs[k];
    for (const item of Array.isArray(v) ? v : [v]) {
      let t: TrackDescription | null = null;
      if (isTrack(item)) t = item;
      else {
        const seq = sequenceOf(item);
        if (seq) t = { id: `${nodeId}:${k}`, kind: "fm", voices: 8, patch: fmPreset("E. Piano"), seq, level: 0.8, pan: 0, mute: false };
      }
      if (!t) continue;
      const n = used.get(t.id) ?? 0;
      used.set(t.id, n + 1);
      tracks.push(n === 0 ? t : { ...t, id: `${t.id}#${n + 1}` });
    }
  }
  return alignSections(tracks);
}

/** What a Music Out hands its engine, from its inputs and params: the tracks, the master and the send effects. */
export function musicDescriptionOf(inputs: Record<string, unknown>, params: Record<string, unknown>, nodeId = "out"): MusicDescription {
  const num = (k: keyof typeof DEFAULT_FX) => numberInput(undefined, params[k], DEFAULT_FX[k]);
  return {
    tracks: gatherTracks(inputs, nodeId),
    master: clamp(numberInput(inputs.master, params.master, 0.8), 0, 2),
    fx: {
      delayBeats: clamp(num("delayBeats"), 0.0625, 4),
      delayFeedback: clamp(num("delayFeedback"), 0, 0.95),
      delayTone: clamp(num("delayTone"), 0, 1),
      delayLevel: clamp(num("delayLevel"), 0, 1.5),
      reverbSize: clamp(num("reverbSize"), 0, 1),
      reverbDamp: clamp(num("reverbDamp"), 0, 1),
      reverbLevel: clamp(num("reverbLevel"), 0, 1.5),
    },
  };
}

export const MUSIC_OUT_NODE: NodeDefinition = {
  type: "music/out",
  label: "Music Out",
  category: "music",
  inputs: [
    { id: "master", label: "Master", type: "value" },
    { id: "startFrame", label: "Start Frame", type: "value" },
    { id: `${TRACK_PREFIX}0`, label: "Track 1", type: "music" },
  ],
  dynamicInputs: (connections) => [
    { id: "master", label: "Master", type: "value" as const },
    { id: "startFrame", label: "Start Frame", type: "value" as const },
    ...growingSockets(connections, TRACK_PREFIX, (i) => ({ id: `${TRACK_PREFIX}${i}`, label: `Track ${i + 1}`, type: "music" })),
  ],
  outputs: [
    { id: "time", label: "Song Time (s)", type: "value" },
    { id: "beat", label: "Beat", type: "value" },
    { id: "step", label: "Step", type: "value" },
    { id: "playing", label: "Playing", type: "value" },
  ],
  defaultParams: { master: 0.8, startFrame: 0, ...DEFAULT_FX, delayBeats: String(DEFAULT_FX.delayBeats) },
  paramFields: [
    { id: "master", label: "Master", kind: "number", step: 0.05 },
    { id: "startFrame", label: "Start Frame (the song's first step)", kind: "number", step: 1 },
    {
      id: "delayBeats",
      label: "Delay Time",
      kind: "select",
      options: ["0.25", "0.5", "0.75", "1", "1.5", "2"],
      optionLabels: ["1/16", "1/8", "dotted 1/8 (dub)", "1/4", "dotted 1/4", "1/2"],
      group: "Dub FX (the voices' sends)",
    },
    { id: "delayFeedback", label: "Delay Feedback (0–0.95)", kind: "number", step: 0.05, group: "Dub FX (the voices' sends)" },
    { id: "delayTone", label: "Delay Tone (dark 0 – open 1)", kind: "number", step: 0.05, group: "Dub FX (the voices' sends)" },
    { id: "delayLevel", label: "Delay Return", kind: "number", step: 0.05, group: "Dub FX (the voices' sends)" },
    { id: "reverbSize", label: "Reverb Size (spring 0 – hall 1)", kind: "number", step: 0.05, group: "Dub FX (the voices' sends)" },
    { id: "reverbDamp", label: "Reverb Damping", kind: "number", step: 0.05, group: "Dub FX (the voices' sends)" },
    { id: "reverbLevel", label: "Reverb Return", kind: "number", step: 0.05, group: "Dub FX (the voices' sends)" },
  ],
  evaluate: (inputs, params, ctx) => {
    const fps = Math.max(1, Number(ctx.fps) || 30);
    const startFrame = Math.round(numberInput(inputs.startFrame, params.startFrame, 0));
    const desc = musicDescriptionOf(inputs, params, ctx.nodeId);
    const tracks = desc.tracks;

    // Where the playhead puts the song: a pure function of the frame, the same live and in an export.
    const frame = songFrame(ctx, fps);
    const songTime = (frame - startFrame) / fps;
    const running = (ctx.isPlaying !== false || ctx.capturing === true) && songTime >= 0;
    const clock = tracks[0]?.seq.clock ?? DEFAULT_CLOCK;
    const beat = songTime * (clock.bpm / 60);

    const engine = engineFor(ctx.nodeId);
    const sr = engine.sampleRate;
    if (ctx.capturing) lastCaptureAt = nowMs();
    const yieldToExport = !ctx.capturing && nowMs() - lastCaptureAt < 400;
    const sessionId = ctx.sessionId ?? "main";
    const now = nowMs();
    const driver = drivers.get(ctx.nodeId);
    const taken = driver !== undefined && driver.id !== sessionId && now - driver.at < 300;
    if (!taken) drivers.set(ctx.nodeId, { id: sessionId, at: now });

    if (ctx.capturing && isExportAudioCapturing()) {
      // A frame-exact export: what this frame would play is recorded, and replayed offline through the same engine
      // after the last frame (music/engine/exportMusic.ts). The speakers stay out of it.
      recordMusicFrame(ctx.nodeId, { desc, songTime, playing: running });
      engine.follow(false, 0, 0);
      return { time: songTime, beat, step: songTime >= 0 ? stepAt(clock, sr, songTime * sr) : -1, playing: running ? 1 : 0 };
    }
    engine.describe(desc);
    if (ctx.capturing) {
      // The real-time fallback export (MediaRecorder) records the speakers: play along with its frames.
      engine.follow(running, Math.max(0, Math.round(songTime * sr)), TOLERANCE_SECONDS * sr);
    } else if (!yieldToExport && !taken) {
      engine.follow(running, Math.max(0, Math.round(songTime * sr)), TOLERANCE_SECONDS * sr);
    }

    return {
      time: songTime,
      beat,
      step: songTime >= 0 ? stepAt(clock, sr, songTime * sr) : -1,
      playing: running ? 1 : 0,
    };
  },
};
