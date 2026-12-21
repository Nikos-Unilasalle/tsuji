import * as THREE from "three";
import { composeTextureUv } from "../textureUv";
import { FONT_FILE_ACCEPT, parseFontFile } from "../../three/fonts/fontFile";
import { buildTextGeometry } from "../../three/fonts/textGeometry";
import { faceCamera } from "../billboard";
import { Font } from "three/examples/jsm/loaders/FontLoader.js";
import { NodeDefinition, ParamFieldDef } from "../types";
import { toBoolean } from "../sockets";
import { defaultFont } from "../../three/fonts/helvetikerFont";
import { BUILTIN_FONTS, FONT_NAMES } from "../../three/fonts/fonts";
import { createNodeCache, disposeObject3D } from "../nodeCaches";
import { asVector3, composeNativeMatrix, preserveModifierUserData } from "./transform";
import { worldMatrixOf } from "../objectPosition";
import { notePolyAttributeSource } from "../mesh/polyIO";
import { createQuadBox, createQuadPlane, createQuadSphere, PolyMesh, QuadSphereMethod, quadMeshToBufferGeometry, syncLooseEdgeLines } from "../quadMesh";

export function numberInput(input: unknown, param: unknown, fallback: number): number {
  const raw = input !== undefined ? input : param;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

const DEG_TO_RAD = Math.PI / 180;

/**
 * A scalar angle socket, in the unit the panel already claims.
 *
 * Angle params marked `degrees: true` are *stored* in radians and only
 * converted for display (ParamPanel's toDisplayUnit/toStoredUnit), which is
 * right for the stored number but wrong for a wired one: a Value node
 * carries a plain unitless number, so `numberInput` handed the raw 36
 * straight through as 36 *radians* while the field beside it said "Arc
 * Angle (°)". Driving an angle from the graph therefore meant silently
 * working in a different unit than typing the same number by hand.
 *
 * So the wired value is read as degrees — matching the label — while the
 * param keeps its stored radians.
 *
 * This is deliberately only for `value`-typed angle sockets. Vector
 * `rotation` sockets stay radians: those are fed by other nodes' rotation
 * *outputs* (Rolling, Decompose Matrix, Wiggle), so the unit has to survive
 * a round trip through a wire rather than match a text field.
 *
 * It takes the whole `inputs`/`params`/`ctx` triple rather than one value on
 * purpose: the conversion may ONLY happen for a socket a wire actually
 * reaches. The evaluator fills every unconnected socket from the node's own
 * params (see evaluate.ts), so `inputs[key] !== undefined` is true either way
 * — reading it as "is this driven" converts the panel's own stored radians a
 * second time, and the field needs ~10300 to mean 180°. `connectedInputs` is
 * the only reliable test, and hiding it in here means a call site cannot get
 * it wrong.
 */
export function degreesInput(
  inputs: Record<string, unknown>,
  params: Record<string, unknown>,
  key: string,
  ctx: { connectedInputs?: ReadonlySet<string> },
  fallbackRadians: number,
): number {
  if (ctx.connectedInputs?.has(key)) {
    const wired = Number(inputs[key]);
    if (Number.isFinite(wired)) return wired * DEG_TO_RAD;
  }
  const stored = Number(params[key]);
  return Number.isFinite(stored) ? stored : fallbackRadians;
}

/**
 * The time a time-driven node should run on.
 *
 * A node can't just test `inputs.time !== undefined` to see whether its Time
 * socket is wired: the evaluator fills every unconnected socket with that
 * socket's default param, so an unwired Time reads as a perfectly valid 0 and
 * the node freezes at the first frame forever. `connectedInputs` is the only
 * thing that actually knows, which is why it exists (see EvalContext).
 *
 * Wired: use the incoming value, so a Time Remap or a scrubbed clock drives the
 * node. Unwired: fall back to the graph's own clock, so the node animates out
 * of the box instead of standing still.
 */
export function clockInput(
  inputs: Record<string, unknown>,
  params: Record<string, unknown>,
  ctx: { time?: number; connectedInputs?: ReadonlySet<string> },
  socketId = "time",
): number {
  if (ctx.connectedInputs ? ctx.connectedInputs.has(socketId) : inputs[socketId] !== undefined) {
    return numberInput(inputs[socketId], params[socketId], 0);
  }
  const clock = Number(ctx.time);
  return Number.isFinite(clock) ? clock : 0;
}

export function asColor(v: unknown, fallback = new THREE.Color(0xffffff)): THREE.Color {
  if (v instanceof THREE.Color) return v;
  if (typeof v === "object" && v !== null && "r" in v && "g" in v && "b" in v) {
    const { r, g, b } = v as { r: number; g: number; b: number };
    return new THREE.Color(r, g, b);
  }
  if (typeof v === "string" || typeof v === "number") {
    try {
      return new THREE.Color(v as any);
    } catch {
      return fallback;
    }
  }
  return fallback;
}

interface PrimitiveTextureState {
  textureMap?: THREE.Texture;
  normalMap?: THREE.Texture;
  roughnessMap?: THREE.Texture;
  lastTexturePath?: string;
  lastNormalPath?: string;
  lastRoughnessPath?: string;
}

const primitiveTextureCache = createNodeCache<PrimitiveTextureState>();

function getOrCreatePrimitiveTextureState(nodeId: string): PrimitiveTextureState {
  let state = primitiveTextureCache.get(nodeId);
  if (!state) {
    state = {};
    primitiveTextureCache.set(nodeId, state);
  }
  return state;
}

/** A map's repeat and offset. */
export interface UvTiling {
  scaleX: number;
  scaleY: number;
  offsetX: number;
  offsetY: number;
}

export interface TextureParams {
  activeDiffuse: THREE.Texture | null;
  activeNormal: THREE.Texture | null;
  activeRoughness: THREE.Texture | null;
  scaleX: number;
  scaleY: number;
  offsetX: number;
  offsetY: number;
  /** The normal / roughness maps' own tiling when their texture node gave them one (else the fields above). */
  normalUv?: UvTiling;
  roughnessUv?: UvTiling;
  /** Map the diffuse texture by triplanar projection instead of the UVs (see TRIPLANAR_PARAM_FIELDS). */
  triplanar?: boolean;
  /** How sharply the three projections hand over at the surface's bends (higher: crisper, 1: soft). */
  triplanarBlend?: number;
}

/**
 * Whether a diffuse texture actually carries transparent pixels. A material
 * must be `transparent` for PNG alpha to show, but marking it so for *every*
 * textured material would push those objects into three.js's transparent pass —
 * and the transmission buffer only renders opaque objects, so textured objects
 * would silently vanish behind glass. The check is one-time per texture.
 */
const textureAlphaCache = new WeakMap<THREE.Texture, boolean>();

export function textureHasAlpha(tex: THREE.Texture): boolean {
  // A texture a GPU pass drew into has no pixels to scan; the node that knows
  // it carries alpha (Apply Mask) says so.
  if (tex.userData?.hasAlpha === true) return true;
  const cached = textureAlphaCache.get(tex);
  if (cached !== undefined) return cached;

  let hasAlpha = false;
  const img = tex.image as unknown;
  try {
    if (img && typeof img === "object" && "data" in img) {
      const data = (img as { data: ArrayLike<number> }).data;
      if (data && typeof data.length === "number") {
        for (let i = 3; i < data.length; i += 4) {
          if (data[i] < 255) {
            hasAlpha = true;
            break;
          }
        }
      }
    } else if (typeof document !== "undefined" && img) {
      const el = img as {
        width?: number;
        height?: number;
        videoWidth?: number;
        videoHeight?: number;
        getContext?: (type: string, opts?: object) => { getImageData: (x: number, y: number, w: number, h: number) => { data: ArrayLike<number> } } | null;
      };
      const w = el.width || el.videoWidth || 0;
      const h = el.height || el.videoHeight || 0;
      if (w > 0 && h > 0) {
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (ctx) {
          ctx.drawImage(img as CanvasImageSource, 0, 0);
          const data = ctx.getImageData(0, 0, w, h).data;
          for (let i = 3; i < data.length; i += 4) {
            if (data[i] < 255) {
              hasAlpha = true;
              break;
            }
          }
        }
      }
    }
  } catch {
    hasAlpha = false;
  }

  textureAlphaCache.set(tex, hasAlpha);
  return hasAlpha;
}

/** `prefix` + `key` with the first letter of key capitalised — "surface" + "color" → "surfaceColor". */
export function prefixedParamKey(prefix: string, key: string): string {
  return prefix ? `${prefix}${key.charAt(0).toUpperCase()}${key.slice(1)}` : key;
}

export function extractTextureParams(
  inputs: Record<string, unknown>,
  params: Record<string, unknown>,
  nodeId: string,
  prefix = ""
): TextureParams {
  const state = getOrCreatePrimitiveTextureState(nodeId);
  const p = (key: string) => prefixedParamKey(prefix, key);

  const texPath = typeof params[p("texturePath")] === "string" ? (params[p("texturePath")] as string) : "";
  if (!texPath && state.textureMap) {
    state.textureMap.dispose();
    state.textureMap = undefined;
    state.lastTexturePath = "";
  }
  const normPath = typeof params[p("normalMapPath")] === "string" ? (params[p("normalMapPath")] as string) : "";
  if (!normPath && state.normalMap) {
    state.normalMap.dispose();
    state.normalMap = undefined;
    state.lastNormalPath = "";
  }
  const roughPath = typeof params[p("roughnessMapPath")] === "string" ? (params[p("roughnessMapPath")] as string) : "";
  if (!roughPath && state.roughnessMap) {
    state.roughnessMap.dispose();
    state.roughnessMap = undefined;
    state.lastRoughnessPath = "";
  }

  const diffuseVal = inputs[p("texture")];
  const normalVal = inputs[p("normal")];
  const roughnessVal = inputs[p("roughnessMap")];
  const inputDiffuse = diffuseVal instanceof THREE.Texture && diffuseVal.image ? diffuseVal : null;
  const inputNormal = normalVal instanceof THREE.Texture && normalVal.image ? normalVal : null;
  const inputRoughness = roughnessVal instanceof THREE.Texture && roughnessVal.image ? roughnessVal : null;

  const activeDiffuse = inputDiffuse || state.textureMap || null;
  const activeNormal = inputNormal || state.normalMap || null;
  const activeRoughness = inputRoughness || state.roughnessMap || null;

  let scaleX = Number(params[p("uvScaleX")]);
  if (!Number.isFinite(scaleX)) scaleX = 1;
  let scaleY = Number(params[p("uvScaleY")]);
  if (!Number.isFinite(scaleY)) scaleY = 1;

  if (inputs[p("uvScale")] instanceof THREE.Vector3) {
    scaleX = (inputs[p("uvScale")] as THREE.Vector3).x;
    scaleY = (inputs[p("uvScale")] as THREE.Vector3).y;
  }

  let offsetX = Number(params[p("uvOffsetX")]);
  if (!Number.isFinite(offsetX)) offsetX = 0;
  let offsetY = Number(params[p("uvOffsetY")]);
  if (!Number.isFinite(offsetY)) offsetY = 0;

  if (inputs[p("uvOffset")] instanceof THREE.Vector3) {
    offsetX = (inputs[p("uvOffset")] as THREE.Vector3).x;
    offsetY = (inputs[p("uvOffset")] as THREE.Vector3).y;
  }

  const triplanar = toBoolean(params[p("triplanar")] ?? 0);
  const triplanarBlend = Math.max(1, numberInput(undefined, params[p("triplanarBlend")], 4));

  // Each wired texture's own UV Scale / Offset (its texture node's), under the object's.
  const own = { scaleX, scaleY, offsetX, offsetY };
  return {
    activeDiffuse,
    activeNormal,
    activeRoughness,
    ...composeTextureUv(own, inputDiffuse),
    normalUv: composeTextureUv(own, inputNormal),
    roughnessUv: composeTextureUv(own, inputRoughness),
    triplanar,
    triplanarBlend,
  };
}

export interface MaterialParams {
  color: THREE.Color;
  emissive: THREE.Color;
  emissiveIntensity: number;
  shadeless: boolean;
  roughness: number;
  metalness: number;
  wireframe: boolean;
  opacity: number;
  /** 0..1 — how much light passes through the surface (0 = opaque). Upgrades the material to MeshPhysicalMaterial. */
  transmission: number;
  /** Physical-material thickness in world units — how glass-like the transmission looks. */
  thickness: number;
  /** Custom shader material, if provided by a specialized material node */
  customMaterial?: THREE.Material;
}

export function materialParamsFromValue(v: unknown): MaterialParams | null {
  if (typeof v !== "object" || v === null) return null;
  if (v instanceof THREE.Material) {
    return {
      color: new THREE.Color(0xffffff),
      emissive: new THREE.Color(0x000000),
      emissiveIntensity: 1.0,
      shadeless: false,
      roughness: 0.4,
      metalness: 0.1,
      wireframe: false,
      opacity: (v as any).opacity ?? 1.0,
      transmission: 0,
      thickness: 0.5,
      customMaterial: v,
    };
  }
  const m = v as Record<string, unknown>;
  if ("customMaterial" in m && m.customMaterial instanceof THREE.Material) {
    return {
      color: asColor(m.color, new THREE.Color(0xffffff)),
      emissive: asColor(m.emissive, new THREE.Color(0x000000)),
      emissiveIntensity: Math.max(0, numberInput(m.emissiveIntensity, undefined, 1.0)),
      shadeless: toBoolean(m.shadeless),
      roughness: numberInput(m.roughness, undefined, 0.4),
      metalness: numberInput(m.metalness, undefined, 0.1),
      wireframe: toBoolean(m.wireframe),
      opacity: Math.min(1, Math.max(0, numberInput(m.opacity, undefined, 1.0))),
      transmission: Math.min(1, Math.max(0, numberInput(m.transmission, undefined, 0))),
      thickness: Math.max(0, numberInput(m.thickness, undefined, 0.5)),
      customMaterial: m.customMaterial as THREE.Material,
    };
  }
  if (!("color" in m) && !("roughness" in m) && !("opacity" in m)) return null;
  return {
    color: asColor(m.color, new THREE.Color(0xffffff)),
    emissive: asColor(m.emissive, new THREE.Color(0x000000)),
    emissiveIntensity: Math.max(0, numberInput(m.emissiveIntensity, undefined, 1.0)),
    shadeless: toBoolean(m.shadeless),
    roughness: numberInput(m.roughness, undefined, 0.4),
    metalness: numberInput(m.metalness, undefined, 0.1),
    wireframe: toBoolean(m.wireframe),
    opacity: Math.min(1, Math.max(0, numberInput(m.opacity, undefined, 1.0))),
    transmission: Math.min(1, Math.max(0, numberInput(m.transmission, undefined, 0))),
    thickness: Math.max(0, numberInput(m.thickness, undefined, 0.5)),
  };
}

export function extractMaterialParams(
  inputs: Record<string, unknown>,
  params: Record<string, unknown>,
  prefix = ""
): MaterialParams {
  const p = (key: string) => prefixedParamKey(prefix, key);

  const connected = materialParamsFromValue(inputs[p("material")]);
  if (connected) return connected;

  const color = asColor(inputs[p("color")], asColor(params[p("color")], new THREE.Color(0xffffff)));
  const emissive = asColor(inputs[p("emissive")], asColor(params[p("emissive")], new THREE.Color(0x000000)));
  const emissiveIntensity = Math.max(0, numberInput(inputs[p("emissiveIntensity")], params[p("emissiveIntensity")], 1.0));
  const shadeless = toBoolean(inputs[p("shadeless")] !== undefined ? inputs[p("shadeless")] : params[p("shadeless")] ?? 0);
  const roughness = numberInput(inputs[p("roughness")], params[p("roughness")], 0.4);
  const metalness = numberInput(inputs[p("metalness")], params[p("metalness")], 0.1);
  const wireframe = toBoolean(inputs[p("wireframe")] !== undefined ? inputs[p("wireframe")] : params[p("wireframe")] ?? 0);
  const opacity = Math.min(1, Math.max(0, numberInput(inputs[p("opacity")], params[p("opacity")], 1.0)));
  const transmission = Math.min(1, Math.max(0, numberInput(inputs[p("transmission")], params[p("transmission")], 0)));
  const thickness = Math.max(0, numberInput(inputs[p("thickness")], params[p("thickness")], 0.5));

  return { color, emissive, emissiveIntensity, shadeless, roughness, metalness, wireframe, opacity, transmission, thickness };
}

/**
 * Applied-signature cache: evaluate runs every frame and would otherwise set
 * `material.needsUpdate = true` (shader recompile) and `texture.needsUpdate =
 * true` (full GPU re-upload) on every single frame — catastrophic with a big
 * texture. We only touch the material when something it depends on changed.
 */
const appliedMaterialSignatures = new WeakMap<THREE.Mesh, string>();

/**
 * A material owned and cached by another node (Worn's shared instance, e.g.)
 * rather than one this function created for `mesh` itself. Reusing it as a
 * "standard material already in place" — mutating its color/roughness in
 * place — would both fail to remove whatever custom look it draws (its shader
 * hook lives outside the PBR uniforms this code touches) and corrupt the
 * cached instance for every other mesh sharing it. Disposing it on the way
 * out would be worse still. It must always be replaced with a fresh material,
 * never reused or disposed, once the socket that supplied it is gone.
 */
function isForeignSharedMaterial(material: THREE.Material | THREE.Material[] | null | undefined): boolean {
  return !Array.isArray(material) && !!(material as any)?.__isSharedCustom;
}

/** The standard material applyMaterialParams made for each mesh, kept while something else sits on it. */
const ownMaterials = new WeakMap<THREE.Mesh, THREE.Material>();
/** Which mesh each of those was made for. */
const materialOwners = new WeakMap<THREE.Material, THREE.Mesh>();
/** What each mesh was last handed from elsewhere: a source's material, or a wired custom one. */
const lentMaterials = new WeakMap<THREE.Mesh, THREE.Material | THREE.Material[]>();

/**
 * Whether `mesh` is only showing someone else's material: one lent to it by
 * inheritSourceMaterial or a Material socket, one applyMaterialParams made
 * for another mesh, or a Material node's cached instance. Such a material is
 * shared — a modifier borrowing its source's, both halves of a Separate,
 * a Merge override — so editing it in place (a Texture wired here, say)
 * repaints every other mesh drawing it, and disposing it breaks them.
 */
/** Whether `material` is the one applyMaterialParams made for `mesh` — its own to edit in place. */
export function isOwnMaterial(mesh: THREE.Mesh, material: THREE.Material): boolean {
  return ownMaterials.get(mesh) === material;
}

function isLentMaterial(mesh: THREE.Mesh, material: THREE.Material | THREE.Material[] | null | undefined): boolean {
  if (!material || material === ownMaterials.get(mesh)) return false;
  if (lentMaterials.get(mesh) === material) return true;
  for (const m of Array.isArray(material) ? material : [material]) {
    if ((m as any)?.__isSharedCustom) return true;
    const owner = materialOwners.get(m);
    if (owner && owner !== mesh) return true;
  }
  return false;
}

/**
 * Some materials need geometry attributes only they know how to compute —
 * Worn's per-triangle curvature is the case in point — and expose a
 * `__prepareGeometry` hook that returns the geometry to actually draw with.
 * A material that lands on unprepared geometry reads those attributes as
 * zero and renders as though it did nothing at all, which is exactly what
 * the whole node looks like from the outside.
 *
 * The hook is idempotent (it returns the geometry untouched once the
 * attributes are on it), so calling this wherever a material is assigned is
 * cheap enough to be unconditional.
 */
export function prepareGeometryForMaterial(mesh: THREE.Mesh, material: THREE.Material | THREE.Material[] | null | undefined): void {
  if (!material || !mesh.geometry) return;
  for (const m of Array.isArray(material) ? material : [material]) {
    const prepare = (m as any)?.__prepareGeometry;
    if (typeof prepare !== "function") continue;
    // The mesh too: a hook may key what it keeps on who draws the geometry.
    const prepared = prepare(mesh.geometry, mesh);
    // Duck-typed rather than `instanceof THREE.BufferGeometry`: a geometry
    // built by a third-party library that bundles its own copy of three
    // (three-bvh-csg's CSG output, notably) fails `instanceof` against ours
    // even though it's a perfectly good BufferGeometry — a hook's result
    // getting silently dropped there looked exactly like Worn material "no
    // longer working" once its input started coming out of a Boolean.
    if (prepared && prepared !== mesh.geometry && typeof (prepared as THREE.BufferGeometry).getAttribute === "function") {
      mesh.geometry = prepared as THREE.BufferGeometry;
    }
  }
}

/**
 * Moves a deformed geometry's vertices so its own bounding box is centred on
 * the mesh's origin, and returns the offset that has to go back onto the
 * mesh's matrix to leave the drawn result exactly where it was
 * (`M' = M · translate(offset)`, since `M · v === M · T(c) · (v - c)`).
 *
 * A deformation evaluates in the space of whatever drives it — a lattice cage,
 * a curve — and writing the result out verbatim leaves the vertices sitting
 * far from their own mesh origin. Nothing about the picture is wrong, and that
 * is why it survived: every consumer that reads the *shape* is fine. The ones
 * that read the object's **position** are not. A rigid body is built at the
 * mesh's origin with the shape hanging off it, so the body's translation — and
 * the node's own Position output, and any Distance or Look At reading it — is
 * a point in empty space metres from the object, and the mass sits somewhere
 * the body does not claim to be.
 *
 * The bounding box centre rather than the vertex centroid: a centroid is
 * weighted by tessellation, so a mesh with a dense cap and a sparse body
 * reports its origin somewhere near the cap.
 */
export function recentreGeometry(geometry: THREE.BufferGeometry): THREE.Vector3 {
  const attribute = geometry.getAttribute("position") as THREE.BufferAttribute | undefined;
  if (!attribute || attribute.count === 0) return new THREE.Vector3();

  // Recomputed, never trusted: a deformed geometry is usually `srcGeom.clone()`
  // with new positions written into it, and the clone carries the *source's*
  // bounding box — which for a box at the origin is centred on nothing, so the
  // recentring silently did nothing at all.
  geometry.computeBoundingBox();
  const centre = geometry.boundingBox!.getCenter(new THREE.Vector3());
  if (centre.lengthSq() < 1e-12) return centre;

  for (let i = 0; i < attribute.count; i++) {
    attribute.setXYZ(i, attribute.getX(i) - centre.x, attribute.getY(i) - centre.y, attribute.getZ(i) - centre.z);
  }
  attribute.needsUpdate = true;
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return centre;
}

/**
 * A modifier inheriting its material straight off the source mesh, rather
 * than from a wired Material input. Same as assigning `mesh.material`, but
 * runs the material's geometry hook — the wired path gets that through
 * applyMaterialParams, and a bare assignment used to skip it (see
 * prepareGeometryForMaterial). Call it *after* the output geometry is in
 * place, so the hook prepares the geometry that will actually be drawn.
 */
export function inheritSourceMaterial(mesh: THREE.Mesh, material: THREE.Material | THREE.Material[] | null | undefined): void {
  if (!material) return;
  mesh.material = material;
  lentMaterials.set(mesh, material);
  prepareGeometryForMaterial(mesh, material);
}

export interface ModifiedMeshOptions {
  /** What arrived on the geometry input: the root, which may be a posed wrapper Group. */
  inputObj: THREE.Object3D;
  /** The mesh inside it this modifier read — the one whose pose and look the output inherits. */
  srcMesh: THREE.Mesh;
  /** The geometry the modifier produced. Omit to keep the one already on the cached mesh. */
  geometry?: THREE.BufferGeometry;
  /** This node's id, for `userData.nodeId` — viewport picking and the gizmo both read it. */
  nodeId: string;
  /**
   * A material from the node's own Material input, when it has one. Falls back
   * to the source's, which is what a modifier unrelated to materials wants.
   */
  material?: THREE.Material | THREE.Material[] | null;
}

/**
 * The one way a mesh modifier hands its result back.
 *
 * Every modifier owes its output the same four things, and each was being
 * written out by hand in every node that needed them — 44 files carrying the
 * same `matrixAutoUpdate = false` incantation, 6 of 30-odd remembering
 * `preserveModifierUserData`, and a material assignment that skipped the
 * material's geometry hook in ten places at once (which is how the Worn node
 * came to look like it did nothing at all). A node that forgot one of the four
 * did not fail; it produced something subtly wrong, usually far downstream.
 *
 * In order, because the order matters:
 *
 *  1. **Geometry**, first, so everything after it acts on what will be drawn.
 *     Assigning the same object back is free — the caller's cache decides
 *     whether anything was rebuilt, and identity is itself a contract (see
 *     nodeContracts.test.ts).
 *  2. **Material**, through inheritSourceMaterial, so a material that needs
 *     attributes computed for it gets to prepare the geometry from step 1.
 *  3. **Pose**, via worldMatrixOf rather than the source's `matrixWorld`,
 *     which is stale mid-evaluation, and rather than its `.matrix`, which is
 *     identity for a mesh nested under a posed wrapper. `matrixAutoUpdate` is
 *     forced off instead of copied: an OBJ-parsed mesh defaults it to true,
 *     and three's render loop would recompute this matrix away next frame.
 *  4. **userData** — pivot, showPivot, and this node's id.
 */
export function emitModifiedMesh(mesh: THREE.Mesh, options: ModifiedMeshOptions): Record<string, unknown> {
  const { inputObj, srcMesh, geometry, nodeId, material } = options;

  if (geometry && geometry !== mesh.geometry) {
    mesh.geometry?.dispose();
    mesh.geometry = geometry;
    notePolyAttributeSource(geometry, srcMesh.geometry);
  }

  inheritSourceMaterial(mesh, material ?? srcMesh.material);

  mesh.matrixAutoUpdate = false;
  mesh.matrix.copy(worldMatrixOf(srcMesh));

  preserveModifierUserData(mesh, inputObj, srcMesh, nodeId);

  return primitiveOutputs(mesh);
}

/** A shadow-casting mesh for a modifier's output, created once and kept in the node's cache. */
export function createModifierMesh(geometry?: THREE.BufferGeometry): THREE.Mesh {
  const mesh = new THREE.Mesh(geometry);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

export function applyMaterialParams(
  mesh: THREE.Mesh,
  matParams: MaterialParams,
  defaultSide: THREE.Side = THREE.FrontSide,
  texParams?: TextureParams
) {
  if (matParams.customMaterial) {
    prepareGeometryForMaterial(mesh, matParams.customMaterial);
    const customSig = "custom:" + (matParams.customMaterial as THREE.Material).uuid;
    if (appliedMaterialSignatures.get(mesh) === customSig && mesh.material === matParams.customMaterial) return;
    appliedMaterialSignatures.set(mesh, customSig);
    if (mesh.material !== matParams.customMaterial) {
      if (isLentMaterial(mesh, mesh.material)) {
        // Not ours to dispose — see isLentMaterial.
      } else if (Array.isArray(mesh.material)) {
        mesh.material.forEach((m) => m.dispose());
      } else if (
        mesh.material &&
        !(mesh.material as any).__isSharedCustom &&
        !(mesh.material instanceof THREE.MeshStandardMaterial) &&
        !(mesh.material instanceof THREE.MeshBasicMaterial) &&
        !(mesh.material instanceof THREE.MeshPhysicalMaterial)
      ) {
        mesh.material.dispose();
      }
      mesh.material = matParams.customMaterial;
    }
    lentMaterials.set(mesh, matParams.customMaterial);
    if (matParams.customMaterial instanceof THREE.ShadowMaterial) {
      mesh.receiveShadow = true;
      mesh.castShadow = false;
    } else {
      mesh.castShadow = true;
    }
    return;
  }
  mesh.castShadow = true;

  // Everything below edits the material on the mesh in place, so it must be
  // this mesh's own: take back the one made for it last time (so a Merge
  // override or a borrowing modifier doesn't cost a new material per frame),
  // or start a fresh one.
  if (isLentMaterial(mesh, mesh.material)) {
    mesh.material = ownMaterials.get(mesh) ?? new THREE.MeshStandardMaterial({ side: defaultSide });
  }

  const alpha = texParams?.activeDiffuse ? textureHasAlpha(texParams.activeDiffuse) : false;
  const signature = [
    matParams.customMaterial ? (matParams.customMaterial as THREE.Material).uuid : "standard",
    matParams.color.getHex(),
    matParams.emissive.getHex(),
    matParams.emissiveIntensity,
    matParams.shadeless,
    matParams.roughness,
    matParams.metalness,
    matParams.wireframe,
    matParams.opacity,
    matParams.transmission,
    matParams.thickness,
    defaultSide,
    texParams?.activeDiffuse?.uuid ?? "",
    texParams?.activeNormal?.uuid ?? "",
    texParams?.activeRoughness?.uuid ?? "",
    texParams?.scaleX,
    texParams?.scaleY,
    texParams?.offsetX,
    texParams?.offsetY,
    texParams?.normalUv ? Object.values(texParams.normalUv).join(",") : "",
    texParams?.roughnessUv ? Object.values(texParams.roughnessUv).join(",") : "",
    texParams?.triplanar ? `tri${texParams.triplanarBlend ?? 4}` : "",
    alpha,
  ].join("|");

  if (appliedMaterialSignatures.get(mesh) === signature && (mesh.material as any)?.__appliedSig === signature) return;
  appliedMaterialSignatures.set(mesh, signature);

  const isTransparent = matParams.opacity < 0.999 || alpha;

  if (matParams.shadeless) {
    if (!(mesh.material instanceof THREE.MeshBasicMaterial) || isForeignSharedMaterial(mesh.material)) {
      if (Array.isArray(mesh.material)) {
        mesh.material.forEach((m) => m.dispose());
      } else if (mesh.material && !isForeignSharedMaterial(mesh.material)) {
        mesh.material.dispose();
      }
      mesh.material = new THREE.MeshBasicMaterial({ side: defaultSide });
    }
    const mat = mesh.material as THREE.MeshBasicMaterial;
    (mat as any).__appliedSig = signature;
    const prevMap = mat.map ?? null;
    const prevTransparent = mat.transparent;
    mat.color.copy(matParams.color);
    mat.wireframe = matParams.wireframe;
    mat.transparent = isTransparent;
    mat.opacity = matParams.opacity;
    mat.side = defaultSide;

    if (texParams?.activeDiffuse) {
      mat.map = texParams.activeDiffuse;
      mat.map.colorSpace = THREE.SRGBColorSpace;
      mat.map.wrapS = THREE.RepeatWrapping;
      mat.map.wrapT = THREE.RepeatWrapping;
      mat.map.repeat.set(texParams.scaleX, texParams.scaleY);
      mat.map.offset.set(texParams.offsetX, texParams.offsetY);
      mat.map.needsUpdate = true;
    } else {
      mat.map = null;
    }

    // needsUpdate forces a full shader recompile — only the *defines* (which
    // map slots are filled, whether it draws transparent) actually need
    // that. Plain uniform changes (color, opacity, wireframe...) already
    // reach the GPU without one; setting it unconditionally here would
    // recompile on every color drag.
    if (mat.map !== prevMap || mat.transparent !== prevTransparent) {
      mat.needsUpdate = true;
    }
  } else {
    const wantPhysical = matParams.transmission > 0;
    if (wantPhysical) {
      if (!(mesh.material instanceof THREE.MeshPhysicalMaterial) || isForeignSharedMaterial(mesh.material)) {
        if (Array.isArray(mesh.material)) {
          mesh.material.forEach((m) => m.dispose());
        } else if (mesh.material && !isForeignSharedMaterial(mesh.material)) {
          mesh.material.dispose();
        }
        mesh.material = new THREE.MeshPhysicalMaterial({ side: defaultSide });
      }
    } else if (mesh.material instanceof THREE.MeshPhysicalMaterial) {
      if (Array.isArray(mesh.material)) {
        mesh.material.forEach((m) => m.dispose());
      } else if (mesh.material && !isForeignSharedMaterial(mesh.material)) {
        mesh.material.dispose();
      }
      mesh.material = new THREE.MeshStandardMaterial({ side: defaultSide });
    } else if (!(mesh.material instanceof THREE.MeshStandardMaterial) || isForeignSharedMaterial(mesh.material)) {
      if (Array.isArray(mesh.material)) {
        mesh.material.forEach((m) => m.dispose());
      } else if (mesh.material && !isForeignSharedMaterial(mesh.material)) {
        mesh.material.dispose();
      }
      mesh.material = new THREE.MeshStandardMaterial({ side: defaultSide });
    }
    const mat = mesh.material as THREE.MeshStandardMaterial;
    const prevMap = mat.map ?? null;
    const prevNormalMap = mat.normalMap ?? null;
    const prevTransparent = mat.transparent;
    mat.color.copy(matParams.color);
    mat.emissive.copy(matParams.emissive);
    mat.emissiveIntensity = matParams.emissiveIntensity;
    mat.roughness = matParams.roughness;
    mat.metalness = matParams.metalness;
    mat.wireframe = matParams.wireframe;
    mat.transparent = isTransparent;
    mat.opacity = matParams.opacity;
    mat.side = defaultSide;

    if (wantPhysical) {
      const physical = mat as THREE.MeshPhysicalMaterial;
      physical.transmission = matParams.transmission;
      physical.thickness = matParams.thickness;
    }

    if (texParams?.activeDiffuse) {
      mat.map = texParams.activeDiffuse;
      mat.map.colorSpace = THREE.SRGBColorSpace;
      mat.map.wrapS = THREE.RepeatWrapping;
      mat.map.wrapT = THREE.RepeatWrapping;
      mat.map.repeat.set(texParams.scaleX, texParams.scaleY);
      mat.map.offset.set(texParams.offsetX, texParams.offsetY);
      mat.map.needsUpdate = true;
    } else {
      mat.map = null;
    }

    if (texParams?.activeNormal) {
      mat.normalMap = texParams.activeNormal;
      mat.normalMap.wrapS = THREE.RepeatWrapping;
      mat.normalMap.wrapT = THREE.RepeatWrapping;
      const uv = texParams.normalUv ?? texParams;
      mat.normalMap.repeat.set(uv.scaleX, uv.scaleY);
      mat.normalMap.offset.set(uv.offsetX, uv.offsetY);
      mat.normalMap.needsUpdate = true;
    } else {
      mat.normalMap = null;
    }

    const prevRoughnessMap = mat.roughnessMap ?? null;
    if (texParams?.activeRoughness) {
      mat.roughnessMap = texParams.activeRoughness;
      mat.roughnessMap.wrapS = THREE.RepeatWrapping;
      mat.roughnessMap.wrapT = THREE.RepeatWrapping;
      const uv = texParams.roughnessUv ?? texParams;
      mat.roughnessMap.repeat.set(uv.scaleX, uv.scaleY);
      mat.roughnessMap.offset.set(uv.offsetX, uv.offsetY);
      mat.roughnessMap.needsUpdate = true;
    } else {
      mat.roughnessMap = null;
    }

    // See the shadeless branch above: only the *defines* need a recompile.
    if (
      mat.map !== prevMap ||
      mat.normalMap !== prevNormalMap ||
      mat.roughnessMap !== prevRoughnessMap ||
      mat.transparent !== prevTransparent
    ) {
      mat.needsUpdate = true;
    }
    (mat as any).__appliedSig = signature;
  }
  const own = mesh.material as THREE.Material;
  configureTriplanar(own as THREE.MeshStandardMaterial, texParams);
  ownMaterials.set(mesh, own);
  materialOwners.set(own, mesh);
}

interface TriplanarUniforms {
  uTriBlend: { value: number };
  uTriScale: { value: THREE.Vector2 };
  uTriOffset: { value: THREE.Vector2 };
}

const TRIPLANAR_VARYINGS = "varying vec3 vTriPos;\nvarying vec3 vTriNormal;";

/*
 * Triplanar map: three planar samples of the map (across X, Y and Z, in
 * object space) blended by how much the surface faces each axis. Replaces
 * three's own map lookup, so everything after it (lighting, alpha test,
 * fog) is untouched.
 */
const TRIPLANAR_MAP_FRAGMENT = `
#ifdef USE_MAP
  vec3 triWeights = pow(abs(normalize(vTriNormal)), vec3(uTriBlend));
  triWeights /= max(triWeights.x + triWeights.y + triWeights.z, 1e-5);
  vec4 sampledDiffuseColor =
    texture2D(map, vTriPos.zy * uTriScale + uTriOffset) * triWeights.x +
    texture2D(map, vTriPos.xz * uTriScale + uTriOffset) * triWeights.y +
    texture2D(map, vTriPos.xy * uTriScale + uTriOffset) * triWeights.z;
  diffuseColor *= sampledDiffuseColor;
#endif
`;

/**
 * Turns triplanar mapping on or off on one of applyMaterialParams' own
 * materials. The shader patch is installed only while it's on (its own
 * program cache key, so it never shares a program with a plain material);
 * its settings are uniforms, so changing them never recompiles.
 */
function configureTriplanar(material: THREE.MeshStandardMaterial | THREE.MeshBasicMaterial, texParams: TextureParams | undefined): void {
  const want = Boolean(texParams?.triplanar && material.map);
  const data = material.userData as { triplanar?: TriplanarUniforms; triplanarOn?: boolean };
  if (want && texParams) {
    const uniforms = (data.triplanar ??= {
      uTriBlend: { value: 4 },
      uTriScale: { value: new THREE.Vector2(1, 1) },
      uTriOffset: { value: new THREE.Vector2() },
    });
    uniforms.uTriBlend.value = Math.max(1, texParams.triplanarBlend ?? 4);
    uniforms.uTriScale.value.set(texParams.scaleX, texParams.scaleY);
    uniforms.uTriOffset.value.set(texParams.offsetX, texParams.offsetY);
  }
  if (want === Boolean(data.triplanarOn)) return;
  data.triplanarOn = want;
  if (want) {
    const uniforms = data.triplanar!;
    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniforms);
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", `#include <common>\n${TRIPLANAR_VARYINGS}`)
        .replace("#include <begin_vertex>", "#include <begin_vertex>\nvTriPos = position;\nvTriNormal = normal;");
      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          `#include <common>\n${TRIPLANAR_VARYINGS}\nuniform float uTriBlend;\nuniform vec2 uTriScale;\nuniform vec2 uTriOffset;`,
        )
        .replace("#include <map_fragment>", TRIPLANAR_MAP_FRAGMENT);
    };
    material.customProgramCacheKey = () => "tsuji-triplanar";
  } else {
    material.onBeforeCompile = THREE.Material.prototype.onBeforeCompile;
    material.customProgramCacheKey = THREE.Material.prototype.customProgramCacheKey;
  }
  material.needsUpdate = true;
}

export function clearAppliedMaterialSignature(mesh: THREE.Mesh): void {
  appliedMaterialSignatures.delete(mesh);
  if (mesh.material) {
    if (Array.isArray(mesh.material)) {
      mesh.material.forEach((m) => delete (m as any).__appliedSig);
    } else {
      delete (mesh.material as any).__appliedSig;
    }
  }
}

export const COMMON_PRIMITIVE_INPUTS = [
  { id: "visible", label: "Visible", type: "value" as const },
  { id: "texture", label: "Texture Map", type: "texture" as const },
  { id: "normal", label: "Normal Map", type: "texture" as const },
  { id: "roughnessMap", label: "Roughness Map", type: "texture" as const },
  { id: "matrix", label: "Matrix", type: "matrix" as const },
  { id: "material", label: "Material", type: "material" as const },
  { id: "uvScale", label: "UV Scale", type: "vector" as const },
  { id: "uvOffset", label: "UV Offset", type: "vector" as const },
];

export const COMMON_PRIMITIVE_OUTPUTS = [
  { id: "geometry", label: "Geometry", type: "geometry" as const },
  { id: "matrix", label: "Matrix", type: "matrix" as const },
];

/**
 * Geometry plus the object's own pose. The geometry socket carries a live
 * THREE object, and reading a position back out of it means walking a parent
 * chain whose cached `matrixWorld` is stale during evaluation — the Matrix4 is
 * the direct handle downstream nodes (Distance, Proximity, Pivot, Look At…)
 * need. It is the object's *local* pose, exactly what this node applied, not
 * its world transform: whatever an Array or Set Instance Transform does to a
 * copy of it later is not part of this node's own state.
 *
 * Cloned, so a downstream node mutating the matrix cannot move the object
 * behind its back.
 */
export function primitiveOutputs(object: THREE.Object3D, params?: Record<string, unknown>): Record<string, unknown> {
  if (params && "pivot" in params) {
    object.userData.pivot = asVector3(params.pivot, new THREE.Vector3());
  }
  if (object.matrixAutoUpdate) object.updateMatrix();
  object.matrixWorldNeedsUpdate = true;
  return { geometry: object, matrix: object.matrix.clone() };
}

export const COMMON_MATERIAL_PARAM_FIELDS: ParamFieldDef[] = [
  { id: "color", label: "Color (fallback)", kind: "color", group: "Material" },
  { id: "emissive", label: "Emissive (Glow)", kind: "color", group: "Material" },
  { id: "emissiveIntensity", label: "Emissive Intensity", kind: "number", step: 0.1, group: "Material" },
  { id: "shadeless", label: "Shadeless (Unlit)", kind: "boolean", group: "Material" },
  { id: "roughness", label: "Roughness", kind: "number", step: 0.05, group: "Material" },
  { id: "metalness", label: "Metalness", kind: "number", step: 0.05, group: "Material" },
  { id: "wireframe", label: "Wireframe", kind: "boolean", group: "Material" },
  { id: "opacity", label: "Opacity", kind: "number", step: 0.05, group: "Material" },
  { id: "transmission", label: "Transmission (Glass)", kind: "number", step: 0.05, group: "Material" },
  { id: "thickness", label: "Glass Thickness", kind: "number", step: 0.05, group: "Material" },
];

/**
 * A second, independent set of material params (for a node that needs to style
 * two objects differently, e.g. a curve and its surface): every field of
 * `COMMON_MATERIAL_PARAM_FIELDS` with a `prefix`ed id and a new group. Keys line
 * up with `extractMaterialParams(..., prefix)`.
 */
export function prefixedMaterialParamFields(prefix: string, group: string): ParamFieldDef[] {
  return COMMON_MATERIAL_PARAM_FIELDS.map((f) => ({
    ...f,
    id: prefixedParamKey(prefix, f.id),
    group,
  }));
}

/**
 * The object's own initial pose — see composeNativeMatrix in transform.ts.
 * Listed first, same convention as TRANSFORM_NODE putting location/rotation/
 * scale ahead of everything else: it's the property every other field here
 * is positioned/oriented/sized relative to.
 */
export const NATIVE_TRANSFORM_PARAM_FIELDS: ParamFieldDef[] = [
  { id: "visible", label: "Visible", kind: "boolean", group: "Transform" },
  { id: "location", label: "Location", kind: "vector", group: "Transform" },
  { id: "rotation", label: "Rotation (°)", kind: "vector", step: 1, degrees: true, group: "Transform" },
  { id: "scale", label: "Scale", kind: "vector", group: "Transform" },
  { id: "showPivot", label: "Show Pivot", kind: "boolean", group: "Transform" },
  { id: "pivot", label: "Pivot Offset", kind: "vector", group: "Transform" },
  // Only meaningful with something wired into Matrix; harmless otherwise,
  // which is why they sit with the transform rather than in a mode of their
  // own. See InheritPivot in transform.ts.
  {
    id: "inheritRotation",
    label: "Inherit Rotation",
    kind: "select",
    options: ["parent", "self", "none"],
    group: "Transform",
  },
  {
    id: "inheritScale",
    label: "Inherit Scale",
    kind: "select",
    options: ["parent", "self", "none"],
    group: "Transform",
  },
];

export function buildPrimitiveDynamicParamFields(extraFields: ParamFieldDef[] = []): () => ParamFieldDef[] {
  return () => [
    ...NATIVE_TRANSFORM_PARAM_FIELDS,
    ...extraFields,
    {
      id: "texturePath",
      label: "Texture Image",
      kind: "file",
      accept: [".png", ".jpg", ".jpeg", ".webp", ".bmp", ".svg"],
      onLoaded: (nodeId, path, content) => {
        const state = getOrCreatePrimitiveTextureState(nodeId);
        state.lastTexturePath = path;
        try {
          const blob = content instanceof Uint8Array ? new Blob([content]) : new Blob([content]);
          const url = URL.createObjectURL(blob);
          const texture = new THREE.TextureLoader().load(
            url,
            (loadedTex) => {
              loadedTex.minFilter = THREE.LinearMipmapLinearFilter;
              loadedTex.magFilter = THREE.LinearFilter;
              loadedTex.generateMipmaps = true;
              URL.revokeObjectURL(url);
              textureAlphaCache.delete(texture);
              const mesh = meshCache.get(nodeId);
              if (mesh && mesh.material) {
                if (Array.isArray(mesh.material)) mesh.material.forEach((m) => (m.needsUpdate = true));
                else mesh.material.needsUpdate = true;
              }
            },
            undefined,
            () => URL.revokeObjectURL(url)
          );
          texture.wrapS = THREE.RepeatWrapping;
          texture.wrapT = THREE.RepeatWrapping;
          texture.colorSpace = THREE.SRGBColorSpace;
          state.textureMap = texture;
        } catch (err) {
          console.error("Failed to load primitive texture image:", err);
        }
      },
    },
    {
      id: "normalMapPath",
      label: "Normal Map",
      kind: "file",
      accept: [".png", ".jpg", ".jpeg", ".webp", ".bmp"],
      onLoaded: (nodeId, path, content) => {
        const state = getOrCreatePrimitiveTextureState(nodeId);
        state.lastNormalPath = path;
        try {
          const blob = content instanceof Uint8Array ? new Blob([content]) : new Blob([content]);
          const url = URL.createObjectURL(blob);
          const texture = new THREE.TextureLoader().load(
            url,
            () => {
              URL.revokeObjectURL(url);
              const mesh = meshCache.get(nodeId);
              if (mesh && mesh.material) {
                if (Array.isArray(mesh.material)) mesh.material.forEach((m) => (m.needsUpdate = true));
                else mesh.material.needsUpdate = true;
              }
            },
            undefined,
            () => URL.revokeObjectURL(url)
          );
          texture.wrapS = THREE.RepeatWrapping;
          texture.wrapT = THREE.RepeatWrapping;
          state.normalMap = texture;
        } catch (err) {
          console.error("Failed to load primitive normal map image:", err);
        }
      },
    },
    {
      id: "roughnessMapPath",
      label: "Roughness Map",
      kind: "file",
      accept: [".png", ".jpg", ".jpeg", ".webp", ".bmp"],
      onLoaded: (nodeId, path, content) => {
        const state = getOrCreatePrimitiveTextureState(nodeId);
        state.lastRoughnessPath = path;
        try {
          const blob = content instanceof Uint8Array ? new Blob([content]) : new Blob([content]);
          const url = URL.createObjectURL(blob);
          const texture = new THREE.TextureLoader().load(
            url,
            () => {
              URL.revokeObjectURL(url);
              const mesh = meshCache.get(nodeId);
              if (mesh && mesh.material) {
                if (Array.isArray(mesh.material)) mesh.material.forEach((m) => (m.needsUpdate = true));
                else mesh.material.needsUpdate = true;
              }
            },
            undefined,
            () => URL.revokeObjectURL(url)
          );
          texture.wrapS = THREE.RepeatWrapping;
          texture.wrapT = THREE.RepeatWrapping;
          state.roughnessMap = texture;
        } catch (err) {
          console.error("Failed to load primitive roughness map image:", err);
        }
      },
    },
    { id: "uvScaleX", label: "UV Scale X (Tile)", kind: "number", step: 0.1 },
    { id: "uvScaleY", label: "UV Scale Y (Tile)", kind: "number", step: 0.1 },
    { id: "uvOffsetX", label: "UV Offset X", kind: "number", step: 0.05 },
    { id: "uvOffsetY", label: "UV Offset Y", kind: "number", step: 0.05 },
    ...TRIPLANAR_PARAM_FIELDS,
    ...COMMON_MATERIAL_PARAM_FIELDS,
  ];
}

/**
 * Triplanar texture mapping: the Texture Map projected along the object's
 * three axes and blended by the surface normal, instead of read through the
 * UVs — for geometry with no usable UVs (welds, metaballs, CSG, heavy
 * modifier stacks). Object space, so the texture sticks to the object when
 * it moves; UV Scale / Offset still tile and shift it, in scene units.
 */
export const TRIPLANAR_PARAM_FIELDS: ParamFieldDef[] = [
  { id: "triplanar", label: "Triplanar (no UVs)", kind: "boolean" },
  { id: "triplanarBlend", label: "Triplanar Blend Sharpness", kind: "number", step: 0.5 },
];

export const COMMON_DEFAULT_PARAMS = {
  visible: 1,
  location: new THREE.Vector3(0, 0, 0),
  rotation: new THREE.Vector3(0, 0, 0),
  scale: new THREE.Vector3(1, 1, 1),
  showPivot: false,
  pivot: new THREE.Vector3(0, 0, 0),
  // "parent" is plain scene-graph parenting — the behaviour before these
  // existed, so every saved scene keeps rendering identically.
  inheritRotation: "parent",
  inheritScale: "parent",
  texturePath: "",
  normalMapPath: "",
  roughnessMapPath: "",
  uvScaleX: 1,
  uvScaleY: 1,
  uvOffsetX: 0,
  uvOffsetY: 0,
  triplanar: 0,
  triplanarBlend: 4,
  color: new THREE.Color(0xffffff),
  emissive: new THREE.Color(0x000000),
  emissiveIntensity: 1.0,
  shadeless: 0,
  roughness: 0.4,
  metalness: 0.1,
  wireframe: 0,
  opacity: 1.0,
  transmission: 0,
  thickness: 0.5,
};

/**
 * Flat primitives — Plane, Disc, Polygon — lying down rather than standing up.
 *
 * three builds every flat shape in the XY plane facing +Z (PlaneGeometry,
 * CircleGeometry, RingGeometry, ShapeGeometry all do), which in a Y-up world
 * puts a new one on its edge like a billboard. That is almost never what a
 * flat shape is for: it is a floor, a ground plate, a disc to stand things on.
 * Every demo that used one had to type the same -90 degrees by hand.
 *
 * -90 degrees about X, not +90: both lay it down, but only this direction
 * leaves the face normal pointing UP, which is what lighting and shadows
 * read. (The materials are DoubleSide so the wrong one still *renders* —
 * it just lights from underneath, which is why it went unnoticed.)
 *
 * Only new nodes are affected: a saved .tsuji stores its own rotation, so
 * existing projects keep whatever they were authored with.
 */
export const FLAT_PRIMITIVE_DEFAULT_PARAMS = {
  ...COMMON_DEFAULT_PARAMS,
  rotation: new THREE.Vector3(-Math.PI / 2, 0, 0),
};

const meshCache = createNodeCache<THREE.Mesh>(disposeObject3D);

function boxMesh(nodeId: string): THREE.Mesh {
  const existing = meshCache.get(nodeId);
  if (existing) return existing;
  const geom = quadMeshToBufferGeometry(createQuadBox(1, 1, 1));
  const mesh = new THREE.Mesh(
    geom,
    new THREE.MeshStandardMaterial({ color: 0xffffff }),
  );
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.userData.nodeId = nodeId;
  meshCache.set(nodeId, mesh);
  return mesh;
}

/** Box 3D geometry primitive with texture mapping, PBR and Shadeless material controls. */
export const OBJECT_BOX_NODE: NodeDefinition = {
  type: "object/box",
  label: "Box",
  category: "primitives",
  pure: true,
  inputs: [...COMMON_PRIMITIVE_INPUTS],
  outputs: [...COMMON_PRIMITIVE_OUTPUTS],
  defaultParams: {
    ...COMMON_DEFAULT_PARAMS,
    location: new THREE.Vector3(0, 0.5, 0),
    pivot: new THREE.Vector3(0, -0.5, 0),
  },
  paramFields: buildPrimitiveDynamicParamFields()(),
  dynamicParamFields: buildPrimitiveDynamicParamFields(),
  evaluate: (inputs, params, ctx) => {
    const mesh = boxMesh(ctx.nodeId);

    if (ctx.nodeId !== ctx.liveEditNodeId) {
      mesh.matrixAutoUpdate = false;
      mesh.matrix.copy(composeNativeMatrix(inputs.matrix, params.location, params.rotation, params.scale, params));
    }

    const matParams = extractMaterialParams(inputs, params);
    const texParams = extractTextureParams(inputs, params, ctx.nodeId);
    applyMaterialParams(mesh, matParams, THREE.FrontSide, texParams);

    return primitiveOutputs(mesh, params);
  },
};

function planeMesh(nodeId: string): THREE.Mesh {
  const existing = meshCache.get(nodeId);
  if (existing) return existing;
  const geom = quadMeshToBufferGeometry(createQuadPlane(1, 1, 1, 1));
  const mesh = new THREE.Mesh(
    geom,
    new THREE.MeshStandardMaterial({ color: 0xffffff, side: THREE.DoubleSide }),
  );
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.userData.nodeId = nodeId;
  meshCache.set(nodeId, mesh);
  return mesh;
}

/**
 * The quad's outline at half-extent `h`, as a function of `p` in [0,1)
 * running counter-clockwise from the bottom-left corner.
 */
function quadPerimeterPoint(h: number, p: number): [number, number] {
  const side = Math.min(3, Math.floor(p * 4));
  const t = p * 4 - side;
  switch (side) {
    case 0: return [-h + 2 * h * t, -h];
    case 1: return [h, -h + 2 * h * t];
    case 2: return [h - 2 * h * t, h];
    default: return [-h, h - 2 * h * t];
  }
}

/**
 * A quad with a centred rectangular hole, meshed as a subdivided frame.
 *
 * ShapeGeometry triangulates a holed outline in a single pass with no grid
 * to subdivide, so building the hole that way made Segments silently do
 * nothing. Both boundaries here are centred axis-aligned squares, so the
 * frame between them maps cleanly onto a grid instead: walk `p` around the
 * perimeter and `r` outward from the inner edge to the outer one, and every
 * cell is a well-formed quad — which is what Edit Mesh Points needs to have
 * something to grab.
 */
function holedQuadGeometry(inner: number, segments: number): THREE.BufferGeometry {
  const around = 4 * segments; // `segments` cells per side
  const stride = segments + 1;
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= around; i++) {
    // The seam vertex is duplicated (i === around repeats i === 0) so its U
    // can reach 1 instead of wrapping back to 0 and mirroring the texture
    // across the last column of cells.
    const p = (i % around) / around;
    const [ix, iy] = quadPerimeterPoint(inner, p);
    const [ox, oy] = quadPerimeterPoint(0.5, p);
    for (let j = 0; j <= segments; j++) {
      const r = j / segments;
      const x = ix + (ox - ix) * r;
      const y = iy + (oy - iy) * r;
      positions.push(x, y, 0);
      normals.push(0, 0, 1);
      // Planar UVs, the same mapping PlaneGeometry gives, so a texture reads
      // identically whether or not the plane has a hole punched in it.
      uvs.push(x + 0.5, y + 0.5);
    }
  }

  for (let i = 0; i < around; i++) {
    for (let j = 0; j < segments; j++) {
      const a = i * stride + j;
      const b = a + stride;
      indices.push(a, a + 1, b, a + 1, b + 1, b);
    }
  }

  const geom = new THREE.BufferGeometry();
  geom.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
  geom.setAttribute("normal", new THREE.Float32BufferAttribute(normals, 3));
  geom.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  geom.setIndex(indices);
  return geom;
}

/** The quad outline with its rectangular hole, for the extruded (Depth > 0) case. */
function holedQuadShape(inner: number): THREE.Shape {
  const shape = new THREE.Shape();
  shape.moveTo(-0.5, -0.5);
  shape.lineTo(0.5, -0.5);
  shape.lineTo(0.5, 0.5);
  shape.lineTo(-0.5, 0.5);
  shape.closePath();
  const hole = new THREE.Path();
  hole.moveTo(-inner, -inner);
  hole.lineTo(-inner, inner);
  hole.lineTo(inner, inner);
  hole.lineTo(inner, -inner);
  hole.closePath();
  shape.holes.push(hole);
  return shape;
}

const PLANE_FIELDS = [
  { id: "innerRadius", label: "Inner (Hole)", kind: "number" as const, step: 0.02 },
  { id: "segments", label: "Segments (per side)", kind: "number" as const, step: 1 },
  { id: "depth", label: "Depth / Relief", kind: "number" as const, step: 0.05 },
];

/**
 * 2D Plane primitive — a unit quad in XY, laid flat by default (see
 * FLAT_PRIMITIVE_DEFAULT_PARAMS).
 *
 * `Segments` exists for Edit Mesh Points. A plane used to be a single quad,
 * so it was technically editable and practically useless: four corners and
 * nothing in between. Raising Segments subdivides it into a grid whose
 * interior vertices are what a point edit actually has to grab. It defaults
 * to 1 rather than something higher because Edit Mesh Points stores its
 * `pointsList` by vertex index — changing the subdivision of a plane that
 * already has points edited would silently re-map every one of them.
 *
 * `Inner` cuts a rectangular hole, the flat-shape counterpart of Disc's
 * Inner Radius. It is a fraction of the quad's half-extent, so it tracks
 * Scale rather than fighting it, and it combines with Segments: the frame
 * left around the hole is meshed as a grid (see holedQuadGeometry).
 *
 * `Depth` gives the quad relief, on Disc's convention: 0 is the flat,
 * double-sided sheet, and anything above extrudes it symmetrically about
 * its own plane so raising Depth thickens the plane in place instead of
 * shifting it off its position.
 */
export const OBJECT_PLANE_NODE: NodeDefinition = {
  type: "object/plane",
  label: "Plane",
  category: "primitives",
  pure: true,
  inputs: [
    ...COMMON_PRIMITIVE_INPUTS,
    { id: "innerRadius", label: "Inner (Hole)", type: "value" },
    { id: "segments", label: "Segments", type: "value" },
    { id: "depth", label: "Depth", type: "value" },
  ],
  outputs: [...COMMON_PRIMITIVE_OUTPUTS],
  defaultParams: { ...FLAT_PRIMITIVE_DEFAULT_PARAMS, innerRadius: 0, segments: 1, depth: 0 },
  paramFields: buildPrimitiveDynamicParamFields(PLANE_FIELDS)(),
  dynamicParamFields: buildPrimitiveDynamicParamFields(PLANE_FIELDS),
  evaluate: (inputs, params, ctx) => {
    const mesh = planeMesh(ctx.nodeId);

    if (ctx.nodeId !== ctx.liveEditNodeId) {
      mesh.matrixAutoUpdate = false;
      mesh.matrix.copy(composeNativeMatrix(inputs.matrix, params.location, params.rotation, params.scale, params));
    }

    // The quad spans -0.5..0.5, so a hole half-width of 0.5 would leave
    // nothing at all — hence the clamp just short of it.
    const inner = Math.max(0, Math.min(0.499, numberInput(inputs.innerRadius, params.innerRadius, 0)));
    const segments = Math.max(1, Math.min(200, Math.round(numberInput(inputs.segments, params.segments, 1))));
    const depth = Math.max(0, numberInput(inputs.depth, params.depth, 0));

    const key = `${inner}_${segments}_${depth}`;
    const cache = mesh as THREE.Mesh & { _lastPlaneKey?: string };
    if (cache._lastPlaneKey !== key) {
      cache._lastPlaneKey = key;
      mesh.geometry.dispose();
      if (depth > 0) {
        if (inner > 0) {
          // A holed outline has to go through ExtrudeGeometry's
          // triangulation, so this is the one combination Segments cannot
          // reach — there are no straight-edge curves for it to refine.
          const extrudeGeom = new THREE.ExtrudeGeometry(holedQuadShape(inner), {
            depth,
            bevelEnabled: false,
          });
          // Centre the slab on the plane's own position, matching Disc.
          extrudeGeom.translate(0, 0, -depth / 2);
          mesh.geometry = extrudeGeom;
        } else {
          mesh.geometry = new THREE.BoxGeometry(1, 1, depth, segments, segments, 1);
        }
      } else if (inner > 0) {
        mesh.geometry = holedQuadGeometry(inner, segments);
      } else {
        mesh.geometry = new THREE.PlaneGeometry(1, 1, segments, segments);
      }
    }

    const matParams = extractMaterialParams(inputs, params);
    const texParams = extractTextureParams(inputs, params, ctx.nodeId);
    // A flat sheet has to be visible from behind; a solid slab has a real
    // backface and shades better without one. Same split as Disc.
    const defaultSide: THREE.Side = depth > 0 ? THREE.FrontSide : THREE.DoubleSide;
    applyMaterialParams(mesh, matParams, defaultSide, texParams);

    return primitiveOutputs(mesh, params);
  },
};

function sphereMesh(nodeId: string): THREE.Mesh {
  const existing = meshCache.get(nodeId);
  if (existing) return existing;
  const mesh = new THREE.Mesh(
    new THREE.SphereGeometry(0.5, 32, 16),
    new THREE.MeshStandardMaterial({ color: 0xffffff }),
  );
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.userData.nodeId = nodeId;
  meshCache.set(nodeId, mesh);
  return mesh;
}

const SPHERE_TYPE_FIELD: ParamFieldDef = {
  id: "sphereType",
  label: "Type",
  kind: "select",
  options: ["uv", "quad"],
  optionLabels: ["UV Sphere", "Quad Sphere"],
};
const QUAD_SPHERE_FIELDS: ParamFieldDef[] = [
  { id: "segments", label: "Segments (per cube side)", kind: "number", step: 1 },
  {
    id: "quadSphereMethod",
    label: "Method",
    kind: "select",
    options: ["even_area", "even_angle"],
    optionLabels: ["Even Area", "Even Angle"],
  },
];

/**
 * Sphere 3D geometry primitive with UV texture mapping.
 *
 * `Type` picks the topology. UV Sphere is the original THREE.SphereGeometry
 * (and stays the default: Edit Mesh Points stores points by vertex index, so
 * a saved sphere must keep its vertices). Quad Sphere is Blender 5.3's —
 * same vertices, faces and UVs, with its Segments (default 4) and Method —
 * all quads, no poles, even face sizes, the better base for Edit Mesh,
 * Subdivide or sculpting. See createQuadSphere. Its geometry carries the
 * PolyMesh it was built from, so Edit Mesh gets the quads as they are rather
 * than re-pairing triangles.
 */
export const OBJECT_SPHERE_NODE: NodeDefinition = {
  type: "object/sphere",
  label: "Sphere",
  category: "primitives",
  pure: true,
  inputs: [...COMMON_PRIMITIVE_INPUTS, { id: "segments", label: "Segments", type: "value" }],
  outputs: [...COMMON_PRIMITIVE_OUTPUTS],
  defaultParams: { ...COMMON_DEFAULT_PARAMS, sphereType: "uv", segments: 4, quadSphereMethod: "even_area" },
  paramFields: buildPrimitiveDynamicParamFields([SPHERE_TYPE_FIELD, ...QUAD_SPHERE_FIELDS])(),
  dynamicParamFields: (instance) =>
    buildPrimitiveDynamicParamFields(
      instance.params.sphereType === "quad" ? [SPHERE_TYPE_FIELD, ...QUAD_SPHERE_FIELDS] : [SPHERE_TYPE_FIELD],
    )(),
  evaluate: (inputs, params, ctx) => {
    const mesh = sphereMesh(ctx.nodeId);

    if (ctx.nodeId !== ctx.liveEditNodeId) {
      mesh.matrixAutoUpdate = false;
      mesh.matrix.copy(composeNativeMatrix(inputs.matrix, params.location, params.rotation, params.scale, params));
    }

    const quad = params.sphereType === "quad";
    const segments = Math.max(1, Math.min(64, Math.round(numberInput(inputs.segments, params.segments, 4))));
    const method: QuadSphereMethod = params.quadSphereMethod === "even_angle" ? "even_angle" : "even_area";
    const key = quad ? `quad_${segments}_${method}` : "uv";
    const cache = mesh as THREE.Mesh & { _lastSphereKey?: string };
    // A fresh mesh already holds the UV sphere, so "uv" needs no rebuild.
    if ((cache._lastSphereKey ?? "uv") !== key) {
      cache._lastSphereKey = key;
      mesh.geometry.dispose();
      mesh.geometry = quad
        ? quadMeshToBufferGeometry(createQuadSphere(0.5, segments, method))
        : new THREE.SphereGeometry(0.5, 32, 16);
    }

    const matParams = extractMaterialParams(inputs, params);
    const texParams = extractTextureParams(inputs, params, ctx.nodeId);
    applyMaterialParams(mesh, matParams, THREE.FrontSide, texParams);

    return primitiveOutputs(mesh, params);
  },
};

function discMesh(nodeId: string): THREE.Mesh {
  const existing = meshCache.get(nodeId);
  if (existing) return existing;
  const mesh = new THREE.Mesh(
    new THREE.CircleGeometry(0.5, 32),
    new THREE.MeshStandardMaterial({ color: 0xffffff, side: THREE.DoubleSide }),
  );
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.userData.nodeId = nodeId;
  meshCache.set(nodeId, mesh);
  return mesh;
}

/** 2D Disc / Ring / Arc / 3D Extruded geometry primitive with UV texture mapping and opacity. */
export const OBJECT_DISC_NODE: NodeDefinition = {
  type: "object/disc",
  label: "Disc",
  category: "primitives",
  pure: true,
  inputs: [
    { id: "radius", label: "Radius", type: "value" },
    { id: "innerRadius", label: "Inner Radius", type: "value" },
    { id: "startAngle", label: "Start Angle", type: "value" },
    { id: "arcAngle", label: "Arc Angle", type: "value" },
    { id: "depth", label: "Depth", type: "value" },
    { id: "segments", label: "Points", type: "value" },
    ...COMMON_PRIMITIVE_INPUTS,
  ],
  outputs: [...COMMON_PRIMITIVE_OUTPUTS],
  defaultParams: {
    radius: 0.5,
    innerRadius: 0,
    startAngle: 0,
    arcAngle: Math.PI * 2,
    depth: 0,
    segments: 64,
    // Spread LAST, as it always was here — which is exactly why the flat
    // default has to be this one and not a leading spread: whatever comes
    // last wins, and COMMON_DEFAULT_PARAMS would put the disc back upright.
    ...FLAT_PRIMITIVE_DEFAULT_PARAMS,
  },
  paramFields: buildPrimitiveDynamicParamFields([
    { id: "radius", label: "Radius", kind: "number", step: 0.05 },
    { id: "innerRadius", label: "Inner Radius (Hole)", kind: "number", step: 0.05 },
    { id: "startAngle", label: "Start Angle (°)", kind: "number", step: 1, degrees: true },
    { id: "arcAngle", label: "Arc Angle (°)", kind: "number", step: 1, degrees: true },
    { id: "depth", label: "Depth / Relief", kind: "number", step: 0.05 },
    { id: "segments", label: "Points (round the edge)", kind: "number", step: 1 },
  ])(),
  dynamicParamFields: buildPrimitiveDynamicParamFields([
    { id: "radius", label: "Radius", kind: "number", step: 0.05 },
    { id: "innerRadius", label: "Inner Radius (Hole)", kind: "number", step: 0.05 },
    { id: "startAngle", label: "Start Angle (°)", kind: "number", step: 1, degrees: true },
    { id: "arcAngle", label: "Arc Angle (°)", kind: "number", step: 1, degrees: true },
    { id: "depth", label: "Depth / Relief", kind: "number", step: 0.05 },
    { id: "segments", label: "Points (round the edge)", kind: "number", step: 1 },
  ]),
  evaluate: (inputs, params, ctx) => {
    const mesh = discMesh(ctx.nodeId);

    if (ctx.nodeId !== ctx.liveEditNodeId) {
      mesh.matrixAutoUpdate = false;
      mesh.matrix.copy(composeNativeMatrix(inputs.matrix, params.location, params.rotation, params.scale, params));
    }

    const radius = Math.max(0.001, numberInput(inputs.radius, params.radius, 0.5));
    const innerRadius = Math.max(0, Math.min(radius - 0.0001, numberInput(inputs.innerRadius, params.innerRadius, 0)));
    // Wired in degrees, stored in radians — see degreesInput.
    const startAngle = degreesInput(inputs, params, "startAngle", ctx, 0);
    const arcAngle = Math.max(0, Math.min(Math.PI * 2, degreesInput(inputs, params, "arcAngle", ctx, Math.PI * 2)));
    const depth = Math.max(0, numberInput(inputs.depth, params.depth, 0));
    const segments = Math.max(3, Math.min(1024, Math.round(numberInput(inputs.segments, params.segments, 64))));

    const key = `${radius}_${innerRadius}_${startAngle}_${arcAngle}_${depth}_${segments}`;
    const lastKey = (mesh as any)._lastDiscKey;

    if (lastKey !== key) {
      mesh.geometry.dispose();
      if (depth === 0) {
        if (innerRadius === 0 && startAngle === 0 && arcAngle >= Math.PI * 2 - 1e-4) {
          mesh.geometry = new THREE.CircleGeometry(radius, segments);
        } else {
          mesh.geometry = new THREE.RingGeometry(innerRadius, radius, segments, 1, startAngle, arcAngle);
        }
      } else {
        if (innerRadius === 0 && startAngle === 0 && arcAngle >= Math.PI * 2 - 1e-4) {
          const cylGeom = new THREE.CylinderGeometry(radius, radius, depth, segments);
          cylGeom.rotateX(Math.PI / 2);
          mesh.geometry = cylGeom;
        } else {
          // The outlines are laid point by point rather than with absarc,
          // whose sampling doubles the count: `segments` spans per arc, as
          // on the flat disc.
          const endAngle = startAngle + arcAngle;
          const isFullCircle = arcAngle >= Math.PI * 2 - 1e-4;
          const arc = (r: number, from: number, to: number, closed: boolean): THREE.Vector2[] =>
            Array.from({ length: closed ? segments : segments + 1 }, (_, k) => {
              const a = from + ((to - from) * k) / segments;
              return new THREE.Vector2(Math.cos(a) * r, Math.sin(a) * r);
            });

          let shape: THREE.Shape;
          if (isFullCircle) {
            shape = new THREE.Shape(arc(radius, 0, Math.PI * 2, true));
            if (innerRadius > 0) shape.holes.push(new THREE.Path(arc(innerRadius, Math.PI * 2, 0, true)));
          } else {
            const outline = arc(radius, startAngle, endAngle, false);
            outline.push(...(innerRadius > 0 ? arc(innerRadius, endAngle, startAngle, false) : [new THREE.Vector2(0, 0)]));
            shape = new THREE.Shape(outline);
          }

          const extrudeGeom = new THREE.ExtrudeGeometry(shape, {
            depth,
            bevelEnabled: false,
          });
          extrudeGeom.translate(0, 0, -depth / 2);
          mesh.geometry = extrudeGeom;
        }
      }
      (mesh as any)._lastDiscKey = key;
    }

    const matParams = extractMaterialParams(inputs, params);
    const texParams = extractTextureParams(inputs, params, ctx.nodeId);
    const defaultSide: THREE.Side = depth > 0 ? THREE.FrontSide : THREE.DoubleSide;
    applyMaterialParams(mesh, matParams, defaultSide, texParams);

    return primitiveOutputs(mesh, params);
  },
};

function polygonMesh(nodeId: string): THREE.Mesh {
  const existing = meshCache.get(nodeId);
  if (existing) return existing;
  const mesh = new THREE.Mesh(
    new THREE.CircleGeometry(0.5, 6),
    new THREE.MeshStandardMaterial({ color: 0xffffff, side: THREE.DoubleSide }),
  );
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.userData.nodeId = nodeId;
  meshCache.set(nodeId, mesh);
  return mesh;
}

/** The polygon's corners on a circle of radius `r`, as CircleGeometry and the extruded ring place them. */
function polygonCorners(sides: number, r: number): THREE.Vector2[] {
  return Array.from({ length: sides }, (_, i) => {
    const a = (i / sides) * Math.PI * 2;
    return new THREE.Vector2(Math.cos(a) * r, Math.sin(a) * r);
  });
}

/**
 * The polygon with Faces off: vertices and edges only, Blender's "Fill:
 * Nothing". Flat, its outline (and its hole's); with a Depth, both outlines
 * at each end joined by the vertical edges. Corners sit exactly where the
 * filled version puts them, so toggling Faces changes nothing else.
 */
export function polygonWireMesh(sides: number, radius: number, innerRadius: number, depth: number): PolyMesh {
  const positions: [number, number, number][] = [];
  const edges: [number, number][] = [];
  // The filled prism is a CylinderGeometry stood up, whose corners start a
  // quarter turn round from CircleGeometry's; the other shapes don't.
  const prism = depth > 0 && innerRadius === 0;
  const corner = (r: number, i: number): [number, number] => {
    const a = (i / sides) * Math.PI * 2;
    return prism ? [Math.sin(a) * r, -Math.cos(a) * r] : [Math.cos(a) * r, Math.sin(a) * r];
  };
  const ring = (r: number, z: number): number => {
    const first = positions.length;
    for (let i = 0; i < sides; i++) positions.push([...corner(r, i), z]);
    for (let i = 0; i < sides; i++) edges.push([first + i, first + ((i + 1) % sides)].sort((x, y) => x - y) as [number, number]);
    return first;
  };
  for (const r of innerRadius > 0 ? [radius, innerRadius] : [radius]) {
    if (depth === 0) {
      ring(r, 0);
      continue;
    }
    const bottom = ring(r, -depth / 2);
    const top = ring(r, depth / 2);
    for (let i = 0; i < sides; i++) edges.push([bottom + i, top + i]);
  }
  return { positions, faces: [], edges };
}

const POLYGON_FIELDS = [
  { id: "sides", label: "Sides", kind: "number" as const, step: 1 },
  { id: "radius", label: "Radius", kind: "number" as const, step: 0.05 },
  { id: "innerRadius", label: "Inner Radius (Hole)", kind: "number" as const, step: 0.05 },
  { id: "depth", label: "Depth / Relief", kind: "number" as const, step: 0.05 },
  // Off: vertices and edges only, no faces (Blender's Fill: Nothing).
  { id: "faces", label: "Faces", kind: "boolean" as const },
];

/**
 * Regular N-sided polygon — the third flat primitive, alongside Plane and
 * Disc, and laid flat by default like both.
 *
 * It is deliberately the Disc's construction with `sides` where the Disc
 * hard-codes 64 segments, because that is genuinely all a polygon is: three's
 * CircleGeometry and RingGeometry with a low segment count ARE regular
 * polygons, and CylinderGeometry with a low radial count IS a prism. Reusing
 * them rather than emitting vertices by hand means the hole, the extrusion
 * and the UVs all behave exactly as they already do on a Disc.
 *
 * `Radius` is the circumradius (centre to a corner), which is what those
 * built-ins use — not the inradius, the centre-to-edge distance a
 * "how wide is my hexagon" question usually means. Rotation is left to the
 * node's own Rotation: spinning a triangle to sit flat-side-down is the
 * object turning, not the shape changing.
 *
 * `Sides` is wireable, so an oscillator on it walks a shape from triangle
 * through hexagon to something indistinguishable from a circle.
 */
export const OBJECT_POLYGON_NODE: NodeDefinition = {
  type: "object/polygon",
  label: "Polygon",
  category: "primitives",
  pure: true,
  inputs: [
    { id: "sides", label: "Sides", type: "value" },
    { id: "radius", label: "Radius", type: "value" },
    { id: "innerRadius", label: "Inner Radius", type: "value" },
    { id: "depth", label: "Depth", type: "value" },
    ...COMMON_PRIMITIVE_INPUTS,
  ],
  outputs: [...COMMON_PRIMITIVE_OUTPUTS],
  defaultParams: {
    sides: 6,
    radius: 0.5,
    innerRadius: 0,
    depth: 0,
    faces: 1,
    // Spread last, same reason as Disc: whatever comes last wins, and
    // COMMON_DEFAULT_PARAMS would stand the polygon back up.
    ...FLAT_PRIMITIVE_DEFAULT_PARAMS,
  },
  paramFields: buildPrimitiveDynamicParamFields(POLYGON_FIELDS)(),
  dynamicParamFields: buildPrimitiveDynamicParamFields(POLYGON_FIELDS),
  evaluate: (inputs, params, ctx) => {
    const mesh = polygonMesh(ctx.nodeId);

    if (ctx.nodeId !== ctx.liveEditNodeId) {
      mesh.matrixAutoUpdate = false;
      mesh.matrix.copy(composeNativeMatrix(inputs.matrix, params.location, params.rotation, params.scale, params));
    }

    // Below 3 there is no polygon at all — a wired Sides sweeping down to 0
    // would otherwise hand three a degenerate geometry.
    const sides = Math.max(3, Math.min(128, Math.round(numberInput(inputs.sides, params.sides, 6))));
    const radius = Math.max(0.001, numberInput(inputs.radius, params.radius, 0.5));
    const innerRadius = Math.max(0, Math.min(radius - 0.0001, numberInput(inputs.innerRadius, params.innerRadius, 0)));
    const depth = Math.max(0, numberInput(inputs.depth, params.depth, 0));
    const faces = toBoolean(params.faces ?? 1);
    const matParams = extractMaterialParams(inputs, params);

    const key = `${sides}_${radius}_${innerRadius}_${depth}_${faces}`;
    const cache = mesh as THREE.Mesh & { _lastPolygonKey?: string };
    if (cache._lastPolygonKey !== key) {
      cache._lastPolygonKey = key;
      mesh.geometry.dispose();
      if (!faces) {
        mesh.geometry = quadMeshToBufferGeometry(polygonWireMesh(sides, radius, innerRadius, depth));
      } else if (depth === 0) {
        mesh.geometry =
          innerRadius === 0
            ? new THREE.CircleGeometry(radius, sides)
            : new THREE.RingGeometry(innerRadius, radius, sides, 1);
      } else if (innerRadius === 0) {
        // A prism: a cylinder with `sides` radial segments, stood up the same
        // way the Disc stands its own.
        const prism = new THREE.CylinderGeometry(radius, radius, depth, sides);
        prism.rotateX(Math.PI / 2);
        mesh.geometry = prism;
      } else {
        // Extruded ring. Built from explicit corner points rather than
        // absarc, so the hole is a polygon too — an arc here would leave a
        // round hole punched through a faceted plate.
        const shape = new THREE.Shape(polygonCorners(sides, radius));
        shape.holes.push(new THREE.Path(polygonCorners(sides, innerRadius).reverse()));
        const extruded = new THREE.ExtrudeGeometry(shape, { depth, bevelEnabled: false, curveSegments: sides });
        extruded.translate(0, 0, -depth / 2);
        mesh.geometry = extruded;
      }
    }

    const texParams = extractTextureParams(inputs, params, ctx.nodeId);
    applyMaterialParams(mesh, matParams, depth > 0 ? THREE.FrontSide : THREE.DoubleSide, texParams);
    syncLooseEdgeLines(mesh, faces ? null : (mesh.geometry.userData.quadMesh as PolyMesh));

    return primitiveOutputs(mesh, params);
  },
};

function cylinderMesh(nodeId: string): THREE.Mesh {
  const existing = meshCache.get(nodeId);
  if (existing) return existing;
  const mesh = new THREE.Mesh(
    new THREE.CylinderGeometry(0.5, 0.5, 1, 32),
    new THREE.MeshStandardMaterial({ color: 0xffffff }),
  );
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.userData.nodeId = nodeId;
  meshCache.set(nodeId, mesh);
  return mesh;
}

/**
 * Rings along the height. One is the plain cylinder; more give a bend, a twist
 * or a rig's bones something between the two ends to move.
 */
const CYLINDER_HEIGHT_SEGMENTS_FIELD: ParamFieldDef = { id: "heightSegments", label: "Height Segments", kind: "number", step: 1 };

/** 3D Cylinder geometry primitive with UV texture mapping and opacity. */
export const OBJECT_CYLINDER_NODE: NodeDefinition = {
  type: "object/cylinder",
  label: "Cylinder",
  category: "primitives",
  pure: true,
  inputs: [...COMMON_PRIMITIVE_INPUTS, { id: "heightSegments", label: "Height Segments", type: "value" }],
  outputs: [...COMMON_PRIMITIVE_OUTPUTS],
  defaultParams: { ...COMMON_DEFAULT_PARAMS, heightSegments: 1 },
  paramFields: buildPrimitiveDynamicParamFields([CYLINDER_HEIGHT_SEGMENTS_FIELD])(),
  dynamicParamFields: buildPrimitiveDynamicParamFields([CYLINDER_HEIGHT_SEGMENTS_FIELD]),
  evaluate: (inputs, params, ctx) => {
    const mesh = cylinderMesh(ctx.nodeId);

    const heightSegments = Math.max(1, Math.min(200, Math.round(numberInput(inputs.heightSegments, params.heightSegments, 1))));
    const cache = mesh as THREE.Mesh & { _lastHeightSegments?: number };
    // A fresh mesh already holds the one-ring cylinder.
    if ((cache._lastHeightSegments ?? 1) !== heightSegments) {
      cache._lastHeightSegments = heightSegments;
      mesh.geometry.dispose();
      mesh.geometry = new THREE.CylinderGeometry(0.5, 0.5, 1, 32, heightSegments);
    }

    if (ctx.nodeId !== ctx.liveEditNodeId) {
      mesh.matrixAutoUpdate = false;
      mesh.matrix.copy(composeNativeMatrix(inputs.matrix, params.location, params.rotation, params.scale, params));
    }

    const matParams = extractMaterialParams(inputs, params);
    const texParams = extractTextureParams(inputs, params, ctx.nodeId);
    applyMaterialParams(mesh, matParams, THREE.FrontSide, texParams);

    return primitiveOutputs(mesh, params);
  },
};

function coneMesh(nodeId: string): THREE.Mesh {
  const existing = meshCache.get(nodeId);
  if (existing) return existing;
  const mesh = new THREE.Mesh(
    new THREE.ConeGeometry(0.5, 1, 32),
    new THREE.MeshStandardMaterial({ color: 0xffffff }),
  );
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.userData.nodeId = nodeId;
  meshCache.set(nodeId, mesh);
  return mesh;
}

/** 3D Cone geometry primitive with UV texture mapping and opacity. */
export const OBJECT_CONE_NODE: NodeDefinition = {
  type: "object/cone",
  label: "Cone",
  category: "primitives",
  pure: true,
  inputs: [...COMMON_PRIMITIVE_INPUTS],
  outputs: [...COMMON_PRIMITIVE_OUTPUTS],
  defaultParams: {
    ...COMMON_DEFAULT_PARAMS,
    location: new THREE.Vector3(0, 0.5, 0),
    pivot: new THREE.Vector3(0, -0.5, 0),
  },
  paramFields: buildPrimitiveDynamicParamFields()(),
  dynamicParamFields: buildPrimitiveDynamicParamFields(),
  evaluate: (inputs, params, ctx) => {
    const mesh = coneMesh(ctx.nodeId);

    if (ctx.nodeId !== ctx.liveEditNodeId) {
      mesh.matrixAutoUpdate = false;
      mesh.matrix.copy(composeNativeMatrix(inputs.matrix, params.location, params.rotation, params.scale, params));
    }

    const matParams = extractMaterialParams(inputs, params);
    const texParams = extractTextureParams(inputs, params, ctx.nodeId);
    applyMaterialParams(mesh, matParams, THREE.FrontSide, texParams);

    return primitiveOutputs(mesh, params);
  },
};

/** 3D Extruded Text Object with texture mapping and vector font glyph outlines. */
export const OBJECT_TEXT_NODE: NodeDefinition = {
  type: "object/text",
  label: "Text 3D",
  category: "primitives",
  inputs: [
    { id: "text", label: "Text", type: "text" },
    { id: "fontSize", label: "Font Size", type: "value" },
    { id: "depth", label: "Depth", type: "value" },
    ...COMMON_PRIMITIVE_INPUTS,
  ],
  outputs: [...COMMON_PRIMITIVE_OUTPUTS],
  defaultParams: {
    text: "tsuji",
    fontPreset: "Helvetiker",
    fontSize: 64,
    depth: 0.1,
    fontPath: "",
    faceCamera: false,
    ...COMMON_DEFAULT_PARAMS,
  },
  paramFields: buildPrimitiveDynamicParamFields([
    { id: "text", label: "Text (fallback)", kind: "text" },
    { id: "fontPreset", label: "Font", kind: "select", options: FONT_NAMES },
    { id: "fontPath", label: "Custom Font (.json, .ttf, .otf)", kind: "file", accept: FONT_FILE_ACCEPT, onLoaded: (nodeId, path, content) => {
      const state = textMesh(nodeId);
      try {
        state.font = parseFontFile(path, content);
      } catch (err) {
        console.error("Failed to parse font:", err);
        state.font = undefined;
      }
    } },
    { id: "fontSize", label: "Font Size (px)", kind: "number" },
    { id: "depth", label: "Depth / Relief", kind: "number", step: 0.05 },
    { id: "faceCamera", label: "Face Camera", kind: "boolean" },
  ])(),
  dynamicParamFields: buildPrimitiveDynamicParamFields([
    { id: "text", label: "Text (fallback)", kind: "text" },
    { id: "fontPreset", label: "Font", kind: "select", options: FONT_NAMES },
    { id: "fontPath", label: "Custom Font (.json, .ttf, .otf)", kind: "file", accept: FONT_FILE_ACCEPT, onLoaded: (nodeId, path, content) => {
      const state = textMesh(nodeId);
      try {
        state.font = parseFontFile(path, content);
      } catch (err) {
        console.error("Failed to parse font:", err);
        state.font = undefined;
      }
    } },
    { id: "fontSize", label: "Font Size (px)", kind: "number" },
    { id: "depth", label: "Depth / Relief", kind: "number", step: 0.05 },
    { id: "faceCamera", label: "Face Camera", kind: "boolean" },
  ]),
  evaluate: (inputs, params, ctx) => {
    const textState = textMesh(ctx.nodeId);
    const mesh = textState.mesh;

    const rawText = inputs.text !== undefined ? String(inputs.text) : String(params.text ?? "tsuji");
    const fontSize = Math.max(8, inputs.fontSize !== undefined ? Number(inputs.fontSize) || 64 : Number(params.fontSize) || 64);
    const depth = Math.max(0.001, inputs.depth !== undefined ? Number(inputs.depth) : Number(params.depth) ?? 0.1);
    // A custom font loaded via the file field wins; otherwise the Font menu.
    const font = textState.font ?? BUILTIN_FONTS[String(params.fontPreset ?? "Helvetiker")] ?? defaultFont;
    const textStr = withFontFallbacks(rawText, font);

    const baseMatrix = composeNativeMatrix(inputs.matrix, params.location, params.rotation, params.scale, params);

    const stateChanged =
      textState.lastText !== textStr ||
      textState.lastFontSize !== fontSize ||
      textState.lastDepth !== depth ||
      textState.lastFont !== font;

    if (stateChanged) {
      if (mesh.geometry) {
        mesh.geometry.dispose();
      }

      const scale = fontSize * 0.015;
      const extrude = {
        depth: depth,
        bevelEnabled: true,
        bevelThickness: Math.min(0.02, depth * 0.2),
        bevelSize: Math.min(0.01, depth * 0.1),
        bevelSegments: 3,
        curveSegments: 12,
      };
      // Glyph-cached (textGeometry.ts): a text that changes every frame only
      // re-extrudes the letters it has never drawn at this size.
      const geometry =
        buildTextGeometry(font, textStr || " ", scale, extrude) ??
        new THREE.ExtrudeGeometry(font.generateShapes(textStr || " ", scale), extrude);

      geometry.center();
      mesh.geometry = geometry;

      textState.lastText = textStr;
      textState.lastFontSize = fontSize;
      textState.lastDepth = depth;
      textState.lastFont = font;
    }

    if (ctx.nodeId !== ctx.liveEditNodeId) {
      mesh.matrixAutoUpdate = false;
      mesh.matrix.copy(baseMatrix);
    }

    const matParams = extractMaterialParams(inputs, params);
    const texParams = extractTextureParams(inputs, params, ctx.nodeId);
    applyMaterialParams(mesh, matParams, THREE.FrontSide, texParams);
    faceCamera(mesh, toBoolean(params.faceCamera));

    return primitiveOutputs(mesh, params);
  },
};

/**
 * Characters a font has no glyph for would print as "?". The ones that come
 * up in formulas and labels — a typographic minus, a times sign — fall back
 * to their nearest plain-keyboard twin instead.
 */
const GLYPH_FALLBACKS: Record<string, string> = { "−": "-", "–": "-", "×": "x", "·": ".", "÷": "/", "≤": "<=", "≥": ">=", "≠": "!=", "’": "'" };

function withFontFallbacks(text: string, font: Font): string {
  const glyphs = (font as unknown as { data?: { glyphs?: Record<string, unknown> } }).data?.glyphs;
  if (!glyphs) return text;
  return Array.from(text, (c) => (glyphs[c] || !GLYPH_FALLBACKS[c] ? c : GLYPH_FALLBACKS[c])).join("");
}

const textMeshCache = createNodeCache<TextMeshState>((s) => disposeObject3D(s.mesh));

interface TextMeshState {
  mesh: THREE.Mesh;
  lastText?: string;
  lastFontSize?: number;
  lastDepth?: number;
  /** The font loaded via the Font (.json) file field — undefined falls back to helvetiker. */
  font?: Font;
  /** Reference for rebuild detection: a newly loaded font object must re-extrude. */
  lastFont?: Font;
}

function textMesh(nodeId: string): TextMeshState {
  const existing = textMeshCache.get(nodeId);
  if (existing) return existing;

  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 0.3,
    metalness: 0.1,
    side: THREE.FrontSide,
  });

  const mesh = new THREE.Mesh(new THREE.BufferGeometry(), mat);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.userData.nodeId = nodeId;

  const state: TextMeshState = { mesh };
  textMeshCache.set(nodeId, state);
  return state;
}

const ALIGNMENT_OPTIONS = ["center", "left", "right"];
const LABEL_POSITION_OPTIONS = ["above", "above_aligned", "below", "below_flat"];

interface LabelMeshState {
  mesh: THREE.Mesh;
  canvas?: HTMLCanvasElement;
  texture?: THREE.CanvasTexture;
  lastText?: string;
  aspect?: number;
}

interface BarGraphState {
  group: THREE.Group;
  unitGeometry: THREE.BoxGeometry;
  barsGroup: THREE.Group;
  labelsGroup: THREE.Group;
  labelStates: Map<number, LabelMeshState>;
}

const barGraphCache = createNodeCache<BarGraphState>((s) => {
  disposeObject3D(s.group);
  s.unitGeometry.dispose();
  s.labelStates.forEach((l) => {
    l.texture?.dispose();
    disposeObject3D(l.mesh);
  });
});

function barGraphState(nodeId: string): BarGraphState {
  const existing = barGraphCache.get(nodeId);
  if (existing) return existing;

  const group = new THREE.Group();
  group.userData.nodeId = nodeId;
  const barsGroup = new THREE.Group();
  const labelsGroup = new THREE.Group();
  group.add(barsGroup);
  group.add(labelsGroup);

  const unitGeometry = new THREE.BoxGeometry(1, 1, 1);
  unitGeometry.translate(0, 0.5, 0); // Origin at bottom center for easy scaling

  const state: BarGraphState = {
    group,
    unitGeometry,
    barsGroup,
    labelsGroup,
    labelStates: new Map(),
  };
  barGraphCache.set(nodeId, state);
  return state;
}

function getOrCreateLabelState(parentState: BarGraphState, index: number): LabelMeshState {
  let labelState = parentState.labelStates.get(index);
  if (!labelState) {
    const mat = new THREE.MeshBasicMaterial({ transparent: true, side: THREE.DoubleSide });
    const geom = new THREE.PlaneGeometry(1, 1);
    const mesh = new THREE.Mesh(geom, mat);
    mesh.visible = false;
    parentState.labelsGroup.add(mesh);

    labelState = { mesh };
    parentState.labelStates.set(index, labelState);
  }
  return labelState;
}

/** 3D Bar Graph primitive with data visualization, texture mapping and material controls. */
export const OBJECT_BAR_GRAPH_NODE: NodeDefinition = {
  type: "object/bar_graph",
  label: "Bar Graph",
  category: "dataviz",
  inputs: [
    { id: "values", label: "Values (List)", type: "list" },
    { id: "colors", label: "Colors (List)", type: "list" },
    { id: "count", label: "Bar Count", type: "value" },
    { id: "spacing", label: "Spacing", type: "value" },
    { id: "barWidth", label: "Bar Width", type: "value" },
    { id: "maxHeight", label: "Max Height", type: "value" },
    { id: "barDepth", label: "Bar Depth", type: "value" },
    { id: "showLabels", label: "Show Labels", type: "value" },
    { id: "labelPosition", label: "Label Position", type: "text" },
    { id: "labelDecimals", label: "Decimals", type: "value" },
    ...COMMON_PRIMITIVE_INPUTS,
  ],
  outputs: [...COMMON_PRIMITIVE_OUTPUTS],
  defaultParams: {
    count: 5,
    spacing: 0.2,
    barWidth: 0.8,
    maxHeight: 5,
    barDepth: 0.8,
    alignment: "center",
    showLabels: 0,
    labelPosition: "above",
    labelDecimals: 1,
    ...COMMON_DEFAULT_PARAMS,
  },
  paramFields: buildPrimitiveDynamicParamFields([
    { id: "count", label: "Bar Count", kind: "number", step: 1 },
    { id: "spacing", label: "Spacing", kind: "number", step: 0.05 },
    { id: "barWidth", label: "Bar Width", kind: "number", step: 0.05 },
    { id: "maxHeight", label: "Max Height", kind: "number", step: 0.5 },
    { id: "barDepth", label: "Bar Depth", kind: "number", step: 0.05 },
    { id: "alignment", label: "Alignment", kind: "select", options: ALIGNMENT_OPTIONS },
    { id: "showLabels", label: "Show Labels", kind: "boolean" },
    { id: "labelPosition", label: "Label Pos", kind: "select", options: LABEL_POSITION_OPTIONS },
    { id: "labelDecimals", label: "Decimals", kind: "number", step: 1 },
  ])(),
  dynamicParamFields: buildPrimitiveDynamicParamFields([
    { id: "count", label: "Bar Count", kind: "number", step: 1 },
    { id: "spacing", label: "Spacing", kind: "number", step: 0.05 },
    { id: "barWidth", label: "Bar Width", kind: "number", step: 0.05 },
    { id: "maxHeight", label: "Max Height", kind: "number", step: 0.5 },
    { id: "barDepth", label: "Bar Depth", kind: "number", step: 0.05 },
    { id: "alignment", label: "Alignment", kind: "select", options: ALIGNMENT_OPTIONS },
    { id: "showLabels", label: "Show Labels", kind: "boolean" },
    { id: "labelPosition", label: "Label Pos", kind: "select", options: LABEL_POSITION_OPTIONS },
    { id: "labelDecimals", label: "Decimals", kind: "number", step: 1 },
  ]),
  evaluate: (inputs, params, ctx) => {
    const state = barGraphState(ctx.nodeId);
    const group = state.group;

    if (ctx.nodeId !== ctx.liveEditNodeId) {
      group.matrixAutoUpdate = false;
      group.matrix.copy(composeNativeMatrix(inputs.matrix, params.location, params.rotation, params.scale, params));
    }

    const rawValues = Array.isArray(inputs.values)
      ? inputs.values.map(Number)
      : typeof inputs.values === "number"
        ? [inputs.values]
        : [0.4, 0.7, 0.2, 0.9, 0.5];

    const rawColors = Array.isArray(inputs.colors)
      ? inputs.colors.map((c) => asColor(c, new THREE.Color(0xffffff)))
      : [];

    const matParams = extractMaterialParams(inputs, params);
    const texParams = extractTextureParams(inputs, params, ctx.nodeId);

    const count = Math.max(1, numberInput(inputs.count, params.count, 5));
    const spacing = numberInput(inputs.spacing, params.spacing, 0.2);
    const barWidth = Math.max(0.01, numberInput(inputs.barWidth, params.barWidth, 0.8));
    const maxHeight = Math.max(0.01, numberInput(inputs.maxHeight, params.maxHeight, 5));
    const barDepth = Math.max(0.01, numberInput(inputs.barDepth, params.barDepth, 0.8));
    const alignment = String(params.alignment ?? "center");
    const showLabels = toBoolean(inputs.showLabels !== undefined ? inputs.showLabels : params.showLabels ?? 0);
    const labelPosition = String(inputs.labelPosition ?? params.labelPosition ?? "above");
    const labelDecimals = Math.max(0, Math.min(6, numberInput(inputs.labelDecimals, params.labelDecimals, 1)));

    const stepWidth = barWidth + spacing;
    const totalWidth = count * barWidth + Math.max(0, count - 1) * spacing;

    let startX = 0;
    if (alignment === "center") {
      startX = -totalWidth / 2 + barWidth / 2;
    } else if (alignment === "right") {
      startX = -totalWidth + barWidth / 2;
    } else {
      startX = barWidth / 2;
    }

    while (state.barsGroup.children.length < count) {
      const mesh = new THREE.Mesh(
        state.unitGeometry,
        matParams.shadeless
          ? new THREE.MeshBasicMaterial({ color: 0xffffff })
          : new THREE.MeshStandardMaterial({ color: 0xffffff })
      );
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData.nodeId = ctx.nodeId;
      state.barsGroup.add(mesh);
    }
    while (state.barsGroup.children.length > count) {
      const child = state.barsGroup.children[state.barsGroup.children.length - 1];
      state.barsGroup.remove(child);
      if (child instanceof THREE.Mesh && child.material) {
        (child.material as THREE.Material).dispose();
      }
    }

    state.labelStates.forEach((lState, idx) => {
      if (idx >= count) lState.mesh.visible = false;
    });

    const safeValues = rawValues.map((v) => (Number.isFinite(v) ? v : 0));

    for (let i = 0; i < count; i++) {
      const barMesh = state.barsGroup.children[i] as THREE.Mesh;
      const rawVal = safeValues[i % rawValues.length] ?? 0;
      const barHeight = Math.max(0.001, rawVal * maxHeight);

      const posX = startX + i * stepWidth;
      barMesh.position.set(posX, 0, 0);
      barMesh.scale.set(barWidth, barHeight, barDepth);

      let barColor = matParams.color;
      if (rawColors.length > 0) {
        barColor = rawColors[i % rawColors.length];
      }

      const singleMatParams = { ...matParams, color: barColor };
      applyMaterialParams(barMesh, singleMatParams, THREE.FrontSide, texParams);

      if (showLabels) {
        const labelState = getOrCreateLabelState(state, i);
        const labelMesh = labelState.mesh;
        labelMesh.visible = true;

        const textStr = rawVal.toFixed(labelDecimals);

        if (labelState.lastText !== textStr && typeof document !== "undefined" && document.createElement) {
          if (!labelState.canvas) labelState.canvas = document.createElement("canvas");
          const canvas = labelState.canvas;
          const ctx2d = canvas.getContext ? canvas.getContext("2d") : null;

          if (ctx2d) {
            const fontSize = 256;
            ctx2d.font = `bold ${fontSize}px sans-serif`;
            const metrics = ctx2d.measureText(textStr);
            const w = Math.max(128, Math.ceil((metrics.width || 128) + fontSize * 0.4));
            const h = Math.max(64, Math.ceil(fontSize * 1.4));
            canvas.width = w;
            canvas.height = h;

            ctx2d.font = `bold ${fontSize}px sans-serif`;
            ctx2d.fillStyle = "#ffffff";
            ctx2d.textAlign = "center";
            ctx2d.textBaseline = "middle";
            ctx2d.clearRect(0, 0, w, h);
            ctx2d.fillText(textStr, w / 2, h / 2);

            if (labelState.texture) labelState.texture.dispose();
            const tex = new THREE.CanvasTexture(canvas);
            tex.minFilter = THREE.LinearMipmapLinearFilter;
            tex.magFilter = THREE.LinearFilter;
            tex.generateMipmaps = true;
            tex.anisotropy = 16;
            labelState.texture = tex;
            (labelMesh.material as THREE.MeshBasicMaterial).map = tex;
            (labelMesh.material as THREE.MeshBasicMaterial).needsUpdate = true;

            labelState.aspect = w / h;
          }
          labelState.lastText = textStr;
        }

        const aspect = labelState.aspect ?? 2;
        const labelWorldHeight = 0.4;
        const labelWorldWidth = labelWorldHeight * aspect;
        labelMesh.scale.set(labelWorldWidth, labelWorldHeight, 1);

        if (labelPosition === "below") {
          labelMesh.position.set(posX, -labelGap - labelWorldHeight / 2, barDepth / 2 + 0.01);
          labelMesh.rotation.set(0, 0, 0);
        } else if (labelPosition === "below_flat") {
          labelMesh.position.set(posX, 0.01, barDepth / 2 + labelWorldWidth / 2 + labelGap);
          labelMesh.rotation.set(-Math.PI / 2, 0, 0);
        } else if (labelPosition === "above_aligned") {
          labelMesh.position.set(posX, barHeight + labelGap + labelWorldHeight / 2, 0);
          labelMesh.rotation.set(0, 0, 0);
        } else {
          labelMesh.position.set(posX, barHeight + labelGap + labelWorldHeight / 2, 0);
          labelMesh.rotation.set(0, 0, 0);
        }
      }
    }

    return primitiveOutputs(group, params);
  },
};

const labelGap = 0.2;

const emptyGroupCache = createNodeCache<THREE.Group>(disposeObject3D);

/** Empty object node — null transform anchor helper in 3D viewport, invisible in final camera render. */
export const OBJECT_EMPTY_NODE: NodeDefinition = {
  type: "object/empty",
  label: "Empty",
  category: "primitives",
  pure: true,
  inputs: [
    { id: "matrix", label: "Matrix", type: "matrix" },
  ],
  outputs: [
    { id: "geometry", label: "Geometry", type: "geometry" },
    { id: "matrix", label: "Matrix", type: "matrix" },
    { id: "location", label: "Location", type: "vector" },
  ],
  defaultParams: {
    location: new THREE.Vector3(0, 0, 0),
    rotation: new THREE.Vector3(0, 0, 0),
    scale: new THREE.Vector3(1, 1, 1),
  },
  paramFields: [
    { id: "location", label: "Location", kind: "vector" },
    { id: "rotation", label: "Rotation (°)", kind: "vector", step: 1, degrees: true },
    { id: "scale", label: "Scale", kind: "vector" },
  ],
  evaluate: (inputs, params, ctx) => {
    let group = emptyGroupCache.get(ctx.nodeId);
    if (!group) {
      group = new THREE.Group();

      const pickGeo = new THREE.SphereGeometry(0.5, 8, 8);
      const pickMat = new THREE.MeshBasicMaterial({ visible: false });
      const pickMesh = new THREE.Mesh(pickGeo, pickMat);
      group.add(pickMesh);

      const axes = new THREE.AxesHelper(0.8);
      axes.userData.isHelper = true;
      group.add(axes);

      const points = [
        new THREE.Vector3(-0.4, 0, 0), new THREE.Vector3(0.4, 0, 0),
        new THREE.Vector3(0, -0.4, 0), new THREE.Vector3(0, 0.4, 0),
        new THREE.Vector3(0, 0, -0.4), new THREE.Vector3(0, 0, 0.4),
      ];
      const geom = new THREE.BufferGeometry().setFromPoints(points);
      const mat = new THREE.LineBasicMaterial({ color: 0xffcc00, opacity: 0.9, transparent: true });
      const crosshair = new THREE.LineSegments(geom, mat);
      crosshair.userData.isHelper = true;
      group.add(crosshair);

      group.userData.nodeId = ctx.nodeId;
      group.userData.isEmpty = true;
      group.traverse((c) => {
        c.userData.nodeId = ctx.nodeId;
      });
      emptyGroupCache.set(ctx.nodeId, group);
    }

    if (ctx.nodeId !== ctx.liveEditNodeId) {
      group.matrixAutoUpdate = false;
      group.matrix.copy(composeNativeMatrix(inputs.matrix, params.location, params.rotation, params.scale, params));
    }

    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scl = new THREE.Vector3();
    group.matrix.decompose(pos, quat, scl);

    return {
      geometry: group,
      matrix: group.matrix.clone(),
      location: pos,
    };
  },
};
