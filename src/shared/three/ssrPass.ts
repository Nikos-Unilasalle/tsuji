import * as THREE from "three";
import { Pass } from "three/examples/jsm/postprocessing/Pass.js";

export interface SsrSettings {
  intensity: number;
  maxDistance: number;
  thickness: number;
  roughnessCutoff: number;
}

const FULLSCREEN_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}
`;

const GBUFFER_VERT = /* glsl */ `
varying vec3 vViewPosition;
#include <common>
#include <batching_pars_vertex>
#include <morphtarget_pars_vertex>
#include <skinning_pars_vertex>
#include <normal_pars_vertex>
void main() {
  #include <beginnormal_vertex>
  #include <morphinstance_vertex>
  #include <morphnormal_vertex>
  #include <skinbase_vertex>
  #include <skinnormal_vertex>
  #include <defaultnormal_vertex>
  #include <normal_vertex>
  #include <begin_vertex>
  #include <morphtarget_vertex>
  #include <skinning_vertex>
  #include <project_vertex>
  vViewPosition = - mvPosition.xyz;
}
`;

const GBUFFER_FRAG = /* glsl */ `
varying vec3 vViewPosition;
uniform float uRoughness;
uniform float uMetalness;
#include <common>
#include <normal_pars_fragment>

vec2 octEncode(vec3 n) {
  n /= (abs(n.x) + abs(n.y) + abs(n.z));
  if (n.z < 0.0) {
    vec2 s = vec2(n.x >= 0.0 ? 1.0 : -1.0, n.y >= 0.0 ? 1.0 : -1.0);
    n.xy = (1.0 - abs(n.yx)) * s;
  }
  return n.xy;
}

void main() {
  #include <normal_fragment_begin>
  // Encode metalness in [0.5, 1.0] for reflective surfaces and 0.0 for unlit/sky.
  float encodedMetal = uMetalness < -0.5 ? 0.0 : clamp(0.5 + uMetalness * 0.5, 0.5, 1.0);
  gl_FragColor = vec4(octEncode(normalize(normal)), uRoughness, encodedMetal);
}
`;

const SSR_FRAG = /* glsl */ `
uniform sampler2D tColor;
uniform sampler2D tDepth;
uniform sampler2D tGBuffer;
uniform mat4 proj;
uniform mat4 projInv;
uniform float isOrtho;
uniform float maxDistance;
uniform float thickness;
uniform float roughnessCutoff;
uniform float ssrIntensity;
varying vec2 vUv;

const int MAX_STEPS = 24;
const int BINARY_STEPS = 4;

float ign(vec2 px) {
  return fract(52.9829189 * fract(dot(px, vec2(0.06711056, 0.00583715))));
}

vec3 octDecode(vec2 f) {
  vec3 n = vec3(f.x, f.y, 1.0 - abs(f.x) - abs(f.y));
  float t = clamp(-n.z, 0.0, 1.0);
  n.x += n.x >= 0.0 ? -t : t;
  n.y += n.y >= 0.0 ? -t : t;
  return normalize(n);
}

vec3 viewPosAt(vec2 uv, float d) {
  vec4 clip = vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
  vec4 v = projInv * clip;
  return v.xyz / v.w;
}

vec2 projectToUv(vec3 viewPos, out float ndcDepth) {
  vec4 clip = proj * vec4(viewPos, 1.0);
  vec3 ndc = clip.xyz / clip.w;
  ndcDepth = ndc.z * 0.5 + 0.5;
  return ndc.xy * 0.5 + 0.5;
}

void main() {
  vec4 g = texture2D(tGBuffer, vUv);
  if (g.a < 0.45 || ssrIntensity <= 0.001) {
    gl_FragColor = vec4(0.0);
    return;
  }
  float roughness = clamp(g.b, 0.0, 1.0);
  float metalness = clamp((g.a - 0.5) * 2.0, 0.0, 1.0);
  if (roughness >= roughnessCutoff) {
    gl_FragColor = vec4(0.0);
    return;
  }

  float d = texture2D(tDepth, vUv).x;
  if (d >= 1.0) {
    gl_FragColor = vec4(0.0);
    return;
  }

  vec3 P = viewPosAt(vUv, d);
  vec3 N = octDecode(g.rg);
  vec3 V = isOrtho > 0.5 ? vec3(0.0, 0.0, 1.0) : normalize(-P);
  vec3 R = normalize(reflect(-V, N));

  float backFade = 1.0 - smoothstep(0.25, 0.65, R.z);
  if (backFade <= 0.001) {
    gl_FragColor = vec4(0.0);
    return;
  }

  float stepSize = maxDistance / float(MAX_STEPS);
  float jitter = ign(gl_FragCoord.xy);
  vec3 rayStart = P + N * max(0.015, 0.004 * abs(P.z)) + R * (stepSize * 0.25 * jitter);
  vec3 prevPos = rayStart;
  bool hit = false;
  vec2 hitUv = vec2(0.0);
  float hitT = 0.0;

  for (int i = 1; i <= MAX_STEPS; i++) {
    float t = (float(i) + jitter * 0.5) * stepSize;
    vec3 curPos = rayStart + R * t;
    float rayDepth;
    vec2 uv = projectToUv(curPos, rayDepth);
    if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0 || rayDepth <= 0.0 || rayDepth >= 1.0) {
      break;
    }
    float sceneD = texture2D(tDepth, uv).x;
    if (sceneD < 1.0) {
      float sceneZ = viewPosAt(uv, sceneD).z;
      float diff = sceneZ - curPos.z;
      if (diff > 0.0 && diff < thickness + stepSize * 0.5) {
        vec3 lo = prevPos;
        vec3 hi = curPos;
        hitUv = uv;
        for (int b = 0; b < BINARY_STEPS; b++) {
          vec3 mid = 0.5 * (lo + hi);
          float midRayD;
          vec2 midUv = clamp(projectToUv(mid, midRayD), 0.0, 1.0);
          float midSceneD = texture2D(tDepth, midUv).x;
          float midSceneZ = midSceneD < 1.0 ? viewPosAt(midUv, midSceneD).z : -1e6;
          if (midSceneZ - mid.z > 0.0) {
            hi = mid;
            hitUv = midUv;
          } else {
            lo = mid;
          }
        }
        hit = true;
        hitT = t;
        break;
      }
    }
    prevPos = curPos;
  }

  if (!hit || texture2D(tDepth, hitUv).x >= 1.0 || length(hitUv - vUv) < 0.004) {
    gl_FragColor = vec4(0.0);
    return;
  }

  vec2 edge = smoothstep(0.0, 0.12, hitUv) * (1.0 - smoothstep(0.88, 1.0, hitUv));
  float edgeFade = edge.x * edge.y;
  float distFade = 1.0 - smoothstep(maxDistance * 0.6, maxDistance, hitT);
  float roughRatio = clamp(roughness / max(roughnessCutoff, 0.001), 0.0, 1.0);
  float roughFade = pow(1.0 - roughRatio, 1.5);
  float ndotv = clamp(dot(N, V), 0.0, 1.0);
  float fresnel = mix(0.04 + 0.96 * pow(1.0 - ndotv, 5.0), 0.92, metalness);
  float alpha = clamp(edgeFade * distFade * roughFade * backFade * fresnel * ssrIntensity, 0.0, 1.0);

  vec3 reflColor = max(texture2D(tColor, hitUv).rgb, vec3(0.0));
  // Premultiply by alpha so neighborhood filtering never bleeds black from unhit pixels.
  gl_FragColor = vec4(reflColor * alpha, alpha);
}
`;

const COMPOSITE_FRAG = /* glsl */ `
uniform sampler2D tColor;
uniform sampler2D tDepth;
uniform sampler2D tGBuffer;
uniform sampler2D tSSR;
uniform vec2 ssrTexel;
uniform float applyOutput;
varying vec2 vUv;

void main() {
  vec4 base = texture2D(tColor, vUv);
  float d = texture2D(tDepth, vUv).x;
  if (applyOutput > 0.5) {
    // Preserve scene depth in the default framebuffer so the 3D ground grid stays depth-occluded.
    gl_FragDepth = d;
  }

  vec4 g = texture2D(tGBuffer, vUv);
  vec4 ssr = texture2D(tSSR, vUv);
  if (g.a >= 0.45 && ssr.a > 0.001) {
    float roughness = clamp(g.b, 0.0, 1.0);
    float metalness = clamp((g.a - 0.5) * 2.0, 0.0, 1.0);
    vec2 spread = ssrTexel * (0.75 + roughness * 3.0);
    vec4 s1 = texture2D(tSSR, vUv + vec2(spread.x, spread.y));
    vec4 s2 = texture2D(tSSR, vUv + vec2(-spread.x, spread.y));
    vec4 s3 = texture2D(tSSR, vUv + vec2(spread.x, -spread.y));
    vec4 s4 = texture2D(tSSR, vUv + vec2(-spread.x, -spread.y));
    vec4 filtered = ssr * 0.4 + (s1 + s2 + s3 + s4) * 0.15;
    if (filtered.a > 0.001) {
      vec3 ssrColor = filtered.rgb / filtered.a;
      float maxC = max(base.r, max(base.g, base.b));
      vec3 chroma = maxC > 0.02 ? base.rgb / maxC : vec3(1.0);
      vec3 tint = mix(vec3(1.0), clamp(chroma, 0.0, 1.0), metalness * 0.65);
      base.rgb = mix(base.rgb, ssrColor * tint, filtered.a);
    }
  }

  gl_FragColor = base;
  if (applyOutput > 0.5) {
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
}
`;

/**
 * Half-resolution Screen-Space Reflections (SSR) pass for inter-object reflections.
 *
 * Uses one lightweight half-resolution G-buffer pass (octahedral view normal,
 * roughness, metalness) + one half-resolution raymarch pass, keeping opaque
 * scene geometry rendered only once when paired with the beauty target.
 */
export class SsrPass {
  private w = 0;
  private h = 0;
  private sceneTarget: THREE.WebGLRenderTarget | null = null;
  private gBufferTarget: THREE.WebGLRenderTarget | null = null;
  private ssrTarget: THREE.WebGLRenderTarget | null = null;

  private readonly quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly quadGeometry = new THREE.PlaneGeometry(2, 2);
  private readonly quadScene = new THREE.Scene();
  private readonly gBufCache = new WeakMap<THREE.Material, THREE.ShaderMaterial>();
  private readonly hidden: THREE.Object3D[] = [];
  private readonly swapped: { obj: THREE.Object3D; material: THREE.Material | THREE.Material[] }[] = [];
  private readonly clearColor = new THREE.Color();

  private readonly ssrMaterial = new THREE.ShaderMaterial({
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: SSR_FRAG,
    uniforms: {
      tColor: { value: null },
      tDepth: { value: null },
      tGBuffer: { value: null },
      proj: { value: new THREE.Matrix4() },
      projInv: { value: new THREE.Matrix4() },
      isOrtho: { value: 0 },
      maxDistance: { value: 8 },
      thickness: { value: 0.25 },
      roughnessCutoff: { value: 0.35 },
      ssrIntensity: { value: 1 },
    },
    depthTest: false,
    depthWrite: false,
  });

  private readonly compositeMaterial = new THREE.ShaderMaterial({
    vertexShader: FULLSCREEN_VERT,
    fragmentShader: COMPOSITE_FRAG,
    uniforms: {
      tColor: { value: null },
      tDepth: { value: null },
      tGBuffer: { value: null },
      tSSR: { value: null },
      ssrTexel: { value: new THREE.Vector2() },
      applyOutput: { value: 1 },
    },
    depthTest: true,
    depthWrite: true,
    depthFunc: THREE.AlwaysDepth,
  });

  private readonly quad = new THREE.Mesh<THREE.BufferGeometry, THREE.Material>(this.quadGeometry, this.compositeMaterial);

  constructor() {
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);
  }

  private disposeTargets(): void {
    this.sceneTarget?.depthTexture?.dispose();
    this.sceneTarget?.dispose();
    this.gBufferTarget?.depthTexture?.dispose();
    this.gBufferTarget?.dispose();
    this.ssrTarget?.dispose();
    this.sceneTarget = this.gBufferTarget = this.ssrTarget = null;
  }

  private ensureTargets(nw: number, nh: number, withSceneTarget: boolean): void {
    const needScene = withSceneTarget && !this.sceneTarget;
    if (this.gBufferTarget && nw === this.w && nh === this.h && !needScene) return;
    if (nw !== this.w || nh !== this.h) this.disposeTargets();
    this.w = nw;
    this.h = nh;

    if (withSceneTarget && !this.sceneTarget) {
      const depthTexture = new THREE.DepthTexture(nw, nh);
      depthTexture.format = THREE.DepthStencilFormat;
      depthTexture.type = THREE.UnsignedInt248Type;
      this.sceneTarget = new THREE.WebGLRenderTarget(nw, nh, {
        type: THREE.HalfFloatType,
        samples: 4,
        depthBuffer: true,
        stencilBuffer: true,
        depthTexture,
      });
    }

    const aw = Math.max(1, Math.ceil(nw / 2));
    const ah = Math.max(1, Math.ceil(nh / 2));
    if (!this.gBufferTarget) {
      const gDepth = new THREE.DepthTexture(aw, ah);
      gDepth.format = THREE.DepthFormat;
      gDepth.type = THREE.UnsignedIntType;
      this.gBufferTarget = new THREE.WebGLRenderTarget(aw, ah, {
        type: THREE.HalfFloatType,
        depthBuffer: true,
        depthTexture: gDepth,
        minFilter: THREE.NearestFilter,
        magFilter: THREE.NearestFilter,
      });
    }
    if (!this.ssrTarget) {
      this.ssrTarget = new THREE.WebGLRenderTarget(aw, ah, {
        type: THREE.HalfFloatType,
        depthBuffer: false,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
      });
    }
  }

  private getGBufferMaterial(src: THREE.Material): THREE.ShaderMaterial {
    const std = src as THREE.MeshStandardMaterial;
    const isBasic = (src as THREE.MeshBasicMaterial).isMeshBasicMaterial;
    const roughness = typeof std.roughness === "number" ? THREE.MathUtils.clamp(std.roughness, 0, 1) : 0.6;
    const metalness = isBasic ? -1.0 : typeof std.metalness === "number" ? THREE.MathUtils.clamp(std.metalness, 0, 1) : 0.0;
    const flatShading = Boolean(std.flatShading);

    let cached = this.gBufCache.get(src);
    if (!cached || cached.side !== src.side || Boolean((cached as { flatShading?: boolean }).flatShading) !== flatShading) {
      cached?.dispose();
      cached = new THREE.ShaderMaterial({
        vertexShader: GBUFFER_VERT,
        fragmentShader: GBUFFER_FRAG,
        uniforms: {
          uRoughness: { value: roughness },
          uMetalness: { value: metalness },
        },
        side: src.side,
      });
      (cached as { flatShading?: boolean }).flatShading = flatShading;
      this.gBufCache.set(src, cached);
    } else {
      cached.uniforms.uRoughness.value = roughness;
      cached.uniforms.uMetalness.value = metalness;
    }
    return cached;
  }

  private renderGBuffer(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera): void {
    scene.traverseVisible((obj) => {
      if (obj === scene || !(obj as THREE.Object3D & { material?: unknown }).material) return;
      const mesh = obj as THREE.Mesh;
      const mat = mesh.material as THREE.Material | THREE.Material[];
      const firstMat = Array.isArray(mat) ? mat[0] : mat;
      const isCustom = Array.isArray(mat)
        ? mat.some((m) => (m as THREE.ShaderMaterial).isShaderMaterial)
        : (mat as THREE.ShaderMaterial).isShaderMaterial;
      const skipTransparent = firstMat && firstMat.transparent && !((firstMat as THREE.MeshPhysicalMaterial).transmission > 0);
      if (!mesh.isMesh || isCustom || skipTransparent || (mesh as unknown as THREE.Sprite).isSprite || obj.userData?.isHelper) {
        this.hidden.push(obj);
        return;
      }
      this.swapped.push({ obj, material: mat });
      mesh.material = Array.isArray(mat) ? mat.map((m) => this.getGBufferMaterial(m)) : this.getGBufferMaterial(mat);
    });
    for (const o of this.hidden) o.visible = false;

    const prevBg = scene.background;
    const prevFog = scene.fog;
    const prevAlpha = renderer.getClearAlpha();
    renderer.getClearColor(this.clearColor);
    scene.background = null;
    scene.fog = null;
    renderer.setRenderTarget(this.gBufferTarget);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    try {
      renderer.render(scene, camera);
    } finally {
      scene.background = prevBg;
      scene.fog = prevFog;
      renderer.setClearColor(this.clearColor, prevAlpha);
      for (const s of this.swapped) (s.obj as THREE.Mesh).material = s.material;
      this.swapped.length = 0;
      for (const o of this.hidden) o.visible = true;
      this.hidden.length = 0;
    }
  }

  private runSsrAndComposite(
    renderer: THREE.WebGLRenderer,
    camera: THREE.Camera,
    colorTex: THREE.Texture,
    depthTex: THREE.Texture,
    settings: SsrSettings,
    target: THREE.WebGLRenderTarget | null,
    applyOutput: boolean,
  ): void {
    const gt = this.gBufferTarget!;
    const st = this.ssrTarget!;
    const proj = (camera as THREE.PerspectiveCamera).projectionMatrix;
    const projInv = (camera as THREE.PerspectiveCamera).projectionMatrixInverse;
    const ortho = (camera as THREE.OrthographicCamera).isOrthographicCamera ? 1 : 0;

    const u = this.ssrMaterial.uniforms;
    u.tColor.value = colorTex;
    u.tDepth.value = depthTex;
    u.tGBuffer.value = gt.texture;
    u.proj.value.copy(proj);
    u.projInv.value.copy(projInv);
    u.isOrtho.value = ortho;
    u.maxDistance.value = Math.max(0.5, settings.maxDistance);
    u.thickness.value = Math.max(0.01, settings.thickness);
    u.roughnessCutoff.value = THREE.MathUtils.clamp(settings.roughnessCutoff, 0.02, 1.0);
    u.ssrIntensity.value = Math.max(0, settings.intensity);

    this.quad.material = this.ssrMaterial;
    renderer.setRenderTarget(st);
    renderer.render(this.quadScene, this.quadCamera);

    const cu = this.compositeMaterial.uniforms;
    cu.tColor.value = colorTex;
    cu.tDepth.value = depthTex;
    cu.tGBuffer.value = gt.texture;
    cu.tSSR.value = st.texture;
    cu.ssrTexel.value.set(1 / st.width, 1 / st.height);
    cu.applyOutput.value = applyOutput ? 1 : 0;
    this.compositeMaterial.depthTest = applyOutput;
    this.compositeMaterial.depthWrite = applyOutput;

    renderer.setRenderTarget(target);
    if (applyOutput) renderer.clear();
    this.quad.material = this.compositeMaterial;
    renderer.render(this.quadScene, this.quadCamera);
  }

  /** Standalone render path (no EffectComposer): renders scene -> G-buffer -> SSR -> screen. */
  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, settings: SsrSettings): void {
    const size = new THREE.Vector2();
    renderer.getDrawingBufferSize(size);
    const nw = Math.max(1, Math.floor(size.x));
    const nh = Math.max(1, Math.floor(size.y));
    this.ensureTargets(nw, nh, true);

    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;

    renderer.setRenderTarget(this.sceneTarget);
    renderer.clear();
    renderer.render(scene, camera);
    renderer.autoClear = false;

    this.renderGBuffer(renderer, scene, camera);
    this.runSsrAndComposite(
      renderer,
      camera,
      this.sceneTarget!.texture,
      this.sceneTarget!.depthTexture!,
      settings,
      prevTarget,
      true,
    );

    renderer.autoClear = prevAutoClear;
  }

  /** Linear HDR render path inside EffectComposer (between RenderPass and post/OutputPass). */
  renderComposer(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.Camera,
    readBuffer: THREE.WebGLRenderTarget,
    writeBuffer: THREE.WebGLRenderTarget,
    renderToScreen: boolean,
    settings: SsrSettings,
  ): void {
    const nw = Math.max(1, readBuffer.width);
    const nh = Math.max(1, readBuffer.height);
    this.ensureTargets(nw, nh, false);

    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    this.renderGBuffer(renderer, scene, camera);
    this.runSsrAndComposite(
      renderer,
      camera,
      readBuffer.texture,
      this.gBufferTarget!.depthTexture!,
      settings,
      renderToScreen ? null : writeBuffer,
      false,
    );
    renderer.autoClear = prevAutoClear;
  }

  dispose(): void {
    this.disposeTargets();
    this.ssrMaterial.dispose();
    this.compositeMaterial.dispose();
    this.quadGeometry.dispose();
  }
}

/** EffectComposer adapter wrapping SsrPass so SSR integrates seamlessly with Bloom/DOF/Grading. */
export class ComposerSsrPass extends Pass {
  private readonly ssr: SsrPass;
  private scene: THREE.Scene;
  private camera: THREE.Camera;
  private settings: SsrSettings = { intensity: 1, maxDistance: 8, thickness: 0.25, roughnessCutoff: 0.35 };

  constructor(ssr: SsrPass, scene: THREE.Scene, camera: THREE.Camera) {
    super();
    this.ssr = ssr;
    this.scene = scene;
    this.camera = camera;
    this.needsSwap = true;
  }

  configure(scene: THREE.Scene, camera: THREE.Camera, settings: SsrSettings): void {
    this.scene = scene;
    this.camera = camera;
    this.settings = settings;
  }

  render(
    renderer: THREE.WebGLRenderer,
    writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget,
  ): void {
    this.ssr.renderComposer(renderer, this.scene, this.camera, readBuffer, writeBuffer, this.renderToScreen, this.settings);
  }
}
