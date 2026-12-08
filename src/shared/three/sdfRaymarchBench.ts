import { compileSdfTree, sdfTreeBounds, type SdfTree } from "../graph/mesh/sdfTree";
import { strokesToSdfTree } from "../graph/mesh/strokeSdf";
import type { GreaseStroke } from "../graph/nodes/greasePencil";
import { sdfFieldGlsl } from "./sdfRaymarch";

/*
 * A browser-only benchmark of the SDF raymarch shader (dev tool, nothing
 * imports it). From the devtools console of the running app:
 *
 *   const b = await import("/src/shared/three/sdfRaymarchBench.ts");
 *   await b.benchSdfRaymarch(b.strokeBenchTree(10));
 *
 * It compiles the very GLSL sdfFieldGlsl emits, with a pinhole camera in
 * place of three's ray setup, on an OffscreenCanvas, and times: compile +
 * link, the first draw (where the driver really compiles, Metal included),
 * then the median of the following full-frame draws (each synced by a
 * one-pixel readPixels).
 */

export interface SdfBenchResult {
  records: number;
  glslKB: number;
  compileMs: number;
  firstDrawMs: number;
  frameMs: number;
}

/** `n` wavy, overlapping fat strokes as Strokes to SDF builds them (the drawing that froze the app at n = 10). */
export function strokeBenchTree(n: number, tolerance = 0.15): SdfTree {
  const strokes: GreaseStroke[] = [];
  for (let s = 0; s < n; s++) {
    const points = [];
    for (let i = 0; i < 150; i++) {
      const t = i / 149;
      points.push({ x: -2 + 4 * t, y: 0.2 + s * 0.2 + 0.25 * Math.sin(t * 9 + s), z: 0.3 * Math.sin(t * 5 + s * 2), pressure: 0.6 + 0.4 * Math.sin(t * Math.PI) });
    }
    strokes.push({ id: `s${s}`, points, width: 14 + (s % 3) * 4, color: "#ccbbaa" });
  }
  return strokesToSdfTree(strokes, { blend: 0.06, carveBlend: 0.02, radiusScale: 1, tolerance, budget: 256, useStrokeColor: true, color: null }).tree!;
}

/** The bench's whole fragment shader: sdfFieldGlsl's field behind a pinhole camera. */
export function benchFragmentShader(program: ReturnType<typeof compileSdfTree>): string {
  return `#version 300 es
precision highp float; precision highp int; precision highp sampler2D; precision highp sampler3D;
uniform vec3 uCam; uniform vec2 uRes; out vec4 o; vec3 gRo; vec3 gRd;
void sdfRay( out vec3 ro, out vec3 rd, out float tFar ) { ro = gRo; rd = gRd; tFar = 100.0; }
vec2 sdfSlab( vec3 ro, vec3 inv, vec3 lo, vec3 hi ) { vec3 t0 = ( lo - ro ) * inv; vec3 t1 = ( hi - ro ) * inv; vec3 tmin = min( t0, t1 ); vec3 tmax = max( t0, t1 ); return vec2( max( max( tmin.x, tmin.y ), tmin.z ), min( min( tmax.x, tmax.y ), tmax.z ) ); }
${sdfFieldGlsl(program)}
void main() {
	vec2 uv = ( gl_FragCoord.xy * 2.0 - uRes ) / uRes.y;
	gRo = uCam; gRd = normalize( vec3( uv * 0.45, - 1.0 ) );
	vec3 h, n, c;
	bool f = sdfTrace( h, n, c );
	o = vec4( f ? ( n * 0.5 + 0.5 ) * c : vec3( 0.0 ), 1.0 );
}`;
}

/** The field shader with a pinhole camera, compiled and set up to draw `tree` into a W × H offscreen frame. */
function setUp(tree: SdfTree, W: number, H: number) {
  const program = compileSdfTree(tree);
  const b = sdfTreeBounds(tree)!;
  const fs = benchFragmentShader(program);
  const gl = new OffscreenCanvas(W, H).getContext("webgl2");
  if (!gl) throw new Error("no WebGL2");
  const t0 = performance.now();
  const shader = (type: number, src: string) => {
    const s = gl.createShader(type)!;
    gl.shaderSource(s, src);
    gl.compileShader(s);
    return s;
  };
  const p = gl.createProgram()!;
  const frag = shader(gl.FRAGMENT_SHADER, fs);
  gl.attachShader(p, shader(gl.VERTEX_SHADER, "#version 300 es\nin vec2 a; void main() { gl_Position = vec4( a, 0.0, 1.0 ); }"));
  gl.attachShader(p, frag);
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) {
    const log = gl.getShaderInfoLog(frag);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    throw new Error(log ?? "link failed");
  }
  const compileMs = performance.now() - t0;
  gl.useProgram(p);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const loc = gl.getAttribLocation(p, "a");
  gl.enableVertexAttribArray(loc);
  gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 6, program.count, 0, gl.RGBA, gl.FLOAT, program.records.subarray(0, program.count * 24));
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  const u = (name: string) => gl.getUniformLocation(p, name);
  gl.uniform1i(u("uSdfTex"), 0);
  gl.uniform3f(u("uCam"), 0, 1, 7);
  gl.uniform2f(u("uRes"), W, H);
  gl.uniform3f(u("uSdfMin"), b.min[0] - 0.05, b.min[1] - 0.05, b.min[2] - 0.05);
  gl.uniform3f(u("uSdfMax"), b.max[0] + 0.05, b.max[1] + 0.05, b.max[2] + 0.05);
  gl.uniform1f(u("uSdfEps"), Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]) * 2e-4);
  gl.uniform1i(u("uSdfColors"), 1);
  gl.viewport(0, 0, W, H);
  return { gl, program, glslKB: Math.round(fs.length / 1024), compileMs, dispose: () => gl.getExtension("WEBGL_lose_context")?.loseContext() };
}

export async function benchSdfRaymarch(tree: SdfTree, opts: { width?: number; height?: number; frames?: number } = {}): Promise<SdfBenchResult> {
  const { gl, program, glslKB, compileMs, dispose } = setUp(tree, opts.width ?? 920, opts.height ?? 408);
  try {
    const px = new Uint8Array(4);
    const draw = () => {
      const t = performance.now();
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return performance.now() - t;
    };
    const firstDrawMs = draw();
    const times = Array.from({ length: opts.frames ?? 5 }, draw).sort((x, y) => x - y);
    return { records: program.count, glslKB, compileMs: Math.round(compileMs), firstDrawMs: Math.round(firstDrawMs), frameMs: Math.round(times[times.length >> 1]) };
  } finally {
    dispose();
  }
}

/** The frame as RGBA bytes, to compare two shader versions pixel for pixel. */
export async function renderSdfRaymarch(tree: SdfTree, width = 320, height = 160): Promise<Uint8Array> {
  const { gl, dispose } = setUp(tree, width, height);
  try {
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    const out = new Uint8Array(width * height * 4);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, out);
    return out;
  } finally {
    dispose();
  }
}
