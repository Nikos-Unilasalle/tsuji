import * as THREE from "three";
import { EvalContext } from "../types";
import { asLandscapeField, buildLandscape, sampleHeight, sampleNormal, type LandscapeField } from "../../game/landscapeField";
import { groundOf } from "../../game/groundField";
import { asVector3 } from "./transform";

/** A game node's own clock. Several viewports may evaluate the same graph; only one of them moves it on. */
export interface GameClock {
  last?: number;
  epoch?: number;
  driver?: string;
  drivenAt?: number;
}

const REWIND = 0.5;
const wall = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

/** Seconds since the last frame (0 while paused, or for a viewport that is only watching), and whether to start over. */
export function gameDelta(clock: GameClock, ctx: EvalContext): { dt: number; reset: boolean } {
  const session = ctx.sessionId ?? "";
  const watching = clock.driver !== undefined && clock.driver !== session && wall() - (clock.drivenAt ?? 0) < 400;
  if (watching) return { dt: 0, reset: false };
  clock.driver = session;
  clock.drivenAt = wall();
  const time = Number.isFinite(ctx.time) ? ctx.time : 0;
  const epoch = ctx.simulationEpoch ?? 0;
  const reset = clock.last === undefined || time < clock.last - REWIND || (clock.epoch !== undefined && clock.epoch !== epoch);
  const dt = reset ? 0 : Math.min(0.1, Math.max(0, time - clock.last!));
  clock.last = time;
  clock.epoch = epoch;
  return { dt: ctx.isPlaying === false ? 0 : dt, reset };
}

/** A Landscape, or any object standing in for one: a Terrain, a sculpted mesh, an imported model. */
export function landscapeInput(value: unknown): LandscapeField | null {
  const direct = asLandscapeField(value);
  if (direct || !(value instanceof THREE.Object3D)) return direct;
  let found: LandscapeField | null = null;
  value.traverse((o) => {
    if (!found) found = asLandscapeField(o);
  });
  return found ?? groundOf(value);
}

export function groundHeight(field: LandscapeField | null, x: number, z: number, fallback = 0): number {
  return field ? sampleHeight(field, x, z) : fallback;
}

/** Where a wire says to stand: a place, or a pose that also says which way to look (−Z ahead, as a camera). */
export function placeOf(value: unknown): { at: THREE.Vector3; yaw: number | null } | null {
  if (value instanceof THREE.Vector3) return { at: value.clone(), yaw: null };
  if (!(value instanceof THREE.Matrix4)) return null;
  const e = value.elements;
  return { at: new THREE.Vector3().setFromMatrixPosition(value), yaw: Math.atan2(e[8], e[10]) };
}

let flat: { y: number; field: LandscapeField } | null = null;
/** A floor without end, for whoever has nothing to stand on yet. */
export function flatGround(y: number): LandscapeField {
  if (flat?.y !== y) flat = { y, field: buildLandscape(`base ${y}`, 100, 8, 1) };
  return flat.field;
}

const LEVEL = new THREE.Vector3(0, 1, 0);
const STEEPEST = THREE.MathUtils.degToRad(40);
/**
 * The ground as feet meet it, near a body standing at `feet`. Null when it stands on something else than the land (a
 * rock, a bridge): the feet then share its level. A foothold over a cliff edge stays within a leg's reach.
 */
export function walkGround(field: LandscapeField | null, feet: THREE.Vector3): { height(x: number, z: number): number; normal(x: number, z: number): THREE.Vector3 } | null {
  if (!field || Math.abs(sampleHeight(field, feet.x, feet.z) - feet.y) > 0.35) return null;
  const reach = 0.6;
  const within = (x: number, z: number) => Math.abs(sampleHeight(field, x, z) - feet.y) < reach;
  return {
    height: (x, z) => Math.max(feet.y - reach, Math.min(feet.y + reach, sampleHeight(field, x, z))),
    normal: (x, z) => {
      if (!within(x, z)) return LEVEL;
      const n = sampleNormal(field, x, z);
      const lean = n.angleTo(LEVEL);
      return lean > STEEPEST ? LEVEL.clone().lerp(n, STEEPEST / lean).normalize() : n;
    },
  };
}

export const vec = (value: unknown, fallback = new THREE.Vector3()): THREE.Vector3 => asVector3(value, fallback).clone();

/** A path drawn with Tsuji's curves, instead of a list of points. */
export const CURVE_INPUT = { id: "curve", label: "Path (Curve)", type: "curve" as const };
export function curvePath(value: unknown): THREE.Vector3[] | null {
  const curve = Array.isArray(value) ? value[0] : value;
  if (!(curve instanceof THREE.Curve)) return null;
  const points = (curve as THREE.Curve<THREE.Vector3>).getSpacedPoints(Math.max(4, Math.min(64, Math.round(curve.getLength() / 2))));
  return points.every((p) => Number.isFinite(p.x + p.y + p.z)) ? points : null;
}
export const pathKey = (points: readonly THREE.Vector3[]) => points.map((p) => `${p.x.toFixed(2)} ${p.y.toFixed(2)} ${p.z.toFixed(2)}`).join();

/* What a game node needs it finds by itself (autoWiring.ts); a wire is for when it should use another one. */
export const LANDSCAPE_INPUT = { id: "landscape", label: "Landscape", type: "any" as const, auto: "landscape" };
export const ATMOSPHERE_INPUT = { id: "atmosphere", label: "Sky", type: "any" as const, auto: "atmosphere" };
export const PULSE_INPUT = { id: "pulse", label: "Echo", type: "any" as const, auto: "pulse", autoLate: true };
export const playerInput = (id: string, label: string) => ({ id, label, type: "vector" as const, auto: "player" });

/** Shoves waiting for the player: a geyser, a spring. Whoever walks takes them on its next step. */
const pushes: THREE.Vector3[] = [];
export function pushPlayer(v: THREE.Vector3): void {
  if (pushes.length < 8) pushes.push(v.clone());
}
export function takePushes(): THREE.Vector3 | undefined {
  if (pushes.length === 0) return undefined;
  const sum = new THREE.Vector3();
  for (const p of pushes.splice(0)) sum.add(p);
  return sum;
}

/** The game is being played, not laid out: false in an editor where Play was never pressed. */
export const isRunning = (ctx: Pick<EvalContext, "simulationRun">): boolean => ctx.simulationRun !== false;
