import * as THREE from "three";
import { createClipPlayer, type ClipPlayer, type ClipSettings } from "./clipPlayback";
import { clipSequences, sequenceNamed, type ClipSequence } from "./clipSequences";
import { syncedClone } from "./nodes/syncedClone";
import type { ClipPose, EvalContext } from "./types";

/**
 * Copies of a Timeline's object, each on its own frame of it.
 *
 * A Timeline has one playhead and draws one object. A node that lays that object out several times — crates on a board,
 * trees on a hill — may want one copy to open while the others wait. So a Timeline says how to be put in any of its poses
 * (`publishClipObject`), and a cast asks for each pose its copies are in, once however many share it, and leaves the
 * Timeline as it found it.
 */
export interface ClipObject {
  nodeId: string;
  settings: ClipSettings;
  /** Where its own playhead is. */
  now: ClipPose;
  /** Puts it in another pose, and hands it over: the very same objects, changed. */
  pose(at: ClipPose): unknown;
}

const published = new WeakMap<THREE.Object3D, ClipObject>();

export function publishClipObject(object: THREE.Object3D, clip: ClipObject): void {
  published.set(object, clip);
}

/** The Timeline an object comes straight out of. */
export const clipObjectOf = (object: THREE.Object3D): ClipObject | undefined => published.get(object);

/* Materials that keep something of theirs out of three.js's sight ------------------ */

interface OwnMaterial {
  material: THREE.Material;
  sync(values: number[]): void;
}
const special = new WeakMap<THREE.Material, { make(): OwnMaterial; values(): number[] }>();

/** For a material driven by uniforms: how to make another like it, and the values it is at. */
export function onEachCopy(material: THREE.Material, make: () => OwnMaterial, values: () => number[]): void {
  special.set(material, { make, values });
}

type Plain = THREE.Material & { color?: THREE.Color; emissive?: THREE.Color; emissiveIntensity?: number; roughness?: number; metalness?: number };
const NUMBERS = ["opacity", "emissiveIntensity", "roughness", "metalness"] as const;

function lookOf(m: Plain): string {
  return [m.uuid, m.color?.getHex(), m.emissive?.getHex(), ...NUMBERS.map((k) => m[k]), ...(special.get(m)?.values() ?? [])].join();
}

function materialLike(m: Plain): OwnMaterial {
  const made = special.get(m)?.make();
  if (made) return made;
  const material = m.clone();
  // clone() leaves these two behind.
  material.onBeforeCompile = m.onBeforeCompile;
  material.customProgramCacheKey = m.customProgramCacheKey;
  return { material, sync: () => {} };
}

function followLook(own: OwnMaterial, m: Plain): void {
  const to = own.material as Plain;
  if (m.color) to.color?.copy(m.color);
  if (m.emissive) to.emissive?.copy(m.emissive);
  for (const k of NUMBERS) if (m[k] !== undefined) to[k] = m[k];
  to.transparent = m.transparent;
  own.sync(special.get(m)?.values() ?? []);
}

/* What a timeline changes that a clone would share --------------------------------- */

const shapeOf = (g: THREE.BufferGeometry) => `${g.uuid}:${Object.values(g.attributes).map((a) => (a as THREE.BufferAttribute).version).join()}`;

/** For each object of a tree, whether its form or its look has been seen to change along the timeline. */
class Changing {
  private seen: { shape: string; look: string }[] = [];
  readonly shapes = new Set<number>();
  readonly looks = new Set<number>();

  watch(object: THREE.Object3D): void {
    let i = -1;
    object.traverse((o) => {
      i++;
      const mesh = o as THREE.Mesh;
      if (!mesh.geometry || !mesh.material || Array.isArray(mesh.material)) return;
      const now = { shape: shapeOf(mesh.geometry), look: lookOf(mesh.material) };
      const before = this.seen[i];
      if (before && before.shape !== now.shape) this.shapes.add(i);
      if (before && before.look !== now.look) this.looks.add(i);
      this.seen[i] = now;
    });
  }
}

interface OwnParts {
  geometry?: THREE.BufferGeometry;
  shape?: string;
  from?: THREE.Material;
  look?: OwnMaterial;
  skeleton?: THREE.Skeleton;
}

/* The copies ----------------------------------------------------------------------- */

export interface CopyOrder {
  /** Something just happened to it: the first of these sequences its Timeline has is played, from its start. */
  now?: readonly string[];
  /** It is still happening: a sequence that goes round keeps on. */
  busy?: boolean;
  /** What it does the rest of the time: the first of these its Timeline has. */
  rest?: readonly string[];
  /** Always so many frames further than the Timeline itself, for copies that are never told anything. */
  ahead?: number;
}

interface Copy {
  slots: THREE.Object3D[];
  own: Map<number, OwnParts>;
  player: ClipPlayer | null;
  /** The sequence something that happened set off. */
  acting: string;
  playing: boolean;
  resting: string;
}

export class ClipCast {
  private copies = new Map<string, Copy>();
  private changing = new Map<string, Changing>();
  private asked: { clip: ClipObject; source: THREE.Object3D; copy: Copy; holder: THREE.Object3D; pose: ClipPose }[] = [];

  constructor(private readonly tell: (nodeId: string, steps: string) => void = () => {}) {}

  /** Puts a copy of `source` in `holder`. `key` is who it is, from one frame to the next. Seen once `settle` is called. */
  show(key: string, holder: THREE.Object3D, source: THREE.Object3D, order: CopyOrder, ctx: EvalContext): void {
    let copy = this.copies.get(key);
    if (!copy) this.copies.set(key, (copy = { slots: [], own: new Map(), player: null, acting: "", playing: false, resting: "" }));
    const clip = clipObjectOf(source);
    if (!clip) return this.put(holder, copy, source, null);
    this.asked.push({ clip, source, copy, holder, pose: this.play(copy, clip, order, ctx) });
  }

  /** Whether that copy is still at what something set off. */
  acting(key: string): boolean {
    const copy = this.copies.get(key);
    return copy !== undefined && copy.acting !== "" && copy.playing;
  }

  /** Every copy asked for since the last time, in its pose. */
  settle(): void {
    const byClip = new Map<ClipObject, typeof this.asked>();
    for (const a of this.asked) byClip.set(a.clip, [...(byClip.get(a.clip) ?? []), a]);
    this.asked = [];
    for (const [clip, all] of byClip) {
      let changing = this.changing.get(clip.nodeId);
      if (!changing) this.changing.set(clip.nodeId, (changing = new Changing()));
      const byPose = new Map<string, typeof all>();
      for (const a of all) byPose.set(JSON.stringify(a.pose), [...(byPose.get(JSON.stringify(a.pose)) ?? []), a]);
      const here = JSON.stringify(clip.now);
      // Those that are where the Timeline is cost nothing: first, before it is moved.
      const order = [...byPose].sort(([a], [b]) => Number(b === here) - Number(a === here));
      let moved = false;
      for (const [key, group] of order) {
        let object: unknown = group[0].source;
        if (key !== here) {
          object = clip.pose(group[0].pose);
          moved = true;
        }
        if (!(object instanceof THREE.Object3D)) continue;
        changing.watch(object);
        for (const a of group) this.put(a.holder, a.copy, object, changing);
      }
      if (moved) clip.pose(clip.now);
    }
  }

  /** Every copy, or one, back to before it was told anything. They stay the same objects. */
  restart(key?: string): void {
    for (const [k, copy] of this.copies) if (key === undefined || k === key) Object.assign(copy, { player: null, acting: "", playing: false, resting: "" });
  }

  dispose(): void {
    for (const copy of this.copies.values()) this.free(copy);
    this.copies.clear();
    this.changing.clear();
    this.asked = [];
  }

  private free(copy: Copy): void {
    for (const own of copy.own.values()) {
      own.geometry?.dispose();
      own.look?.material.dispose();
      own.skeleton?.dispose();
    }
    copy.own.clear();
  }

  private play(copy: Copy, clip: ClipObject, order: CopyOrder, ctx: EvalContext): ClipPose {
    const { settings } = clip;
    const sequences = clipSequences(settings.markers, settings.length);
    const pick = (names: readonly string[] | undefined): ClipSequence | undefined => {
      for (const n of names ?? []) {
        const found = sequenceNamed(sequences, n);
        if (found) return found;
      }
      return undefined;
    };
    const now = pick(order.now);
    const rest = pick(order.rest);
    if (!copy.player && !now && !rest) {
      if (!order.ahead) return clip.now;
      const n = Math.max(1, settings.length);
      return { frame: (((clip.now.frame + order.ahead) % n) + n) % n };
    }
    const first = !copy.player;
    const player = (copy.player ??= createClipPlayer(clip.nodeId));
    if (now) {
      // Walking on, the walk goes on.
      if (!(copy.acting === now.label && player.loops() && copy.playing)) player.ask({ kind: "play", label: now.label });
      copy.acting = now.label;
      copy.resting = "";
    } else if (!(copy.acting && copy.playing && (!player.loops() || order.busy))) {
      if (rest && copy.resting !== rest.label) {
        // As it is when one arrives: a door already open does not open again.
        player.ask({ kind: "play", label: rest.label, settled: first });
        copy.resting = rest.label;
      } else if (!rest && copy.acting && copy.playing) player.ask({ kind: "pause" });
      copy.acting = "";
    }
    const at = player.advance(settings, ctx);
    copy.playing = at.playing;
    for (const steps of at.said) this.tell(clip.nodeId, steps);
    return at.fade ? { frame: at.frame, fade: at.fade } : { frame: at.frame };
  }

  private put(holder: THREE.Object3D, copy: Copy, source: THREE.Object3D, changing: Changing | null): void {
    const shown = syncedClone(copy.slots, 0, source);
    if (holder.children[0] !== shown || holder.children.length !== 1) {
      holder.clear();
      holder.add(shown);
    }
    if (!changing) return;
    const from: THREE.Object3D[] = [];
    source.traverse((o) => void from.push(o));
    let i = -1;
    shown.traverse((o) => {
      const at = ++i;
      const mesh = o as THREE.Mesh;
      const original = from[at] as THREE.Mesh;
      const skinned = original instanceof THREE.SkinnedMesh && original.bindMode === THREE.DetachedBindMode && original.skeleton;
      if (!skinned && !changing.shapes.has(at) && !changing.looks.has(at)) return;
      let own = copy.own.get(at);
      if (!own) copy.own.set(at, (own = {}));
      if (changing.shapes.has(at)) {
        const shape = shapeOf(original.geometry);
        own.geometry ??= new THREE.BufferGeometry();
        if (own.shape !== shape) {
          // The buffers it had go first: copy() makes others.
          own.geometry.dispose();
          own.geometry.copy(original.geometry);
          own.shape = shape;
        }
        mesh.geometry = own.geometry;
      }
      if (changing.looks.has(at)) {
        const material = original.material as THREE.Material;
        if (own.from !== material) {
          own.look?.material.dispose();
          own.look = materialLike(material);
          own.from = material;
        }
        followLook(own.look!, material);
        mesh.material = own.look!.material;
      }
      if (skinned) {
        const theirs = original.skeleton;
        if (own.skeleton?.bones.length !== theirs.bones.length) {
          own.skeleton?.dispose();
          own.skeleton = new THREE.Skeleton(theirs.bones.map(() => new THREE.Bone()), theirs.boneInverses.map((m) => m.clone()));
        }
        theirs.bones.forEach((b, k) => own.skeleton!.bones[k].matrixWorld.copy(b.matrixWorld));
        theirs.boneInverses.forEach((m, k) => own.skeleton!.boneInverses[k].copy(m));
        own.skeleton.update();
        (mesh as THREE.SkinnedMesh).skeleton = own.skeleton;
      }
    });
  }
}
