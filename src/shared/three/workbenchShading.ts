import * as THREE from "three";

/**
 * Editor "workbench" shading — the look of the viewport when it is NOT
 * previewing the final render lights (environment toggle off), in the spirit
 * of Blender's Solid mode:
 *
 *  - a camera-relative studio light rig (hemisphere + key / fill / rim), so
 *    every side you orbit to stays readable, replacing the world-fixed
 *    ambient + sun the render uses;
 *  - a screen-space Cavity pass (Ridge / Valley, as Blender's "Screen" type)
 *    and a light, cheap ambient occlusion. Both read the scene's depth plus a
 *    shading-normal prepass (one extra draw with a trivial shader — normals
 *    rebuilt from depth show every polygon facet as a crease).
 *
 * The final render (output window, environment toggle on) never goes through
 * any of this.
 */

export interface WorkbenchSettings {
  /** Screen-space cavity on/off. */
  cavity: boolean;
  /** Brightening of convex edges, 0–2.5 (Blender's default 1). */
  ridge: number;
  /** Darkening of concave creases, 0–2.5 (Blender's default 1). */
  valley: number;
  /** Cheap screen-space ambient occlusion on/off. */
  ao: boolean;
}

export const DEFAULT_WORKBENCH_SETTINGS: WorkbenchSettings = {
  cavity: true,
  ridge: 1,
  valley: 1,
  ao: true,
};

export const WORKBENCH_SETTINGS_KEY = "tsuji.viewport.workbenchShading";

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Coerces anything (e.g. a stale localStorage blob) to valid settings. */
export function normalizeWorkbenchSettings(raw: unknown): WorkbenchSettings {
  const d = DEFAULT_WORKBENCH_SETTINGS;
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const num = (v: unknown, fallback: number) =>
    typeof v === "number" && Number.isFinite(v) ? clamp(v, 0, 2.5) : fallback;
  return {
    cavity: typeof r.cavity === "boolean" ? r.cavity : d.cavity,
    ridge: num(r.ridge, d.ridge),
    valley: num(r.valley, d.valley),
    ao: typeof r.ao === "boolean" ? r.ao : d.ao,
  };
}

export function loadWorkbenchSettings(): WorkbenchSettings {
  try {
    const raw = globalThis.localStorage?.getItem(WORKBENCH_SETTINGS_KEY);
    return normalizeWorkbenchSettings(raw ? JSON.parse(raw) : null);
  } catch {
    return { ...DEFAULT_WORKBENCH_SETTINGS };
  }
}

export function saveWorkbenchSettings(s: WorkbenchSettings): void {
  try {
    globalThis.localStorage?.setItem(WORKBENCH_SETTINGS_KEY, JSON.stringify(s));
  } catch {
    // Private mode / quota: the setting just won't persist.
  }
}

/** True when the screen-space pass has anything to do. */
export function workbenchPassActive(s: WorkbenchSettings): boolean {
  return s.ao || (s.cavity && (s.ridge > 0 || s.valley > 0));
}

// ---------------------------------------------------------------------------
// Studio light rig
// ---------------------------------------------------------------------------

/** Camera-space directions (x right, y up, z towards the viewer). */
const KEY_DIR = new THREE.Vector3(-0.55, 0.75, 0.6).normalize();
const FILL_DIR = new THREE.Vector3(0.8, 0.1, 0.45).normalize();
const RIM_DIR = new THREE.Vector3(0.3, 0.5, -0.8).normalize();

export interface StudioLightRig {
  group: THREE.Group;
  /** Shows the rig, aimed from the camera's current orientation. */
  update(camera: THREE.Camera): void;
  setVisible(visible: boolean): void;
}

export function createStudioLightRig(): StudioLightRig {
  const group = new THREE.Group();
  group.name = "workbench-studio-lights";
  group.userData.workbenchRig = true;

  // Bright, slightly warm sky over a neutral ground: what keeps faces that
  // point away from the key from going muddy.
  const hemi = new THREE.HemisphereLight(0xf4f6ff, 0x6c6a66, 1.35);
  hemi.position.set(0, 1, 0);
  const key = new THREE.DirectionalLight(0xfff6ea, 1.55);
  const fill = new THREE.DirectionalLight(0xdfe8ff, 0.55);
  const rim = new THREE.DirectionalLight(0xffffff, 0.6);
  for (const l of [key, fill, rim]) l.castShadow = false;
  group.add(hemi, key, fill, rim);
  // Targets stay at the origin; only the light position (= direction) moves.
  // They must be in the graph so their matrixWorld is kept current.
  group.add(key.target, fill.target, rim.target);

  const q = new THREE.Quaternion();
  const tmp = new THREE.Vector3();
  const place = (light: THREE.DirectionalLight, dir: THREE.Vector3) => {
    tmp.copy(dir).applyQuaternion(q);
    light.position.copy(tmp);
    light.target.position.set(0, 0, 0);
  };

  return {
    group,
    update(camera) {
      camera.getWorldQuaternion(q);
      place(key, KEY_DIR);
      place(fill, FILL_DIR);
      place(rim, RIM_DIR);
      // Directions are all that matter; keep the rig at the world origin.
      group.position.set(0, 0, 0);
    },
    setVisible(visible) {
      group.visible = visible;
    },
  };
}

// ---------------------------------------------------------------------------
// Screen-space cavity + AO
// ---------------------------------------------------------------------------

const FULLSCREEN_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

/** Shared: view-space position from the depth buffer (perspective or ortho). */
const VIEW_POS_GLSL = /* glsl */ `
uniform sampler2D tDepth;
uniform mat4 projInv;
vec3 viewPosAt(vec2 uv) {
  float d = texture2D(tDepth, uv).x;
  vec4 clip = vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
  vec4 v = projInv * clip;
  return v.xyz / v.w;
}
`;

/** Pass 2 — half-resolution AO (R) + view depth for the bilateral blur (G). */
const AO_FRAG = /* glsl */ `
${VIEW_POS_GLSL}
uniform sampler2D tNormal;
uniform vec2 projScale;   // proj[0][0], proj[1][1]
uniform float isOrtho;
uniform float radius;     // world units
uniform float maxRadiusUv;
varying vec2 vUv;

const int SAMPLES = 12;

float ign(vec2 px) { return fract(52.9829189 * fract(dot(px, vec2(0.06711056, 0.00583715)))); }

void main() {
  float d = texture2D(tDepth, vUv).x;
  if (d >= 1.0) { gl_FragColor = vec4(1.0, -1e4, 0.0, 1.0); return; } // half-float safe (max 65504)
  vec3 p = viewPosAt(vUv);
  vec4 nt = texture2D(tNormal, vUv);
  if (nt.a < 0.5) { gl_FragColor = vec4(1.0, p.z, 0.0, 1.0); return; }
  vec3 n = normalize(nt.xyz * 2.0 - 1.0);

  // World radius → uv radius at this depth.
  float w = isOrtho > 0.5 ? 1.0 : max(1e-4, -p.z);
  vec2 rUv = radius * 0.5 * projScale / w;
  float s = min(1.0, maxRadiusUv / max(rUv.x, rUv.y));
  rUv *= s;
  float r = radius * s;

  float angle0 = ign(gl_FragCoord.xy) * 6.2831853;
  float occ = 0.0;
  for (int i = 0; i < SAMPLES; i++) {
    float fi = float(i);
    float t = (fi + 0.5) / float(SAMPLES);
    float a = angle0 + fi * 2.39996323; // golden angle spiral
    vec2 offs = vec2(cos(a), sin(a)) * rUv * (0.15 + 0.85 * t * t);
    vec3 q = viewPosAt(vUv + offs);
    vec3 v = q - p;
    float dist = length(v);
    float ndv = dot(n, v) / max(dist, 1e-4);
    float falloff = 1.0 - smoothstep(0.0, 1.0, dist / r);
    occ += max(0.0, ndv - 0.15) * falloff;
  }
  occ = clamp(occ * 1.6 / float(SAMPLES), 0.0, 1.0);
  gl_FragColor = vec4(1.0 - occ, p.z, 0.0, 1.0);
}
`;

/** Pass 3 — composite: scene colour × AO (blurred) × cavity → screen. */
const COMPOSITE_FRAG = /* glsl */ `
uniform sampler2D tColor;
uniform sampler2D tDepth;
uniform sampler2D tNormal;
uniform sampler2D tAO;
uniform vec2 texel;      // full-res texel
uniform vec2 aoTexel;    // half-res texel
uniform float cavityPx;  // sampling distance for the curvature, in pixels
uniform float ridge;
uniform float valley;
uniform float cavityOn;
uniform float aoOn;
uniform float aoStrength;
varying vec2 vUv;

vec3 nC;
// Background neighbours (alpha 0) borrow the centre normal: a silhouette
// against the void is not a crease.
vec3 nAt(vec2 uv) {
  vec4 t = texture2D(tNormal, uv);
  return t.a < 0.5 ? nC : t.xyz * 2.0 - 1.0;
}

void main() {
  vec4 color = texture2D(tColor, vUv);
  float d = texture2D(tDepth, vUv).x;
  // Preserve scene depth in the caller's framebuffer so subsequent depth-tested
  // editor overlays (such as the ground grid) are occluded by 3D objects.
  gl_FragDepth = d;
  if (d >= 1.0) {
    gl_FragColor = color;
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    return;
  }
  vec3 c = color.rgb;

  if (aoOn > 0.5) {
    float zc = texture2D(tAO, vUv).g;
    float sum = 0.0, wsum = 0.0;
    for (int y = -1; y <= 1; y++) {
      for (int x = -1; x <= 1; x++) {
        vec4 s = texture2D(tAO, vUv + vec2(float(x), float(y)) * aoTexel);
        float w = 1.0 / (1e-3 + abs(s.g - zc) * 40.0 / max(1.0, abs(zc)));
        sum += s.r * w;
        wsum += w;
      }
    }
    float ao = sum / wsum;
    c *= mix(1.0, ao, aoStrength);
  }

  vec4 nct = texture2D(tNormal, vUv);
  if (cavityOn > 0.5 && nct.a > 0.5) {
    vec2 o = texel * cavityPx;
    nC = nct.xyz * 2.0 - 1.0;
    vec3 nr = nAt(vUv + vec2(o.x, 0.0));
    vec3 nl = nAt(vUv - vec2(o.x, 0.0));
    vec3 nu = nAt(vUv + vec2(0.0, o.y));
    vec3 nd = nAt(vUv - vec2(0.0, o.y));
    // Convex → normals spread apart → positive.
    float curv = ((nr.x - nl.x) + (nu.y - nd.y)) * 0.5;
    float ridgeAmt = clamp(curv * 2.0, 0.0, 1.0) * ridge;
    float valleyAmt = clamp(-curv * 2.0, 0.0, 1.0) * valley;
    c *= max(0.0, 1.0 - 0.55 * valleyAmt);
    c += (c + 0.04) * 0.45 * ridgeAmt;
  }

  gl_FragColor = vec4(c, color.a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

export interface WorkbenchPass {
  /**
   * Renders `scene` through the pass into the renderer's current target
   * (the canvas). Clears it first, like the plain `renderer.render` path.
   */
  render(scene: THREE.Scene, camera: THREE.Camera, settings: WorkbenchSettings): void;
  dispose(): void;
}

export function createWorkbenchPass(renderer: THREE.WebGLRenderer): WorkbenchPass {
  const size = new THREE.Vector2();
  let w = 0;
  let h = 0;
  let sceneTarget: THREE.WebGLRenderTarget | null = null;
  let normalTarget: THREE.WebGLRenderTarget | null = null;
  let aoTarget: THREE.WebGLRenderTarget | null = null;

  const quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const quadGeometry = new THREE.PlaneGeometry(2, 2);

  // Smooth (shading) view-space normals, packed *0.5+0.5, alpha 1 on geometry.
  const normalMaterial = new THREE.MeshNormalMaterial({ side: THREE.DoubleSide });
  const hidden: THREE.Object3D[] = [];
  const clearColor = new THREE.Color();
  const NORMAL_CLEAR = new THREE.Color(0.5, 0.5, 1);
  const aoMaterial = new THREE.ShaderMaterial({
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: AO_FRAG,
    uniforms: {
      tDepth: { value: null },
      tNormal: { value: null },
      projInv: { value: new THREE.Matrix4() },
      projScale: { value: new THREE.Vector2() },
      isOrtho: { value: 0 },
      radius: { value: 0.35 },
      maxRadiusUv: { value: 0.08 },
    },
    depthTest: true,
    depthWrite: true,
    depthFunc: THREE.AlwaysDepth,
  });
  const compositeMaterial = new THREE.ShaderMaterial({
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: COMPOSITE_FRAG,
    uniforms: {
      tColor: { value: null },
      tDepth: { value: null },
      tNormal: { value: null },
      tAO: { value: null },
      texel: { value: new THREE.Vector2() },
      aoTexel: { value: new THREE.Vector2() },
      cavityPx: { value: 1.5 },
      ridge: { value: 1 },
      valley: { value: 1 },
      cavityOn: { value: 1 },
      aoOn: { value: 1 },
      aoStrength: { value: 0.75 },
    },
    depthTest: true,
    depthWrite: true,
    depthFunc: THREE.AlwaysDepth,
  });

  const quad = new THREE.Mesh<THREE.BufferGeometry, THREE.Material>(quadGeometry, compositeMaterial);
  quad.frustumCulled = false;
  const quadScene = new THREE.Scene();
  quadScene.add(quad);

  function disposeTargets() {
    sceneTarget?.depthTexture?.dispose();
    sceneTarget?.dispose();
    normalTarget?.dispose();
    aoTarget?.dispose();
    sceneTarget = normalTarget = aoTarget = null;
  }

  function ensureTargets() {
    renderer.getDrawingBufferSize(size);
    const nw = Math.max(1, Math.floor(size.x));
    const nh = Math.max(1, Math.floor(size.y));
    if (sceneTarget && nw === w && nh === h) return;
    disposeTargets();
    w = nw;
    h = nh;
    const depthTexture = new THREE.DepthTexture(w, h);
    // Stencil too: clip caps draw with stencil ops during the scene render.
    depthTexture.format = THREE.DepthStencilFormat;
    depthTexture.type = THREE.UnsignedInt248Type;
    sceneTarget = new THREE.WebGLRenderTarget(w, h, {
      type: THREE.HalfFloatType,
      samples: 4,
      depthBuffer: true,
      stencilBuffer: true,
      depthTexture,
    });
    normalTarget = new THREE.WebGLRenderTarget(w, h, {
      type: THREE.UnsignedByteType,
      depthBuffer: true,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
    });
    const aw = Math.max(1, Math.ceil(w / 2));
    const ah = Math.max(1, Math.ceil(h / 2));
    aoTarget = new THREE.WebGLRenderTarget(aw, ah, {
      type: THREE.HalfFloatType,
      depthBuffer: false,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
    });
  }

  function drawQuad(material: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget | null) {
    quad.material = material;
    renderer.setRenderTarget(target);
    renderer.render(quadScene, quadCamera);
  }

  return {
    render(scene, camera, settings) {
      ensureTargets();
      const st = sceneTarget!;
      const nt = normalTarget!;
      const at = aoTarget!;
      const prevTarget = renderer.getRenderTarget();
      const prevAutoClear = renderer.autoClear;

      // 1. The scene, exactly as the plain path draws it, but into a target
      //    whose depth we can read.
      renderer.setRenderTarget(st);
      renderer.clear();
      renderer.render(scene, camera);
      renderer.autoClear = false;

      const proj = (camera as THREE.PerspectiveCamera).projectionMatrix;
      const projInv = (camera as THREE.PerspectiveCamera).projectionMatrixInverse;
      const ortho = (camera as THREE.OrthographicCamera).isOrthographicCamera ? 1 : 0;
      const cavityOn = settings.cavity && (settings.ridge > 0 || settings.valley > 0);

      // 2. Shading normals. Only plain meshes take part: lines, points,
      //    sprites and custom shaders (raymarched volumes / SDFs, whose
      //    proxy box isn't the surface you see) are left out, which reads as
      //    "no normal" (alpha 0) and switches both effects off there.
      scene.traverseVisible((obj) => {
        const mesh = obj as THREE.Mesh;
        if (obj === scene || !(obj as THREE.Object3D & { material?: unknown }).material) return;
        const mat = mesh.material as THREE.Material | THREE.Material[];
        const custom = Array.isArray(mat)
          ? mat.some((m) => (m as THREE.ShaderMaterial).isShaderMaterial)
          : (mat as THREE.ShaderMaterial).isShaderMaterial;
        if (!mesh.isMesh || custom || (mesh as unknown as THREE.Sprite).isSprite) hidden.push(obj);
      });
      for (const o of hidden) o.visible = false;
      const prevOverride = scene.overrideMaterial;
      const prevBackground = scene.background;
      const prevAlpha = renderer.getClearAlpha();
      renderer.getClearColor(clearColor);
      scene.overrideMaterial = normalMaterial;
      scene.background = null;
      renderer.setRenderTarget(nt);
      renderer.setClearColor(NORMAL_CLEAR, 0);
      renderer.clear();
      try {
        renderer.render(scene, camera);
      } finally {
        scene.overrideMaterial = prevOverride;
        scene.background = prevBackground;
        renderer.setClearColor(clearColor, prevAlpha);
        for (const o of hidden) o.visible = true;
        hidden.length = 0;
      }

      // 3. AO at half resolution.
      if (settings.ao) {
        const u = aoMaterial.uniforms;
        u.tDepth.value = st.depthTexture;
        u.tNormal.value = nt.texture;
        u.projInv.value.copy(projInv);
        u.projScale.value.set(proj.elements[0], proj.elements[5]);
        u.isOrtho.value = ortho;
        drawQuad(aoMaterial, at);
      }

      // 4. Composite to the caller's target.
      const cu = compositeMaterial.uniforms;
      cu.tColor.value = st.texture;
      cu.tDepth.value = st.depthTexture;
      cu.tNormal.value = nt.texture;
      cu.tAO.value = at.texture;
      cu.texel.value.set(1 / w, 1 / h);
      cu.aoTexel.value.set(1 / at.width, 1 / at.height);
      // Same feature size on a 1x and a 2x display.
      cu.cavityPx.value = 1.25 * Math.max(1, renderer.getPixelRatio());
      cu.ridge.value = settings.ridge;
      cu.valley.value = settings.valley;
      cu.cavityOn.value = cavityOn ? 1 : 0;
      cu.aoOn.value = settings.ao ? 1 : 0;
      renderer.setRenderTarget(prevTarget);
      renderer.clear();
      quad.material = compositeMaterial;
      renderer.render(quadScene, quadCamera);

      renderer.autoClear = prevAutoClear;
    },
    dispose() {
      disposeTargets();
      normalMaterial.dispose();
      aoMaterial.dispose();
      compositeMaterial.dispose();
      quadGeometry.dispose();
    },
  };
}
