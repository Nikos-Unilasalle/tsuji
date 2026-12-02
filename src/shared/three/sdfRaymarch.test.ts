import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { compileSdfTree, SDF_IDENTITY, type Mat4, type SdfShapeKind, type SdfTree } from "../graph/mesh/sdfTree";
import type { Vec3 } from "../graph/mesh/sdfGrid";
import { bindRaymarch, isRaymarchEnabled } from "./raymarchMaterial";
import { createSdfRaymarchState, MAX_RAYMARCH_GRIDS, MAX_RAYMARCH_RECORDS, sdfFieldGlsl, sdfFieldKey, uploadSdfTree } from "./sdfRaymarch";
import { sphereGrid } from "../graph/mesh/sdfTree.fixtures";

const translate = (x: number, y: number, z: number): Mat4 => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1];
const shape = (kind: SdfShapeKind, size: Vec3, matrix: Mat4 = SDF_IDENTITY, color: Vec3 | null = null): SdfTree => ({ kind: "shape", shape: kind, size, round: 0.05, matrix, color });

/** Runs a material's onBeforeCompile on the real three shader source for its type, as the renderer would. */
function compiled(material: THREE.Material, lib: { vertexShader: string; fragmentShader: string; uniforms: Record<string, THREE.IUniform> }) {
  const shader = { vertexShader: lib.vertexShader, fragmentShader: lib.fragmentShader, uniforms: THREE.UniformsUtils.clone(lib.uniforms) };
  material.onBeforeCompile(shader as never, undefined as never);
  return shader;
}

describe("SDF field GLSL", () => {
  it("unrolls each record into a direct primitive call and one combine per operator", () => {
    const tree: SdfTree = { kind: "op", op: "subtract", blend: 0.1, children: [shape("box", [1, 1, 1]), shape("torus", [0.5, 0.1, 0]), shape("capsule", [0.2, 0.4, 0])] };
    const glsl = sdfFieldGlsl(compileSdfTree(tree));
    // Twice each: sdfMap and sdfMapColor.
    expect(glsl.match(/d\d+ = sdfBox\(/g)).toHaveLength(2);
    expect(glsl.match(/d\d+ = sdfTorus\(/g)).toHaveLength(2);
    expect(glsl.match(/d\d+ = sdfCapsule\(/g)).toHaveLength(2);
    expect(glsl.match(/float k = sdfTx\(/g)).toHaveLength(4);
    expect(glsl).toContain("bool sdfTrace( out vec3 hit, out vec3 normal, out vec3 rgb )");
    // Subtract negates A and the result.
    expect(glsl).toContain("float x = - d0;");
  });

  it("keeps its key when only values change, not when the shape of the program does", () => {
    const a: SdfTree = { kind: "op", op: "union", blend: 0.1, children: [shape("sphere", [1, 0, 0]), shape("box", [1, 1, 1])] };
    const moved: SdfTree = { kind: "op", op: "union", blend: 0.4, children: [shape("sphere", [2, 0, 0], translate(1, 2, 3)), shape("box", [1, 2, 1], SDF_IDENTITY, [1, 0, 0])] };
    const other: SdfTree = { kind: "op", op: "union", blend: 0.1, children: [shape("sphere", [1, 0, 0]), shape("cone", [1, 1, 0])] };
    expect(sdfFieldKey(compileSdfTree(moved))).toBe(sdfFieldKey(compileSdfTree(a)));
    expect(sdfFieldGlsl(compileSdfTree(moved))).toBe(sdfFieldGlsl(compileSdfTree(a)));
    expect(sdfFieldKey(compileSdfTree(other))).not.toBe(sdfFieldKey(compileSdfTree(a)));
  });
});

describe("SDF raymarch state", () => {
  it("uploads the records as they are and fits the bounds", () => {
    const state = createSdfRaymarchState();
    const tree: SdfTree = { kind: "op", op: "union", blend: 0, children: [shape("sphere", [1, 0, 0], SDF_IDENTITY, [0, 1, 0]), shape("sphere", [1, 0, 0], translate(3, 0, 0))] };
    const box = uploadSdfTree(state, tree)!;
    const program = compileSdfTree(tree);
    const data = state.uniforms.uSdfTex.value.image.data as Float32Array;
    expect(Array.from(data.subarray(0, program.records.length))).toEqual(Array.from(program.records));
    expect(box.min.x).toBeLessThan(-1);
    expect(box.max.x).toBeGreaterThan(4);
    expect(state.uniforms.uSdfColors.value).toBe(true);
    expect(state.uniforms.uSdfEps.value).toBeGreaterThan(0);
    expect(state.field.key).toBe(sdfFieldKey(program));
  });

  it("does not recompile bound materials when a shape only moves", () => {
    const state = createSdfRaymarchState();
    const material = new THREE.MeshStandardMaterial();
    uploadSdfTree(state, shape("sphere", [1, 0, 0]));
    bindRaymarch(material, state, true);
    const key = material.customProgramCacheKey();
    const version = material.version;
    uploadSdfTree(state, shape("sphere", [2, 0, 0], translate(1, 0, 0)));
    bindRaymarch(material, state, true);
    expect(material.customProgramCacheKey()).toBe(key);
    expect(material.version).toBe(version);
    uploadSdfTree(state, shape("box", [1, 1, 1]));
    bindRaymarch(material, state, true);
    expect(material.customProgramCacheKey()).not.toBe(key);
  });

  it("patches lit, depth and distance shaders with the sdf trace", () => {
    const state = createSdfRaymarchState();
    uploadSdfTree(state, shape("torus", [1, 0.25, 0]));
    const material = new THREE.MeshStandardMaterial();
    bindRaymarch(material, state, true);
    expect(isRaymarchEnabled(material)).toBe(true);
    const lit = compiled(material, THREE.ShaderLib.standard);
    expect(lit.vertexShader).toContain("vSdfWorld = ( modelMatrix");
    expect(lit.fragmentShader).toContain("if ( ! sdfTrace(");
    expect(lit.fragmentShader).toContain("d0 = sdfTorus(");
    expect(lit.fragmentShader).toContain("if ( uSdfColors ) diffuseColor.rgb *= sdfColor;");
    expect(lit.uniforms.uSdfTex).toBe(state.uniforms.uSdfTex);
    const depth = compiled(state.depthMaterial, THREE.ShaderLib.depth).fragmentShader;
    expect(depth).toContain("#define SDF_SHADOW_PASS");
    expect(depth).toContain("vHighPrecisionZW = sdfClip.zw;");
    expect(compiled(state.distanceMaterial, THREE.ShaderLib.distance).fragmentShader).toContain("vWorldPosition = sdfWorldHit;");
  });

  it("refuses an empty tree and one too long to unroll", () => {
    const state = createSdfRaymarchState();
    const far = shape("sphere", [1, 0, 0], translate(5, 0, 0));
    expect(uploadSdfTree(state, { kind: "op", op: "intersect", blend: 0, children: [shape("sphere", [1, 0, 0]), far] })).toBeNull();
    const many: SdfTree = { kind: "op", op: "union", blend: 0, children: Array.from({ length: MAX_RAYMARCH_RECORDS }, (_, i) => shape("sphere", [0.1, 0, 0], translate(i, 0, 0))) };
    expect(uploadSdfTree(state, many)).toBeNull();
  });
});

describe("SDF domains and grid leaves on the GPU", () => {
  const twist: SdfTree = { kind: "domain", domain: "twist", params: [1], matrix: SDF_IDENTITY, child: shape("box", [0.2, 1, 0.4]) };

  it("unrolls a domain into a saved point, a fold, and a restore", () => {
    const tree: SdfTree = {
      kind: "op",
      op: "union",
      blend: 0.1,
      children: [twist, { kind: "domain", domain: "repeat", params: [1, 0, 0, 3, 1, 1], matrix: SDF_IDENTITY, child: { kind: "domain", domain: "displace", params: [0.1, 2, 2, 0], matrix: SDF_IDENTITY, child: shape("sphere", [0.2, 0, 0]) } }],
    };
    const glsl = sdfFieldGlsl(compileSdfTree(tree));
    expect(glsl).toContain("vec3 pS1 = vec3( 0.0 )");
    expect(glsl).toContain("pS0 = p; gS0 = g.y > 0.5 ? sdfBoxDistance(");
    expect(glsl).toContain("q = vec3( sdfRepeat( q.x, e.z, f.y )");
    expect(glsl).toContain("sdfNoise( p * b.x");
    expect(glsl).toContain("float sdfOctave( vec3 p )");
    expect(glsl).toMatch(/d0 = gS0 > 0\.0 \? gS0 \* c\.y : dd \* a\.z; p = pS0;/);
  });

  it("uploads each grid leaf as a 3D texture, once", () => {
    const state = createSdfRaymarchState();
    const grid = sphereGrid(0.4, 16);
    const tree: SdfTree = { kind: "op", op: "union", blend: 0.1, children: [{ kind: "grid", grid, matrix: translate(1, 0, 0), color: null }, shape("sphere", [0.3, 0, 0])] };
    const box = uploadSdfTree(state, tree)!;
    expect(box.max.x).toBeGreaterThan(1.3);
    const texture = state.uniforms.uSdfGrid0.value;
    expect(texture.image.width).toBe(grid.dims[0]);
    expect(state.uniforms.uSdfGridInfo.value[0].w).toBeCloseTo(grid.voxel, 6);
    expect(sdfFieldGlsl(compileSdfTree(tree))).toContain("sdfGridSample( uSdfGrid0, uSdfGridInfo[ 0 ], q )");
    uploadSdfTree(state, { ...tree, blend: 0.2 } as SdfTree);
    expect(state.uniforms.uSdfGrid0.value).toBe(texture);
  });

  it("falls back to the mesh past the grid units it has", () => {
    const state = createSdfRaymarchState();
    const many: SdfTree = { kind: "op", op: "union", blend: 0, children: Array.from({ length: MAX_RAYMARCH_GRIDS + 1 }, (_, i) => ({ kind: "grid", grid: sphereGrid(0.3, 8), matrix: translate(i, 0, 0), color: null }) as SdfTree) };
    expect(uploadSdfTree(state, many)).toBeNull();
    expect(uploadSdfTree(state, twist)).not.toBeNull();
  });
});
