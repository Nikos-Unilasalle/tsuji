import * as THREE from "three";
import { FBXLoader } from "three/examples/jsm/loaders/FBXLoader.js";
import type { EvalContext, NodeDefinition } from "../types";
import { createNodeCache, disposeObject3D } from "../nodeCaches";
import { numberInput } from "./object";
import { asVector3 } from "./transform";
import { toBoolean } from "../sockets";
import { blendPose, readHumanPose, writePoseList, type HumanPose } from "../ik/humanPose";
import { bodyTwist, buildHumanSkeleton, solveHuman } from "../ik/skeletons";
import { bindPoseOf, publishRig } from "../ik/skinning";
import { clipTime, poseFromClip, readMotionClip, type MotionClip } from "../ik/animationClip";
import { clipSpeed } from "../ik/clipGait";
import { boneMatrices, bonesOf, parentsOf, RIG_HUMAN_NODE, viewFor, type HumanRigData } from "./rig";
import { standAside } from "./bipedPose";

/**
 * Animation Clip: a recorded animation (an FBX from Mixamo) played by a Human Skeleton of any proportions.
 *
 * Its Pose goes where a Biped Pose's does — a Biped Motion's Idle Pose, a route stop, a dance — and its body goes where
 * any posed human does: into a Skin, or a game's Player. With nothing wired in it plays on a skeleton of its own.
 */

interface ClipState {
  clip?: MotionClip;
  error?: string;
}

const clips = createNodeCache<ClipState>();

function load(content: unknown): MotionClip {
  const data = content instanceof Uint8Array ? content.slice().buffer : (content as ArrayBuffer | string);
  // Only its movement is read: whatever pictures the file names are never asked for.
  const manager = new THREE.LoadingManager();
  manager.setURLModifier((url) => (url.startsWith("blob:") || url.startsWith("data:") ? url : "data:,"));
  const root = new FBXLoader(manager).parse(data, "");
  try {
    return readMotionClip(root, root.animations);
  } finally {
    disposeObject3D(root);
  }
}

function describe(clip: MotionClip): string {
  const pace = clipSpeed(clip, buildHumanSkeleton());
  const length = `${clip.duration.toFixed(1)} s of animation`;
  return pace ? `${length}, going ${pace.toFixed(1)} m/s on a body of 1.8 m. Wire Clip into a Biped Motion's Walk or Run Clip: it keeps pace with the body.` : `${length}.`;
}

const ownSkeleton = (ctx: EvalContext) =>
  RIG_HUMAN_NODE.evaluate({}, { ...RIG_HUMAN_NODE.defaultParams, showControls: false }, { ...ctx, nodeId: `${ctx.nodeId}#human`, connectedInputs: undefined }).geometry as THREE.Object3D;

export const RIG_ANIMATION_CLIP_NODE: NodeDefinition = {
  type: "rig/animation-clip",
  label: "Animation Clip",
  category: "rig",
  inputs: [
    { id: "skeleton", label: "Skeleton", type: "geometry", owns: true },
    { id: "influence", label: "Influence", type: "value" },
    { id: "speed", label: "Speed", type: "value" },
    { id: "visible", label: "Visible", type: "value" },
  ],
  outputs: [
    { id: "geometry", label: "Geometry", type: "geometry" },
    { id: "matrix", label: "Body Matrix", type: "matrix" },
    { id: "joints", label: "Joints", type: "list" },
    { id: "bones", label: "Bone Matrices", type: "list" },
    { id: "pose", label: "Pose", type: "list" },
    { id: "clip", label: "Clip (a walk, a run)", type: "list" },
    { id: "duration", label: "Duration", type: "value" },
  ],
  defaultParams: {
    filePath: "",
    influence: 1,
    speed: 1,
    startAt: 0,
    loop: true,
    inPlace: true,
    visible: 1,
    previewAt: new THREE.Vector3(-1.2, 0, 0),
  },
  dynamicParamFields: (instance) => {
    const state = clips.get(instance.id);
    const note = state?.error
      ? { id: "loadError", label: `⚠ ${state.error}`, kind: "note" as const, tone: "warn" as const, group: "Clip" }
      : {
          id: "clipNote",
          label: state?.clip ? describe(state.clip) : "An FBX downloaded from Mixamo, with or without its skin.",
          kind: "note" as const,
          group: "Clip",
        };
    return [
      note,
      {
        id: "filePath",
        label: "Animation (.fbx)",
        kind: "file",
        accept: [".fbx"],
        group: "Clip",
        onLoaded: (nodeId, path, content) => {
          if (!path) {
            clips.delete(nodeId);
            return;
          }
          try {
            clips.set(nodeId, { clip: load(content) });
          } catch (err) {
            clips.set(nodeId, { error: err instanceof Error ? err.message : String(err) });
          }
        },
      },
      { id: "speed", label: "Speed ×", kind: "number", step: 0.1, group: "Clip" },
      { id: "startAt", label: "Start At (s into the clip)", kind: "number", step: 0.1, group: "Clip" },
      { id: "loop", label: "Loop (off: holds its last pose)", kind: "boolean", group: "Clip" },
      { id: "inPlace", label: "In Place (a walk stays where it is)", kind: "boolean", group: "Clip" },
      { id: "influence", label: "Influence", kind: "number", step: 0.05, percent: true, group: "Clip" },
      { id: "visible", label: "Visible", kind: "boolean", group: "Display" },
      { id: "previewAt", label: "Shown at, as a pose source (beside the skeleton)", kind: "vector", step: 0.1, group: "Display" },
    ];
  },
  evaluate: (inputs, params, ctx) => {
    const view = viewFor(ctx.nodeId);
    const group = view.group;
    const wired = inputs.skeleton instanceof THREE.Object3D && inputs.skeleton.userData.humanRig ? inputs.skeleton : null;
    const source = wired ?? ownSkeleton(ctx);
    const data = source.userData.humanRig as HumanRigData;
    const { skeleton } = data;
    const upstream: HumanPose = (wired && readHumanPose(wired)) || { controls: skeleton.relaxedControls, pelvisRotation: new THREE.Quaternion(), matrix: source.matrix.clone() };
    group.matrix.copy(upstream.matrix);
    const aside = ctx.connectedOutputs !== undefined && !ctx.connectedOutputs.has("geometry") && (ctx.connectedOutputs.has("pose") || ctx.connectedOutputs.has("clip"));
    if (aside) group.matrix.premultiply(new THREE.Matrix4().makeTranslation(asVector3(params.previewAt, new THREE.Vector3(-1.2, 0, 0))));
    group.matrixWorldNeedsUpdate = true;

    const clip = clips.get(ctx.nodeId)?.clip;
    const solver = { armPull: data.armPull, ...data.solver };
    const time = (ctx.currentFrame ?? -1) >= 0 && Number(ctx.fps) > 0 ? (ctx.currentFrame as number) / Number(ctx.fps) : ctx.time;
    const at = clip ? clipTime(clip, numberInput(undefined, params.startAt, 0) + time * numberInput(inputs.speed, params.speed, 1), toBoolean(params.loop ?? true)) : 0;
    const own = clip ? poseFromClip(clip, skeleton, at, { ...solver, travels: !toBoolean(params.inPlace ?? true) }) : null;
    const influence = own ? THREE.MathUtils.clamp(numberInput(inputs.influence, params.influence, 1), 0, 1) : 0;
    const pose = own && influence >= 1 ? own : own ? blendPose(upstream, own, () => influence, influence) : upstream;
    const wrists = own
      ? own.wrists.map((w, s) => {
          const from = data.solver.wrists?.[s] ?? { flex: 0, side: 0 };
          return { flex: THREE.MathUtils.lerp(from.flex, w.flex, influence), side: THREE.MathUtils.lerp(from.side, w.side, influence) };
        })
      : data.solver.wrists;
    const positions = solveHuman(skeleton, pose.controls, { ...solver, pelvisRotation: pose.pelvisRotation, feet: pose.feet, chestTurn: pose.turns?.chest, wrists });
    const twist = pose.turns && bodyTwist(skeleton, positions, pose.turns, pose.pelvisRotation);

    view.update({ positions, bones: bonesOf(skeleton.rig), thickness: data.thickness, color: data.color, jointRadius: data.thickness * 1.3 });
    standAside(group, aside);
    group.visible = numberInput(inputs.visible, params.visible, 1) > 0.5;
    publishRig(group, parentsOf(skeleton.rig), skeleton.rig.rest, positions, group.matrix, skeleton.names, twist, bindPoseOf(source, skeleton.rig.rest));
    group.userData.humanRig = data;
    // For a game's figure: this is how it stands, and how it walks is still the walk wired in.
    group.userData.stance = true;
    group.userData.gait = source.userData.gait;
    group.userData.humanPose = { controls: pose.controls, pelvisRotation: pose.pelvisRotation, feet: pose.feet, turns: pose.turns, whole: own !== null && influence >= 1, matrix: group.matrix.clone() } satisfies HumanPose;
    group.updateMatrixWorld(true);
    const world = positions.map((p) => p.clone().applyMatrix4(group.matrix));
    return {
      geometry: group,
      matrix: group.matrix.clone(),
      joints: world,
      bones: boneMatrices(skeleton.rig, world, twist),
      // Nothing loaded, nothing said: whoever reads it keeps its own way of standing.
      pose: own ? writePoseList(own) : [],
      clip: clip ? [clip] : [],
      duration: clip?.duration ?? 0,
    };
  },
};
