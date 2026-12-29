import * as THREE from "three";
import { Line2 } from "three/examples/jsm/lines/Line2.js";
import { LineGeometry } from "three/examples/jsm/lines/LineGeometry.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";

/**
 * The draggable control-point handles the viewport draws for a selected curve
 * (see curveLookup.ts for which node's points those are).
 *
 * Everything lives under one Group whose matrix is the *curve's* space — the
 * world matrix of the object that draws the curve. Handles are therefore
 * positioned with the raw, unmodified `pointsList` values, and a drag can be
 * read straight back out of `handle.position` with no manual conversion:
 * TransformControls already resolves its world-space math against the
 * parent's matrixWorld. Move the tube with the gizmo and the handles come
 * along, because they are children of the same transform.
 */

const HANDLE_SIZE_PX = 4;
const HANDLE_COLOR = 0x84cc16;
const HANDLE_SELECTED_COLOR = 0x38bdf8;
/** Screen-space pick radius. A world-space one would be unclickable zoomed out and grab half the scene zoomed in. */
const PICK_RADIUS_PX = 12;
const HANDLE_RENDER_ORDER = 999;
const LINE_RENDER_ORDER = 998;

/**
 * The "curve" look, for a path being edited (Curve from Points and what it
 * feeds): round dots instead of 4px squares, the two ends drawn as rings, the
 * picked ones filled with the theme's accent and larger, a faint dashed
 * control polygon, and the curve itself as a thin bright line over everything
 * so it reads even inside the tube it shapes.
 */
export type CurveHandleLook = "dot" | "curve" | "anchor";
const CURVE_DOT_PX = 10;
const CURVE_END_PX = 12;
const CURVE_PICKED_PX = 14;
const CURVE_LINE_COLOR = 0xffffff;
const CURVE_LINE_PX = 2.5;
/** A dark band under the white line: readable on a light ground as on a dark one. */
const CURVE_HALO_COLOR = 0x0f172a;
const CURVE_HALO_PX = 4.5;
const CURVE_HALO_OPACITY = 0.45;
const POLYGON_COLOR = 0x94a3b8;
const POLYGON_OPACITY = 0.7;
const DOT_TEXTURE_PX = 64;

type DotKind = "point" | "end" | "picked";

/** A round marker drawn once on a canvas: a light disc with a dark rim, a ring for an end, an accent disc for a pick. */
function paintDot(kind: DotKind, accent: string): THREE.CanvasTexture | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = DOT_TEXTURE_PX;
  const g = canvas.getContext("2d");
  if (!g) return null;
  const c = DOT_TEXTURE_PX / 2;
  const disc = (r: number, fill: string) => {
    g.beginPath();
    g.arc(c, c, r, 0, Math.PI * 2);
    g.fillStyle = fill;
    g.fill();
  };
  // A soft dark halo first: the dot stays readable on a white surface as on a dark one.
  disc(c - 1, "rgba(15, 23, 42, 0.75)");
  if (kind === "picked") {
    disc(c - 5, "#ffffff");
    disc(c - 10, accent);
  } else if (kind === "end") {
    disc(c - 6, "#f8fafc");
    disc(c - 15, "rgba(15, 23, 42, 0.85)");
    disc(c - 21, "#f8fafc");
  } else {
    disc(c - 7, "#f1f5f9");
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export interface CurvePointHandles {
  readonly group: THREE.Group;
  /** Rebuild or update the handles for `points`, expressed in the space of `spaceMatrix`. */
  sync(
    points: THREE.Vector3[],
    spaceMatrix: THREE.Matrix4,
    selectedIndices: Set<number> | number[] | number | null,
    frozenIndices: Set<number> | number[] | number | null,
    showLine?: boolean,
    camera?: THREE.PerspectiveCamera | THREE.OrthographicCamera,
    viewportHeightPx?: number,
    /**
     * Keep each handle square to the space's own axes instead of facing the
     * camera, and draw no quad: for handles whose node draws its own markers
     * and whose gizmo must point along the space's axes (param handles).
     */
    alignToSpace?: boolean
  ): void;
  /** Remove and dispose every handle. */
  clear(): void;
  /** How the handles are drawn; `accent` colours the picked ones in the "curve" look. */
  setLook(look: CurveHandleLook, accent?: string): void;
  /** The curve as drawn, sampled in the same space as the points ("curve" look only); null hides it. */
  setCurvePath(points: THREE.Vector3[] | null): void;
  handleAt(index: number | null): THREE.Mesh | null;
  /** Returns the centroid anchor object when multiple points are selected. */
  getCentroidHandle(): THREE.Object3D | null;
  /** Index of the handle nearest the pointer within PICK_RADIUS_PX, or null. */
  pick(ndc: THREE.Vector2, camera: THREE.Camera, widthPx: number, heightPx: number): number | null;
  /** All handle indices falling inside the screen-space marquee bounding box. */
  pickRect(
    rect: { minX: number; minY: number; maxX: number; maxY: number },
    camera: THREE.Camera,
    widthPx: number,
    heightPx: number
  ): number[];
  count(): number;
}

function disposeChild(child: THREE.Object3D) {
  if (child instanceof THREE.Mesh || child instanceof THREE.Line) {
    child.geometry.dispose();
    const material = child.material;
    if (Array.isArray(material)) material.forEach((m) => m.dispose());
    else material.dispose();
  }
}

const EPSILON = 1e-6;

export function createCurvePointHandles(): CurvePointHandles {
  const spacePosition = new THREE.Vector3();
  const spaceQuaternion = new THREE.Quaternion();
  const spaceScale = new THREE.Vector3();
  const group = new THREE.Group();
  // Driven by the curve object's world matrix, never by position/quaternion/scale.
  group.matrixAutoUpdate = false;
  let handles: THREE.Mesh[] = [];
  let line: THREE.Line | null = null;
  let look: CurveHandleLook = "dot";
  let accent = "#38bdf8";
  let dotTextures: Record<DotKind, THREE.CanvasTexture | null> | null = null;
  const textures = () => {
    if (!dotTextures) dotTextures = { point: paintDot("point", accent), end: paintDot("end", accent), picked: paintDot("picked", accent) };
    return dotTextures;
  };
  const disposeTextures = () => {
    if (dotTextures) for (const t of Object.values(dotTextures)) t?.dispose();
    dotTextures = null;
  };
  // The drawn curve, a white line on a dark halo (screen-space widths): kept
  // apart from clear(), which rebuilds the handles whenever the point count changes.
  const curvePath = new THREE.Group();
  curvePath.visible = false;
  curvePath.userData.isCurvePath = true;
  const pathMaterials = [
    new LineMaterial({ color: CURVE_HALO_COLOR, linewidth: CURVE_HALO_PX, transparent: true, opacity: CURVE_HALO_OPACITY, depthTest: false, depthWrite: false }),
    // Transparent too, though opaque: only then is it drawn in the same pass as the halo, after it.
    new LineMaterial({ color: CURVE_LINE_COLOR, linewidth: CURVE_LINE_PX, transparent: true, depthTest: false, depthWrite: false }),
  ];
  const pathLines = pathMaterials.map((material, i) => {
    const l = new Line2(new LineGeometry(), material);
    l.renderOrder = LINE_RENDER_ORDER + i * 0.5;
    // An editing aid, never a pick target.
    l.raycast = () => {};
    curvePath.add(l);
    return l;
  });
  let curvePathSource: THREE.Vector3[] | null = null;

  // Invisible proxy anchor representing the centroid of selected control points
  const centroid = new THREE.Object3D();
  centroid.matrixAutoUpdate = false;
  centroid.userData.isCurveCentroidHandle = true;

  /** Every handle and the polygon go; the drawn curve stays (a point count change rebuilds only the handles). */
  function clearHandles() {
    for (const child of [...group.children]) {
      if (child === curvePath) continue;
      group.remove(child);
      disposeChild(child);
    }
    handles = [];
    line = null;
  }

  function clear() {
    clearHandles();
    group.remove(curvePath);
    curvePathSource = null;
  }

  function build(count: number) {
    clearHandles();
    for (let idx = 0; idx < count; idx++) {
      // A flat 1x1 quad, scaled to a constant HANDLE_SIZE_PX on screen and
      // billboarded toward the camera each frame — a 4px marker that never
      // turns into an edge-on sliver when the curve is rotated.
      const mesh = new THREE.Mesh(
        new THREE.PlaneGeometry(1, 1),
        // depthTest off so a handle buried inside the tube it belongs to is
        // still visible and clickable.
        new THREE.MeshBasicMaterial({ color: HANDLE_COLOR, depthTest: false, side: THREE.DoubleSide }),
      );
      mesh.renderOrder = HANDLE_RENDER_ORDER;
      mesh.userData.isCurvePointHandle = true;
      mesh.userData.pointIndex = idx;
      group.add(mesh);
      handles.push(mesh);
    }

    line = new THREE.Line(
      new THREE.BufferGeometry(),
      new THREE.LineBasicMaterial({ color: HANDLE_COLOR, depthTest: false }),
    );
    line.renderOrder = LINE_RENDER_ORDER;
    group.add(line);
  }

  function toSet(val: Set<number> | number[] | number | null): Set<number> {
    if (val === null || val === undefined) return new Set();
    if (typeof val === "number") return new Set([val]);
    if (Array.isArray(val)) return new Set(val);
    return val;
  }

  return {
    group,

    sync(points, spaceMatrix, selectedIndices, frozenIndices, showLine = true, camera, viewportHeightPx = 0, alignToSpace = false) {
      if (points.length !== handles.length) build(points.length);

      const selectedSet = toSet(selectedIndices);
      const frozenSet = toSet(frozenIndices);

      // Handles are children of the curve's space, so a scaled object would
      // stretch them into ellipsoids (and a 0.1× one shrink them to
      // unclickable specks). Undo exactly that scale, per axis.
      spaceMatrix.decompose(spacePosition, spaceQuaternion, spaceScale);
      const counterScale = new THREE.Vector3(
        1 / (Math.abs(spaceScale.x) > EPSILON ? spaceScale.x : 1),
        1 / (Math.abs(spaceScale.y) > EPSILON ? spaceScale.y : 1),
        1 / (Math.abs(spaceScale.z) > EPSILON ? spaceScale.z : 1),
      );

      // World size of one HANDLE_SIZE_PX at the handle's depth, so every
      // quad renders at exactly 4px whatever its distance from the camera.
      const handleWorld = new THREE.Vector3();
      const halfFov = camera instanceof THREE.PerspectiveCamera ? THREE.MathUtils.degToRad(camera.fov) / 2 : 0;
      const orthoFrustumHeight =
        camera instanceof THREE.OrthographicCamera
          ? (camera.top - camera.bottom) / Math.max(camera.zoom, EPSILON)
          : 0;

      const curveLook = look === "curve";
      const dotted = look !== "dot";
      const dots = dotted ? textures() : null;
      points.forEach((point, idx) => {
        const handle = handles[idx];
        if (!handle) return;
        const picked = selectedSet.has(idx);
        const isEnd = curveLook && (idx === 0 || idx === points.length - 1);
        const kind: DotKind = picked ? "picked" : isEnd ? "end" : "point";
        const sizePx = dotted ? (picked ? CURVE_PICKED_PX : isEnd ? CURVE_END_PX : CURVE_DOT_PX) : HANDLE_SIZE_PX;
        // The handle being dragged owns its own position for the duration of
        // the drag — the graph is one frame behind it.
        if (!frozenSet.has(idx)) handle.position.copy(point);
        if (camera) {
          handle.getWorldPosition(handleWorld);
          let sizeWorld = 1;
          if (camera instanceof THREE.PerspectiveCamera) {
            const distance = Math.max(handleWorld.distanceTo(camera.position), EPSILON);
            sizeWorld =
              viewportHeightPx > 0
                ? (2 * Math.tan(halfFov) * distance * sizePx) / viewportHeightPx
                : sizePx / 50;
          } else if (camera instanceof THREE.OrthographicCamera) {
            sizeWorld =
              viewportHeightPx > 0
                ? (orthoFrustumHeight * sizePx) / viewportHeightPx
                : sizePx / 50;
          }
          if (alignToSpace && !dotted) handle.quaternion.identity();
          else handle.lookAt(camera.position);
          handle.scale.set(sizeWorld * counterScale.x, sizeWorld * counterScale.y, counterScale.z);
        } else {
          handle.scale.copy(counterScale);
        }
        const material = handle.material as THREE.MeshBasicMaterial;
        const map = dots?.[kind] ?? null;
        if (material.map !== map) {
          material.map = map;
          material.transparent = map !== null;
          material.needsUpdate = true;
        }
        if (map) material.color.setHex(0xffffff);
        else material.color.setHex(picked ? HANDLE_SELECTED_COLOR : HANDLE_COLOR);
        material.colorWrite = dotted || !alignToSpace;
        material.depthWrite = !dotted && !alignToSpace;
      });

      if (line) {
        const curveLook = look === "curve";
        line.visible = curveLook ? handles.length > 1 : showLine !== false;
        if (line.visible) {
          line.geometry.setFromPoints(handles.map((h) => h.position));
          if (curveLook) line.computeLineDistances();
        }
        const wantDashed = curveLook;
        if (wantDashed !== line.material instanceof THREE.LineDashedMaterial) {
          (line.material as THREE.Material).dispose();
          line.material = wantDashed
            ? new THREE.LineDashedMaterial({ color: POLYGON_COLOR, transparent: true, opacity: POLYGON_OPACITY, dashSize: 0.06, gapSize: 0.05, depthTest: false, depthWrite: false })
            : new THREE.LineBasicMaterial({ color: HANDLE_COLOR, depthTest: false });
        }
      }
      if (curvePath.parent !== group) group.add(curvePath);
      curvePath.visible = look === "curve" && curvePathSource !== null;
      if (curvePath.visible && viewportHeightPx > 0) {
        const aspect =
          camera instanceof THREE.PerspectiveCamera
            ? camera.aspect
            : camera instanceof THREE.OrthographicCamera
              ? (camera.right - camera.left) / Math.max(camera.top - camera.bottom, EPSILON)
              : 1;
        for (const m of pathMaterials) m.resolution.set(viewportHeightPx * aspect, viewportHeightPx);
      }

      // Compute centroid position for all selected handles
      if (selectedSet.size > 0) {
        const sum = new THREE.Vector3();
        let count = 0;
        selectedSet.forEach((idx) => {
          if (handles[idx]) {
            sum.add(handles[idx].position);
            count++;
          }
        });
        if (count > 0) {
          sum.divideScalar(count);
          centroid.position.copy(sum);
          centroid.rotation.set(0, 0, 0);
          centroid.scale.set(1, 1, 1);
          centroid.updateMatrix();
        }
        if (selectedSet.size > 1 && centroid.parent !== group) {
          group.add(centroid);
        } else if (selectedSet.size <= 1 && centroid.parent === group) {
          group.remove(centroid);
        }
      } else if (centroid.parent === group) {
        group.remove(centroid);
      }

      group.matrix.copy(spaceMatrix);
      // Forced: nothing else recomputes matrixWorld for a group whose matrix
      // is assigned rather than derived, and TransformControls does all of its
      // drag math against the parent's world matrix.
      group.updateMatrixWorld(true);
    },

    clear,

    setLook(next, nextAccent) {
      if (nextAccent && nextAccent !== accent) {
        accent = nextAccent;
        disposeTextures();
      }
      look = next;
    },

    setCurvePath(points) {
      if (points === curvePathSource) return;
      curvePathSource = points;
      if (points) {
        const positions = points.flatMap((p) => [p.x, p.y, p.z]);
        for (const l of pathLines) {
          l.geometry.dispose();
          l.geometry = new LineGeometry().setPositions(positions);
        }
      }
    },

    handleAt(index) {
      if (index === null) return null;
      return handles[index] ?? null;
    },

    getCentroidHandle() {
      return centroid;
    },

    pick(ndc, camera, widthPx, heightPx) {
      let bestIndex: number | null = null;
      let bestDistance = PICK_RADIUS_PX;
      const worldPosition = new THREE.Vector3();

      handles.forEach((handle, idx) => {
        handle.getWorldPosition(worldPosition).project(camera);
        if (worldPosition.z > 1) return; // behind the camera
        const dx = ((worldPosition.x - ndc.x) * widthPx) / 2;
        const dy = ((worldPosition.y - ndc.y) * heightPx) / 2;
        const distance = Math.hypot(dx, dy);
        if (distance < bestDistance) {
          bestDistance = distance;
          bestIndex = idx;
        }
      });

      return bestIndex;
    },

    pickRect(rect, camera, widthPx, heightPx) {
      const minX = Math.min(rect.minX, rect.maxX);
      const maxX = Math.max(rect.minX, rect.maxX);
      const minY = Math.min(rect.minY, rect.maxY);
      const maxY = Math.max(rect.minY, rect.maxY);

      const worldPosition = new THREE.Vector3();
      const matches: number[] = [];

      handles.forEach((handle, idx) => {
        handle.getWorldPosition(worldPosition).project(camera);
        if (worldPosition.z > 1) return; // behind camera
        // Convert NDC (-1..1, 1..-1) to pixel coords (0..widthPx, 0..heightPx)
        const px = ((worldPosition.x + 1) * widthPx) / 2;
        const py = ((-worldPosition.y + 1) * heightPx) / 2;

        if (px >= minX && px <= maxX && py >= minY && py <= maxY) {
          matches.push(idx);
        }
      });

      return matches;
    },

    count() {
      return handles.length;
    },
  };
}
