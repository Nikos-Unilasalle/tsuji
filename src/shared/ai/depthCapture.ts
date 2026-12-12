/**
 * Depth map of a Viewport's scene, rendered from the exact camera the pane
 * shows — the control image that makes an AI Render line up pixel for pixel
 * with the view (see falImage.ts). White = near, black = far / empty.
 *
 * Raw view-space depth is rendered into a float target, then normalised over
 * the depths actually visible (1st–99th percentile), so the whole grey range
 * goes to what's on screen — a huge ground plane running under the camera
 * would otherwise squash the subject into a few grey levels. Without float
 * render targets it falls back to an 8-bit render normalised over the scene's
 * bounding box.
 *
 * Viewport registers a getter per WebGL canvas (registerDepthSource); the AI
 * panel only knows canvases, so it looks the getter up here.
 */
import * as THREE from "three";

export interface DepthSource {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.Camera;
}

// Kept on the canvas itself rather than in a module-level map: after a hot
// update the Viewport and the AI panel can hold two different instances of
// this module, and a per-module map would leave the panel's copy empty.
const SOURCE_KEY = Symbol.for("tsuji.ai.depthSource");
type WithSource = HTMLCanvasElement & { [SOURCE_KEY]?: () => DepthSource | null };

export function registerDepthSource(canvas: HTMLCanvasElement, get: () => DepthSource | null): () => void {
  (canvas as WithSource)[SOURCE_KEY] = get;
  return () => {
    if ((canvas as WithSource)[SOURCE_KEY] === get) delete (canvas as WithSource)[SOURCE_KEY];
  };
}

export function depthSourceFor(canvas: HTMLCanvasElement): DepthSource | null {
  return (canvas as WithSource)[SOURCE_KEY]?.() ?? null;
}

/** View-space depth range [near, far] (positive distances) of a box, clamped to the camera's own planes. */
export function depthRange(
  box: THREE.Box3,
  viewMatrix: THREE.Matrix4,
  camNear: number,
  camFar: number,
): { near: number; far: number } | null {
  if (box.isEmpty()) return null;
  let near = Infinity;
  let far = -Infinity;
  const p = new THREE.Vector3();
  for (let i = 0; i < 8; i++) {
    p.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z);
    p.applyMatrix4(viewMatrix);
    const d = -p.z;
    near = Math.min(near, d);
    far = Math.max(far, d);
  }
  near = Math.max(near, camNear);
  far = Math.min(far, camFar);
  if (!(far > near)) return null;
  return { near, far };
}

/** [lo, hi] at the given quantiles of the hit pixels' depths (alpha > 0). Null when nothing was hit. */
export function depthQuantiles(rgba: Float32Array, qLo = 0.01, qHi = 0.99): { lo: number; hi: number } | null {
  const values: number[] = [];
  for (let i = 0; i < rgba.length; i += 4) if (rgba[i + 3] > 0.5) values.push(rgba[i]);
  if (values.length === 0) return null;
  const sorted = Float32Array.from(values).sort();
  const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))))];
  const lo = at(qLo);
  let hi = at(qHi);
  if (!(hi > lo)) hi = lo + 1e-3;
  return { lo, hi };
}

/**
 * MeshDepthMaterial (so skinning, morphs, clipping and alpha-test still apply)
 * rewritten to output view depth: raw metres in .r with alpha 1 (`raw`), or
 * normalised white-near over [near, far].
 */
function viewDepthMaterial(mode: { raw: true } | { raw: false; near: number; far: number }): THREE.MeshDepthMaterial {
  const mat = new THREE.MeshDepthMaterial({ depthPacking: THREE.BasicDepthPacking, side: THREE.DoubleSide });
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uNear = { value: mode.raw ? 0 : mode.near };
    shader.uniforms.uFar = { value: mode.raw ? 1 : mode.far };
    shader.vertexShader = shader.vertexShader
      .replace("void main() {", "varying float vViewDepth;\nvoid main() {")
      .replace(/}\s*$/, "  vViewDepth = -mvPosition.z;\n}");
    const out = mode.raw
      ? "gl_FragColor = vec4( vViewDepth, 0.0, 0.0, 1.0 );"
      : "float lin = clamp((vViewDepth - uNear) / max(uFar - uNear, 1e-6), 0.0, 1.0);\n\t\tgl_FragColor = vec4( vec3( 1.0 - lin ), 1.0 );";
    shader.fragmentShader = shader.fragmentShader
      .replace("void main() {", "uniform float uNear;\nuniform float uFar;\nvarying float vViewDepth;\nvoid main() {")
      .replace("gl_FragColor = vec4( vec3( 1.0 - fragCoordZ ), opacity );", out);
  };
  // Different shader from a stock MeshDepthMaterial — keep their programs apart.
  mat.customProgramCacheKey = () => `tsuji-view-depth-${mode.raw ? "raw" : "norm"}`;
  return mat;
}

/** Renders `scene` with `material` into a fresh target and reads it back; restores everything it touched. */
function renderWith<T extends Uint8Array | Float32Array>(
  src: DepthSource,
  material: THREE.Material,
  width: number,
  height: number,
  type: THREE.TextureDataType,
  pixels: T,
): T {
  const { renderer, scene, camera } = src;
  const target = new THREE.WebGLRenderTarget(width, height, { type, depthBuffer: true });
  const prev = {
    target: renderer.getRenderTarget(),
    override: scene.overrideMaterial,
    background: scene.background,
    fog: scene.fog,
    autoClear: renderer.autoClear,
    clearColor: renderer.getClearColor(new THREE.Color()),
    clearAlpha: renderer.getClearAlpha(),
    scissorTest: renderer.getScissorTest(),
    viewport: renderer.getViewport(new THREE.Vector4()),
    scissor: renderer.getScissor(new THREE.Vector4()),
    shadowAuto: renderer.shadowMap.autoUpdate,
    toneMapping: renderer.toneMapping,
  };
  try {
    scene.overrideMaterial = material;
    scene.background = null;
    scene.fog = null;
    renderer.shadowMap.autoUpdate = false;
    renderer.toneMapping = THREE.NoToneMapping;
    // Scissor off first: it would clip the target too. No setViewport here —
    // with a target bound it would apply the canvas pixel ratio to the
    // target's viewport (2× on retina) and zoom the depth into a corner;
    // setRenderTarget already uses the target's own full-size viewport.
    renderer.setScissorTest(false);
    renderer.setRenderTarget(target);
    renderer.setClearColor(0x000000, 0);
    renderer.autoClear = false;
    renderer.clear(true, true, true);
    renderer.render(scene, camera);
    renderer.readRenderTargetPixels(target, 0, 0, width, height, pixels);
    return pixels;
  } finally {
    scene.overrideMaterial = prev.override;
    scene.background = prev.background;
    scene.fog = prev.fog;
    renderer.shadowMap.autoUpdate = prev.shadowAuto;
    renderer.toneMapping = prev.toneMapping;
    renderer.setRenderTarget(prev.target);
    renderer.setClearColor(prev.clearColor, prev.clearAlpha);
    renderer.autoClear = prev.autoClear;
    renderer.setViewport(prev.viewport);
    renderer.setScissor(prev.scissor);
    renderer.setScissorTest(prev.scissorTest);
    target.dispose();
  }
}

/** Grey bytes (bottom-up GL rows) → top-down 2D canvas. */
function toCanvas(width: number, height: number, grey: (i: number) => number): HTMLCanvasElement | null {
  const out = document.createElement("canvas");
  out.width = width;
  out.height = height;
  const ctx = out.getContext("2d");
  if (!ctx) return null;
  const img = ctx.createImageData(width, height);
  for (let y = 0; y < height; y++) {
    const srcRow = (height - 1 - y) * width;
    const dstRow = y * width;
    for (let x = 0; x < width; x++) {
      const v = grey(srcRow + x);
      const o = (dstRow + x) * 4;
      img.data[o] = v;
      img.data[o + 1] = v;
      img.data[o + 2] = v;
      img.data[o + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return out;
}

/**
 * Renders the scene's depth at width×height into a 2D canvas. The camera is
 * used as is (its aspect must already match width/height — it does: the
 * caller crops to the pane's drawn frame, whose aspect the camera follows).
 */
export function renderSceneDepth(src: DepthSource, width: number, height: number): HTMLCanvasElement | null {
  const { scene, camera } = src;
  camera.updateMatrixWorld(true);
  scene.updateMatrixWorld(true);

  // Only real surfaces: lines, points and sprites would draw as depth strokes.
  const hidden: THREE.Object3D[] = [];
  const box = new THREE.Box3();
  scene.traverseVisible((o) => {
    const any = o as THREE.Object3D & { isLine?: boolean; isPoints?: boolean; isSprite?: boolean; isMesh?: boolean; geometry?: THREE.BufferGeometry };
    if (any.isLine || any.isPoints || any.isSprite) {
      hidden.push(o);
      return;
    }
    if (any.isMesh && any.geometry) {
      if (!any.geometry.boundingBox) any.geometry.computeBoundingBox();
      if (any.geometry.boundingBox) box.union(any.geometry.boundingBox.clone().applyMatrix4(o.matrixWorld));
    }
  });
  if (box.isEmpty()) return null;

  for (const o of hidden) o.visible = false;
  try {
    // Float path: raw depth, normalised over what's actually visible.
    const gl = src.renderer.getContext();
    if (src.renderer.capabilities.isWebGL2 !== false && gl.getExtension("EXT_color_buffer_float")) {
      const mat = viewDepthMaterial({ raw: true });
      try {
        const raw = renderWith(src, mat, width, height, THREE.FloatType, new Float32Array(width * height * 4));
        const q = depthQuantiles(raw);
        if (!q) return null;
        // Headroom so the nearest/farthest surfaces aren't flat white/black; empty pixels stay black.
        const pad = (q.hi - q.lo) * 0.04;
        const lo = q.lo - pad;
        const span = q.hi + pad - lo;
        return toCanvas(width, height, (i) => {
          if (raw[i * 4 + 3] < 0.5) return 0;
          const t = Math.min(1, Math.max(0, (raw[i * 4] - lo) / span));
          return Math.round((1 - t) * 235 + 20);
        });
      } finally {
        mat.dispose();
      }
    }

    // 8-bit fallback: normalised over the scene's bounding box.
    const cam = camera as THREE.PerspectiveCamera | THREE.OrthographicCamera;
    const range = depthRange(box, cam.matrixWorldInverse, cam.near ?? 0.01, cam.far ?? 1000);
    if (!range) return null;
    const mat = viewDepthMaterial({ raw: false, near: range.near, far: range.far });
    try {
      const px = renderWith(src, mat, width, height, THREE.UnsignedByteType, new Uint8Array(width * height * 4));
      return toCanvas(width, height, (i) => (px[i * 4 + 3] > 127 ? px[i * 4] : 0));
    } finally {
      mat.dispose();
    }
  } finally {
    for (const o of hidden) o.visible = true;
  }
}
