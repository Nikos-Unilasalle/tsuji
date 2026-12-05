import * as THREE from "three";
import { applyDeformGroup, DEFORM_GROUP_FIELDS } from "./deformGroup";
import { notePolyAttributeSource } from "../mesh/polyIO";
import { TessellateModifier } from "three/examples/jsm/modifiers/TessellateModifier.js";
import { createNodeCache } from "../nodeCaches";
import { NodeDefinition } from "../types";
import { clearMeshWarning, collectMeshes, warnMeshRequired } from "../meshRequired";
import { numberInput } from "./object";
import { getSourcePivot } from "./transform";

interface DeformTarget {
  source: THREE.Mesh;
  output: THREE.Mesh;
  /** The undeformed positions every frame's deformation starts from. */
  base: Float32Array;
}

interface DeformState {
  object?: THREE.Object3D;
  targets?: DeformTarget[];
  /** What the cached targets were built from — see reuseDeformTargets. */
  signature?: string;
  /** Everything the last deformation read — see inputsKey. */
  inputKey?: string;
}

/**
 * What a deformation depends on, as one string: the settings, plus each source
 * mesh's geometry and its position buffer's version — which an upstream node
 * that rewrites positions in place bumps by setting needsUpdate.
 *
 * Pure only goes so far: a Text upstream isn't pure, runs every frame, and so
 * does everything after it. Without this, Twist re-deformed (and re-uploaded
 * to the GPU) a 100k-vertex tessellated text every single frame although
 * nothing had moved.
 */
function inputsKey(settings: unknown[], meshes: THREE.Mesh[]): string {
  let key = settings.join(";");
  for (const mesh of meshes) {
    const position = mesh.geometry.attributes.position as THREE.BufferAttribute | undefined;
    key += `|${mesh.geometry.uuid}:${position?.count ?? 0}:${position?.version ?? -1}`;
  }
  return key;
}

/** The previous result, when nothing it was made from has changed since. */
function unchangedResult(
  state: DeformState,
  key: string,
  objMatrix: THREE.Matrix4,
  nodeId: string,
  raw: THREE.Object3D,
): Record<string, unknown> | null {
  if (state.inputKey !== key || !state.object || !state.targets) return null;
  applyResultTransform(state.object, objMatrix, nodeId, raw);
  return { geometry: state.object, matrix: state.object.matrix };
}

/**
 * Disposes only the geometries owned by this deformer.
 * NEVER dispose materials: they are shared with and owned by upstream nodes.
 */
function disposeDeformedObject(obj?: THREE.Object3D) {
  if (!obj) return;
  obj.traverse((child: any) => {
    if (child.geometry && typeof child.geometry.dispose === "function") {
      child.geometry.dispose();
    }
  });
}

const twistCache = createNodeCache<DeformState>((s) => {
  if (s.object) disposeDeformedObject(s.object);
});
const waveCache = createNodeCache<DeformState>((s) => {
  if (s.object) disposeDeformedObject(s.object);
});
const explodeCache = createNodeCache<DeformState>((s) => {
  if (s.object) disposeDeformedObject(s.object);
});

/**
 * The meshes this deformer writes its result into, reused across frames.
 *
 * These nodes used to dispose their whole output and rebuild it from
 * `srcGeom.clone()` on every single evaluate — a new BufferGeometry, and so a
 * full GPU re-upload, sixty times a second even while nothing moved. It cost
 * nothing visible, which is why it survived; it also broke every downstream
 * cache that keys on geometry identity, physics included, back when physics
 * did.
 *
 * So: one output geometry per source, kept, with the undeformed positions held
 * alongside it. Each frame copies those back in and deforms them in place —
 * the deformation is still recomputed from scratch, it just stops reallocating
 * the buffer it writes into. Rebuilt only when the input is a different set of
 * meshes, or the same ones with a different topology.
 */
function reuseDeformTargets(
  state: DeformState,
  meshes: THREE.Mesh[],
  nonIndexed: boolean,
  maxEdge = 0,
): DeformTarget[] {
  const signature =
    meshes
      .map((mesh) => {
        const geometry = mesh.geometry;
        return `${geometry.uuid}:${geometry.attributes.position?.count ?? 0}:${geometry.getIndex()?.count ?? -1}`;
      })
      .join("|") + `|edge:${maxEdge}`;

  if (state.targets && state.signature === signature) {
    for (const target of state.targets) {
      // `base` isn't frozen at build time: the source mesh can be another
      // deformer's output, mutated in place every frame without ever
      // changing its geometry uuid (so the signature above never trips a
      // rebuild). Re-syncing from the live source here is what lets an
      // upstream animated deformer (e.g. Wave) keep animating once chained
      // into a downstream one (e.g. Twist) — skipping it silently freezes
      // the upstream effect at whatever frame this cache was first built.
      const sourceArr = (target.source.geometry.attributes.position as THREE.BufferAttribute | undefined)?.array as
        | Float32Array
        | undefined;
      if (sourceArr && sourceArr.length === target.base.length) {
        target.base.set(sourceArr);
      }
      const position = target.output.geometry.attributes.position as THREE.BufferAttribute;
      (position.array as Float32Array).set(target.base);
      position.needsUpdate = true;
    }
    return state.targets;
  }

  disposeDeformedObject(state.object);
  state.object = undefined;

  state.targets = meshes.map((source) => {
    const geometry =
      maxEdge > 0
        ? new TessellateModifier(maxEdge, 12).modify(source.geometry)
        : nonIndexed && source.geometry.index
          ? source.geometry.toNonIndexed()
          : source.geometry.clone();
    // A re-cut buffer (tessellated, or de-indexed) no longer matches the
    // source's PolyMesh: note it, so groups and attributes downstream carry
    // over by proximity instead of vanishing.
    if (geometry !== source.geometry && !geometry.userData?.quadMesh) notePolyAttributeSource(geometry, source.geometry);
    const output = new THREE.Mesh(geometry, source.material);
    output.castShadow = source.castShadow;
    output.receiveShadow = source.receiveShadow;
    output.renderOrder = source.renderOrder;
    return {
      source,
      output,
      base: new Float32Array((geometry.attributes.position as THREE.BufferAttribute).array),
    };
  });
  state.signature = signature;
  return state.targets;
}

/** The deformed meshes as one object: the mesh itself for a single one, a Group for several. */
function deformedObject(state: DeformState, targets: DeformTarget[], raw: THREE.Object3D): THREE.Object3D {
  const single = raw instanceof THREE.Mesh && targets.length === 1;
  if (state.object && (single ? state.object === targets[0].output : state.object.children.length === targets.length)) {
    return state.object;
  }

  if (single) {
    state.object = targets[0].output;
    return state.object;
  }

  const group = new THREE.Group();
  for (const target of targets) group.add(target.output);
  state.object = group;
  return group;
}

function pseudoRandom(seed: number): number {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

/**
 * Resolves the effective transformation matrix of an input geometry,
 * preferring explicit `inputs.matrix`, then the source object's world matrix or local matrix.
 */
function resolveObjectMatrix(
  inputs: Record<string, unknown>,
  raw: unknown,
  srcMesh: THREE.Mesh,
): THREE.Matrix4 {
  if (inputs.matrix instanceof THREE.Matrix4) {
    return inputs.matrix.clone();
  }
  const inputObj = raw instanceof THREE.Object3D ? raw : srcMesh;
  inputObj.updateMatrixWorld(true);
  return inputObj.matrixWorld?.clone() ?? inputObj.matrix?.clone() ?? srcMesh.matrix?.clone() ?? new THREE.Matrix4();
}

/**
 * Applies transform and metadata to the deformed result object (Mesh or Group).
 */
function applyResultTransform(
  resultObj: THREE.Object3D,
  matrix: THREE.Matrix4,
  nodeId: string,
  srcObj: THREE.Object3D,
) {
  resultObj.castShadow = srcObj.castShadow;
  resultObj.receiveShadow = srcObj.receiveShadow;
  resultObj.userData = { ...srcObj.userData, nodeId };
  resultObj.matrixAutoUpdate = false;
  resultObj.matrix.copy(matrix);
  matrix.decompose(resultObj.position, resultObj.quaternion, resultObj.scale);
  resultObj.matrixWorldNeedsUpdate = true;
}

/**
 * 1. Twist, Bend & Taper Parametric Geometry Modifier
 */
export const GEOMETRY_TWIST_BEND_TAPER_NODE: NodeDefinition = {
  type: "geometry/twist-bend-taper",
  label: "Twist / Bend / Taper",
  category: "deform",
  // Depends on its params and inputs only (no clock): the evaluator skips it
  // while nothing upstream changed, instead of re-deforming — and re-cutting
  // normals on the tessellated mesh — every frame.
  pure: true,
  inputs: [
    { id: "geometry", label: "Geometry", type: "geometry", owns: true },
    { id: "matrix", label: "Matrix", type: "matrix" },
    { id: "twist", label: "Twist (°)", type: "value" },
    { id: "bend", label: "Bend (°)", type: "value" },
    { id: "taper", label: "Taper", type: "value" },
    { id: "wrapRadius", label: "Wrap Radius", type: "value" },
  ],
  outputs: [
    { id: "geometry", label: "Geometry", type: "geometry" },
    { id: "matrix", label: "Matrix", type: "matrix" },
  ],
  defaultParams: {
    group: "",
    weightAttribute: "",
    twist: 0,
    bend: 0,
    wrapRadius: 0,
    taper: 0,
    axis: "y",
    bendToward: "auto",
    bendShape: "cylinder",
  },
  paramFields: [
    ...DEFORM_GROUP_FIELDS,
    { id: "twist", label: "Twist (°)", kind: "number", step: 5.0 },
    { id: "bend", label: "Bend (°)", kind: "number", step: 5.0 },
    { id: "wrapRadius", label: "Wrap Radius (0 = off)", kind: "number", step: 0.05 },
    { id: "taper", label: "Taper", kind: "number", step: 0.1 },
    {
      id: "axis",
      label: "Along Axis",
      kind: "select",
      options: ["y", "x", "z"],
    },
    {
      id: "bendToward",
      label: "Bend Toward",
      kind: "select",
      options: ["auto", "x", "y", "z"],
      optionLabels: ["Auto", "X", "Y", "Z"],
    },
    {
      id: "bendShape",
      label: "Bend Shape",
      kind: "select",
      options: ["cylinder", "sphere"],
      optionLabels: ["Cylinder (one way)", "Sphere (both ways)"],
    },
    {
      id: "axesNote",
      label: "To wrap a text round a cylinder or a ball: put both at the same place, set Wrap Radius to their radius (a hair more to sit on it), Along X, Bend Shape Cylinder or Sphere. The text wraps round its own origin, letters facing out, on the side Bend Toward points to (Auto: the side the text faces) — Bend is then ignored. Without a Wrap Radius, Bend curls the shape by that angle, toward Bend Toward (Auto: the next axis after Along); negative curls the other way. Axes are the ones on screen, whatever way the object is turned.",
      kind: "note",
    },
  ],
  evaluate: (inputs, params, ctx) => {
    const raw = inputs.geometry;
    if (!(raw instanceof THREE.Object3D)) {
      if (raw) warnMeshRequired(ctx.nodeId, "Twist/Bend/Taper", null);
      return { geometry: raw, matrix: (raw as any)?.matrix };
    }
    const meshes = collectMeshes(raw);
    if (meshes.length === 0) {
      warnMeshRequired(ctx.nodeId, "Twist/Bend/Taper", raw);
      return { geometry: raw, matrix: (raw as any)?.matrix };
    }
    clearMeshWarning(ctx.nodeId);

    const objMatrix = resolveObjectMatrix(inputs, raw, meshes[0]);
    const twistDeg = numberInput(inputs.twist, params.twist, 0);
    const bendDeg = numberInput(inputs.bend, params.bend, 0);
    const taperVal = numberInput(inputs.taper, params.taper, 0);
    // Wrapping round a cylinder or ball of this radius, centred on the
    // object's own origin. A plain Bend curls round a centre one radius off
    // the shape — in front of a text for a positive angle, with the letters
    // facing in — and the radius follows from the angle and the text's
    // length: nothing could be lined up with a Cylinder at the same place.
    const wrapRadius = Math.max(0, numberInput(inputs.wrapRadius, params.wrapRadius, 0));
    const wrap = wrapRadius > 1e-6;
    const axis = String(params.axis || "y").toLowerCase();

    // Fast pass-through if no deformation is requested — leaves upstream hierarchy untouched
    if (!wrap && Math.abs(twistDeg) < 1e-4 && Math.abs(bendDeg) < 1e-4 && Math.abs(taperVal) < 1e-4) {
      return { geometry: raw, matrix: objMatrix };
    }

    const twistRad = (twistDeg * Math.PI) / 180;
    let bendRad = (bendDeg * Math.PI) / 180;

    const axisIdx = axis === "x" ? 0 : axis === "z" ? 2 : 1;
    const towardRaw = String(params.bendToward ?? "auto").toLowerCase();
    const towardIdx = towardRaw === "x" ? 0 : towardRaw === "y" ? 1 : towardRaw === "z" ? 2 : -1;
    const sphere = String(params.bendShape ?? "cylinder").toLowerCase() === "sphere";

    // The axes are the ones on screen: the vertices are turned by the
    // object's own rotation before deforming and turned back after. In the
    // geometry's own axes, "Z" on a Plane (lying down by a -90° X turn) was
    // its normal, and on a Text its 0.14-thick depth — the bend ran along
    // something with next to no length and did nothing visible.
    const toScreen = new THREE.Quaternion();
    objMatrix.decompose(new THREE.Vector3(), toScreen, new THREE.Vector3());
    const fromScreen = toScreen.clone().invert();
    const turned = toScreen.lengthSq() > 0 && Math.abs(Math.abs(toScreen.w) - 1) > 1e-9;
    const scratch = new THREE.Vector3();

    // Twist/taper rotate and scale the cross-section around the u/v origin —
    // which is the object's local origin unless a pivot says otherwise. The
    // pivot lives in the same local/geometry space as the vertices (see
    // composeNativeMatrixWithPivot), so it is turned the same way.
    const pivot = getSourcePivot(raw).clone();
    if (turned) pivot.applyQuaternion(toScreen);

    let state = twistCache.get(ctx.nodeId);
    if (!state) {
      state = {};
      twistCache.set(ctx.nodeId, state);
    }
    const key = inputsKey(
      [twistDeg, bendDeg, taperVal, wrapRadius, axisIdx, towardIdx, sphere, params.group ?? "", params.weightAttribute ?? "", toScreen.toArray().join(","), pivot.toArray().join(",")],
      meshes,
    );
    const unchanged = unchangedResult(state, key, objMatrix, ctx.nodeId, raw);
    if (unchanged) return unchanged;

    // Bounds on screen, all three axes: Along's gives the length, and the
    // others where a wrapped shape faces.
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    for (const mesh of meshes) {
      const pos = mesh.geometry?.attributes?.position;
      if (!pos) continue;
      for (let i = 0; i < pos.count; i++) {
        scratch.fromBufferAttribute(pos, i);
        if (turned) scratch.applyQuaternion(toScreen);
        for (let a = 0; a < 3; a++) {
          const val = scratch.getComponent(a);
          if (val < lo[a]) lo[a] = val;
          if (val > hi[a]) hi[a] = val;
        }
      }
    }
    const minAxis = lo[axisIdx];
    const maxAxis = hi[axisIdx];
    if (!Number.isFinite(minAxis) || !Number.isFinite(maxAxis)) {
      return { geometry: raw, matrix: objMatrix };
    }
    const diff = maxAxis - minAxis;
    const height = Math.max(1e-4, diff);

    // u is the way the shape curls, v the remaining axis. A plain Bend's
    // "auto" keeps the next-axis choice this node always made, so older
    // scenes bend as they did. A wrap's "auto" is the axis the shape is
    // thinnest along — the way a text faces — so it lands on the side the
    // reader sees, letters out.
    const others = [0, 1, 2].filter((a) => a !== axisIdx);
    const thinnest = hi[others[0]] - lo[others[0]] <= hi[others[1]] - lo[others[1]] ? others[0] : others[1];
    const uIdx = towardIdx >= 0 && towardIdx !== axisIdx ? towardIdx : wrap ? thinnest : (axisIdx + 1) % 3;
    const vIdx = 3 - axisIdx - uIdx;
    const pivotU = pivot.getComponent(uIdx);
    const pivotV = pivot.getComponent(vIdx);
    const pivotH = pivot.getComponent(axisIdx);
    // Wrapping: the centre one radius behind the shape (negative radius),
    // then moved onto the origin below — so the shape sits at the wrap
    // radius on the u side, facing out, its length laid along the circle.
    if (wrap) bendRad = -height / wrapRadius;
    // A bend or twist moves each vertex on its own, and a triangle in between
    // stays flat: a letter's long straight strokes (one triangle can span a
    // third of a word) cut across the curve as chords, and text wrapped right
    // round an axis came out as a broken polygon. So the shape is first cut
    // into triangles no longer than 1/48 of its length. A power of two, so a
    // length that drifts frame to frame does not re-cut it every frame.
    const curves = Math.abs(bendRad) > 1e-4 || Math.abs(twistRad) > 1e-4;
    const maxEdge = curves && diff > 1e-6 ? Math.pow(2, Math.floor(Math.log2(height / 48))) : 0;
    const targets = reuseDeformTargets(state, meshes, false, maxEdge);

    function deformMesh(target: DeformTarget): THREE.Mesh {
      const geom = target.output.geometry;
      const pos = geom.attributes.position;
      const count = pos.count;

      for (let i = 0; i < count; i++) {
        scratch.fromBufferAttribute(pos, i);
        if (turned) scratch.applyQuaternion(toScreen);
        let hVal = scratch.getComponent(axisIdx);
        let uVal = scratch.getComponent(uIdx) - pivotU;
        let vVal = scratch.getComponent(vIdx) - pivotV;

        const normH = diff > 1e-6 ? (hVal - minAxis) / height : 0.5;

        // 1. Taper: scale cross-section
        if (Math.abs(taperVal) > 1e-4) {
          const s = Math.max(0.001, 1.0 + taperVal * normH);
          uVal *= s;
          vVal *= s;
        }

        // 2. Twist: rotate cross-section
        if (Math.abs(twistRad) > 1e-4) {
          const angle = twistRad * normH;
          const cosA = Math.cos(angle);
          const sinA = Math.sin(angle);
          const nextU = uVal * cosA - vVal * sinA;
          const nextV = uVal * sinA + vVal * cosA;
          uVal = nextU;
          vVal = nextV;
        }

        // 3. Bend: curve along axis, fixed at the pivot's own height rather
        // than the bounding-box minimum — the pivot marks the one point the
        // bend shouldn't move, same as it does for twist/taper above.
        // The bend's centre sits at u = radius; a vertex's distance r from it
        // is turned with the arc, so the thickness stays across the curve
        // instead of sliding along it (a thick slab used to flatten wherever
        // the arc ran at 90° to where it started).
        if (Math.abs(bendRad) > 1e-4 && diff > 1e-6) {
          const radius = height / bendRad;
          const alpha = (bendRad * (hVal - pivotH)) / height;
          const r = radius - uVal;
          if (sphere) {
            // The other cross axis wraps the same way, by the same radius:
            // h is longitude, v latitude, the depth stays the distance from
            // the centre — text laid along h wraps a ball, relief and all.
            const lat = vVal / radius;
            const ring = r * Math.cos(lat);
            hVal = pivotH + ring * Math.sin(alpha);
            uVal = radius - ring * Math.cos(alpha);
            vVal = r * Math.sin(lat);
          } else {
            hVal = pivotH + r * Math.sin(alpha);
            uVal = radius - r * Math.cos(alpha);
          }
          if (wrap) uVal -= radius;
        }

        if (!Number.isFinite(hVal)) hVal = 0;
        if (!Number.isFinite(uVal)) uVal = 0;
        if (!Number.isFinite(vVal)) vVal = 0;

        scratch.setComponent(axisIdx, hVal);
        scratch.setComponent(uIdx, uVal + pivotU);
        scratch.setComponent(vIdx, vVal + pivotV);
        if (turned) scratch.applyQuaternion(fromScreen);
        pos.setXYZ(i, scratch.x, scratch.y, scratch.z);
      }

      pos.needsUpdate = true;
      geom.computeVertexNormals();

      return target.output;
    }

    for (const target of targets) {
      deformMesh(target);
      applyDeformGroup(target, params);
    }
    const resultObject = deformedObject(state, targets, raw);
    applyResultTransform(resultObject, objMatrix, ctx.nodeId, raw);
    state.inputKey = key;

    return {
      geometry: resultObject,
      matrix: resultObject.matrix,
    };
  },
};

/**
 * 2. Wave & Ripple Parametric Geometry Modifier
 */
export const GEOMETRY_WAVE_RIPPLE_NODE: NodeDefinition = {
  type: "geometry/wave-ripple",
  label: "Wave / Ripple",
  category: "deform",
  inputs: [
    { id: "geometry", label: "Geometry", type: "geometry", owns: true },
    { id: "matrix", label: "Matrix", type: "matrix" },
    { id: "amplitude", label: "Amplitude", type: "value" },
    { id: "frequency", label: "Frequency", type: "value" },
    { id: "speed", label: "Speed", type: "value" },
    { id: "decay", label: "Decay (Ripple)", type: "value" },
    { id: "centerX", label: "Center X", type: "value" },
    { id: "centerZ", label: "Center Z", type: "value" },
  ],
  outputs: [
    { id: "geometry", label: "Geometry", type: "geometry" },
    { id: "matrix", label: "Matrix", type: "matrix" },
  ],
  defaultParams: {
    group: "",
    weightAttribute: "",
    amplitude: 0.3,
    frequency: 3.0,
    speed: 2.0,
    decay: 0.2,
    centerX: 0,
    centerZ: 0,
    mode: "ripple",
    space: "local",
  },
  paramFields: [
    ...DEFORM_GROUP_FIELDS,
    { id: "amplitude", label: "Amplitude", kind: "number", step: 0.05 },
    { id: "frequency", label: "Frequency", kind: "number", step: 0.2 },
    { id: "speed", label: "Speed", kind: "number", step: 0.2 },
    { id: "decay", label: "Decay (Ripple)", kind: "number", step: 0.05 },
    { id: "centerX", label: "Center X", kind: "number", step: 0.5 },
    { id: "centerZ", label: "Center Z", kind: "number", step: 0.5 },
    {
      id: "mode",
      label: "Pattern Mode",
      kind: "select",
      options: ["ripple", "linear"],
    },
    {
      id: "space",
      label: "Deform Space",
      kind: "select",
      options: ["local", "world"],
    },
  ],
  evaluate: (inputs, params, ctx) => {
    const raw = inputs.geometry;
    if (!(raw instanceof THREE.Object3D)) {
      if (raw) warnMeshRequired(ctx.nodeId, "Wave/Ripple", null);
      return { geometry: raw, matrix: (raw as any)?.matrix };
    }
    const meshes = collectMeshes(raw);
    if (meshes.length === 0) {
      warnMeshRequired(ctx.nodeId, "Wave/Ripple", raw);
      return { geometry: raw, matrix: (raw as any)?.matrix };
    }
    clearMeshWarning(ctx.nodeId);

    const objMatrix = resolveObjectMatrix(inputs, raw, meshes[0]);
    const objScale = new THREE.Vector3();
    const objQuat = new THREE.Quaternion();
    const objPos = new THREE.Vector3();
    objMatrix.decompose(objPos, objQuat, objScale);

    const amp = numberInput(inputs.amplitude, params.amplitude, 0.3);
    const freq = numberInput(inputs.frequency, params.frequency, 3.0);
    const speed = numberInput(inputs.speed, params.speed, 2.0);
    const decay = numberInput(inputs.decay, params.decay, 0.2);
    const cx = numberInput(inputs.centerX, params.centerX, 0);
    const cz = numberInput(inputs.centerZ, params.centerZ, 0);
    const mode = String(params.mode || "ripple").toLowerCase();
    const space = String(params.space || "local").toLowerCase();
    const time = ctx.time ?? 0;

    // Fast pass-through if amplitude is negligible
    if (Math.abs(amp) < 1e-4) {
      return { geometry: raw, matrix: objMatrix };
    }

    let state = waveCache.get(ctx.nodeId);
    if (!state) {
      state = {};
      waveCache.set(ctx.nodeId, state);
    }
    const targets = reuseDeformTargets(state, meshes, false);

    const invMatrix = space === "world" ? objMatrix.clone().invert() : null;
    const sx = Math.abs(objScale.x) > 1e-4 ? objScale.x : 1;
    const sz = Math.abs(objScale.z) > 1e-4 ? objScale.z : 1;

    function deformMesh(target: DeformTarget): THREE.Mesh {
      const geom = target.output.geometry;
      const pos = geom.attributes.position;
      const count = pos.count;

      for (let i = 0; i < count; i++) {
        const x = pos.getX(i);
        const y = pos.getY(i);
        const z = pos.getZ(i);

        if (space === "world") {
          const worldPt = new THREE.Vector3(x, y, z).applyMatrix4(objMatrix);
          let displacement = 0;
          if (mode === "ripple") {
            const dx = worldPt.x - cx;
            const dz = worldPt.z - cz;
            const dist = Math.sqrt(dx * dx + dz * dz);
            const attenuation = Math.exp(-dist * decay);
            displacement = amp * Math.sin(dist * freq - time * speed) * attenuation;
          } else {
            displacement = amp * Math.sin(worldPt.x * freq - time * speed);
          }
          worldPt.y += displacement;
          const localPt = worldPt.applyMatrix4(invMatrix!);
          pos.setXYZ(i, localPt.x, localPt.y, localPt.z);
        } else {
          let displacement = 0;
          if (mode === "ripple") {
            const dx = x * sx - cx;
            const dz = z * sz - cz;
            const dist = Math.sqrt(dx * dx + dz * dz);
            const attenuation = Math.exp(-dist * decay);
            displacement = amp * Math.sin(dist * freq - time * speed) * attenuation;
          } else {
            displacement = amp * Math.sin(x * sx * freq - time * speed);
          }
          pos.setY(i, y + displacement);
        }
      }

      pos.needsUpdate = true;
      geom.computeVertexNormals();

      return target.output;
    }

    for (const target of targets) {
      deformMesh(target);
      applyDeformGroup(target, params);
    }
    const resultObject = deformedObject(state, targets, raw);
    applyResultTransform(resultObject, objMatrix, ctx.nodeId, raw);

    return {
      geometry: resultObject,
      matrix: resultObject.matrix,
    };
  },
};

/**
 * 3. Facet Explode Geometry Modifier
 */
export const GEOMETRY_FACET_EXPLODE_NODE: NodeDefinition = {
  type: "geometry/facet-explode",
  label: "Facet Explode",
  category: "fx",
  // Depends on its params and inputs only (no clock): the evaluator skips it
  // while nothing upstream changed, instead of re-deforming — and re-cutting
  // normals on the tessellated mesh — every frame.
  pure: true,
  inputs: [
    { id: "geometry", label: "Geometry", type: "geometry", owns: true },
    { id: "matrix", label: "Matrix", type: "matrix" },
    { id: "distance", label: "Explosion Dist", type: "value" },
    { id: "randomFactor", label: "Random Spread", type: "value" },
    { id: "scale", label: "Facet Scale", type: "value" },
  ],
  outputs: [
    { id: "geometry", label: "Geometry", type: "geometry" },
    { id: "matrix", label: "Matrix", type: "matrix" },
  ],
  defaultParams: {
    distance: 0.5,
    randomFactor: 0.5,
    scale: 0.9,
  },
  paramFields: [
    { id: "distance", label: "Explosion Dist", kind: "number", step: 0.05 },
    { id: "randomFactor", label: "Random Spread", kind: "number", step: 0.05 },
    { id: "scale", label: "Facet Scale", kind: "number", step: 0.05 },
  ],
  evaluate: (inputs, params, ctx) => {
    const raw = inputs.geometry;
    if (!(raw instanceof THREE.Object3D)) {
      if (raw) warnMeshRequired(ctx.nodeId, "Facet Explode", null);
      return { geometry: raw, matrix: (raw as any)?.matrix };
    }
    const meshes = collectMeshes(raw);
    if (meshes.length === 0) {
      warnMeshRequired(ctx.nodeId, "Facet Explode", raw);
      return { geometry: raw, matrix: (raw as any)?.matrix };
    }
    clearMeshWarning(ctx.nodeId);

    const objMatrix = resolveObjectMatrix(inputs, raw, meshes[0]);
    const dist = numberInput(inputs.distance, params.distance, 0.5);
    const randFactor = numberInput(inputs.randomFactor, params.randomFactor, 0.5);
    const scale = numberInput(inputs.scale, params.scale, 0.9);

    if (dist < 1e-4 && Math.abs(scale - 1.0) < 1e-4) {
      return { geometry: raw, matrix: objMatrix };
    }

    let state = explodeCache.get(ctx.nodeId);
    if (!state) {
      state = {};
      explodeCache.set(ctx.nodeId, state);
    }
    const key = inputsKey([dist, randFactor, scale], meshes);
    const unchanged = unchangedResult(state, key, objMatrix, ctx.nodeId, raw);
    if (unchanged) return unchanged;
    // Non-indexed: every face has to move away from its neighbours, which
    // means no vertex may be shared with one.
    const targets = reuseDeformTargets(state, meshes, true);

    function deformMesh(target: DeformTarget): THREE.Mesh {
      const nonIndexed = target.output.geometry;
      const pos = nonIndexed.attributes.position;
      const faceCount = Math.floor(pos.count / 3);

      const vA = new THREE.Vector3();
      const vB = new THREE.Vector3();
      const vC = new THREE.Vector3();
      const centroid = new THREE.Vector3();
      const normal = new THREE.Vector3();
      const edge1 = new THREE.Vector3();
      const edge2 = new THREE.Vector3();

      for (let f = 0; f < faceCount; f++) {
        const idxA = f * 3;
        const idxB = f * 3 + 1;
        const idxC = f * 3 + 2;

        vA.fromBufferAttribute(pos, idxA);
        vB.fromBufferAttribute(pos, idxB);
        vC.fromBufferAttribute(pos, idxC);

        centroid.set(0, 0, 0).add(vA).add(vB).add(vC).divideScalar(3);

        edge1.subVectors(vB, vA);
        edge2.subVectors(vC, vA);
        normal.crossVectors(edge1, edge2).normalize();

        const r = pseudoRandom(f + 1);
        const faceDist = dist * (1.0 + (r - 0.5) * randFactor);
        const displacement = normal.clone().multiplyScalar(faceDist);

        vA.sub(centroid).multiplyScalar(scale).add(centroid).add(displacement);
        vB.sub(centroid).multiplyScalar(scale).add(centroid).add(displacement);
        vC.sub(centroid).multiplyScalar(scale).add(centroid).add(displacement);

        pos.setXYZ(idxA, vA.x, vA.y, vA.z);
        pos.setXYZ(idxB, vB.x, vB.y, vB.z);
        pos.setXYZ(idxC, vC.x, vC.y, vC.z);
      }

      pos.needsUpdate = true;
      nonIndexed.computeVertexNormals();
      return target.output;
    }

    for (const target of targets) deformMesh(target);
    const resultObject = deformedObject(state, targets, raw);
    applyResultTransform(resultObject, objMatrix, ctx.nodeId, raw);
    state.inputKey = key;

    return {
      geometry: resultObject,
      matrix: resultObject.matrix,
    };
  },
};
