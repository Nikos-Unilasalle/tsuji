import * as THREE from "three";

/**
 * Drawing an implicit surface by raymarching inside a three.js material —
 * the generic half of the Metaballs raymarched display, shared with the SDF
 * nodes (docs/sdf-csg-plan.md, phase 2).
 *
 * The object's geometry is a proxy box around the surface, drawn from inside
 * out (BackSide) so the camera may sit inside it. Its own material — standard,
 * physical, basic, whatever the node made — is patched so each fragment of the
 * box marches a ray through the field and shades the hit as if it were the
 * surface itself:
 *
 *   - discard on a miss, gl_FragDepth from the hit (so it intersects other
 *     geometry correctly);
 *   - the varyings the lighting code reads (vViewPosition, vNormal, the
 *     shadow coordinates, …) turned into plain globals and recomputed from
 *     the hit, so PBR, environment and received shadows all see the real
 *     surface;
 *   - custom depth / distance materials marching the same field, so it casts
 *     the right shadow too.
 *
 * What is marched is the client's business: a RaymarchField brings the GLSL
 * that defines `bool <prefix>Trace( out vec3 hit, out vec3 normal, out vec3 rgb )`
 * (local-space hit, normal and colour) and the uniforms it reads. The prefix
 * names every symbol this module injects, so two clients never collide and
 * each keeps the names its tests know:
 *
 *   varying v<Prefix>World          world position of the box fragment
 *   <PREFIX>_SHADOW_PASS            defined in the depth / distance passes
 *   <prefix>Ray( ro, rd, tFar )     the fragment's ray in object-local space,
 *                                   tFar = where it leaves through this fragment
 *   <prefix>WorldHit, …Normal, …Clip, <prefix>Color   in main(), after the trace
 *
 * The field's `key` names its GLSL: a program is only recompiled when the key
 * changes, never when the uniforms do.
 */

export interface RaymarchField {
  /** Lower-case identifier prefix, e.g. "blob" or "sdf". */
  prefix: string;
  /** Defines `<prefix>Trace`; may read the symbols listed above. */
  glsl: string;
  /** A GLSL bool expression: when true the hit colour multiplies the material colour. */
  colors: string;
  /** Changes whenever `glsl` does. */
  key: string;
}

export type RaymarchUniforms = Record<string, THREE.IUniform>;

export interface RaymarchState<U extends RaymarchUniforms = RaymarchUniforms> {
  /** Distinguishes states in program cache keys: a program compiled for one state's uniforms is never reused for another's. */
  id: number;
  uniforms: U;
  field: RaymarchField;
  depthMaterial: THREE.MeshDepthMaterial;
  distanceMaterial: THREE.MeshDistanceMaterial;
}

let nextStateId = 1;

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function shadowKey(state: RaymarchState): string {
  return `tsuji-${state.field.prefix}-raymarch#${state.id}${state.field.key ? `:${state.field.key}` : ""}`;
}

export function createRaymarchState<U extends RaymarchUniforms>(uniforms: U, field: RaymarchField): RaymarchState<U> {
  const depthMaterial = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  const distanceMaterial = new THREE.MeshDistanceMaterial();
  const state: RaymarchState<U> = { id: nextStateId++, uniforms, field, depthMaterial, distanceMaterial };
  for (const material of [depthMaterial, distanceMaterial]) {
    material.side = THREE.BackSide;
    material.onBeforeCompile = (shader) => patchShader(shader, state, true);
    material.customProgramCacheKey = () => shadowKey(state);
  }
  return state;
}

/**
 * Swaps the field's GLSL. A no-op when the key is unchanged; otherwise the
 * shadow materials recompile, and bound materials do on their next
 * bindRaymarch call.
 */
export function setRaymarchField(state: RaymarchState, field: RaymarchField): void {
  if (field.key === state.field.key && field.prefix === state.field.prefix) return;
  state.field = field;
  state.depthMaterial.needsUpdate = true;
  state.distanceMaterial.needsUpdate = true;
}

/** Frees the shadow materials (the uniforms belong to the client, which disposes its textures). */
export function disposeRaymarchMaterials(state: RaymarchState): void {
  state.depthMaterial.dispose();
  state.distanceMaterial.dispose();
}

const PREV_HOOK = Symbol("tsuji-raymarch-prev");
interface Binding {
  hook: THREE.Material["onBeforeCompile"];
  state: RaymarchState;
  active: boolean;
  key: string;
  prev: { onBeforeCompile: THREE.Material["onBeforeCompile"]; key: THREE.Material["customProgramCacheKey"] };
}
interface Patched {
  [PREV_HOOK]?: Binding;
}

/**
 * Binds `material` to a raymarch state, on top of whatever onBeforeCompile it
 * already has (triplanar). `active` raymarches; inactive only *carries* the
 * state's uniforms, with the shader untouched.
 *
 * Why carry them at all: three keeps every program a material has used, and
 * going back to one already compiled skips onBeforeCompile and keeps the
 * uniforms object of whichever program was compiled *last*. Raymarch → mesh →
 * raymarch would then draw the raymarch program with the mesh program's
 * uniforms — no element texture, count 0, every fragment discarded. Making
 * every program of the material carry the same uniforms closes that.
 *
 * Cheap to call every frame: it only reinstalls itself when the state, the
 * mode or the field's key changed, or something else replaced the hook.
 */
export function bindRaymarch(material: THREE.Material, state: RaymarchState, active: boolean): void {
  const m = material as THREE.Material & Patched;
  const current = m[PREV_HOOK];
  if (current && m.onBeforeCompile === current.hook) {
    if (current.state === state && current.active === active && current.key === state.field.key) return;
    unbindRaymarch(m);
  }
  const prev = { onBeforeCompile: m.onBeforeCompile, key: m.customProgramCacheKey };
  const hook: THREE.Material["onBeforeCompile"] = function (this: THREE.Material, shader, renderer) {
    prev.onBeforeCompile.call(this, shader, renderer);
    if (active) patchShader(shader, state);
    else Object.assign(shader.uniforms, state.uniforms);
  };
  m[PREV_HOOK] = { hook, state, active, key: state.field.key, prev };
  m.onBeforeCompile = hook;
  const fieldKey = state.field.key ? `:${state.field.key}` : "";
  const suffix = `|tsuji-${state.field.prefix}-${active ? "raymarch" : "uniforms"}#${state.id}${active ? fieldKey : ""}`;
  m.customProgramCacheKey = function (this: THREE.Material) {
    // The default key is onBeforeCompile's source — ours, not what was there; ask for it as it was.
    const base = prev.key === THREE.Material.prototype.customProgramCacheKey ? prev.onBeforeCompile.toString() : prev.key.call(this);
    return `${base}${suffix}`;
  };
  m.needsUpdate = true;
}

/** Takes the binding off entirely (no-op on a material never bound). */
export function unbindRaymarch(material: THREE.Material): void {
  const m = material as THREE.Material & Patched;
  const current = m[PREV_HOOK];
  if (!current) return;
  if (m.onBeforeCompile === current.hook) {
    m.onBeforeCompile = current.prev.onBeforeCompile;
    m.customProgramCacheKey = current.prev.key;
  }
  delete m[PREV_HOOK];
  m.needsUpdate = true;
}

export function isRaymarchEnabled(material: THREE.Material): boolean {
  const current = (material as THREE.Material & Patched)[PREV_HOOK];
  return !!current && current.active && material.onBeforeCompile === current.hook;
}

// ---------------------------------------------------------------- proxy box

const unitBox = new THREE.BoxGeometry(1, 1, 1);

/**
 * Rewrites `geometry` in place as the proxy box for `box` (object-local), or
 * as nothing when `box` is null. In place, so the mesh keeps its geometry
 * object and downstream identity checks hold.
 */
export function writeProxyBox(geometry: THREE.BufferGeometry, box: THREE.Box3 | null): void {
  if (box && !box.isEmpty()) {
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const position = (unitBox.getAttribute("position").array as Float32Array).slice();
    for (let i = 0; i < position.length; i += 3) {
      position[i] = position[i] * size.x + center.x;
      position[i + 1] = position[i + 1] * size.y + center.y;
      position[i + 2] = position[i + 2] * size.z + center.z;
    }
    geometry.setAttribute("position", new THREE.BufferAttribute(position, 3));
    geometry.setAttribute("normal", new THREE.BufferAttribute((unitBox.getAttribute("normal").array as Float32Array).slice(), 3));
    geometry.setAttribute("uv", new THREE.BufferAttribute((unitBox.getAttribute("uv").array as Float32Array).slice(), 2));
    geometry.setIndex(new THREE.BufferAttribute(new Uint32Array(unitBox.getIndex()!.array), 1));
    geometry.setDrawRange(0, unitBox.getIndex()!.count);
    (geometry.boundingBox ??= new THREE.Box3()).copy(box);
    box.getBoundingSphere((geometry.boundingSphere ??= new THREE.Sphere()));
  } else {
    geometry.setAttribute("position", new THREE.BufferAttribute(new Float32Array(0), 3));
    geometry.setAttribute("normal", new THREE.BufferAttribute(new Float32Array(0), 3));
    geometry.setAttribute("uv", new THREE.BufferAttribute(new Float32Array(0), 2));
    geometry.setIndex(null);
    geometry.setDrawRange(0, 0);
    geometry.computeBoundingBox();
    geometry.computeBoundingSphere();
  }
  geometry.deleteAttribute("color");
}

// ---------------------------------------------------------------- shader patch

/** Varyings the patched fragment recomputes from the hit, when the shader has them. */
const RECOMPUTED = ["vViewPosition", "vNormal", "vWorldPosition", "vHighPrecisionZW", "vTriPos", "vTriNormal"];
const SHADOW_COORDS = ["vDirectionalShadowCoord", "vSpotLightCoord", "vPointShadowCoord"];

/** `shadowPass`: depth / distance materials only need where the ray hits — no normal, no colour. */
function patchShader(shader: THREE.WebGLProgramParametersWithUniforms, state: RaymarchState, shadowPass = false): void {
  const { prefix: p, glsl, colors } = state.field;
  const P = cap(p);
  Object.assign(shader.uniforms, state.uniforms);
  shader.vertexShader = shader.vertexShader
    .replace("#include <common>", `#include <common>\nvarying vec3 v${P}World;`)
    .replace("#include <project_vertex>", `#include <project_vertex>\nv${P}World = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;`);

  // Inline the chunks that declare varyings we need as globals.
  let fragment = shader.fragmentShader
    .replace("#include <normal_pars_fragment>", THREE.ShaderChunk.normal_pars_fragment)
    .replace("#include <shadowmap_pars_fragment>", THREE.ShaderChunk.shadowmap_pars_fragment);
  const present: string[] = [];
  for (const name of [...RECOMPUTED, ...SHADOW_COORDS]) {
    const declaration = new RegExp(`varying\\s+(\\w+)\\s+${name}\\b`, "g");
    if (declaration.test(fragment)) {
      fragment = fragment.replace(declaration, `$1 ${name}`);
      present.push(name);
    }
  }
  const has = (name: string) => present.includes(name);
  const assign: string[] = [];
  if (has("vViewPosition")) assign.push(`vViewPosition = - ${p}View.xyz;`);
  if (has("vNormal")) assign.push(`vNormal = normalize( ( viewMatrix * vec4( ${p}WorldNormal, 0.0 ) ).xyz );`);
  if (has("vWorldPosition")) assign.push(`vWorldPosition = ${p}WorldHit;`);
  if (has("vHighPrecisionZW")) assign.push(`vHighPrecisionZW = ${p}Clip.zw;`);
  if (has("vTriPos")) assign.push(`vTriPos = ${p}LocalHit;`);
  if (has("vTriNormal")) assign.push(`vTriNormal = ${p}LocalNormal;`);
  if (has("vDirectionalShadowCoord")) assign.push(dirShadowCoords(p));
  if (has("vSpotLightCoord")) assign.push(spotShadowCoords(p));
  if (has("vPointShadowCoord")) assign.push(pointShadowCoords(p));

  const shadowUniforms = has("vDirectionalShadowCoord") || has("vSpotLightCoord") || has("vPointShadowCoord") ? SHADOW_UNIFORMS : "";
  fragment = fragment.replace("#include <common>", `#include <common>\n${shadowPass ? `#define ${p.toUpperCase()}_SHADOW_PASS\n` : ""}${shadowUniforms}\n${rayGlsl(p)}\n${glsl}`);
  fragment = fragment.replace(
    /void\s+main\s*\(\s*\)\s*\{/,
    `void main() {
	vec3 ${p}LocalHit;
	vec3 ${p}LocalNormal;
	vec3 ${p}Color;
	if ( ! ${p}Trace( ${p}LocalHit, ${p}LocalNormal, ${p}Color ) ) discard;
	vec3 ${p}WorldHit = ( modelMatrix * vec4( ${p}LocalHit, 1.0 ) ).xyz;
	vec3 ${p}WorldNormal = normalize( transpose( inverse( mat3( modelMatrix ) ) ) * ${p}LocalNormal );
	vec4 ${p}View = viewMatrix * vec4( ${p}WorldHit, 1.0 );
	vec4 ${p}Clip = projectionMatrix * ${p}View;
	gl_FragDepth = clamp( 0.5 * ${p}Clip.z / ${p}Clip.w + 0.5, 0.0, 1.0 );
	${assign.join("\n\t")}
`,
  );
  fragment = fragment.replace("#include <color_fragment>", `#include <color_fragment>\n\tif ( ${colors} ) diffuseColor.rgb *= ${p}Color;`);
  shader.fragmentShader = fragment;
}

/** The varying, the matrices three only declares in the vertex stage, and the fragment's ray. */
function rayGlsl(p: string): string {
  const P = cap(p);
  return /* glsl */ `
varying vec3 v${P}World;
// three only declares these in the vertex stage; it fills them for the fragment too once declared.
uniform mat4 modelMatrix;
uniform mat4 projectionMatrix;

// This fragment's ray in object-local space (rd normalised there) and the
// parameter where it leaves the proxy box through this very fragment: nothing
// behind that is ours to draw.
void ${p}Ray( out vec3 ro, out vec3 rd, out float tFar ) {
	mat4 worldToLocal = inverse( modelMatrix );
	// Camera in world space, from the view matrix alone (cameraPosition is not
	// set for every material — the shadow passes' depth / distance ones).
	mat3 viewRot = mat3( viewMatrix );
	vec3 camWorld = - transpose( viewRot ) * viewMatrix[ 3 ].xyz;
	bool ortho = projectionMatrix[ 2 ][ 3 ] == 0.0;
	vec3 forward = - vec3( viewMatrix[ 0 ][ 2 ], viewMatrix[ 1 ][ 2 ], viewMatrix[ 2 ][ 2 ] );
	vec3 rdWorld = ortho ? forward : normalize( v${P}World - camWorld );
	vec3 roWorld = ortho ? v${P}World - forward * dot( v${P}World - camWorld, forward ) : camWorld;
	ro = ( worldToLocal * vec4( roWorld, 1.0 ) ).xyz;
	rd = normalize( ( worldToLocal * vec4( rdWorld, 0.0 ) ).xyz );
	tFar = dot( ( worldToLocal * vec4( v${P}World, 1.0 ) ).xyz - ro, rd ) + 1e-4;
}

// Ray / box slab test: (tNear, tFar), tNear > tFar on a miss.
vec2 ${p}Slab( vec3 ro, vec3 inv, vec3 lo, vec3 hi ) {
	vec3 t0 = ( lo - ro ) * inv;
	vec3 t1 = ( hi - ro ) * inv;
	vec3 tmin = min( t0, t1 );
	vec3 tmax = max( t0, t1 );
	return vec2( max( max( tmin.x, tmin.y ), tmin.z ), min( min( tmax.x, tmax.y ), tmax.z ) );
}
`;
}

const SHADOW_UNIFORMS = /* glsl */ `
#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
	uniform mat4 directionalShadowMatrix[ NUM_DIR_LIGHT_SHADOWS ];
#endif
#if defined( USE_SHADOWMAP ) && NUM_POINT_LIGHT_SHADOWS > 0
	uniform mat4 pointShadowMatrix[ NUM_POINT_LIGHT_SHADOWS ];
#endif
#if NUM_SPOT_LIGHT_COORDS > 0
	uniform mat4 spotLightMatrix[ NUM_SPOT_LIGHT_COORDS ];
#endif
`;

const dirShadowCoords = (p: string) => /* glsl */ `
	#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0
	for ( int i = 0; i < NUM_DIR_LIGHT_SHADOWS; i ++ ) {
		vDirectionalShadowCoord[ i ] = directionalShadowMatrix[ i ] * vec4( ${p}WorldHit + ${p}WorldNormal * directionalLightShadows[ i ].shadowNormalBias, 1.0 );
	}
	#endif`;

const pointShadowCoords = (p: string) => /* glsl */ `
	#if defined( USE_SHADOWMAP ) && NUM_POINT_LIGHT_SHADOWS > 0
	for ( int i = 0; i < NUM_POINT_LIGHT_SHADOWS; i ++ ) {
		vPointShadowCoord[ i ] = pointShadowMatrix[ i ] * vec4( ${p}WorldHit + ${p}WorldNormal * pointLightShadows[ i ].shadowNormalBias, 1.0 );
	}
	#endif`;

const spotShadowCoords = (p: string) => /* glsl */ `
	#if NUM_SPOT_LIGHT_COORDS > 0
	for ( int i = 0; i < NUM_SPOT_LIGHT_COORDS; i ++ ) {
		vSpotLightCoord[ i ] = spotLightMatrix[ i ] * vec4( ${p}WorldHit, 1.0 );
	}
	#endif`;
