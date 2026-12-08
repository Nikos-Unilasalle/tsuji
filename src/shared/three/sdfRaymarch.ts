import * as THREE from "three";
import type { SdfGrid } from "../graph/mesh/sdfGrid";
import {
  compileSdfTree,
  OPC_COMBINE,
  OPC_GRID,
  OPC_POP,
  OPC_PUSH,
  OPC_SHAPE,
  SDF_DOMAINS,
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
/** Grid leaves a raymarched tree may hold: one 3D texture unit each. */
export const MAX_RAYMARCH_GRIDS = 4;
const TEXELS = SDF_RECORD / 4;

export interface SdfUniforms {
  [name: string]: THREE.IUniform;
  uSdfTex: { value: THREE.DataTexture };
  uSdfMin: { value: THREE.Vector3 };
  uSdfMax: { value: THREE.Vector3 };
  /** Hit tolerance, in tree units: a small fraction of the bounds' diagonal. */
  uSdfEps: { value: number };
  uSdfColors: { value: boolean };
  /** Grid leaves, by slot: half-float 3D textures (a 1³ placeholder where unused). */
  uSdfGrid0: { value: THREE.Data3DTexture };
  uSdfGrid1: { value: THREE.Data3DTexture };
  uSdfGrid2: { value: THREE.Data3DTexture };
  uSdfGrid3: { value: THREE.Data3DTexture };
  /** Per slot: origin xyz, voxel. */
  uSdfGridInfo: { value: THREE.Vector4[] };
}

/** The grids currently uploaded, by slot, so an unchanged grid is not re-sent. */
const uploadedGrids = new WeakMap<SdfUniforms, (SdfGrid | null)[]>();

function gridTexture(grid: SdfGrid | null): THREE.Data3DTexture {
  const [nx, ny, nz] = grid ? grid.dims : [1, 1, 1];
  const data = new Uint16Array(nx * ny * nz);
  if (grid) for (let i = 0; i < data.length; i++) data[i] = THREE.DataUtils.toHalfFloat(grid.values[i]);
  const texture = new THREE.Data3DTexture(data, nx, ny, nz);
  texture.format = THREE.RedFormat;
  texture.type = THREE.HalfFloatType;
  texture.minFilter = THREE.LinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.wrapS = texture.wrapT = texture.wrapR = THREE.ClampToEdgeWrapping;
  texture.unpackAlignment = 1;
  texture.needsUpdate = true;
  return texture;
}

const GRID_UNIFORMS = ["uSdfGrid0", "uSdfGrid1", "uSdfGrid2", "uSdfGrid3"] as const;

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
      uSdfGrid0: { value: gridTexture(null) },
      uSdfGrid1: { value: gridTexture(null) },
      uSdfGrid2: { value: gridTexture(null) },
      uSdfGrid3: { value: gridTexture(null) },
      uSdfGridInfo: { value: [0, 1, 2, 3].map(() => new THREE.Vector4(0, 0, 0, 1)) },
    },
    EMPTY_FIELD,
  );
}

export function disposeSdfRaymarchState(state: SdfRaymarchState): void {
  state.uniforms.uSdfTex.value.dispose();
  for (const name of GRID_UNIFORMS) state.uniforms[name].value.dispose();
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
  if (!bounds || program.count === 0 || program.count > MAX_RAYMARCH_RECORDS || program.grids.length > MAX_RAYMARCH_GRIDS) return null;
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

  const sent = uploadedGrids.get(u) ?? [null, null, null, null];
  program.grids.forEach((grid, slot) => {
    if (sent[slot] === grid) return;
    u[GRID_UNIFORMS[slot]].value.dispose();
    u[GRID_UNIFORMS[slot]].value = gridTexture(grid);
    u.uSdfGridInfo.value[slot].set(grid.origin[0], grid.origin[1], grid.origin[2], grid.voxel);
    sent[slot] = grid;
  });
  uploadedGrids.set(u, sent);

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
  roundCone: "sdfRoundCone",
};

/** The primitives — mesh/sdfTree.ts's sdShape, one function each. `s` is the size, `rd` the rounding. */
const PRIMITIVES_GLSL = /* glsl */ `
float sdfBoxDistance( vec3 q, vec3 lo, vec3 hi ) {
	return length( max( max( lo - q, vec3( 0.0 ) ), q - hi ) );
}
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
float sdfRoundCone( vec3 p, vec3 s, float rd ) {
	vec2 q = vec2( length( p.xz ), p.y + s.y );
	float h = 2.0 * s.y;
	float d = s.x - s.z;
	if ( h <= abs( d ) ) return min( length( q ) - s.x, length( q - vec2( 0.0, h ) ) - s.z );
	float sb = d / h;
	float sa = sqrt( 1.0 - sb * sb );
	float k = dot( q, vec2( - sb, sa ) );
	if ( k < 0.0 ) return length( q ) - s.x;
	if ( k > sa * h ) return length( q - vec2( 0.0, h ) ) - s.z;
	return dot( q, vec2( sa, sb ) ) - s.x;
}
`;

/** The four rows of a record's frame matrix applied to the point `p` (texels a, b, c, e of the record). */
const FRAME = `vec4 hp = vec4( p, 1.0 ); vec3 q = vec3( dot( vec4( a.z, a.w, b.x, b.y ), hp ), dot( vec4( b.z, b.w, c.x, c.y ), hp ), dot( vec4( c.z, c.w, e.x, e.y ), hp ) );`;
const TEXELS_ABCEF = (i: number) => `vec4 a = sdfTx( ${i}, 0 ); vec4 b = sdfTx( ${i}, 1 ); vec4 c = sdfTx( ${i}, 2 ); vec4 e = sdfTx( ${i}, 3 ); vec4 f = sdfTx( ${i}, 4 ); vec4 g = sdfTx( ${i}, 5 );`;

/** The fold a PUSH applies to `q`, per domain (record values in a…g, see compileSdfTree). */
const FOLD: Record<(typeof SDF_DOMAINS)[number], string> = {
  mirror: "if ( e.z < 0.5 ) q.x = f.x * sqrt( q.x * q.x + e.w * e.w ); else if ( e.z < 1.5 ) q.y = f.x * sqrt( q.y * q.y + e.w * e.w ); else q.z = f.x * sqrt( q.z * q.z + e.w * e.w );",
  repeat: "q = vec3( sdfRepeat( q.x, e.z, f.y ), sdfRepeat( q.y, e.w, f.z ), sdfRepeat( q.z, f.x, f.w ) );",
  twist: "{ float an = e.z * q.y; float co = cos( an ); float si = sin( an ); q = vec3( co * q.x - si * q.z, q.y, si * q.x + co * q.z ); }",
  bend: "{ float an = e.z * q.x; float co = cos( an ); float si = sin( an ); q = vec3( co * q.x - si * q.y, si * q.x + co * q.y, q.z ); }",
  shell: "",
  displace: "",
};

/** The body of the field function: the program unrolled onto named stack slots d0…, c0…, h0…, saved points pS0…. */
/**
 * Distance beyond which the field is far from everything (GLSL, per combine
 * blend `gk.z`): 2 % of the tree's diagonal (uSdfEps is 2e-4 of it) plus two
 * blends. Nearer than this, a guard only skips when that is exact. Far, the
 * smooth unions of what is left can lower the field by a few blends at most,
 * and with this margin that never reaches the hit tolerance near a surface.
 */
export const SDF_GUARD_FAR = "( uSdfEps * 100.0 + 2.0 * gk.z )";

/**
 * The combines whose right operand the field may skip (compileSdfTree's
 * guards, record [3]), keyed by the record that operand starts at. Found by
 * replaying the program's stack: each slot remembers the first record of
 * the value it holds.
 */
export function guardedOperands(program: SdfProgram): Map<number, { combine: number; a: number; b: number }> {
  const { records, count } = program;
  const out = new Map<number, { combine: number; a: number; b: number }>();
  const start: number[] = [];
  const pushes: number[] = [];
  let sp = 0;
  for (let i = 0; i < count; i++) {
    const o = i * SDF_RECORD;
    const opc = records[o];
    if (opc === OPC_SHAPE || opc === OPC_GRID) start[sp++] = i;
    else if (opc === OPC_PUSH) pushes.push(i);
    else if (opc === OPC_POP) start[sp - 1] = pushes.pop()!;
    else if (opc === OPC_COMBINE) {
      if (records[o + 3] > 0.5) out.set(start[sp - 1], { combine: i, a: sp - 2, b: sp - 1 });
      sp--;
    }
  }
  return out;
}

function unrolled(program: SdfProgram, colors: boolean): string {
  const lines: string[] = [];
  const { records, count } = program;
  // Guards only in the plain field: the colour pass runs once per pixel, and
  // its colour blend is not the identity where the left side is unpainted.
  const guards = colors ? new Map<number, { combine: number; a: number; b: number }>() : guardedOperands(program);
  const closing = new Set([...guards.values()].map((g) => g.combine));
  let sp = 0;
  let pp = 0;
  for (let i = 0; i < count; i++) {
    const o = i * SDF_RECORD;
    const opc = records[o];
    const guard = guards.get(i);
    if (guard) {
      // b's stand-in is gd, a lower bound of it: outside b's box, b ≥ box
      // distance − slack (inside it b may be anything, negative too: no skip).
      //  - Exact: once gd ≥ x + k the combine returns x whatever b is, to the bit.
      //  - Union only, far from everything (x > SDF_GUARD_FAR): once gd clears
      //    that distance too, b is replaced by gd. The field is then a lower
      //    bound — marching never overshoots, it only takes shorter steps — and
      //    near the surface, where hits and normals are taken, the exact rule
      //    alone applies. Not for subtract: a smaller b there would raise the
      //    field and punch holes.
      // Data: record [3..11].
      const union = SDF_TREE_OPS[records[guard.combine * SDF_RECORD + 1]] === "union";
      const reach = union ? `min( d${guard.a}, ${SDF_GUARD_FAR} )` : `- d${guard.a}`;
      lines.push(
        `	{ vec4 gk = sdfTx( ${guard.combine}, 0 ); vec4 g1 = sdfTx( ${guard.combine}, 1 ); vec4 g2 = sdfTx( ${guard.combine}, 2 );`,
        `	  float gb = g2.w > 0.5 ? sdfBoxDistance( p, g1.xyz, g2.xyz ) : 0.0; float gd = gb > 0.0 ? gb - g1.w : - 1e30;`,
        `	  if ( gd >= ${reach} + gk.z ) d${guard.b} = gd; else {`,
      );
    }
    if (closing.has(i)) lines.push("	} }");
    if (opc === OPC_SHAPE || opc === OPC_GRID) {
      const s = sp++;
      const value =
        opc === OPC_SHAPE
          ? `${SHAPE_FN[SDF_SHAPES[records[o + 1]]]}( q, vec3( e.w, f.x, f.y ), f.z )`
          : `sdfGridSample( uSdfGrid${records[o + 1]}, uSdfGridInfo[ ${records[o + 1]} ], q )`;
      lines.push(`	{ ${TEXELS_ABCEF(i)}`, `	  ${FRAME}`, `	  d${s} = ${value} * e.z;`);
      if (colors) lines.push(`	  c${s} = vec3( f.w, g.x, g.y ); h${s} = g.z;`);
      lines.push("	}");
      continue;
    }
    if (opc === OPC_PUSH) {
      const k = pp++;
      const domain = SDF_DOMAINS[records[o + 1]];
      const guarded = domain === "twist" || domain === "bend";
      lines.push(
        `	{ ${TEXELS_ABCEF(i)}`,
        `	  ${FRAME}`,
        `	  pS${k} = p; gS${k} = ${guarded ? "g.y > 0.5 ? sdfBoxDistance( q, vec3( e.w, f.x, f.y ), vec3( f.z, f.w, g.x ) ) : - 1.0" : "- 1.0"};`,
        `	  ${FOLD[domain]}`,
        `	  p = q;`,
        "	}",
      );
      continue;
    }
    if (opc === OPC_POP) {
      const k = --pp;
      const top = sp - 1;
      const domain = SDF_DOMAINS[records[o + 1]];
      const post =
        domain === "shell"
          ? `dd = abs( dd ) - a.w;`
          : domain === "displace"
            ? `dd += a.w * ( sdfNoise( p * b.x + b.z * vec3( 7.13, 3.71, 5.19 ), b.y ) * ( 2.0 / sdfNoiseMax( b.y ) ) - 1.0 );`
            : "";
      lines.push(`	{ vec4 a = sdfTx( ${i}, 0 ); vec4 b = sdfTx( ${i}, 1 ); vec4 c = sdfTx( ${i}, 2 ); float dd = d${top};`, `	  ${post}`, `	  d${top} = gS${k} > 0.0 ? gS${k} * c.y : dd * a.z; p = pS${k};`, "	}");
      continue;
    }
    if (opc !== OPC_COMBINE) continue;
    const op = SDF_TREE_OPS[records[o + 1]];
    const a = sp - 2, b = sp - 1;
    // Every operator is a smooth min of (x, y) with hh = weight of x — see SdfMachine.
    const x = op === "union" ? `d${a}` : `- d${a}`;
    const y = op === "intersect" ? `- d${b}` : `d${b}`;
    lines.push(
      `	{ float k = sdfTx( ${i}, 0 ).z; float x = ${x}; float y = ${y};`,
      `	  float hh = k > 0.0 ? clamp( 0.5 + 0.5 * ( y - x ) / k, 0.0, 1.0 ) : ( x < y ? 1.0 : 0.0 );`,
      `	  float d = k > 0.0 ? mix( y, x, hh ) - k * hh * ( 1.0 - hh ) : min( x, y );`,
      `	  d${a} = ${op === "union" ? "d" : "- d"};`,
    );
    if (colors) lines.push(`	  if ( h${a} > 0.5 && h${b} > 0.5 ) c${a} = mix( c${b}, c${a}, hh ); else if ( h${b} > 0.5 ) { c${a} = c${b}; h${a} = 1.0; }`);
    lines.push("	}");
    sp--;
  }
  return lines.join("\n");
}

/** Domain helpers, only for programs that use them. */
const DOMAIN_GLSL = /* glsl */ `
float sdfRepeat( float q, float s, float n ) {
	if ( s <= 0.0 || n <= 1.0 ) return q;
	float half_ = ( n - 1.0 ) * 0.5;
	float i = clamp( floor( q / s + half_ + 0.5 ), 0.0, n - 1.0 );
	return q - s * ( i - half_ );
}
// valueNoise3 (src/shared/math/valueNoise.ts): same lattice hash and weights.
float sdfHash( uint hx, uint hy, uint hz ) {
	uint h = hx ^ hy ^ hz;
	h = ( h ^ ( h >> 15u ) ) * 0x2c1b3c6du;
	h = ( h ^ ( h >> 12u ) ) * 0x297a2d39u;
	h ^= h >> 15u;
	return float( h ) / 4294967296.0;
}
float sdfOctave( vec3 p ) {
	vec3 i0 = floor( p );
	vec3 t = p - i0;
	t = t * t * ( 3.0 - 2.0 * t );
	uint hx0 = uint( int( i0.x ) ) * 0x27d4eb2du; uint hx1 = hx0 + 0x27d4eb2du;
	uint hy0 = uint( int( i0.y ) ) * 0x165667b1u; uint hy1 = hy0 + 0x165667b1u;
	uint hz0 = uint( int( i0.z ) ) * 0x61c88647u; uint hz1 = hz0 + 0x61c88647u;
	float p0 = mix( mix( sdfHash( hx0, hy0, hz0 ), sdfHash( hx1, hy0, hz0 ), t.x ), mix( sdfHash( hx0, hy1, hz0 ), sdfHash( hx1, hy1, hz0 ), t.x ), t.y );
	float p1 = mix( mix( sdfHash( hx0, hy0, hz1 ), sdfHash( hx1, hy0, hz1 ), t.x ), mix( sdfHash( hx0, hy1, hz1 ), sdfHash( hx1, hy1, hz1 ), t.x ), t.y );
	return mix( p0, p1, t.z );
}
float sdfNoise( vec3 p, float octaves ) {
	float total = 0.0;
	float amplitude = 0.5;
	float frequency = 1.0;
	for ( int i = 0; i < 4; i ++ ) {
		if ( float( i ) >= octaves ) break;
		total += amplitude * sdfOctave( p * frequency + float( i ) * vec3( 17.31, 5.77, 11.13 ) );
		amplitude *= 0.5;
		frequency *= 2.0;
	}
	return total;
}
float sdfNoiseMax( float octaves ) { return 1.0 - exp2( - octaves ); }
`;

/** A grid leaf: trilinear (the texture's filtering) inside its box, the distance to the box plus the border sample outside. */
const GRID_GLSL = /* glsl */ `
float sdfGridSample( highp sampler3D tex, vec4 info, vec3 q ) {
	vec3 n = vec3( textureSize( tex, 0 ) );
	vec3 fi = ( q - info.xyz ) / info.w;
	vec3 cl = clamp( fi, vec3( 0.0 ), n - 1.0 );
	float outside = length( fi - cl ) * info.w;
	return texture( tex, ( cl + 0.5 ) / n ).r + outside;
}
`;

function slots(depth: number, colors: boolean): string {
  const out: string[] = [];
  for (let i = 0; i < Math.max(1, depth); i++) out.push(colors ? `\tfloat d${i} = 1e10; vec3 c${i} = vec3( 1.0 ); float h${i} = 0.0;` : `\tfloat d${i} = 1e10;`);
  return out.join("\n");
}

function pointSlots(depth: number): string {
  let out = "";
  for (let k = 0; k < depth; k++) out += `\n\tvec3 pS${k} = vec3( 0.0 ); float gS${k} = - 1.0;`;
  return out;
}

function gridUniforms(count: number): string {
  if (count === 0) return "";
  let out = `\nuniform vec4 uSdfGridInfo[ ${MAX_RAYMARCH_GRIDS} ];\n`;
  for (let g = 0; g < count; g++) out += `uniform highp sampler3D uSdfGrid${g};\n`;
  return out + GRID_GLSL;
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
${PRIMITIVES_GLSL}${program.pointDepth > 0 ? DOMAIN_GLSL : ""}${gridUniforms(program.grids.length)}
float sdfMap( vec3 p ) {
${slots(program.depth, false)}${pointSlots(program.pointDepth)}
${unrolled(program, false)}
	return d0;
}

float sdfMapColor( vec3 p, out vec3 rgb ) {
${slots(program.depth, true)}${pointSlots(program.pointDepth)}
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
	// The same four tetrahedron taps as written out by hand, but in a loop the
	// compiler cannot unroll (its start is only known at run time): sdfMap,
	// the whole unrolled program, is then inlined once here instead of four
	// times — the bulk of the shader's size and of its compile time.
	vec3 nn = vec3( 0.0 );
	for ( int i = int( min( uSdfEps, 0.0 ) ); i < 4; i ++ ) {
		vec3 e = 2.0 * vec3( float( ( ( i + 3 ) >> 1 ) & 1 ), float( ( i >> 1 ) & 1 ), float( i & 1 ) ) - 1.0;
		nn += e * sdfMap( hit + e * ( uSdfEps * 2.0 ) );
	}
	normal = normalize( nn );
	sdfMapColor( hit, rgb );
#endif
	return true;
}
`;
}
