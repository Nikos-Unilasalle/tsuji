import * as THREE from "three";
import { deepResultEntries, type EvalResult } from "../graph/evaluate";
import type { TriggerZoneView } from "../graph/nodes/trigger";
import type { TransformGizmoMode } from "./gizmoWriteback";

/**
 * Trigger Zones in the 3D view: every zone's volume as a wireframe, wired to nothing, clickable, and what the gizmo may
 * do to the selected one. Drawn by the editor alone — never by the output window.
 */

const SMALLEST = 0.01;
const SEGMENTS = 48;
/** How close to a line a click has to land, in pixels. */
const PICK_PIXELS = 6;

/* What the gizmo edits ------------------------------------------------------ */

/** The modes that mean something for this zone. A zone wired to an object goes where the object goes: only its size is its own. */
export function zoneGizmoModes(view: TriggerZoneView): TransformGizmoMode[] {
  const modes: TransformGizmoMode[] = [];
  if (view.placed) modes.push("translate");
  if (view.placed && view.shape !== "sphere") modes.push("rotate");
  if (view.shape === "box" || !view.radiusWired) modes.push("scale");
  return modes;
}

/** The scale the gizmo's stand-in carries: the zone's own dimensions, so that snapping lands on round sizes. */
export function zoneScale(view: TriggerZoneView): THREE.Vector3 {
  const s = view.shape === "box" ? view.size.clone() : new THREE.Vector3().setScalar(view.radius);
  return new THREE.Vector3(Math.max(SMALLEST, Math.abs(s.x)), Math.max(SMALLEST, Math.abs(s.y)), Math.max(SMALLEST, Math.abs(s.z)));
}

const tidy = (v: number) => Math.round(Math.max(SMALLEST, v) * 1000) / 1000;

/**
 * A scale drag, as params. `start` is the zone as the drag began. A box takes each axis, a sphere the one dragged. A cone
 * reaches further along its own Z and opens along X or Y; all three together only change its reach.
 */
export function zoneScalePatch(start: TriggerZoneView, scale: THREE.Vector3): { size: THREE.Vector3 } | { radius: number } | { angle: number } {
  const [x, y, z] = scale.toArray().map(Math.abs);
  if (start.shape === "box") return { size: new THREE.Vector3(tidy(x), tidy(y), tidy(z)) };
  const from = zoneScale(start).x;
  const furthest = (...values: number[]) => values.reduce((best, v) => (Math.abs(v - from) > Math.abs(best - from) ? v : best), from);
  if (start.shape === "sphere") return { radius: tidy(furthest(x, y, z)) };
  if (Math.abs(z - from) > 1e-6) return { radius: tidy(z) };
  const open = (furthest(x, y) / from) * Math.tan(THREE.MathUtils.degToRad(start.angle / 2));
  return { angle: Math.min(179, Math.max(1, Math.round(THREE.MathUtils.radToDeg(Math.atan(open)) * 20) / 10)) };
}

/* What is drawn ------------------------------------------------------------- */

/** One unit of reach; only a cone's depends on its angle. Its far side is round: it reaches as far in every direction. */
function shapeGeometries(shape: TriggerZoneView["shape"], angle: number): { lines: THREE.BufferGeometry; fill: THREE.BufferGeometry } {
  if (shape === "box") {
    const fill = new THREE.BoxGeometry(1, 1, 1);
    return { lines: new THREE.EdgesGeometry(fill), fill };
  }
  const points: number[] = [];
  const arc = (from: number, to: number, at: (c: number, s: number) => number[]) => {
    for (let i = 0; i < SEGMENTS; i++) {
      for (const k of [i, i + 1]) {
        const a = from + ((to - from) * k) / SEGMENTS;
        points.push(...at(Math.cos(a), Math.sin(a)));
      }
    }
  };
  let fill: THREE.BufferGeometry;
  if (shape === "sphere") {
    arc(0, Math.PI * 2, (c, s) => [c, 0, s]);
    arc(0, Math.PI * 2, (c, s) => [c, s, 0]);
    arc(0, Math.PI * 2, (c, s) => [0, c, s]);
    fill = new THREE.SphereGeometry(1, 32, 16);
  } else {
    const half = THREE.MathUtils.degToRad(angle / 2);
    const [wide, deep] = [Math.sin(half), Math.cos(half)];
    arc(0, Math.PI * 2, (c, s) => [c * wide, s * wide, -deep]);
    arc(-half, half, (c, s) => [s, 0, -c]);
    arc(-half, half, (c, s) => [0, s, -c]);
    for (const [x, y] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) points.push(0, 0, 0, x * wide, y * wide, -deep);
    const profile = [new THREE.Vector2(0, 0)];
    for (let i = 12; i >= 0; i--) profile.push(new THREE.Vector2(Math.sin((half * i) / 12), Math.cos((half * i) / 12)));
    fill = new THREE.LatheGeometry(profile, 32).rotateX(-Math.PI / 2);
  }
  return { lines: new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(points, 3)), fill };
}

interface Drawn {
  group: THREE.Group;
  built: string;
  /** The node a click selects: the zone, or the group of the canvas that holds it. */
  owner: string;
  lines: THREE.BufferGeometry;
  fill: THREE.BufferGeometry;
}

export interface TriggerZoneOverlay {
  group: THREE.Group;
  sync(results: EvalResult, selectedId: string | null, color: THREE.ColorRepresentation): void;
  /** The zone whose outline is under the ray, and how far. */
  pick(raycaster: THREE.Raycaster, camera: THREE.Camera, viewportHeight: number): { nodeId: string; distance: number; slack: number } | null;
  /** What a zone covers, for framing it. */
  boundsOf(nodeId: string): THREE.Box3 | null;
  dispose(): void;
}

export function createTriggerZoneOverlay(): TriggerZoneOverlay {
  const root = new THREE.Group();
  const drawn = new Map<string, Drawn>();
  const line = (opacity: number) => new THREE.LineBasicMaterial({ transparent: true, opacity, depthWrite: false });
  const fill = (opacity: number) => new THREE.MeshBasicMaterial({ transparent: true, opacity, side: THREE.DoubleSide, depthWrite: false });
  const materials = { off: line(0.25), idle: line(0.65), selected: line(1), fill: fill(0.05), occupied: fill(0.16) };

  const remove = (id: string, d: Drawn) => {
    root.remove(d.group);
    d.lines.dispose();
    d.fill.dispose();
    drawn.delete(id);
  };

  const draw = (id: string, owner: string, view: TriggerZoneView, selected: boolean) => {
    const built = view.shape === "cone" ? `cone ${view.angle}` : view.shape;
    let d = drawn.get(id);
    if (d && d.built !== built) {
      remove(id, d);
      d = undefined;
    }
    if (!d) {
      d = { group: new THREE.Group(), built, owner, ...shapeGeometries(view.shape, view.angle) };
      drawn.set(id, d);
      root.add(d.group);
    }
    d.owner = owner;
    const scale = zoneScale(view);
    const { group } = d;
    while (group.children.length > view.poses.length) group.remove(group.children[group.children.length - 1]);
    while (group.children.length < view.poses.length) {
      const outline = new THREE.LineSegments(d.lines, materials.idle);
      outline.matrixAutoUpdate = false;
      outline.add(new THREE.Mesh(d.fill, materials.fill));
      group.add(outline);
    }
    view.poses.forEach((pose, i) => {
      const outline = group.children[i] as THREE.LineSegments;
      outline.visible = pose !== null;
      if (!pose) return;
      outline.matrix.copy(pose).scale(scale);
      outline.matrixWorldNeedsUpdate = true;
      outline.material = selected ? materials.selected : view.enabled ? materials.idle : materials.off;
      const inside = outline.children[0] as THREE.Mesh;
      const occupied = view.occupied.includes(i);
      inside.visible = selected || occupied;
      inside.material = occupied ? materials.occupied : materials.fill;
    });
  };

  return {
    group: root,
    sync(results, selectedId, color) {
      for (const m of Object.values(materials)) m.color.set(color);
      const seen = new Set<string>();
      const visit = (id: string, owner: string, result: Record<string, unknown> | undefined) => {
        const view = result?.__triggerZone as TriggerZoneView | undefined;
        // A running game is shown as it plays; only the zone being worked on stays, and fills up when someone is in it.
        if (!view || (view.running && id !== selectedId)) return;
        seen.add(id);
        draw(id, owner, view, id === selectedId);
      };
      for (const [id, result] of results.entries()) {
        visit(id, id, result);
        const inner = result?.__subResults;
        if (inner instanceof Map) for (const [innerId, innerResult] of deepResultEntries(inner as EvalResult)) visit(innerId, id, innerResult);
      }
      for (const [id, d] of [...drawn]) if (!seen.has(id)) remove(id, d);
    },
    pick(raycaster, camera, viewportHeight) {
      const before = raycaster.params.Line.threshold;
      let best: { nodeId: string; distance: number; slack: number } | null = null;
      const center = new THREE.Vector3();
      for (const d of drawn.values()) {
        for (const outline of d.group.children) {
          if (!outline.visible) continue;
          outline.updateWorldMatrix(true, false);
          // World size of a pixel where the zone is: an orthographic view has the same one everywhere.
          const away = camera instanceof THREE.OrthographicCamera ? 1 : Math.max(0.01, camera.position.distanceTo(center.setFromMatrixPosition(outline.matrixWorld)));
          const pixel = (2 * away) / (camera.projectionMatrix.elements[5] * Math.max(1, viewportHeight));
          raycaster.params.Line.threshold = pixel * PICK_PIXELS;
          const hit = raycaster.intersectObject(outline, false)[0];
          if (hit && (!best || hit.distance < best.distance)) best = { nodeId: d.owner, distance: hit.distance, slack: pixel * PICK_PIXELS * 2 };
        }
      }
      raycaster.params.Line.threshold = before;
      return best;
    },
    boundsOf(nodeId) {
      const d = drawn.get(nodeId);
      if (!d) return null;
      const box = new THREE.Box3();
      for (const outline of d.group.children) if (outline.visible) box.expandByObject(outline);
      return box.isEmpty() ? null : box;
    },
    dispose() {
      for (const [id, d] of [...drawn]) remove(id, d);
      for (const m of Object.values(materials)) m.dispose();
      root.removeFromParent();
    },
  };
}
