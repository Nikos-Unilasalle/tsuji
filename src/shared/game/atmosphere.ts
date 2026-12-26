import * as THREE from "three";
import { smoothstep } from "./noise";

/**
 * The state of the air for one frame: where the sun is, what colour everything takes. The Sky node works it out from
 * the hour and the weather, and hands it to whatever has to agree with the sky — water, grass, plumes, the fog.
 */
export interface Atmosphere {
  isAtmosphere: true;
  /** Unit vector toward the light that casts shadows: the sun, or the moon at night. */
  lightDir: THREE.Vector3;
  /** Unit vector toward the sun itself, even below the horizon. */
  sunDir: THREE.Vector3;
  lightColor: THREE.Color;
  lightIntensity: number;
  zenith: THREE.Color;
  horizon: THREE.Color;
  fog: THREE.Color;
  fogDensity: number;
  hemiSky: THREE.Color;
  hemiGround: THREE.Color;
  hemiIntensity: number;
  /** 0 by day, 1 at night. */
  night: number;
  overcast: number;
}

interface SkyStop {
  /** Sun elevation, degrees. */
  e: number;
  zenith: string;
  horizon: string;
  light: string;
  intensity: number;
  hemi: string;
  ground: string;
  hemiIntensity: number;
}

const STOPS: SkyStop[] = [
  { e: -20, zenith: "#050a18", horizon: "#12233c", light: "#a9c4ff", intensity: 1.5, hemi: "#4a6aa6", ground: "#1c2638", hemiIntensity: 3.0 },
  { e: -8, zenith: "#0f1c40", horizon: "#3c4a74", light: "#9fb6f0", intensity: 1.0, hemi: "#5a76b2", ground: "#262b40", hemiIntensity: 3.2 },
  { e: -3, zenith: "#1f3365", horizon: "#b5788a", light: "#ff9c7a", intensity: 0.05, hemi: "#7f8dbe", ground: "#3d3440", hemiIntensity: 2.5 },
  { e: 2, zenith: "#35568f", horizon: "#f2a26d", light: "#ff9a58", intensity: 2.3, hemi: "#94a1cc", ground: "#54403a", hemiIntensity: 1.8 },
  { e: 10, zenith: "#4577b4", horizon: "#f1cfa4", light: "#ffcf98", intensity: 3.5, hemi: "#a7bfe0", ground: "#5b4c3e", hemiIntensity: 1.7 },
  { e: 30, zenith: "#3a78c2", horizon: "#c4dcec", light: "#fff2dc", intensity: 4.1, hemi: "#b7d3f0", ground: "#66594a", hemiIntensity: 1.7 },
  { e: 70, zenith: "#2f6fc0", horizon: "#bfdcf0", light: "#fffaf0", intensity: 4.4, hemi: "#bcd9f5", ground: "#6b5f50", hemiIntensity: 1.8 },
];

const parsed = STOPS.map((s) => ({
  ...s,
  zenithC: new THREE.Color(s.zenith),
  horizonC: new THREE.Color(s.horizon),
  lightC: new THREE.Color(s.light),
  hemiC: new THREE.Color(s.hemi),
  groundC: new THREE.Color(s.ground),
}));

export function createAtmosphere(): Atmosphere {
  return {
    isAtmosphere: true,
    lightDir: new THREE.Vector3(0.4, 0.7, 0.3).normalize(),
    sunDir: new THREE.Vector3(0.4, 0.7, 0.3).normalize(),
    lightColor: new THREE.Color(1, 1, 1),
    lightIntensity: 3,
    zenith: new THREE.Color("#3a78c2"),
    horizon: new THREE.Color("#c4dcec"),
    fog: new THREE.Color("#c4dcec"),
    fogDensity: 0.003,
    hemiSky: new THREE.Color("#b7d3f0"),
    hemiGround: new THREE.Color("#66594a"),
    hemiIntensity: 1.7,
    night: 0,
    overcast: 0,
  };
}

export const DEFAULT_ATMOSPHERE = createAtmosphere();

export function asAtmosphere(value: unknown): Atmosphere {
  return value && typeof value === "object" && (value as Atmosphere).isAtmosphere === true ? (value as Atmosphere) : DEFAULT_ATMOSPHERE;
}

/** Cosine of the hour angle at which the sun meets the horizon. */
const SUNSET = -0.38;

/** Sun direction for an hour of the day; `noonElevation` is how high it gets, `azimuth` turns where it rises. */
export function sunDirection(hour: number, noonElevation: number, azimuth: number, out: THREE.Vector3): THREE.Vector3 {
  const a = ((hour - 12) / 24) * Math.PI * 2;
  // Northern days: the sun sets late, around half past seven, and never sinks far — hours of dusk rather than a night.
  const c = Math.cos(a);
  const elevation = THREE.MathUtils.degToRad(c >= SUNSET ? ((c - SUNSET) / (1 - SUNSET)) * noonElevation : ((c - SUNSET) / (1 + SUNSET)) * 18);
  const az = a + azimuth;
  return out.set(-Math.sin(az) * Math.cos(elevation), Math.sin(elevation), Math.cos(az) * Math.cos(elevation)).normalize();
}

const _grey = new THREE.Color();

export interface AtmosphereInput {
  hour: number;
  noonElevation: number;
  azimuth: number;
  overcast: number;
  mist: number;
  clearDensity: number;
  mistDensity: number;
  tint: THREE.Color;
  tintAmount: number;
}

export function updateAtmosphere(atm: Atmosphere, input: AtmosphereInput): Atmosphere {
  sunDirection(input.hour, input.noonElevation, input.azimuth, atm.sunDir);
  const elevation = THREE.MathUtils.radToDeg(Math.asin(atm.sunDir.y));

  let i = 0;
  while (i < parsed.length - 2 && elevation > parsed[i + 1].e) i++;
  const a = parsed[i];
  const b = parsed[i + 1];
  const t = Math.max(0, Math.min(1, (elevation - a.e) / (b.e - a.e)));

  atm.zenith.copy(a.zenithC).lerp(b.zenithC, t);
  atm.horizon.copy(a.horizonC).lerp(b.horizonC, t);
  atm.lightColor.copy(a.lightC).lerp(b.lightC, t);
  atm.hemiSky.copy(a.hemiC).lerp(b.hemiC, t);
  atm.hemiGround.copy(a.groundC).lerp(b.groundC, t);
  atm.lightIntensity = a.intensity + (b.intensity - a.intensity) * t;
  atm.hemiIntensity = a.hemiIntensity + (b.hemiIntensity - a.hemiIntensity) * t;
  atm.night = 1 - smoothstep(-12, 0, elevation);

  // Below the horizon the moon takes over, opposite the sun and never too low. The two swap where both are dark.
  if (elevation > -3) {
    atm.lightDir.copy(atm.sunDir);
    if (atm.lightDir.y < 0.06) atm.lightDir.setY(0.06).normalize();
  } else {
    atm.lightDir.set(-atm.sunDir.x, 0.62, -atm.sunDir.z).normalize();
  }

  const o = Math.max(0, Math.min(1, input.overcast));
  atm.overcast = o;
  const greyOf = (c: THREE.Color, k: number, lift: number) => {
    const l = (c.r * 0.3 + c.g * 0.5 + c.b * 0.2) * lift;
    c.lerp(_grey.setRGB(l * 0.96, l, l * 1.06), k);
  };
  greyOf(atm.zenith, o * 0.85, 1.9);
  greyOf(atm.horizon, o * 0.8, 0.92);
  greyOf(atm.lightColor, o * 0.6, 1);
  greyOf(atm.hemiSky, o * 0.6, 1);
  atm.lightIntensity *= 1 - 0.82 * o;
  // Snow light, moon behind the cloud: an overcast night is flat, not black.
  atm.hemiIntensity *= 1 + (0.25 + 0.85 * atm.night) * o;

  const mist = Math.max(0, Math.min(1, input.mist));
  if (input.tintAmount > 0) {
    atm.horizon.lerp(input.tint, input.tintAmount * 0.7);
    atm.hemiSky.lerp(input.tint, input.tintAmount * 0.3);
  }
  atm.fog.copy(atm.horizon).lerp(atm.zenith, 0.12);
  // Exponential in the slider: most of the useful range is thin.
  atm.fogDensity = input.clearDensity * Math.pow(Math.max(1, input.mistDensity / Math.max(1e-6, input.clearDensity)), mist);
  return atm;
}
