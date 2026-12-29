import * as THREE from "three";
import { evaluateGraph } from "../evaluate";
import { composeNativeMatrix } from "./transform";
import { boundaryNodes, CLIP_DESCRIPTION, CLIP_INPUTS, CLIP_OUTPUTS, GROUP_INPUT_TYPE, GROUP_OUTPUT_TYPE, GROUP_SCENE_OUTPUT, GROUP_TYPE, PLAYER_GROUP_TYPE, TIMELINE_TYPE, groupRendersOwnContainer, portsOf } from "../groups";
import { createNodeCache } from "../nodeCaches";
import { resolveSceneRoots } from "../sceneRoots";
import { ClipPose, EvalContext, Graph, NodeDefinition, NodeInstance, ParamFieldDef } from "../types";
import { advanceClip, CLIP_PLAYS, clipLength, isClip, type ClipPlays, type ClipSettings } from "../clipPlayback";
import { tellMarker } from "../../game/markerActions";
import { publishClipObject } from "../clipCopies";
import { clipSequences, sequenceSocket } from "../clipSequences";
import { evaluateGroupLoop, LOOP_DEFAULTS, LOOP_PARAM_FIELDS } from "./groupLoop";

/**
 * A group: a whole graph, evaluated as one node.
 *
 * The parent graph sees a single node with the ports its boundary declares;
 * inside, everything works exactly as it does at the top level — same
 * evaluator, same clock, same registry. Which is the point: a group is not a
 * second kind of graph with its own rules, it is the same graph one level
 * down. See groups.ts for how the ports are worked out and why the sockets
 * belong to the instance rather than to the type.
 *
 * Node ids stay globally unique across levels, so nothing keyed by node id —
 * keyframes, the caches below, the HUD's exposed params — needs to know that
 * nesting exists at all.
 */

/**
 * The container holding whatever the group builds and nobody outside claimed.
 *
 * One per group node, reused across frames: the objects inside are owned by
 * the inner nodes' own caches, so this only ever borrows them and must not
 * dispose anything when it is dropped.
 */
const containers = createNodeCache<THREE.Group>();

/**
 * Each group's outputs from the last frame its interior actually ran.
 *
 * A hidden group skips its whole subgraph — that is what hiding it is for: a
 * folder of simulations switched off should cost nothing, not keep stepping
 * them behind a `visible = false`. What it hands out meanwhile is this: the
 * same objects as before (the evaluator hides them through the `visible`
 * socket), and value outputs frozen at what they last were rather than
 * dropping to undefined under whatever downstream reads them.
 */
const lastOutputs = createNodeCache<Record<string, unknown>>();

function isHidden(value: unknown): boolean {
  if (value === undefined) return false;
  const asNumber = Number(value);
  return Number.isFinite(asNumber) ? asNumber === 0 : !value;
}

function containerFor(nodeId: string): THREE.Group {
  let container = containers.get(nodeId);
  if (!container) {
    container = new THREE.Group();
    container.name = `group:${nodeId}`;
    containers.set(nodeId, container);
  }
  // Tagged so a click on anything inside resolves to the group: from
  // outside, the group is the thing you selected (Viewport.tsx walks up
  // to the outermost tag that the graph it is drawing actually knows).
  container.userData.nodeId = nodeId;
  return container;
}

// Scene roots depend on the subgraph's shape, which changes on an edit, not on
// a frame — the same reasoning (and the same fix) as Viewport's cachedRoots.
const rootsBySubgraph = new WeakMap<Graph, string[]>();

function sceneRootsOf(subgraph: Graph, ctx: EvalContext): string[] {
  let roots = rootsBySubgraph.get(subgraph);
  if (!roots) {
    roots = resolveSceneRoots(subgraph, ctx.registry!);
    rootsBySubgraph.set(subgraph, roots);
  }
  return roots;
}

function syncContainer(container: THREE.Group, objects: THREE.Object3D[]): void {
  for (let i = container.children.length - 1; i >= 0; i--) {
    const child = container.children[i];
    if (!objects.includes(child)) container.remove(child);
  }
  for (const object of objects) {
    if (object.parent !== container) container.add(object);
  }
}

const POSED_PARAM_FIELDS: ParamFieldDef[] = [
  { id: "name", label: "Name", kind: "text" },
  { id: "visible", label: "Visible", kind: "boolean", group: "Transform" },
  { id: "location", label: "Location", kind: "vector", group: "Transform" },
  { id: "rotation", label: "Rotation (°)", kind: "vector", step: 1, degrees: true, group: "Transform" },
  { id: "scale", label: "Scale", kind: "vector", group: "Transform" },
];

const TIMELINE_FIELDS: ParamFieldDef[] = [
  { id: "timeline", label: "Has Its Own Timeline", kind: "boolean", group: "Timeline" },
  { id: "clipLength", label: "Length (frames)", kind: "number", step: 1, group: "Timeline", showIf: { timeline: [true, 1] } },
  { id: "clipPlays", label: "Plays", kind: "select", options: [...CLIP_PLAYS], optionLabels: ["In a Loop", "Once", "Back and Forth"], group: "Timeline", showIf: { timeline: [true, 1] } },
  { id: "clipAutoplay", label: "Starts by Itself", kind: "boolean", group: "Timeline", showIf: { timeline: [true, 1] } },
  { id: "clipSpeed", label: "Speed (negative: backwards)", kind: "number", step: 0.1, group: "Timeline", showIf: { timeline: [true, 1] } },
  { id: "clipFade", label: "Fade Between Sequences (s)", kind: "number", step: 0.05, group: "Timeline", showIf: { timeline: [true, 1] } },
  { id: "clipPlayFrom", label: "Play Input Starts at Marker", kind: "text", group: "Timeline", showIf: { timeline: [true, 1] } },
];

/** With the sequences this clip has, to pick from. */
function timelineFields(instance: NodeInstance): ParamFieldDef[] {
  const names = clipSequences(instance.subgraph?.markers ?? [], Infinity).map((s) => s.label);
  // One that is gone stays in the list, or the panel would show another in its place.
  const kept = String(instance.params.clipPlayFrom ?? "");
  const options = ["", ...names, ...(kept && !names.includes(kept) ? [kept] : [])];
  return TIMELINE_FIELDS.map((f) => (f.id === "clipPlayFrom" ? { ...f, label: "Play Input Plays", kind: "select", options, optionLabels: options.map((o) => o || "All of it") } : f));
}

export const CLIP_DEFAULTS = { timeline: false, clipLength: 60, clipPlays: "loop", clipAutoplay: true, clipSpeed: 1, clipFade: 0, clipPlayFrom: "" };

export const GROUP_NODE: NodeDefinition = {
  type: GROUP_TYPE,
  label: "Group",
  category: "structure",
  // Both lists are per-instance — resolveDefinition replaces them with the
  // boundary's ports. What is declared here is what an *empty* group has.
  inputs: [],
  outputs: [],
  defaultParams: {
    name: "Group",
    visible: 1,
    // A native pose, the same one Merge owns and for the same reason: the
    // group's container is one object holding everything the interior built,
    // so the viewport gizmo can move, rotate and scale the whole set at once
    // instead of the author diving in to nudge each node. Only meaningful
    // while the group renders its own container — see resolveGizmoTarget.
    location: new THREE.Vector3(0, 0, 0),
    rotation: new THREE.Vector3(0, 0, 0),
    scale: new THREE.Vector3(1, 1, 1),
    ...LOOP_DEFAULTS,
    ...CLIP_DEFAULTS,
  },
  paramFields: [...POSED_PARAM_FIELDS, ...TIMELINE_FIELDS, ...LOOP_PARAM_FIELDS],
  /**
   * The pose is only real while the group renders its own container. A group
   * that hands an interior object out through a `geometry` port doesn't place
   * anything — showing Location/Rotation/Scale there would be three knobs
   * that move nothing, which is worse than not showing them.
   */
  dynamicParamFields: (instance) =>
    !instance.subgraph || groupRendersOwnContainer(instance.subgraph)
      ? [...POSED_PARAM_FIELDS, ...timelineFields(instance), ...LOOP_PARAM_FIELDS]
      : [
          ...timelineFields(instance),
          ...LOOP_PARAM_FIELDS,
          { id: "name", label: "Name", kind: "text" },
          { id: "visible", label: "Visible", kind: "boolean" },
          {
            id: "forwarded",
            label:
              "This group's Geometry output comes from a node inside it, which places itself — move that node, or remove the port to let the group hold its own contents.",
            kind: "note",
          },
        ],
  evaluate: (inputs, params, outerCtx) => {
    let ctx = outerCtx;
    const subgraph = ctx.instance?.subgraph;
    if (!subgraph || !ctx.registry) return {};

    if (isHidden(inputs.visible)) {
      const previous = lastOutputs.get(ctx.nodeId);
      if (previous) return previous;
      // Hidden since load: nothing has run yet, so there is nothing to hold.
      // An empty container keeps the group a scene object with a pose; it
      // fills on the first frame the group is shown.
      return groupRendersOwnContainer(subgraph) ? { geometry: containerFor(ctx.nodeId) } : {};
    }

    // Nested groups each get their own scope, so a group inside a group can't
    // become its parent's carried-over frame either.
    const evalScope = ctx.evalScope ? `${ctx.evalScope}/${ctx.nodeId}` : ctx.nodeId;

    // A timeline of its own: the interior reads its keyframes at the clip's frame, and its own markers.
    let clip: Record<string, unknown> | undefined;
    let settings: ClipSettings | undefined;
    if (isClip(ctx.instance)) {
      const markers = subgraph.markers ?? [];
      const speed = Number(params.clipSpeed);
      settings = {
        length: clipLength(params),
        plays: CLIP_PLAYS.includes(params.clipPlays as ClipPlays) ? (params.clipPlays as ClipPlays) : "loop",
        autoplay: Number(params.clipAutoplay ?? 1) > 0,
        speed: Number.isFinite(speed) ? speed : 1,
        playFrom: String(params.clipPlayFrom ?? "").trim(),
        fade: Math.max(0, Number(params.clipFade) || 0),
        markers,
      };
      const at = advanceClip(
        ctx.nodeId,
        settings,
        { play: inputs.clipPlay, sequence: (key) => inputs[sequenceSocket(key)], stop: inputs.clipStop, goTo: ctx.connectedInputs?.has("clipGoTo") ? inputs.clipGoTo : undefined },
        ctx,
      );
      for (const steps of at.said) tellMarker(ctx.nodeId, steps, ctx.isPlaying === true);
      clip = { clipPlaying: at.playing ? 1 : 0, clipFrame: at.frame, clipLabel: at.label, clipFinished: at.finished ? 1 : 0 };
      ctx = { ...ctx, currentFrame: at.frame, markers, clipId: ctx.nodeId, clipFade: at.fade };
    }

    // ctx.keyframes rides through untouched: keys are stored on the document
    // that owns the timeline, keyed by node id, and grouping does not change
    // a node's id. An interior node stays animated by exactly the keys it had
    // before it was grouped.
    // A looping group runs its interior several times (see groupLoop.ts).
    const looped = evaluateGroupLoop(subgraph, inputs, params, ctx, evalScope);
    if (looped) {
      const all = clip ? { ...looped, ...clip } : looped;
      lastOutputs.set(ctx.nodeId, all);
      return all;
    }
    const interior = (ctx: EvalContext, evalScope: string): Record<string, unknown> => {
      const results = evaluateGraph(subgraph, ctx.registry!, {
        ...ctx,
        nodeId: "",
        instance: undefined,
        evalScope,
        groupInputs: inputs,
      });

      // The interior's results, for EvalResultMap to reach nodes inside the
      // group by id (an Edit Mesh being edited in here, for one).
      const outputs: Record<string, unknown> = { __subResults: results };
      const output = boundaryNodes(subgraph).output;
      if (output) {
        const produced = results.get(output.id) ?? {};
        for (const port of portsOf(output)) outputs[port.id] = produced[port.id];
      }

      // Everything the interior built that no boundary port claimed still has to
      // reach the screen: the outer graph only draws this one node.
      if (outputs.geometry === undefined) {
        const container = containerFor(ctx.nodeId);

        const objects: THREE.Object3D[] = [];
        for (const rootId of sceneRootsOf(subgraph, ctx)) {
          const geometry = results.get(rootId)?.geometry;
          if (geometry instanceof THREE.Object3D) objects.push(geometry);
        }
        syncContainer(container, objects);

        // The pose the gizmo drags. Skipped for the frame the gizmo is holding
        // this node, exactly as Merge does: the evaluator would otherwise
        // overwrite the matrix TransformControls just set, 60 times a second.
        if (ctx.nodeId !== ctx.liveEditNodeId) {
          container.matrixAutoUpdate = false;
          container.matrix.copy(
            composeNativeMatrix(inputs.matrix, params.location, params.rotation, params.scale, params),
          );
        }

        outputs.geometry = container;
      }
      return outputs;
    };
    const outputs: Record<string, unknown> = { ...clip, ...interior(ctx, evalScope) };
    if (settings && outputs.geometry instanceof THREE.Object3D) {
      // Copies of it may each be somewhere else on this timeline: this is how they ask for another of its poses.
      const now: ClipPose = { frame: ctx.currentFrame ?? 0, fade: ctx.clipFade };
      publishClipObject(outputs.geometry, {
        nodeId: ctx.nodeId, settings, now,
        pose: (at) => interior({ ...ctx, currentFrame: at.frame, clipFade: at.fade }, `${evalScope}/copies`).geometry,
      });
    }

    lastOutputs.set(ctx.nodeId, outputs);
    return outputs;
  },
};

/**
 * What the palette and the search offer as "Timeline". Placed, it is a group with its timeline on (GraphEditor's addNode):
 * a graph never holds this type.
 */
export const TIMELINE_NODE: NodeDefinition = {
  type: TIMELINE_TYPE,
  label: "Timeline",
  category: "time",
  description: CLIP_DESCRIPTION,
  inputs: CLIP_INPUTS,
  outputs: [GROUP_SCENE_OUTPUT, ...CLIP_OUTPUTS],
  defaultParams: { ...GROUP_NODE.defaultParams, name: "Timeline", timeline: true },
  paramFields: GROUP_NODE.paramFields,
  evaluate: () => ({}),
};

/** What the palette offers as "Player". Placed, it is a group of ordinary nodes, wired: double-click to change any of them. */
export const PLAYER_GROUP_NODE: NodeDefinition = {
  type: PLAYER_GROUP_TYPE,
  label: "Player",
  category: "game",
  description:
    "Someone to play, as a group you can open: keys, look, a body that walks and bumps, Biped Motion for its walk, a Skin on the model wired into Character, a camera behind. Take any of them out, or put yours in. Its links to the ground and to a Story are real wires, drawn when it is dropped; the Empty that comes with it says where it starts and which way it faces.",
  inputs: [],
  outputs: [],
  defaultParams: { name: "Player" },
  evaluate: () => ({}),
};

export const GROUP_INPUT_NODE: NodeDefinition = {
  type: GROUP_INPUT_TYPE,
  label: "Group Input",
  category: "structure",
  inputs: [],
  // Per-instance: one output per port the group exposes — see resolveDefinition.
  outputs: [],
  defaultParams: { ports: [] },
  evaluate: (_inputs, params, ctx) => {
    const outputs: Record<string, unknown> = {};
    const incoming = ctx.groupInputs ?? {};
    for (const port of portsOf({ id: ctx.nodeId, type: GROUP_INPUT_TYPE, params, position: { x: 0, y: 0 } })) {
      outputs[port.id] = incoming[port.id];
    }
    return outputs;
  },
};

export const GROUP_OUTPUT_NODE: NodeDefinition = {
  type: GROUP_OUTPUT_TYPE,
  label: "Group Output",
  category: "structure",
  // Per-instance: one input per port the group exposes.
  inputs: [],
  outputs: [],
  defaultParams: { ports: [] },
  /**
   * Hands its inputs straight back as outputs. It produces nothing of its own
   * — the group node reads this node's results to know what leaves the
   * boundary, and going through the results map is what makes the values
   * arrive after the interior's topological order has run, not before.
   */
  evaluate: (inputs) => ({ ...inputs }),
};
