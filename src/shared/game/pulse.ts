import * as THREE from "three";

/** A ring spreading over the ground from where it was struck — an echo sounder made visible. */
export interface PulseValue {
  isPulse: true;
  origin: THREE.Vector3;
  radius: number;
  strength: number;
  color: THREE.Color;
}

export const NO_PULSE: PulseValue = { isPulse: true, origin: new THREE.Vector3(), radius: 0, strength: 0, color: new THREE.Color(0x8fe3ff) };

export function asPulse(value: unknown): PulseValue {
  return value && typeof value === "object" && (value as PulseValue).isPulse === true ? (value as PulseValue) : NO_PULSE;
}
