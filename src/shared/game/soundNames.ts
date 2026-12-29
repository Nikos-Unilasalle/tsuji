/** The short sounds sfx.ts can make. Apart from it, so a panel can list them without waking the audio. */
export const SOUND_EFFECT_NAMES = [
  "none", "step", "snowstep", "stone", "chime", "listen", "page", "text", "rumble", "boom", "buzz", "dial", "yip", "bleat", "ice", "open", "heartbeat", "whoosh", "wrong", "warm", "splash", "land",
] as const;
export type SoundEffect = (typeof SOUND_EFFECT_NAMES)[number];
