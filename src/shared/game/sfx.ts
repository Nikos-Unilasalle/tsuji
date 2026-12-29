import { getAudioContext, getAudioOutput } from "../audio/audioStore";
import { SOUND_EFFECT_NAMES, type SoundEffect } from "./soundNames";
import { onPlaybackActiveChange } from "../graph/playbackKeys";

/** Every sound a game node makes, synthesised: no file to ship, and each one can take a pitch. */

let bus: { ctx: AudioContext; dry: GainNode; wet: GainNode } | null = null;
let noise: { white: AudioBuffer; brown: AudioBuffer; crackle: AudioBuffer } | null = null;

function output(): { ctx: AudioContext; dry: GainNode; wet: GainNode } | null {
  const ctx = getAudioContext();
  const out = getAudioOutput();
  if (!ctx || !out) return null;
  if (bus && bus.ctx === ctx) return bus;
  const dry = ctx.createGain();
  dry.connect(out);
  // A wide, dark hall: valleys answer.
  const convolver = ctx.createConvolver();
  const length = Math.floor(ctx.sampleRate * 3.2);
  const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
  let state = 12345;
  const random = () => ((state = (state * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1;
  for (let c = 0; c < 2; c++) {
    const d = impulse.getChannelData(c);
    let low = 0;
    for (let i = 0; i < length; i++) {
      const k = i / length;
      low += (random() - low) * (0.6 - 0.5 * k);
      d[i] = low * Math.pow(1 - k, 2.6);
    }
  }
  convolver.buffer = impulse;
  const wet = ctx.createGain();
  wet.gain.value = 0.55;
  wet.connect(convolver);
  convolver.connect(dry);
  bus = { ctx, dry, wet };
  return bus;
}

function noises(ctx: AudioContext): NonNullable<typeof noise> {
  if (noise) return noise;
  const seconds = 5;
  const make = (fill: (d: Float32Array) => void) => {
    const b = ctx.createBuffer(1, ctx.sampleRate * seconds, ctx.sampleRate);
    fill(b.getChannelData(0));
    // The seam of the loop is crossfaded away.
    const d = b.getChannelData(0);
    const n = Math.floor(ctx.sampleRate * 0.25);
    for (let i = 0; i < n; i++) d[d.length - n + i] = d[d.length - n + i] * (1 - i / n) + d[i] * (i / n);
    return b;
  };
  noise = {
    white: make((d) => { for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; }),
    brown: make((d) => { let v = 0; for (let i = 0; i < d.length; i++) { v = (v + 0.02 * (Math.random() * 2 - 1)) / 1.02; d[i] = v * 3.5; } }),
    crackle: make((d) => { let e = 0; for (let i = 0; i < d.length; i++) { if (Math.random() < 0.00028) e = 0.4 + Math.random() * 0.6; e *= 0.985; d[i] = e * (Math.random() * 2 - 1); } }),
  };
  return noise;
}

/* Ambience ------------------------------------------------------------------ */

export const AMBIENCES = ["wind", "sea", "river", "waterfall", "blizzard", "lava", "fire", "cave", "steam", "mud"] as const;
export type Ambience = (typeof AMBIENCES)[number];

interface Recipe {
  source: "white" | "brown" | "crackle";
  type: BiquadFilterType;
  frequency: number;
  q: number;
  gain: number;
  /** Slow swell: seconds per cycle, how deep, and how far it drags the filter. */
  swell?: [number, number, number];
}

const RECIPES: Record<Ambience, Recipe[]> = {
  wind: [{ source: "white", type: "bandpass", frequency: 380, q: 0.9, gain: 0.32, swell: [9, 0.55, 220] }, { source: "white", type: "bandpass", frequency: 950, q: 5, gain: 0.08, swell: [13, 0.8, 300] }],
  sea: [{ source: "white", type: "lowpass", frequency: 650, q: 0.3, gain: 0.34, swell: [8.5, 0.75, 380] }, { source: "brown", type: "lowpass", frequency: 160, q: 0.4, gain: 0.7, swell: [12, 0.4, 30] }],
  river: [{ source: "white", type: "bandpass", frequency: 1500, q: 0.7, gain: 0.16, swell: [3.1, 0.2, 350] }, { source: "white", type: "bandpass", frequency: 520, q: 1.4, gain: 0.16, swell: [1.7, 0.3, 150] }],
  waterfall: [{ source: "white", type: "lowpass", frequency: 2100, q: 0.2, gain: 0.36 }, { source: "brown", type: "lowpass", frequency: 220, q: 0.3, gain: 1.1, swell: [5, 0.15, 20] }],
  blizzard: [{ source: "white", type: "bandpass", frequency: 700, q: 2.2, gain: 0.5, swell: [4.3, 0.6, 380] }, { source: "white", type: "bandpass", frequency: 1700, q: 7, gain: 0.2, swell: [6.1, 0.9, 600] }, { source: "brown", type: "lowpass", frequency: 180, q: 0.3, gain: 0.8, swell: [7, 0.4, 40] }],
  lava: [{ source: "brown", type: "lowpass", frequency: 110, q: 1.2, gain: 1.7, swell: [5.7, 0.4, 35] }, { source: "crackle", type: "lowpass", frequency: 900, q: 0.4, gain: 0.5 }],
  fire: [{ source: "crackle", type: "highpass", frequency: 700, q: 0.4, gain: 0.7 }, { source: "brown", type: "bandpass", frequency: 260, q: 0.5, gain: 0.35, swell: [2.2, 0.4, 60] }],
  cave: [{ source: "brown", type: "bandpass", frequency: 95, q: 7, gain: 2.2, swell: [11, 0.5, 12] }, { source: "white", type: "bandpass", frequency: 420, q: 12, gain: 0.1, swell: [17, 0.8, 90] }],
  steam: [{ source: "white", type: "highpass", frequency: 2400, q: 0.3, gain: 0.11, swell: [2.9, 0.35, 500] }],
  mud: [{ source: "crackle", type: "lowpass", frequency: 260, q: 6, gain: 2.2 }],
};

export interface AmbienceVoice {
  kind: Ambience;
  gain: GainNode;
  pan: StereoPannerNode;
  stop(): void;
}

export function startAmbience(kind: Ambience): AmbienceVoice | null {
  const o = output();
  if (!o) return null;
  const { ctx } = o;
  const gain = ctx.createGain();
  gain.gain.value = 0;
  const pan = ctx.createStereoPanner();
  gain.connect(pan);
  pan.connect(o.dry);
  const stops: (() => void)[] = [];
  RECIPES[kind].forEach((r, i) => {
    const src = ctx.createBufferSource();
    src.buffer = noises(ctx)[r.source];
    src.loop = true;
    src.playbackRate.value = 1 + i * 0.07;
    const filter = ctx.createBiquadFilter();
    filter.type = r.type;
    filter.frequency.value = r.frequency;
    filter.Q.value = r.q;
    const g = ctx.createGain();
    g.gain.value = r.gain;
    src.connect(filter).connect(g).connect(gain);
    src.start(0, Math.random() * 4);
    stops.push(() => src.stop());
    if (r.swell) {
      const lfo = ctx.createOscillator();
      lfo.frequency.value = 1 / r.swell[0];
      const deep = ctx.createGain();
      deep.gain.value = r.gain * r.swell[1] * 0.7;
      const drag = ctx.createGain();
      drag.gain.value = r.swell[2];
      lfo.connect(deep).connect(g.gain);
      lfo.connect(drag).connect(filter.frequency);
      lfo.start();
      stops.push(() => lfo.stop());
    }
  });
  return {
    kind, gain, pan,
    stop: () => {
      stops.forEach((s) => { try { s(); } catch { /* already stopped */ } });
      try { pan.disconnect(); } catch { /* gone with its context */ }
    },
  };
}

export function setAmbience(voice: AmbienceVoice, level: number, pan: number): void {
  const t = voice.gain.context.currentTime;
  voice.gain.gain.setTargetAtTime(Math.max(0, level), t, 0.35);
  voice.pan.pan.setTargetAtTime(Math.max(-1, Math.min(1, pan)), t, 0.15);
}

/* One-shots ----------------------------------------------------------------- */

export { SOUND_EFFECT_NAMES as SOUND_EFFECTS };

interface Env { attack: number; decay: number; level: number; at?: number }

function tone(o: NonNullable<typeof bus>, frequency: number, env: Env, options: { type?: OscillatorType; to?: number; wet?: number; pan?: number } = {}): void {
  const { ctx } = o;
  const t = ctx.currentTime + (env.at ?? 0);
  const osc = ctx.createOscillator();
  osc.type = options.type ?? "sine";
  osc.frequency.setValueAtTime(frequency, t);
  if (options.to) osc.frequency.exponentialRampToValueAtTime(Math.max(10, options.to), t + env.attack + env.decay);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, env.level), t + env.attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + env.attack + env.decay);
  osc.connect(g);
  g.connect(o.dry);
  if (options.wet) {
    const send = ctx.createGain();
    send.gain.value = options.wet;
    g.connect(send).connect(o.wet);
  }
  osc.start(t);
  osc.stop(t + env.attack + env.decay + 0.05);
}

function hiss(o: NonNullable<typeof bus>, env: Env, options: { type?: BiquadFilterType; frequency?: number; to?: number; q?: number; source?: "white" | "brown" | "crackle"; wet?: number } = {}): void {
  const { ctx } = o;
  const t = ctx.currentTime + (env.at ?? 0);
  const src = ctx.createBufferSource();
  src.buffer = noises(ctx)[options.source ?? "white"];
  src.loop = true;
  const f = ctx.createBiquadFilter();
  f.type = options.type ?? "bandpass";
  f.frequency.setValueAtTime(options.frequency ?? 1000, t);
  if (options.to) f.frequency.exponentialRampToValueAtTime(options.to, t + env.attack + env.decay);
  f.Q.value = options.q ?? 1;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(Math.max(0.0002, env.level), t + env.attack);
  g.gain.exponentialRampToValueAtTime(0.0001, t + env.attack + env.decay);
  src.connect(f).connect(g).connect(o.dry);
  if (options.wet) {
    const send = ctx.createGain();
    send.gain.value = options.wet;
    g.connect(send).connect(o.wet);
  }
  src.start(t, Math.random() * 4);
  src.stop(t + env.attack + env.decay + 0.05);
}

/** Plays one sound now. `pitch` multiplies its frequency; for "stone" that is the note of the column. */
export function playSound(kind: string, pitch = 1, volume = 1): void {
  if (kind === "none" || volume <= 0) return;
  const o = output();
  if (!o || o.ctx.state !== "running") return;
  const v = Math.min(2, volume);
  const p = Math.max(0.05, pitch);
  const r = () => Math.random();
  switch (kind as SoundEffect) {
    case "step":
      hiss(o, { attack: 0.004, decay: 0.09, level: 0.13 * v }, { frequency: (900 + r() * 700) * p, q: 0.8 });
      hiss(o, { attack: 0.003, decay: 0.07, level: 0.3 * v }, { source: "brown", type: "lowpass", frequency: 240 });
      break;
    case "snowstep":
      hiss(o, { attack: 0.03, decay: 0.16, level: 0.12 * v }, { frequency: (2300 + r() * 900) * p, q: 1.3 });
      hiss(o, { attack: 0.02, decay: 0.1, level: 0.22 * v }, { source: "brown", type: "lowpass", frequency: 300 });
      break;
    case "stone": {
      // A free bar's overtones: what makes a basalt column ring like a bell and not like a string.
      const f = 261.6 * p;
      const partials: [number, number, number][] = [[1, 0.42, 2.6], [2.756, 0.2, 1.1], [5.404, 0.1, 0.5], [8.93, 0.05, 0.25]];
      for (const [ratio, level, decay] of partials) tone(o, f * ratio, { attack: 0.002, decay, level: level * v }, { wet: 0.8 });
      hiss(o, { attack: 0.001, decay: 0.03, level: 0.35 * v }, { frequency: 3200, q: 0.7 });
      break;
    }
    case "chime":
      [1, 1.25, 1.5, 2, 2.5].forEach((k, i) => tone(o, 523.25 * p * k, { at: i * 0.085, attack: 0.004, decay: 1.7, level: 0.13 * v }, { wet: 0.9 }));
      break;
    case "listen":
      tone(o, 196 * p, { attack: 0.02, decay: 2.6, level: 0.3 * v }, { to: 190 * p, wet: 1 });
      tone(o, 392 * p, { attack: 0.01, decay: 1.8, level: 0.14 * v }, { to: 388 * p, wet: 1 });
      tone(o, 1176 * p, { attack: 0.004, decay: 0.6, level: 0.05 * v }, { wet: 1 });
      break;
    case "page":
      hiss(o, { attack: 0.08, decay: 0.22, level: 0.2 * v }, { frequency: 1800 * p, to: 5200 * p, q: 0.8 });
      break;
    case "text":
      tone(o, 420 * p * (0.96 + r() * 0.08), { attack: 0.002, decay: 0.035, level: 0.16 * v }, { type: "triangle" });
      break;
    case "rumble":
      hiss(o, { attack: 1.2, decay: 4.5, level: 2.4 * v }, { source: "brown", type: "lowpass", frequency: 90, q: 1 });
      hiss(o, { attack: 0.8, decay: 4, level: 0.5 * v }, { source: "crackle", type: "lowpass", frequency: 600 });
      break;
    case "boom":
      tone(o, 78 * p, { attack: 0.004, decay: 1.6, level: 0.95 * v }, { to: 26, wet: 0.8 });
      hiss(o, { attack: 0.004, decay: 2.1, level: 1.1 * v }, { source: "brown", type: "lowpass", frequency: 700, to: 80, wet: 0.7 });
      break;
    case "buzz":
      for (const at of [0, 0.32]) tone(o, 152 * p, { at, attack: 0.01, decay: 0.2, level: 0.16 * v }, { type: "square" });
      break;
    case "dial":
      for (const at of [0, 2.4]) { tone(o, 440, { at, attack: 0.03, decay: 1.1, level: 0.1 * v }); tone(o, 480, { at, attack: 0.03, decay: 1.1, level: 0.08 * v }); }
      break;
    case "yip":
      tone(o, 720 * p, { attack: 0.01, decay: 0.1, level: 0.2 * v }, { type: "sawtooth", to: 1250 * p, wet: 0.5 });
      tone(o, 900 * p, { at: 0.16, attack: 0.01, decay: 0.14, level: 0.16 * v }, { type: "sawtooth", to: 560 * p, wet: 0.5 });
      break;
    case "bleat":
      for (let i = 0; i < 9; i++) tone(o, (330 + (i % 2) * 38) * p, { at: i * 0.055, attack: 0.012, decay: 0.06, level: 0.12 * v * (1 - i * 0.07) }, { type: "sawtooth", wet: 0.35 });
      break;
    case "ice":
      hiss(o, { attack: 0.002, decay: 0.12, level: 0.6 * v }, { type: "highpass", frequency: 2600, wet: 0.9 });
      [2100, 3170, 4400].forEach((f, i) => tone(o, f * p, { at: i * 0.03, attack: 0.002, decay: 0.5, level: 0.07 * v }, { wet: 1 }));
      break;
    case "open":
      tone(o, 98 * p, { attack: 0.5, decay: 3.2, level: 0.22 * v }, { wet: 1 });
      [1, 1.5, 2, 3].forEach((k, i) => tone(o, 196 * p * k, { at: 0.12 * i, attack: 0.4, decay: 2.6, level: 0.08 * v }, { wet: 1 }));
      break;
    case "heartbeat":
      for (const at of [0, 0.24]) tone(o, 62 * p, { at, attack: 0.01, decay: 0.2, level: 0.75 * v }, { to: 38 });
      break;
    case "whoosh":
      hiss(o, { attack: 0.18, decay: 0.9, level: 0.45 * v }, { frequency: 350 * p, to: 1700 * p, q: 0.8 });
      break;
    case "wrong":
      tone(o, 175 * p, { attack: 0.01, decay: 0.5, level: 0.25 * v }, { type: "triangle", to: 140 * p, wet: 0.5 });
      tone(o, 185 * p, { attack: 0.01, decay: 0.5, level: 0.2 * v }, { type: "triangle", to: 138 * p, wet: 0.5 });
      break;
    case "warm":
      [261.6, 329.6, 392, 523.2].forEach((f, i) => tone(o, f * p, { at: i * 0.05, attack: 0.25, decay: 2.2, level: 0.085 * v }, { wet: 0.8 }));
      hiss(o, { attack: 0.02, decay: 0.5, level: 0.2 * v }, { source: "crackle", type: "highpass", frequency: 500 });
      break;
    case "splash":
      hiss(o, { attack: 0.01, decay: 0.6, level: 0.4 * v }, { frequency: 900 * p, to: 2400 * p, q: 0.5, wet: 0.4 });
      break;
    case "land":
      hiss(o, { attack: 0.003, decay: 0.16, level: 0.7 * v }, { source: "brown", type: "lowpass", frequency: 320 });
      hiss(o, { attack: 0.004, decay: 0.12, level: 0.14 * v }, { frequency: 1100, q: 0.7 });
      break;
    default:
      break;
  }
}

/** Mutes the game when Stop is pressed; whatever still evaluates brings its level back by itself. */
const silences = new Set<() => void>();
export function onSilence(fn: () => void): () => void {
  silences.add(fn);
  return () => silences.delete(fn);
}
onPlaybackActiveChange((active) => {
  if (!active) silences.forEach((fn) => fn());
});
