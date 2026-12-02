import * as THREE from "three";
import {
  compileSdfTree,
  OPC_SHAPE,
  SDF_RECORD,
  SDF_SHAPES,
  SDF_TREE_OPS,
  sdfTreeBounds,
  type SdfProgram,
  type SdfTree,
} from "../graph/mesh/sdfTree";
import { createRaymarchState, disposeRaymarchMaterials, setRaymarchField, type RaymarchField, type RaymarchState } from "./raymarchMaterial";

/**
 * GPU display of an analytic SDF tree (docs/sdf-csg-plan.md, phase 2): the
 * tree's program (mesh/sdfTree.ts) becomes GLSL for raymarchMaterial.ts.
 *
 * Split along the program's two keys:
 *
 *   - the *shape* of the program (which primitive, which operator, in which
 *     order — `topologyKey`) is unrolled into straight-line GLSL, so each
 *     record calls its primitive directly with no branching;
 *   - every *value* (matrices, sizes, roundings, blends, colours) is read
 *     from a float texture, one row per record, 6 RGBA texels — the program's
 *     24 floats as they are.
 *
 * Moving or resizing a shape, or changing a blend, only re-uploads the
 * texture; adding a shape or changing an operator recompiles.
 *
 * The march is sphere tracing: the field never overestimates the distance
 * (mesh/sdfTree.test.ts checks it is 1-Lipschitz), so stepping by it never
 * crosses the surface.
 */

/** Records past this fall back to the mesh display: straight-line GLSL grows with the program. */
export const MAX_RAYMARCH_RECORDS = 256;
const TEXELS = SDF_RECORD / 4;

export interface SdfUniforms {
  [name: string]: THREE.IUniform;
  uSdfTex: { value: THREE.DataTexture };
  uSdfMin: { value: THREE.Vector3 };
  uSdfMax: { value: THREE.Vector3 };
  /** Hit tolerance, in tree units: a small fraction of the bounds' diagonal. */
  uSdfEps: { value: number };
  uSdfColors: { value: boolean };
}

export type SdfRaymarchState = RaymarchState<SdfUniforms>;

function emptyTexture(rows: number): THREE.DataTexture {
  const texture = new THREE.DataTexture(new Float32Array(TEXELS * 4 * rows), TEXELS, rows, THREE.RGBAFormat, THREE.FloatType);
  texture.minFilter = THREE.NearestFilter;
  texture.magFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

const EMPTY_FIELD: RaymarchField = { prefix: "sdf", glsl: "bool sdfTrace( out vec3 hit, out vec3 normal, out vec3 rgb ) { hit = vec3( 0.0 ); normal = vec3( 0.0, 1.0, 0.0 ); rgb = vec3( 1.0 ); return false; }", colors: "uSdfColors", key: "empty" };

export function createSdfRaymarchState(): SdfRaymarchState {
  return createRaymarchState<SdfUniforms>(
    {
      uSdfTex: { value: emptyTexture(1) },
      uSdfMin: { value: new THREE.Vector3() },
      uSdfMax: { value: new THREE.Vector3() },
      uSdfEps: { value: 1e-4 },
      uSdfColors: { value: false },
    },
    EMPTY_FIELD,
  );
}

export function disposeSdfRaymarchState(state: SdfRaymarchState): void {
  state.uniforms.uSdfTex.value.dispose();
  disposeRaymarchMaterials(state);
}

/** The shader key for a program: its shape, never its values. */
export function sdfFieldKey(program: SdfProgram): string {
  return `${program.topologyKey}.${program.count}`;
}

/**
 * Uploads a tree into `state` (recompiling only when its shape changed).
 * Returns the tree-frame box the proxy geometry must cover, or null when
 * there is nothing to draw — an empty tree, or one too big to unroll (the
 * caller then shows the mesh).
 */
export function uploadSdfTree(state: SdfRaymarchState, tree: SdfTree): THREE.Box3 | null {
  const program = compileSdfTree(tree);
  const bounds = sdfTreeBounds(tree);
  if (!bounds || program.count === 0 || program.count > MAX_RAYMARCH_RECORDS) return null;
  const u = state.uniforms;
  let texture = u.uSdfTex.value;
  if (texture.image.height < program.count) {
    texture.dispose();
    let rows = Math.max(8, texture.image.height);
    while (rows < program.count) rows *= 2;
    texture = emptyTexture(rows);
    u.uSdfTex.value = texture;
  }
  (texture.image.data as Float32Array).set(program.records);
  texture.needsUpdate = true;

  const box = new THREE.Box3(new THREE.Vector3(...bounds.min), new THREE.Vector3(...bounds.max));
  const diagonal = Math.max(box.getSize(new THREE.Vector3()).length(), 1e-6);
  // A margin, so a surface lying exactly on the bounds is not clipped by the slab test.
  box.expandByScalar(diagonal * 0.01);
  u.uSdfMin.value.copy(box.min);
  u.uSdfMax.value.copy(box.max);
  u.uSdfEps.value = diagonal * 2e-4;
  u.uSdfColors.value = program.colored;

  const key = sdfFieldKey(program);
  if (state.field.key !== key) setRaymarchField(state, { prefix: "sdf", glsl: sdfFieldGlsl(program), colors: "uSdfColors", key });
  return box;
}

// ---------------------------------------------------------------- GLSL

const SHAPE_FN: Record<(typeof SDF_SHAPES)[number], string> = {
  sphere: "sdfSphere",
  box: "sdfBox",
  cylinder: "sdfCylinder",
  capsule: "sdfCapsule",
  torus: "sdfTorus",
  cone: "sdfCone",
  ellipsoid: "sdfEllipsoid",
};

/** The primitives — mesh/sdfTree.ts's sdShape, one function each. `s` is the size, `rd` the rounding. */
const PRIMITIVES_GLSL = /* glsl */ `
float sdfSphere( vec3 p, vec3 s, float rd ) { return length( p ) - s.x; }
float sdfBox( vec3 p, vec3 s, float rd ) {
	float r = min( rd, min( s.x, min( s.y, s.z ) ) );
	vec3 q = abs( p ) - s + r;
	return length( max( q, 0.0 ) ) + min( max( q.x, max( q.y, q.z ) ), 0.0 ) - r;
}
float sdfCylinder( vec3 p, vec3 s, float rd ) {
	float r = min( rd, min( s.x, s.y ) );
	vec2 d = vec2( length( p.xz ) - s.x + r, abs( p.y ) - s.y + r );
	return min( max( d.x, d.y ), 0.0 ) + length( max( d, 0.0 ) ) - r;
}
float sdfCapsule( vec3 p, vec3 s, float rd ) {
	p.y -= clamp( p.y, - s.y, s.y );
	return length( p ) - s.x;
}
float sdfTorus( vec3 p, vec3 s, float rd ) { return length( vec2( length( p.xz ) - s.x, p.y ) ) - s.y; }
float sdfCone( vec3 p, vec3 s, float rd ) {
	float h = s.y;
	float r1 = s.x;
	float r2 = s.z;
	vec2 q = vec2( length( p.xz ), p.y );
	vec2 k2 = vec2( r2 - r1, 2.0 * h );
	vec2 ca = vec2( q.x - min( q.x, q.y < 0.0 ? r1 : r2 ), abs( q.y ) - h );
	float k2d = dot( k2, k2 );
	float t = k2d > 0.0 ? clamp( dot( vec2( r2, h ) - q, k2 ) / k2d, 0.0, 1.0 ) : 0.0;
	vec2 cb = q - vec2( r2, h ) + k2 * t;
	float sg = ( cb.x < 0.0 && ca.y < 0.0 ) ? - 1.0 : 1.0;
	return sg * sqrt( min( dot( ca, ca ), dot( cb, cb ) ) ) - rd;
}
float sdfEllipsoid( vec3 p, vec3 s, float rd ) {
	vec3 r = max( s, vec3( 1e-6 ) );
	float k0 = length( p / r );
	float k1 = length( p / ( r * r ) );
	return k1 > 1e-12 ? k0 * ( k0 - 1.0 ) / k1 : - min( r.x, min( r.y, r.z ) );
}
`;

/** The body of the field function: the program unrolled onto named stack slots d0…, c0…, h0…. */
function unrolled(program: SdfProgram, colors: boolean): string {
  const lines: string[] = [];
  const { records, count } = program;
  let sp = 0;
  for (let i = 0; i < count; i++) {
    const o = i * SDF_RECORD;
    if (records[o] === OPC_SHAPE) {
      const fn = SHAPE_FN[SDF_SHAPES[records[o + 1]]];
      const s = sp++;
      lines.push(
        `\t{ vec4 a = sdfTx( ${i}, 0 ); vec4 b = sdfTx( ${i}, 1 ); vec4 c = sdfTx( ${i}, 2 ); vec4 e = sdfTx( ${i}, 3 ); vec4 f = sdfTx( ${i}, 4 );`,
        `\t  vec4 hp = vec4( p, 1.0 );`,
        `\t  vec3 q = vec3( dot( vec4( a.z, a.w, b.x, b.y ), hp ), dot( vec4( b.z, b.w, c.x, c.y ), hp ), dot( vec4( c.z, c.w, e.x, e.y ), hp ) );`,
        `\t  d${s} = ${fn}( q, vec3( e.w, f.x, f.y ), f.z ) * e.z;`,
      );
      if (colors) lines.push(`\t  vec4 g = sdfTx( ${i}, 5 ); c${s} = vec3( f.w, g.x, g.y ); h${s} = g.z;`);
      lines.push("\t}");
      continue;
    }
    const op = SDF_TREE_OPS[records[o + 1]];
    const a = sp - 2, b = sp - 1;
    // Every operator is a smooth min of (x, y) with hh = weight of x — see sdfEvaluator.
    const x = op === "union" ? `d${a}` : `- d${a}`;
    const y = op === "intersect" ? `- d${b}` : `d${b}`;
    lines.push(
      `\t{ float k = sdfTx( ${i}, 0 ).z; float x = ${x}; float y = ${y};`,
      `\t  float hh = k > 0.0 ? clamp( 0.5 + 0.5 * ( y - x ) / k, 0.0, 1.0 ) : ( x < y ? 1.0 : 0.0 );`,
      `\t  float d = k > 0.0 ? mix( y, x, hh ) - k * hh * ( 1.0 - hh ) : min( x, y );`,
      `\t  d${a} = ${op === "union" ? "d" : "- d"};`,
    );
    if (colors) lines.push(`\t  if ( h${a} > 0.5 && h${b} > 0.5 ) c${a} = mix( c${b}, c${a}, hh ); else if ( h${b} > 0.5 ) { c${a} = c${b}; h${a} = 1.0; }`);
    lines.push("\t}");
    sp--;
  }
  return lines.join("\n");
}

function slots(depth: number, colors: boolean): string {
  const out: string[] = [];
  for (let i = 0; i < Math.max(1, depth); i++) out.push(colors ? `\tfloat d${i} = 1e10; vec3 c${i} = vec3( 1.0 ); float h${i} = 0.0;` : `\tfloat d${i} = 1e10;`);
  return out.join("\n");
}

/** The whole field GLSL for raymarchMaterial: `sdfMap`, `sdfMapColor` and `sdfTrace`. Exported for tests. */
export function sdfFieldGlsl(program: SdfProgram): string {
  return /* glsl */ `
uniform highp sampler2D uSdfTex;
uniform vec3 uSdfMin;
uniform vec3 uSdfMax;
uniform float uSdfEps;
uniform bool uSdfColors;

#ifdef SDF_SHADOW_PASS
	#define SDF_STEPS 96
#else
	#define SDF_STEPS 160
#endif

vec4 sdfTx( int r, int t ) { return texelFetch( uSdfTex, ivec2( t, r ), 0 ); }
${PRIMITIVES_GLSL}
float sdfMap( vec3 p ) {
${slots(program.depth, false)}
${unrolled(program, false)}
	return d0;
}

float sdfMapColor( vec3 p, out vec3 rgb ) {
${slots(program.depth, true)}
${unrolled(program, true)}
	rgb = h0 > 0.5 ? c0 : vec3( 1.0 );
	return d0;
}

bool sdfTrace( out vec3 hit, out vec3 normal, out vec3 rgb ) {
	hit = vec3( 0.0 );
	normal = vec3( 0.0, 1.0, 0.0 );
	rgb = vec3( 1.0 );
	vec3 ro;
	vec3 rd;
	float tFar;
	sdfRay( ro, rd, tFar );
	vec2 span = sdfSlab( ro, 1.0 / rd, uSdfMin, uSdfMax );
	span.x = max( span.x, 0.0 );
	span.y = min( span.y, tFar );
	if ( span.x >= span.y ) return false;

	float t = span.x;
	bool found = false;
	for ( int i = 0; i < SDF_STEPS; i ++ ) {
		float d = sdfMap( ro + rd * t );
		if ( d < uSdfEps ) { found = true; break; }
		t += d;
		if ( t > span.y ) return false;
	}
	if ( ! found ) return false;
	hit = ro + rd * t;
#ifndef SDF_SHADOW_PASS
	vec2 e = vec2( 1.0, - 1.0 ) * uSdfEps * 2.0;
	normal = normalize(
		e.xyy * sdfMap( hit + e.xyy ) +
		e.yyx * sdfMap( hit + e.yyx ) +
		e.yxy * sdfMap( hit + e.yxy ) +
		e.xxx * sdfMap( hit + e.xxx ) );
	sdfMapColor( hit, rgb );
#endif
	return true;
}
`;
}
