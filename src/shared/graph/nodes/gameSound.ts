import * as THREE from "three";
import { NodeDefinition } from "../types";
import { createNodeCache } from "../nodeCaches";
import { numberInput } from "./object";
import { attenuation, stereoPan } from "../../audio/spatial";
import { AMBIENCES, SOUND_EFFECTS, onSilence, playSound, setAmbience, startAmbience, type Ambience, type AmbienceVoice } from "../../game/sfx";
import { vec } from "./gameShared";

const ambienceCache = createNodeCache<{ voice: AmbienceVoice | null; off: () => void }>((s) => {
  s.off();
  s.voice?.stop();
});

const AMBIENCE_LABELS: Record<Ambience, string> = { wind: "Wind", sea: "Sea", river: "River", waterfall: "Waterfall", blizzard: "Blizzard", lava: "Lava", fire: "Fire", cave: "Cave", steam: "Steam", mud: "Bubbling Mud" };

function listenerOf(ctx: { activeCameraPose?: { matrix: THREE.Matrix4; fov: number } | null }) {
  if (!ctx.activeCameraPose) return { at: null, right: null };
  const right = new THREE.Vector3().setFromMatrixColumn(ctx.activeCameraPose.matrix, 0);
  return { at: new THREE.Vector3().setFromMatrixPosition(ctx.activeCameraPose.matrix), right };
}

export const AMBIENCE_NODE: NodeDefinition = {
  type: "sound/ambience",
  label: "Ambience",
  category: "sound",
  description: "An endless natural sound, synthesised: wind, sea, a waterfall, lava. Everywhere, or around a place that fades as you walk away from it.",
  inputs: [{ id: "level", label: "Level", type: "value" }, { id: "position", label: "Position", type: "vector" }],
  outputs: [{ id: "level", label: "Heard Level", type: "value" }],
  defaultParams: { kind: "wind", level: 0.5, spatial: false, position: new THREE.Vector3(0, 0, 0), innerRadius: 6, outerRadius: 60 },
  paramFields: [
    { id: "kind", label: "Kind", kind: "select", options: [...AMBIENCES], optionLabels: AMBIENCES.map((a) => AMBIENCE_LABELS[a]) },
    { id: "level", label: "Level", kind: "number", step: 0.05 },
    { id: "spatial", label: "Around a Place", kind: "boolean" },
    { id: "position", label: "Position", kind: "vector", showIf: { spatial: [true] } },
    { id: "innerRadius", label: "Full Within", kind: "number", step: 1, showIf: { spatial: [true] } },
    { id: "outerRadius", label: "Silent Beyond", kind: "number", step: 5, showIf: { spatial: [true] } },
  ],
  evaluate: (inputs, params, ctx) => {
    const kind = ((AMBIENCES as readonly string[]).includes(String(params.kind)) ? params.kind : "wind") as Ambience;
    let level = Math.max(0, numberInput(inputs.level, params.level, 0.5));
    let pan = 0;
    if (params.spatial) {
      const { at, right } = listenerOf(ctx);
      const source = vec(inputs.position, vec(params.position));
      const inner = Math.max(0, numberInput(undefined, params.innerRadius, 6));
      if (at) level *= attenuation(at.distanceTo(source), inner, numberInput(undefined, params.outerRadius, 60), "smooth");
      pan = stereoPan(at, right, source, inner) * 0.7;
    }
    if (ctx.isPlaying !== true || ctx.capturing) level = 0;
    let s = ambienceCache.get(ctx.nodeId);
    if (s?.voice && s.voice.kind !== kind) {
      s.voice.stop();
      s.voice = null;
    }
    // Not a single oscillator until it is first heard.
    if (level > 0.001 && !s?.voice) {
      const voice = startAmbience(kind);
      if (!s) {
        const state = { voice, off: () => {} };
        state.off = onSilence(() => state.voice && setAmbience(state.voice, 0, 0));
        s = state;
        ambienceCache.set(ctx.nodeId, s);
      } else s.voice = voice;
    }
    if (s?.voice) setAmbience(s.voice, level, pan);
    return { level };
  },
};

const effectCache = createNodeCache<{ was: boolean }>();

export const SOUND_EFFECT_NODE: NodeDefinition = {
  type: "sound/effect",
  label: "Sound Effect",
  category: "sound",
  description: "One short synthesised sound each time its trigger rises: a footstep, a chime, ringing stone, thunder.",
  inputs: [{ id: "trigger", label: "Trigger", type: "value" }, { id: "pitch", label: "Pitch", type: "value" }, { id: "volume", label: "Volume", type: "value" }, { id: "position", label: "Position", type: "vector" }],
  outputs: [{ id: "played", label: "Played", type: "value" }],
  defaultParams: { kind: "chime", pitch: 1, volume: 0.6, spatial: false, position: new THREE.Vector3(0, 0, 0), innerRadius: 5, outerRadius: 60 },
  paramFields: [
    { id: "kind", label: "Kind", kind: "select", options: [...SOUND_EFFECTS] },
    { id: "pitch", label: "Pitch", kind: "number", step: 0.05 },
    { id: "volume", label: "Volume", kind: "number", step: 0.05 },
    { id: "spatial", label: "At a Place", kind: "boolean" },
    { id: "position", label: "Position", kind: "vector", showIf: { spatial: [true] } },
    { id: "innerRadius", label: "Full Within", kind: "number", step: 1, showIf: { spatial: [true] } },
    { id: "outerRadius", label: "Silent Beyond", kind: "number", step: 5, showIf: { spatial: [true] } },
  ],
  evaluate: (inputs, params, ctx) => {
    let s = effectCache.get(ctx.nodeId);
    if (!s) effectCache.set(ctx.nodeId, (s = { was: false }));
    const down = Number(inputs.trigger) > 0.5;
    const rising = down && !s.was;
    s.was = down;
    if (!rising || ctx.isPlaying !== true || ctx.capturing) return { played: 0 };
    let volume = Math.max(0, numberInput(inputs.volume, params.volume, 0.6));
    if (params.spatial) {
      const { at } = listenerOf(ctx);
      if (at) volume *= attenuation(at.distanceTo(vec(inputs.position, vec(params.position))), numberInput(undefined, params.innerRadius, 5), numberInput(undefined, params.outerRadius, 60), "smooth");
    }
    playSound(String(params.kind), numberInput(inputs.pitch, params.pitch, 1), volume);
    return { played: 1 };
  },
};

export const GAME_SOUND_NODES: NodeDefinition[] = [AMBIENCE_NODE, SOUND_EFFECT_NODE];
