import * as THREE from "three";
import type { EvalContext } from "../graph/types";
import { createNodeCache, disposeNodeCaches } from "../graph/nodeCaches";
import { bindPoseOf, publishRig } from "../graph/ik/skinning";
import { createAir, easeAir, type AirState } from "../graph/ik/motionStates";
import { createQuadruped, QUADRUPED_WAY, replantQuadruped, stepQuadruped, type QuadrupedFrame, type QuadrupedGround, type QuadrupedResult, type QuadrupedState, type QuadrupedWay } from "../graph/ik/quadrupedGait";
import type { QuadrupedSkeleton } from "../graph/ik/quadruped";
import { drawQuadruped, quadrupedData, quadrupedWay, type QuadrupedRigData } from "../graph/nodes/quadruped";
import { parentsOf } from "../graph/nodes/rig";
import { skinRecipe } from "../graph/nodes/skin";

/** Four legs moved by a game: the walk of Quadruped Motion under a body that something else carries about. */

export interface Quadruped {
  skeleton: QuadrupedSkeleton;
  state: QuadrupedState;
  air: AirState;
  offGround: number;
}

export interface QuadrupedStep {
  body: THREE.Matrix4;
  velocity: THREE.Vector3;
  yawRate: number;
  grounded: boolean;
  ground?: QuadrupedGround;
  way: QuadrupedWay;
  doing?: QuadrupedFrame["doing"];
  gaze?: number;
  now: number;
  dt: number;
}

export const createGameQuadruped = (skeleton: QuadrupedSkeleton, body: THREE.Matrix4): Quadruped => ({ skeleton, state: createQuadruped(skeleton, body), air: createAir(), offGround: 0 });

/** The longest a stride is stepped at once, so that a slow machine shows the same walk. */
const STEP = 1 / 40;

export function stepGameQuadruped(q: Quadruped, f: QuadrupedStep): QuadrupedResult {
  q.offGround = f.grounded ? 0 : q.offGround + f.dt;
  // Off the ground for a frame or two is a bump at speed, not a jump.
  const flying = !f.grounded && (q.offGround > 0.08 || f.velocity.y > 1.5);
  const hip = q.skeleton.hipHeight * new THREE.Vector3().setFromMatrixScale(f.body).y;
  if (easeAir(q.air, flying, f.velocity.y, hip, f.way.states.leap.landing, f.dt)) replantQuadruped(q.state, q.skeleton, f.body);
  const velocity = f.velocity.clone().setY(0);
  const count = Math.max(1, Math.min(4, Math.ceil(f.dt / STEP - 1e-6)));
  let out!: QuadrupedResult;
  for (let i = 1; i <= count; i++) {
    out = stepQuadruped(q.state, { skeleton: q.skeleton, way: f.way, body: f.body, velocity, yawRate: f.yawRate, air: q.air, ground: flying ? undefined : f.ground, doing: f.doing, gaze: f.gaze, now: f.now - f.dt * (1 - i / count), dt: f.dt / count });
  }
  return out;
}

export interface QuadrupedBody {
  data: QuadrupedRigData;
  way: QuadrupedWay;
  bind: THREE.Vector3[];
  /** The wired rig itself, hidden while this figure is it. */
  rig: THREE.Object3D;
  skins: NonNullable<ReturnType<typeof skinRecipe>>[];
}

/** The four-legged body in what is wired in: a Quadruped Skeleton, a Quadruped Motion, or Skins on one. */
export function readQuadrupedBody(wired: unknown): QuadrupedBody | null {
  if (!(wired instanceof THREE.Object3D)) return null;
  let rig: THREE.Object3D | undefined = quadrupedData(wired) ? wired : undefined;
  const skins: QuadrupedBody["skins"] = [];
  wired.traverse((o) => {
    const recipe = skinRecipe(o);
    const data = quadrupedData(recipe?.rig);
    if (!recipe || !data) return;
    rig ??= recipe.rig as THREE.Object3D;
    if (data.key === quadrupedData(rig)!.key) skins.push(recipe);
  });
  if (!rig) return null;
  const data = quadrupedData(rig)!;
  return { data, way: quadrupedWay(rig) ?? QUADRUPED_WAY, bind: bindPoseOf(rig, data.skeleton.rig.rest), rig, skins };
}

interface FigureState {
  id: string;
  key: string;
  quad: Quadruped;
  holder: THREE.Group;
  pose: THREE.Object3D;
  hidden?: THREE.Object3D;
}
const figures = createNodeCache<FigureState>((s) => {
  if (s.hidden) s.hidden.visible = true;
  disposeNodeCaches([`${s.id}#bones`, ...Array.from({ length: 4 }, (_, i) => `${s.id}#skin${i}`)]);
});

/** One wired body, moved. Several figures may wear the same one, each under an id of its own. */
export function stepQuadrupedFigure(id: string, wired: QuadrupedBody, step: Omit<QuadrupedStep, "way">, reset: boolean, ctx: EvalContext): { object: THREE.Object3D; result: QuadrupedResult; steps: number } {
  let s = figures.get(id);
  if (!s || s.key !== wired.data.key) {
    if (s?.hidden) s.hidden.visible = true;
    const pose = new THREE.Object3D();
    pose.matrixAutoUpdate = false;
    s = { id, key: wired.data.key, quad: createGameQuadruped(wired.data.skeleton, step.body), holder: s?.holder ?? new THREE.Group(), pose };
    figures.set(id, s);
  } else if (reset) s.quad = createGameQuadruped(wired.data.skeleton, step.body);
  s.hidden = wired.rig;
  wired.rig.visible = false;
  const result = stepGameQuadruped(s.quad, { ...step, way: wired.way });
  const { skeleton } = wired.data;
  s.pose.matrix.copy(step.body);
  publishRig(s.pose, parentsOf(skeleton.rig), skeleton.rig.rest, result.positions, step.body, skeleton.names, undefined, wired.bind);
  let shown: THREE.Object3D[];
  if (wired.skins.length > 0) shown = wired.skins.slice(0, 4).map((skin, i) => skin.wear(s!.pose, { ...ctx, nodeId: `${id}#skin${i}` }));
  else {
    const bones = drawQuadruped(`${id}#bones`, wired.data, result.positions);
    bones.matrix.copy(step.body);
    bones.matrixWorldNeedsUpdate = true;
    shown = [bones];
  }
  if (shown.length !== s.holder.children.length || shown.some((o, i) => s!.holder.children[i] !== o)) {
    s.holder.clear();
    s.holder.add(...shown);
  }
  return { object: s.holder, result, steps: s.quad.state.steps };
}
