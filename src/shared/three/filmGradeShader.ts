/** One pass for the whole look of the picture — see the Film Grade node. Works on linear light, before the output transform. */
export const FilmGradeShader = {
  name: "FilmGradeShader",
  uniforms: {
    tDiffuse: { value: null },
    exposure: { value: 1 }, contrast: { value: 1 }, saturation: { value: 1 }, warmth: { value: 0 }, vignette: { value: 0 }, frost: { value: 0 },
    grain: { value: 0 }, filmic: { value: 1 }, time: { value: 0 }, aspect: { value: 1.78 },
  },
  vertexShader: /* glsl */ `
varying vec2 vUv;
void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
  fragmentShader: /* glsl */ `
varying vec2 vUv; uniform sampler2D tDiffuse; uniform float exposure; uniform float contrast; uniform float saturation; uniform float warmth;
uniform float vignette; uniform float frost; uniform float grain; uniform float filmic; uniform float time; uniform float aspect;
float h2(vec2 p){ vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float vn(vec2 p){ vec2 i = floor(p); vec2 f = fract(p); f = f*f*(3.0-2.0*f); return mix(mix(h2(i), h2(i+vec2(1.0,0.0)), f.x), mix(h2(i+vec2(0.0,1.0)), h2(i+vec2(1.0,1.0)), f.x), f.y); }
// Narkowicz's fit of the ACES curve: highlights fold over instead of clipping.
vec3 aces(vec3 x){ return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
void main(){
  vec2 uv = vUv;
  vec2 q = (uv - 0.5) * vec2(aspect, 1.0);
  float edge = length(q) / length(vec2(aspect, 1.0) * 0.5);
  float ice = 0.0;
  if (frost > 0.001) {
    // Feathers of ice growing in from the corners.
    float f = vn(q * 7.0) * 0.5 + vn(q * 19.0 + 3.0) * 0.3 + vn(q * 47.0) * 0.2;
    float needles = pow(1.0 - abs(vn(q * vec2(23.0, 31.0)) * 2.0 - 1.0), 5.0);
    ice = smoothstep(1.12 - frost * 0.85, 1.3 - frost * 0.55, edge + (f - 0.5) * 0.55 + needles * 0.12);
    uv += (vec2(vn(q * 26.0), vn(q * 26.0 + 9.0)) - 0.5) * 0.03 * ice;
  }
  vec3 c = texture2D(tDiffuse, uv).rgb * exposure;
  c = mix(c, vec3(0.72, 0.84, 0.95) * (0.75 + 0.35 * vn(q * 60.0)), ice * 0.7);
  c *= vec3(1.0 + warmth * 0.16, 1.0 + warmth * 0.02, 1.0 - warmth * 0.18);
  c = max(mix(vec3(0.18), c, contrast), 0.0);
  if (filmic > 0.5) c = aces(c * 0.92);
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = max(mix(vec3(l), c, saturation), 0.0);
  c *= 1.0 - vignette * smoothstep(0.45, 1.08, edge);
  c += (h2(gl_FragCoord.xy + fract(time) * 61.0) - 0.5) * grain * (0.35 + sqrt(l));
  gl_FragColor = vec4(max(c, 0.0), 1.0);
}`,
};
