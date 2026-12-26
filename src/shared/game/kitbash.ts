import { onEachCopy } from "../graph/clipCopies";
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { hash2, mulberry, noise2 } from "./noise";

/**
 * One mesh out of a list of simple shapes, one per line:
 *   shape  x y z  sx sy sz  rx ry rz  #colour  key=value…
 * Everything after the position is optional. Keys: glow, seed, rough, moss=#colour, taper, round
 * (a box's rounded edges, in units), tone (how much its faces differ, 0 for one flat colour).
 * `object` is a shape too: whatever is wired into the socket `from` names, kept as it is, materials and all.
 */

const NUMBER = /^-?\d*\.?\d+(e-?\d+)?$/i;

interface Piece {
  shape: string;
  p: number[];
  color: THREE.Color;
  options: Record<string, string>;
}

function parseLine(line: string): Piece | null {
  const words = line.trim().split(/\s+/);
  const shape = words.shift()?.toLowerCase();
  if (!shape) return null;
  const p: number[] = [];
  let color = new THREE.Color("#8a8580");
  const options: Record<string, string> = {};
  for (const w of words) {
    if (w.startsWith("#")) color = new THREE.Color(w);
    else if (w.includes("=")) {
      const [k, v] = w.split("=");
      options[k] = v;
    } else if (NUMBER.test(w)) p.push(Number(w));
  }
  return { shape, p, color, options };
}

function roughen(g: THREE.BufferGeometry, seed: number, amount: number, frequency: number): void {
  const pos = g.attributes.position as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const f = frequency;
    // Read from the position itself, so vertices shared by several faces move together.
    const n = noise2(v.x * f + v.y * 1.7 * f + seed * 3.1, v.z * f - v.y * 1.3 * f + seed * 1.7, seed) * 0.65
      + noise2(v.x * f * 2.3 + seed, (v.z + v.y) * f * 2.3 - seed, seed + 9) * 0.35;
    v.multiplyScalar(1 + n * amount);
    pos.setXYZ(i, v.x, v.y, v.z);
  }
}

function prism(): THREE.BufferGeometry {
  // A gable: triangle in x-y, extruded along z, one unit each way, base on y = -0.5.
  const s = new THREE.Shape([new THREE.Vector2(-0.5, -0.5), new THREE.Vector2(0.5, -0.5), new THREE.Vector2(0, 0.5)]);
  const g = new THREE.ExtrudeGeometry(s, { depth: 1, bevelEnabled: false });
  g.translate(0, 0, -0.5);
  return g;
}

function crystal(sides: number, tip: number): THREE.BufferGeometry {
  const body = new THREE.CylinderGeometry(0.42, 0.5, 1 - tip, sides, 1);
  body.translate(0, (1 - tip) / 2, 0);
  const top = new THREE.ConeGeometry(0.42, tip, sides, 1);
  top.translate(0, 1 - tip / 2, 0);
  return mergeGeometries([body.toNonIndexed(), top.toNonIndexed()])!;
}

function shapeGeometry(piece: Piece): THREE.BufferGeometry | null {
  const seed = Number(piece.options.seed) || 1;
  const rough = piece.options.rough !== undefined ? Number(piece.options.rough) : 0.28;
  const taper = Number(piece.options.taper) || 1;
  switch (piece.shape) {
    case "box": {
      const round = Number(piece.options.round) || 0;
      if (round <= 0) return new THREE.BoxGeometry(1, 1, 1);
      // Made at its real size, so the edges are as round one way as the other, then brought back to one unit.
      const [w, h, d] = [piece.p[3] ?? 1, piece.p[4] ?? piece.p[3] ?? 1, piece.p[5] ?? piece.p[3] ?? 1].map((v) => Math.max(1e-3, Math.abs(v)));
      return new RoundedBoxGeometry(w, h, d, 3, Math.min(round, w / 2, h / 2, d / 2)).scale(1 / w, 1 / h, 1 / d);
    }
    case "cylinder":
      return new THREE.CylinderGeometry(0.5 * taper, 0.5, 1, 20);
    case "hex":
      return new THREE.CylinderGeometry(0.5 * taper, 0.5, 1, 6);
    case "cone":
      return new THREE.ConeGeometry(0.5, 1, 20);
    case "pyramid":
      return new THREE.ConeGeometry(0.7071, 1, 4).rotateY(Math.PI / 4) as THREE.BufferGeometry;
    case "sphere":
      return new THREE.SphereGeometry(0.5, 18, 12);
    case "torus":
      return new THREE.TorusGeometry(0.5, Number(piece.options.tube) || 0.12, 8, 24);
    case "roof":
      return prism();
    case "crystal":
      return crystal(6, Number(piece.options.tip) || 0.3);
    case "rock": {
      const g = new THREE.IcosahedronGeometry(0.5, Number(piece.options.detail) || 2);
      roughen(g, seed, rough, 2.6);
      return g;
    }
    default:
      return null;
  }
}

/** Shapes whose faces meet at an edge you should see. */
const FACETED = new Set(["box", "hex", "roof", "rock", "crystal", "pyramid"]);

function finish(g0: THREE.BufferGeometry, piece: Piece, matrix: THREE.Matrix4): THREE.BufferGeometry {
  let g = g0.index ? g0.toNonIndexed() : g0;
  if (g0 !== g) g0.dispose();
  g.applyMatrix4(matrix);
  if (FACETED.has(piece.shape) && !Number(piece.options.round)) g.computeVertexNormals();
  for (const name of Object.keys(g.attributes)) if (name !== "position" && name !== "normal") g.deleteAttribute(name);
  const count = g.attributes.position.count;
  const colors = new Float32Array(count * 3);
  const glow = new Float32Array(count).fill(Number(piece.options.glow) || 0);
  const pos = g.attributes.position;
  const nor = g.attributes.normal;
  const moss = piece.options.moss ? new THREE.Color(piece.options.moss) : null;
  const c = new THREE.Color();
  const variation = piece.options.tone !== undefined ? Number(piece.options.tone) || 0 : piece.shape === "rock" ? 0.28 : 0.12;
  for (let i = 0; i < count; i += 3) {
    // One tone per face: broken stone, planks, turf — nothing out here is one flat colour.
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const h = hash2(Math.round(x * 31 + y * 17), Math.round(z * 31 - y * 13), 5);
    for (let k = 0; k < 3; k++) {
      c.copy(piece.color).multiplyScalar(1 - variation / 2 + variation * h);
      if (moss) c.lerp(moss, Math.max(0, Math.min(1, (nor.getY(i + k) - 0.35) * 2.4 + (h - 0.5) * 0.7)));
      colors.set([c.r, c.g, c.b], (i + k) * 3);
    }
  }
  g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  g.setAttribute("aGlow", new THREE.BufferAttribute(glow, 1));
  return g;
}

export interface KitbashResult {
  geometry: THREE.BufferGeometry;
  pieces: number;
  /** Where the wired objects go; `from` counts from 0. */
  placed: { from: number; matrix: THREE.Matrix4; line: number }[];
  errors: string[];
}

export function buildKitbash(script: string): KitbashResult {
  const parts: THREE.BufferGeometry[] = [];
  const errors: string[] = [];
  const placed: KitbashResult["placed"] = [];
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const matrix = (x: number, y: number, z: number, sx: number, sy: number, sz: number, rx = 0, ry = 0, rz = 0) =>
    new THREE.Matrix4().compose(
      new THREE.Vector3(x, y, z),
      q.setFromEuler(e.set((rx * Math.PI) / 180, (ry * Math.PI) / 180, (rz * Math.PI) / 180, "YXZ")).clone(),
      new THREE.Vector3(sx, sy, sz),
    );

  script.split("\n").forEach((raw, lineIndex) => {
    const line = raw.trim();
    if (!line || line.startsWith("//")) return;
    const piece = parseLine(line);
    if (!piece) return;
    const n = (i: number, fallback: number) => (piece.p[i] !== undefined ? piece.p[i] : fallback);

    if (piece.shape === "columns") {
      // columns x y z radius minHeight maxHeight columnSize — a stand of basalt, tallest where the wall is (−z)
      const [x0, y0, z0, radius, lo, hi, size] = [n(0, 0), n(1, 0), n(2, 0), n(3, 3), n(4, 1), n(5, 5), n(6, 0.8)];
      const random = mulberry((Number(piece.options.seed) || 1) * 97);
      const dx = size * 0.98;
      const dz = dx * 0.866;
      const rows = Math.ceil(radius / dz);
      for (let r = -rows; r <= rows; r++) {
        for (let k = -Math.ceil(radius / dx); k <= Math.ceil(radius / dx); k++) {
          const x = (k + (r & 1 ? 0.5 : 0)) * dx;
          const z = r * dz;
          const d = Math.hypot(x, z) / radius;
          if (d > 1 - random() * 0.12) continue;
          const back = 0.5 - z / radius / 2;
          const h = lo + (hi - lo) * Math.max(0, Math.min(1, back * 1.25 - d * 0.25)) * (0.72 + 0.4 * random());
          const col: Piece = { ...piece, shape: "hex", color: piece.color.clone().multiplyScalar(0.8 + random() * 0.4) };
          // Turned 30°, so six-sided columns pack face to face.
          parts.push(finish(new THREE.CylinderGeometry(0.5 * 1.13, 0.5 * 1.13, 1, 6), col, matrix(x0 + x, y0 + h / 2, z0 + z, size, h, size, (random() - 0.5) * 3, 0, (random() - 0.5) * 3)));
        }
      }
      return;
    }
    if (piece.shape === "object") {
      const sx = n(3, 1);
      placed.push({ from: Math.max(1, Math.round(Number(piece.options.from) || 1)) - 1, line: lineIndex + 1, matrix: matrix(n(0, 0), n(1, 0), n(2, 0), sx, n(4, sx), n(5, sx), n(6, 0), n(7, 0), n(8, 0)) });
      return;
    }
    const base = shapeGeometry(piece);
    if (!base) {
      errors.push(`line ${lineIndex + 1}: unknown shape "${piece.shape}"`);
      return;
    }
    const sx = n(3, 1);
    parts.push(finish(base, piece, matrix(n(0, 0), n(1, 0), n(2, 0), sx, n(4, sx), n(5, sx), n(6, 0), n(7, 0), n(8, 0))));
  });

  const geometry = parts.length > 0 ? mergeGeometries(parts)! : new THREE.BufferGeometry();
  const pieces = parts.length;
  parts.forEach((p) => p.dispose());
  if (pieces > 0) {
    geometry.computeBoundingSphere();
    geometry.computeBoundingBox();
  }
  return { geometry, pieces, placed, errors };
}

/** Vertex colours, plus a per-piece glow that one wire can bring up when night falls. */
export function createKitbashMaterial(): { material: THREE.MeshLambertMaterial; glow: { value: number }; snow: { value: number } } {
  const glow = { value: 1 };
  const snow = { value: 0 };
  const material = new THREE.MeshLambertMaterial({ vertexColors: true });
  material.onBeforeCompile = (shader) => {
    shader.uniforms.uGlowAmount = glow;
    shader.uniforms.uSnowAmount = snow;
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute float aGlow; varying float vGlow; varying float vUp;")
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
vGlow = aGlow;
#ifdef USE_INSTANCING
  vUp = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal).y;
#else
  vUp = normalize(mat3(modelMatrix) * normal).y;
#endif`,
      );
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying float vGlow; varying float vUp; uniform float uGlowAmount; uniform float uSnowAmount;")
      .replace("#include <color_fragment>", "#include <color_fragment>\ndiffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.86, 0.91, 0.98), smoothstep(0.35, 0.75, vUp) * uSnowAmount);")
      .replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\ntotalEmissiveRadiance += vColor.rgb * vGlow * uGlowAmount;");
  };
  onEachCopy(material, () => {
    const own = createKitbashMaterial();
    return { material: own.material, sync: ([g, s]) => void ((own.glow.value = g), (own.snow.value = s)) };
  }, () => [glow.value, snow.value]);
  return { material, glow, snow };
}

/* Cave tunnel --------------------------------------------------------------- */

export interface TunnelPoint {
  x: number;
  y: number;
  z: number;
  r: number;
}

/**
 * A vault over a line of points: the roof and walls of a cave, open underneath, to set over a trench in a landscape
 * (a height field cannot hang over itself). Two shells, so it reads as rock from inside and as a mound from outside.
 */
export function buildTunnel(points: TunnelPoint[], roughness: number, seed: number, arc: number, thickness: number): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  if (points.length < 2) return g;
  const curve = new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(p.x, p.y, p.z)), false, "centripetal");
  const steps = Math.max(8, Math.min(160, Math.round(curve.getLength() / 0.9)));
  const around = 22;
  const position: number[] = [];
  const inner: number[] = [];
  const index: number[] = [];
  const p = new THREE.Vector3();
  const t = new THREE.Vector3();
  const side = new THREE.Vector3();
  for (let shell = 0; shell < 2; shell++) {
    for (let i = 0; i <= steps; i++) {
      const f = i / steps;
      curve.getPoint(f, p);
      curve.getTangent(f, t);
      side.set(-t.z, 0, t.x).normalize();
      const k = f * (points.length - 1);
      const a = points[Math.floor(k)];
      const b = points[Math.min(points.length - 1, Math.floor(k) + 1)];
      const r = a.r + (b.r - a.r) * (k - Math.floor(k)) + shell * thickness;
      for (let j = 0; j <= around; j++) {
        const ang = -arc / 2 + (j / around) * arc;
        const along = f * curve.getLength();
        const bump = 1 + (noise2(along * 0.42 + ang * 1.4, ang * 2.1 + along * 0.13, seed) * 0.62 + noise2(along * 1.25, ang * 4.7, seed + 4) * 0.38) * roughness;
        position.push(p.x + side.x * Math.sin(ang) * r * bump, p.y + Math.cos(ang) * r * bump * (shell ? 0.96 : 0.92), p.z + side.z * Math.sin(ang) * r * bump);
        inner.push(shell === 0 ? 1 : 0);
      }
    }
  }
  const row = around + 1;
  const second = (steps + 1) * row;
  for (let i = 0; i < steps; i++) {
    for (let j = 0; j < around; j++) {
      const a = i * row + j;
      index.push(a, a + 1, a + row, a + 1, a + row + 1, a + row);
      const b = second + a;
      index.push(b, b + row, b + 1, b + 1, b + row, b + row + 1);
    }
  }
  // Rims at both mouths and along the feet, so the shell has a thickness.
  for (const i of [0, steps]) {
    for (let j = 0; j < around; j++) {
      const a = i * row + j;
      const b = second + a;
      if (i === 0) index.push(a, b, a + 1, a + 1, b, b + 1);
      else index.push(a, a + 1, b, a + 1, b + 1, b);
    }
  }
  g.setAttribute("position", new THREE.Float32BufferAttribute(position, 3));
  g.setAttribute("aInner", new THREE.Float32BufferAttribute(inner, 1));
  g.setIndex(index);
  const flat = g.toNonIndexed();
  flat.computeVertexNormals();
  g.dispose();
  flat.computeBoundingSphere();
  flat.computeBoundingBox();
  return flat;
}
