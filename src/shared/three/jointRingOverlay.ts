import * as THREE from "three";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";

/**
 * The Skin Graph's edit guides, drawn over the scene while its joints are
 * being edited: a camera-facing ring per joint at its radius (the picked
 * ones bright and thick — drag one to resize), the bones as thin lines
 * (double-click one to insert a joint) and, with symmetry on, the mirror plane.
 */
export interface JointRingOverlay {
  group: THREE.Group;
  update(input: JointRingInput | null): void;
  dispose(): void;
}

export interface JointRingInput {
  /** Joints in the node's frame. */
  points: readonly THREE.Vector3[];
  parents: readonly number[];
  radii: readonly number[];
  selected: ReadonlySet<number>;
  /** Node frame → world. */
  space: THREE.Matrix4;
  camera: THREE.Camera;
  /** Draw the X = 0 mirror plane of the node's frame. */
  symmetry: boolean;
}

const SEGMENTS = 48;
const PLANE = 0x38bdf8;

/** Largest axis scale of a matrix: how a radius in the node's frame grows in the world. */
export function maxScaleOf(m: THREE.Matrix4): number {
  const e = m.elements;
  return Math.max(Math.hypot(e[0], e[1], e[2]), Math.hypot(e[4], e[5], e[6]), Math.hypot(e[8], e[9], e[10]));
}

function fatLines(color: number, width: number, opacity: number, order: number): LineSegments2 {
  const material = new LineMaterial({ color, linewidth: width, transparent: true, opacity, depthTest: false, depthWrite: false });
  const lines = new LineSegments2(new LineSegmentsGeometry(), material);
  lines.renderOrder = order;
  lines.frustumCulled = false;
  const size = new THREE.Vector2();
  lines.onBeforeRender = (renderer) => {
    renderer.getSize(size);
    material.resolution.copy(size);
  };
  lines.userData.isHelper = true;
  return lines;
}

export function createJointRingOverlay(): JointRingOverlay {
  const group = new THREE.Group();
  group.userData.isHelper = true;
  const rings = fatLines(0xcbd5e1, 1.5, 0.75, 996);
  const picked = fatLines(0xec4899, 3, 1, 998);
  const bones = fatLines(0x94a3b8, 1, 0.6, 995);
  const planeMaterial = new THREE.MeshBasicMaterial({
    color: PLANE,
    transparent: true,
    opacity: 0.08,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), planeMaterial);
  plane.matrixAutoUpdate = false;
  plane.renderOrder = 994;
  const planeEdge = new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.PlaneGeometry(1, 1)),
    new THREE.LineBasicMaterial({ color: PLANE, transparent: true, opacity: 0.45, depthWrite: false }),
  );
  planeEdge.matrixAutoUpdate = false;
  for (const o of [rings, picked, bones, plane, planeEdge]) {
    o.userData.isHelper = true;
    group.add(o);
  }
  group.visible = false;

  const right = new THREE.Vector3();
  const up = new THREE.Vector3();
  const center = new THREE.Vector3();
  const a = new THREE.Vector3();

  function setSegments(lines: LineSegments2, positions: number[]) {
    lines.visible = positions.length > 0;
    if (!lines.visible) return;
    lines.geometry.dispose();
    const geometry = new LineSegmentsGeometry();
    geometry.setPositions(positions);
    lines.geometry = geometry;
  }

  function update(input: JointRingInput | null) {
    if (!input || input.points.length === 0) {
      group.visible = false;
      return;
    }
    group.visible = true;
    const { points, parents, radii, selected, space, camera, symmetry } = input;
    const scale = maxScaleOf(space);
    right.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
    up.setFromMatrixColumn(camera.matrixWorld, 1).normalize();

    const plain: number[] = [];
    const bright: number[] = [];
    points.forEach((p, i) => {
      center.copy(p).applyMatrix4(space);
      const r = (radii[i] ?? 0) * scale;
      const out = selected.has(i) ? bright : plain;
      for (let s = 0; s < SEGMENTS; s++) {
        for (const k of [s, s + 1]) {
          const t = (k / SEGMENTS) * Math.PI * 2;
          a.copy(center).addScaledVector(right, Math.cos(t) * r).addScaledVector(up, Math.sin(t) * r);
          out.push(a.x, a.y, a.z);
        }
      }
    });
    const sticks: number[] = [];
    parents.forEach((p, i) => {
      if (p < 0 || p >= points.length || i >= points.length) return;
      a.copy(points[p]).applyMatrix4(space);
      sticks.push(a.x, a.y, a.z);
      a.copy(points[i]).applyMatrix4(space);
      sticks.push(a.x, a.y, a.z);
    });
    setSegments(rings, plain);
    setSegments(picked, bright);
    setSegments(bones, sticks);

    plane.visible = symmetry;
    planeEdge.visible = symmetry;
    if (symmetry) {
      // The YZ plane of the node's frame, sized to the body with a margin.
      let minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity, pad = 0;
      points.forEach((p, i) => {
        minY = Math.min(minY, p.y);
        maxY = Math.max(maxY, p.y);
        minZ = Math.min(minZ, p.z);
        maxZ = Math.max(maxZ, p.z);
        pad = Math.max(pad, radii[i] ?? 0);
      });
      pad *= 1.5;
      const local = new THREE.Matrix4()
        .makeTranslation(0, (minY + maxY) / 2, (minZ + maxZ) / 2)
        .multiply(new THREE.Matrix4().makeRotationY(Math.PI / 2))
        .multiply(new THREE.Matrix4().makeScale(Math.max(maxZ - minZ + 2 * pad, 1e-3), Math.max(maxY - minY + 2 * pad, 1e-3), 1));
      const world = space.clone().multiply(local);
      plane.matrix.copy(world);
      planeEdge.matrix.copy(world);
    }
  }

  return {
    group,
    update,
    dispose() {
      for (const lines of [rings, picked, bones]) {
        lines.geometry.dispose();
        lines.material.dispose();
      }
      plane.geometry.dispose();
      planeMaterial.dispose();
      planeEdge.geometry.dispose();
      (planeEdge.material as THREE.Material).dispose();
    },
  };
}
