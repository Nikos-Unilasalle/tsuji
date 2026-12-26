import * as THREE from "three";
import { Atmosphere } from "./atmosphere";

/** What every hand-written game shader needs to agree with the sky: its light, its colours, the scene's fog. */
export const AIR_PARS_GLSL = /* glsl */ `
uniform vec3 uLightDir; uniform vec3 uLightColor; uniform vec3 uHemiSky; uniform vec3 uHemiGround; uniform vec3 uZenith; uniform vec3 uHorizon; uniform float uTime;
#ifdef USE_FOG
uniform vec3 fogColor;
#ifdef FOG_EXP2
uniform float fogDensity;
#else
uniform float fogNear; uniform float fogFar;
#endif
#endif
float airFog(float depth){
  #ifdef USE_FOG
    #ifdef FOG_EXP2
      return 1.0 - exp(-fogDensity * fogDensity * depth * depth);
    #else
      return smoothstep(fogNear, fogFar, depth);
    #endif
  #else
    return 0.0;
  #endif
}
vec3 airMix(vec3 c, float depth){
  #ifdef USE_FOG
    return mix(c, fogColor, airFog(depth));
  #else
    return c;
  #endif
}
// Light falling on a surface facing up, the same sum Lambert makes (irradiance over pi).
vec3 airLight(float direct){ return (uHemiSky * 0.85 + uHemiGround * 0.15 + uLightColor * direct) * 0.3183; }
`;

export function airUniforms(): Record<string, { value: unknown }> {
  return {
    uLightDir: { value: new THREE.Vector3(0, 1, 0) },
    uLightColor: { value: new THREE.Color() },
    uHemiSky: { value: new THREE.Color() },
    uHemiGround: { value: new THREE.Color() },
    uZenith: { value: new THREE.Color() },
    uHorizon: { value: new THREE.Color() },
    uTime: { value: 0 },
    fogColor: { value: new THREE.Color() },
    fogDensity: { value: 0 },
    fogNear: { value: 1 },
    fogFar: { value: 1000 },
  };
}

export function setAirUniforms(u: Record<string, { value: unknown }>, atm: Atmosphere, time: number): void {
  (u.uLightDir.value as THREE.Vector3).copy(atm.lightDir);
  (u.uLightColor.value as THREE.Color).copy(atm.lightColor).multiplyScalar(atm.lightIntensity);
  (u.uHemiSky.value as THREE.Color).copy(atm.hemiSky).multiplyScalar(atm.hemiIntensity);
  (u.uHemiGround.value as THREE.Color).copy(atm.hemiGround).multiplyScalar(atm.hemiIntensity);
  (u.uZenith.value as THREE.Color).copy(atm.zenith);
  (u.uHorizon.value as THREE.Color).copy(atm.horizon);
  u.uTime.value = time;
}

export const FRAGMENT_END = /* glsl */ `
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
`;
