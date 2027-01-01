import * as THREE from "three";
import { NodeCategory } from "./categories";
import { SocketDef } from "./sockets";
import type { MidiBinding } from "./midiBinding";

/** Read-only context every node's evaluate function receives — the only source of "now." */
export interface EvalContext {
  /** Seconds, from the deterministic clock — see clock.ts. Never Date.now() inside a node. */
  time: number;
  /** Frame/step count since the graph's epoch. Whole-number, useful for per-step (not per-second) logic. */
  step: number;
  /**
   * The instance currently being evaluated. `evaluate` is otherwise meant to
   * be pure (no reads from outside its own inputs/params/ctx), but a node
   * that owns a GPU resource — an Object node's THREE.Mesh, a Particle
   * node's simulation texture — needs a *stable* object across frames, not a
   * fresh one every evaluation. This id is the key such a node uses into its
   * own module-level cache (mirrors OpenVMap's texture cache: the cache
   * lives outside the pure calculation, keyed by a stable id, refcounted/
   * cleaned up separately). Nodes that don't own external resources ignore it.
   */
  nodeId: string;
  /**
   * The whole instance being evaluated, when there is one.
   *
   * `nodeId` covers what nodes normally need (a key into their own cache);
   * this exists for the one node whose behaviour depends on something carried
   * *on* the instance rather than in its params — a `structure/group`, which
   * has to reach the subgraph it holds in order to evaluate it. Absent in a
   * direct `evaluate()` call from a test.
   */
  instance?: NodeInstance;
  /**
   * The values the parent graph is feeding this subgraph's boundary, by port
   * id — set by a group node when it evaluates its interior, read by the
   * `structure/group-input` node inside it. Absent at the top level.
   */
  groupInputs?: Record<string, unknown>;
  /**
   * Inside a looping group (see nodes/groupLoop.ts): the current iteration
   * (0-based), how many there are, and the value being iterated over (the
   * piece number for For Each Piece). Read by the Loop Info node.
   */
  loopIteration?: number;
  loopCount?: number;
  loopValue?: number;
  /**
   * Which nesting level within the session is being evaluated (a group node's
   * id, empty at the top). The evaluator carries one frame of state forward
   * per session; a subgraph is a second pass on the same session, so without
   * this it would overwrite the parent's — see evaluate.ts.
   */
  evalScope?: string;
  /**
   * The registry the current pass is running against, set by the evaluator
   * itself. Only a `structure/group` reads it — it has a whole graph of its
   * own to evaluate and needs the definitions to do it. Importing the default
   * registry from inside a node file would work too, and would make the node
   * files import each other in a circle.
   */
  registry?: NodeRegistry;
  /**
   * The node whose mesh is currently being dragged by the viewport's
   * TransformControls gizmo, if any — the one narrow, documented exception
   * to `evaluate` being otherwise pure. The graph re-evaluates every node
   * every frame (see evaluate.ts), which normally means an Object node's
   * mesh gets its matrix overwritten from the graph on the very next frame
   * — fine, except *during* a gizmo drag that overwrite would fight the
   * drag and the mesh would flicker back to its pre-drag pose 60 times a
   * second. A node whose id matches this one skips that overwrite for the
   * frame, leaving whatever the gizmo just set. Ignored by nodes that don't
   * own a mesh.
   */
  liveEditNodeId?: string | null;
  /**
   * The window's own WebGLRenderer, when one exists — only a node that owns
   * a GPU resource needing a live renderer to construct (a Particle Simulate
   * node's GPUComputationRenderer) reads this; every other node ignores it,
   * same as liveEditNodeId. Absent in contexts with no renderer at all
   * (tests, a headless evaluate call) — those nodes degrade gracefully
   * rather than throwing.
   */
  renderer?: THREE.WebGLRenderer;
  /**
   * The pose of the camera currently driving the output, resolved from the
   * previous frame's results — a node like Fly To reads it so a flight with
   * no wired Camera A starts from wherever the active camera already is
   * rather than the origin. Absent (or null) when there is no active camera,
   * or in contexts that don't arbitrate one (tests, a headless evaluate call).
   */
  activeCameraPose?: { matrix: THREE.Matrix4; fov: number } | null;
  /**
   * The render node's output resolution (width × height in px) — what defines
   * the scene's coordinate space. HUD (hub/*) nodes position their elements in
   * these pixels. Absent when there is no render node, or in a headless call.
   */
  renderSize?: { width: number; height: number };
  /**
   * Which render loop is evaluating. Several viewports run the same graph
   * concurrently on different clocks (editor pane, split preview, the
   * offscreen export viewport), and the evaluator carries one frame of state
   * forward per session so a real-time preview frame can't stand in as the
   * "previous frame" of a deterministic export frame. Omitted in headless
   * calls, which all share one implicit session.
   */
  sessionId?: string;
  /**
   * True while the frame being evaluated is a *captured* export frame, not a
   * live preview one. Nodes whose animation would otherwise run on wall-clock
   * time (hub/*, whose enter/exit must finish even when the timeline is
   * paused) switch to `time` here, so what gets encoded is exactly frame
   * `currentFrame` and not "whatever performance.now() said when the encoder
   * got round to it".
   */
  capturing?: boolean;
  /**
   * The Render node's frame rate. Needed by any node that has to turn a
   * timeline frame into a duration in seconds — an Audio Player anchored to a
   * frame, for one. Absent in headless calls, where 30 is assumed.
   */
  fps?: number;
  /** Active animation current frame index. */
  currentFrame?: number;
  /** The clip this is evaluated in (clipPlayback.ts): `currentFrame` and `markers` are then its own, `time` still the project's. */
  clipId?: string;
  /** That clip is passing from one sequence to another: what is keyed is between the two (evaluate.ts). */
  clipFade?: ClipFade;
  /** Active keyframe store. */
  keyframes?: KeyframeStore;
  /**
   * Which of this node's input sockets actually have a wire in them.
   *
   * Almost no node needs this: the usual `inputs.x !== undefined ? inputs.x
   * : params.x` idiom works precisely because the evaluator fills *every*
   * declared socket, falling back to the param when nothing is connected —
   * so reading `inputs.x` already gives "the wire if there is one, the param
   * otherwise".
   *
   * The catch is that the same fill-in makes `inputs.x !== undefined` a
   * useless test for "is this wired", since it is always true. A node whose
   * *behaviour* (not just its value) forks on whether something is driving a
   * socket has to ask here instead. Fly To is the case that found this: it
   * runs its own flight timer unless Progress is being driven from outside,
   * and testing `inputs.progress !== undefined` meant the timer branch was
   * unreachable in the real app while unit tests calling `evaluate()`
   * directly — with no `progress` key at all — passed happily.
   *
   * Absent when a node is evaluated outside a graph (a direct `evaluate()`
   * call in a test); treat that as "nothing wired".
   */
  connectedInputs?: ReadonlySet<string>;
  /**
   * Which of this node's *output* sockets have a wire leaving them, by
   * socket id. For a node whose output is expensive to produce (the Camera
   * node's render-to-texture output, say) and only worth producing when
   * something downstream actually reads it — everything else should keep
   * computing every output unconditionally, the same as it always has.
   *
   * Absent when a node is evaluated outside a graph (a direct `evaluate()`
   * call in a test); treat that as "nothing downstream", i.e. skip the
   * expensive path, matching the graph as it will actually run before it's
   * wired up.
   */
  connectedOutputs?: ReadonlySet<string>;
  /**
   * Filled for NodeDefinition.sdfSource nodes only: the connected output
   * sockets whose every wire ends on an input marked `readsSdf`. Nothing
   * downstream looks at that output's geometry, only at the SDF it carries,
   * so the node need not mesh it. Absent elsewhere and outside a graph.
   */
  sdfOnlyOutputs?: ReadonlySet<string>;
  /**
   * Which node feeds each connected input socket, by socket id.
   *
   * Rarer still than connectedInputs, and for one reason: a node that has to
   * act on *another node* rather than on a value. Fly To is the case — when
   * a flight lands it hands the active camera over to whichever Camera node
   * is wired into Camera B, and a pose alone cannot say which node that was.
   *
   * Reading a value out of this is not the point and would be a mistake —
   * `inputs` already carries every value. It exists to name a node.
   */
  inputSources?: ReadonlyMap<string, string>;
  /**
   * Bumped when the author asks every simulation to start over.
   *
   * A node holding accumulated state — a physics world, a fluid grid, an
   * integrator's running total — records the epoch it was built at and
   * rebuilds when this no longer matches. That state is history, not something
   * derivable from the current frame, so discarding it is the only way back to
   * a known starting point.
   *
   * Carried here rather than read from a module by each node so it flows
   * through the evaluator: an export pins it, a headless call leaves it
   * undefined (treated as 0), and two viewports on one graph cannot disagree.
   */
  simulationEpoch?: number;
  /**
   * Whether the scene is actually running (Play pressed) right now, as
   * opposed to sitting idle in the editor. The graph evaluates every node
   * every frame either way (see evaluate.ts) — this is for a node whose
   * *simulation* would otherwise run continuously regardless, and fight the
   * author trying to hand-position something it owns. A physics rigid body
   * is the case in point: without this, it free-falls and settles from the
   * moment it's wired up, editor idle or not, so dragging it in the
   * viewport gets silently overwritten by wherever the (never-paused)
   * solver has it — and unplugging then re-plugging it "snaps back" to
   * that stale settled pose rather than wherever it was just dragged to.
   * Left undefined by anything that predates this concept — a headless
   * `evaluate()` call, a unit test — which such a node reads as "not opted
   * in" and simulates unconditionally (its old behavior), rather than
   * silently going idle for a caller that never asked to be gated. The live
   * viewport always sets a real boolean, including `false` while idle, and
   * an export frame counts as playing too (see `capturing`) even though
   * `isPlaying` itself may be false during one.
   */
  isPlaying?: boolean;
  /**
   * A simulation run is live: Play has been pressed since the last Reset
   * Simulation. Stays true through Pause, so a paused physics scene keeps its
   * bodies and poses instead of snapping back to the authored state — only
   * Reset (or never having played) ends it. `isPlaying` alone cannot say this:
   * it is false both while paused and while idle in the editor.
   */
  simulationRun?: boolean;
  /** The graph's timeline markers — see the Marker node in nodes/marker.ts. */
  markers?: Marker[];
  /**
   * The scene this frame is being assembled into, for the one kind of node
   * that has to *photograph* the world rather than add to it — a Light Probe
   * sampling its surroundings through a cube camera.
   *
   * What it holds during evaluation is the previous frame's scene: membership
   * is applied from this frame's results afterwards. That is fine for a probe
   * (lighting one frame stale is imperceptible) and would not be fine for
   * anything needing this frame's geometry — which is the reason this is
   * documented as narrowly as `renderer` is, rather than offered as a general
   * handle on the world.
   */
  scene?: THREE.Scene;
}

/**
 * UI hints for the param panel — optional, purely presentational. A node
 * with no `paramFields` still works fine (its `defaultParams` are still the
 * fallback for unconnected inputs), it just shows nothing in the panel.
 * `id` must match a key in `defaultParams`.
 */
export type ParamFieldDef = ParamFieldBase & {
  /**
   * Show the field only while another param has one of these values — the
   * fields of a mode the node is not in stay out of the way. Purely visual:
   * the param keeps its value.
   */
  showIf?: ParamShowIf;
};

/** `{ mode: ["box", "sphere"] }`: shown while `mode` is "box" or "sphere". All listed params must match. */
export type ParamShowIf = Record<string, readonly (string | number | boolean)[]>;

type ParamFieldBase =
  /**
   * `degrees` is a *display* unit only: the param itself, and every socket
   * carrying the same quantity, stay in radians so an Oscillator or Value
   * Math node can feed a rotation input without unit gymnastics. It only
   * tells the panel to show and accept degrees, which is what anyone
   * dialling in an angle by hand actually wants to type.
   */
  /** `percent` is the same display-only convention as `degrees` — shows/edits the value ×100, stores it unscaled (0-1 fraction). Mutually exclusive with `degrees`. */
  | { id: string; label: string; kind: "number"; step?: number; degrees?: boolean; percent?: boolean; group?: string }
  | { id: string; label: string; kind: "boolean"; group?: string }
  | {
      id: string;
      label: string;
      kind: "select";
      options: string[];
      /** Display text per option, positionally. Falls back to the value itself. */
      optionLabels?: string[];
      group?: string;
      /**
       * Presets: picking an option listed here also writes these params, in
       * the same change (one undo step) — a look chosen by name rather than
       * rebuilt a slider at a time. Options not listed just set the value.
       */
      presets?: Record<string, Record<string, unknown>>;
    }
  | { id: string; label: string; kind: "color"; group?: string }
  | { id: string; label: string; kind: "vector"; step?: number; degrees?: boolean; group?: string }
  | {
      id: string;
      label: string;
      kind: "text";
      group?: string;
      /** A several-line box (a prompt, say) instead of a one-line input. */
      multiline?: boolean;
      /**
       * A "?" beside the field opening a help panel: "group" for a group
       * expression, "expression" for an Attribute Expression formula.
       */
      help?: "group" | "expression";
      /** With help "group": the domain the expression is read on, when the node fixes it (else its Domain param, else inferred). */
      domain?: "point" | "edge" | "face" | "corner";
    }
  /**
   * Read-only message with no control attached — a full-width, wrapping,
   * selectable block. For text that has to be *read* rather than edited: a
   * loader's failure reason, say, which is too long to survive as a field
   * label (they truncate to the panel's width with nothing to hover).
   */
  | { id: string; label: string; kind: "note"; tone?: "warn"; group?: string }
  | { id: string; label: string; kind: "curve_profile"; group?: string }
  /**
   * The Topography node's altitude/steepness rules, as one visual control.
   * Unlike every other field this one reads and writes several params at
   * once — the rules only make sense as a set.
   */
  | { id: string; label: string; kind: "topography_bands"; group?: string }
  | { id: string; label: string; kind: "color_ramp"; group?: string }
  /**
   * SDF Stack's layer list (sdfStack.ts): add, reorder, hide, solo and edit
   * layers. Like topography_bands it reads and writes several params at once
   * (`layers`, `active`, `solo`).
   */
  | { id: string; label: string; kind: "sdf_layers"; group?: string }
  /** A text of one thing per line, edited as cards (game/cards): `schema` says what a line is made of. */
  | { id: string; label: string; kind: "cards"; schema: string; group?: string }
  /** The levels of a board, painted square by square (TileLevelsEditor.tsx) with the tiles and rules of the same node. */
  | { id: string; label: string; kind: "tile_levels"; group?: string }
  /** A whole story: opens the story editor (StoryEditor.tsx). */
  | { id: string; label: string; kind: "story"; group?: string }
  | {
      id: string;
      label: string;
      kind: "file";
      accept?: string[];
      group?: string;
      /**
       * Called with the instance's id, the picked path, and the file's text
       * content right after a successful pick — before `onChange(id, path)`
       * stores the path itself. This is how a node parses/caches what it
       * actually needs (CSV Reader's csvStore, say) without the generic
       * param panel needing to know anything CSV-specific.
       */
      onLoaded?: (nodeId: string, path: string, content: any) => void;
    }
  | {
      id: string;
      label: string;
      kind: "button";
      group?: string;
      /** Identifies the effect to the app shell (App.tsx's onAction) — the field itself carries no side effect. */
      action: string;
    };

/**
 * The static description of a node *type* — shared by every instance of it.
 * `evaluate` is pure: same inputs/params/time in, same outputs out, no
 * reaching into global state. That purity is what makes the engine testable
 * without a renderer and safe to re-run every frame without accumulating state.
 *
 * `params` is deliberately untyped (`Record<string, unknown>`) rather than a
 * generic `P`: a registry holds definitions of many different node types
 * together in one collection, and TypeScript can't make a function-shaped
 * generic covariant enough for that to type-check without `any` at the
 * registry boundary anyway. Each node's own `evaluate` reads and casts the
 * specific keys it expects.
 */
export interface NodeDefinition {
  type: string;
  label: string;
  /** Drives the node header color, the param panel color, and which palette section it appears in. */
  category: NodeCategory;
  /**
   * One or two plain sentences shown at the top of the param panel: what the
   * node does and what to wire into it. Filled in centrally from
   * nodes/nodeDescriptions.ts when the node file doesn't set it.
   */
  description?: string;
  inputs: SocketDef[];
  outputs: SocketDef[];
  /** Per-instance knobs — also supplies the fallback value for an input socket left unconnected. */
  defaultParams: Record<string, unknown>;
  /**
   * Overrides of defaultParams for a node *created now* (palette, wire drop) —
   * never applied to a saved one. For an option that should be on in new
   * scenes but whose default has to stay off, because evaluation fills a key
   * missing from an older file with defaultParams and turning it on there
   * would change how that file renders.
   */
  newNodeParams?: Record<string, unknown>;
  /** See ParamFieldDef — omit for a node with nothing worth exposing in the panel. */
  paramFields?: ParamFieldDef[];
  /**
   * When present, overrides `paramFields` for a specific instance — for a
   * node like CSV Reader whose "which column" dropdown can't be known until
   * a file has actually been loaded for *this* instance. Takes the
   * instance itself (so it can key into whatever module-level cache the
   * node's own file keeps its loaded state in, the same "cache outside the
   * pure calculation, keyed by a stable id" pattern as `EvalContext.nodeId`).
   */
  /**
   * `connections` are the node's own wires, in and out, when the caller has
   * the graph at hand (the param panel, the viewport HUD) — for fields sized
   * to sockets that grow as they are wired, like a Sequence's steps.
   */
  dynamicParamFields?: (instance: NodeInstance, connections?: Connection[]) => ParamFieldDef[];
  /**
   * Rewrites a saved instance's params from an older shape of this node into
   * the current one, when a file is loaded. This is what lets a node be made
   * more general — a fixed choice split into the settings it stood for —
   * without breaking the files that used the old form. Must leave params
   * already in the current shape untouched, since every load runs it.
   */
  upgradeParams?: (params: Record<string, unknown>) => Record<string, unknown>;
  /**
   * The node's Reset icon (shown under it on hover), for a node that carries
   * data authored in it — an edited mesh, painted pixels, drawn strokes.
   * Either those params go back to their defaults, or an action runs (App's
   * onAction), when resetting needs more than defaults (Edit Mesh re-reads
   * its input). Nodes without one have no Reset icon.
   */
  reset?: { params: string[] } | { action: string };
  /**
   * Viewport handles that edit params rather than store points: the node
   * outputs `__controlPoints` (in its own geometry's space) for the viewport
   * to draw, and a drag of handle `index` to `position` asks this for the
   * params that put it there. Null leaves the params alone.
   *
   * `params` are the node's params as the drag began, so a patch is always
   * worked out from the same start. A rotate drag (see paramHandleRotates)
   * passes the gizmo's turn since then as `rotation`, the position unchanged.
   */
  paramHandles?: (
    index: number,
    position: THREE.Vector3,
    params: Record<string, unknown>,
    nodeId: string,
    rotation?: THREE.Quaternion,
  ) => Record<string, unknown> | null;
  /**
   * A click on the node's object in the viewport: `ray` in world space,
   * `object` the mesh hit. Returns params to set — SDF Stack makes the layer
   * under the cursor the active one — or null to leave them alone. The node
   * is selected either way.
   */
  pickParams?: (ray: THREE.Ray, object: THREE.Object3D, params: Record<string, unknown>, nodeId: string) => Record<string, unknown> | null;
  /** Handles that may also be turned with the rotate gizmo (all three axes); the rest stay translate-only. */
  paramHandleRotates?: (index: number) => boolean;
  /**
   * Draw a dot on each handle, for a node whose own geometry does not already show where they are. Such handles are
   * places in the world: the pose of the node's object does not move them.
   */
  paramHandleDots?: boolean;
  /**
   * The directions handle `index` can be dragged along, in the node's own
   * space: the gizmo shows only those arrows (translate only, local axes).
   * Omitted: all three.
   */
  paramHandleAxes?: (index: number, params: Record<string, unknown>) => ("x" | "y" | "z")[];
  /**
   * Set by addPoseSockets (poseSockets.ts) on a node that owns a native pose:
   * its Location / Rotation / Scale sockets drive the params of the same name.
   */
  poseSockets?: boolean;
  /**
   * The node's outputs depend on nothing but its params and its inputs: no
   * clock (ctx.time/step/frame), no camera or scene, no randomness that
   * isn't seeded from params, no state that changes between frames, no
   * asynchronous load that lands later without a param change.
   *
   * A pure node whose params, wiring and upstream are all unchanged since
   * the previous frame is not evaluated again — evaluateGraph hands back its
   * previous outputs (see the memo in evaluate.ts). Getting this wrong
   * freezes the node, so only set it after checking every ctx read.
   */
  pure?: boolean;
  /**
   * The node is a camera without being a Camera node: it outputs `matrix`, `fov` and `active`, and while it is active
   * it wins over the scene's Camera nodes (a Fly To still comes first).
   */
  drivesCamera?: boolean;
  /** The node outputs an SDF object: the evaluator fills EvalContext.sdfOnlyOutputs for it. */
  sdfSource?: boolean;
  /**
   * Kept so the files that use it still load and play, but no longer offered
   * in the palette or the search: another node now does its job the way
   * Blender does (see the node's own comment for which).
   */
  hidden?: boolean;
  /**
   * Extra words the palette filter and the node search match on: synonyms
   * from Blender and Houdini ("wrangle", "scatter", "VDB"), former names.
   * Filled in centrally from nodeKeywords.ts.
   */
  keywords?: readonly string[];
  /**
   * Geometry wired into this node is not drawn on its own when the node's own
   * output is taken further downstream: ownership passes through it (List
   * Group, Vertices to Points…). See sceneRoots.ts. Used to follow from the
   * "list" category; explicit so moving a node between categories never
   * changes what the viewport draws.
   */
  ownershipPassThrough?: boolean;
  /**
   * Put into the scene by the viewport's own pass (lights), never drawn as a
   * scene root — see sceneRoots.ts. Explicit rather than read off the
   * category, so re-filing a node never changes what is drawn.
   */
  managedByViewport?: boolean;
  /**
   * Params that can be opened as value inputs from the param panel (see
   * nodes/paramInputs.ts) — set by withParamInputs, not written by hand.
   */
  paramInputs?: readonly string[];
  /**
   * When present, overrides `inputs` for a specific instance based on its
   * own current connections — for a node like Merge whose socket count
   * grows as wires are added or Logic Bridge whose inputs change socket type.
   */
  dynamicInputs?: (
    connections: Connection[],
    connectionTypes?: { connection: Connection; sourceSocketType: import("./sockets").SocketType }[],
    params?: Record<string, unknown>,
  ) => SocketDef[];
  /**
   * When present, overrides `outputs` for a specific instance based on its
   * own current connections or params — for a node like Logic Bridge whose
   * output type adapts, or Contour Scan whose curves socket appears on demand.
   */
  dynamicOutputs?: (
    connections: Connection[],
    connectionTypes?: { connection: Connection; sourceSocketType: import("./sockets").SocketType }[],
    params?: Record<string, unknown>,
  ) => SocketDef[];
  evaluate: (
    inputs: Record<string, unknown>,
    params: Record<string, unknown>,
    ctx: EvalContext,
  ) => Record<string, unknown>;
}

export type NodeRegistry = Map<string, NodeDefinition>;

export function createRegistry(definitions: NodeDefinition[]): NodeRegistry {
  const registry: NodeRegistry = new Map();
  for (const def of definitions) registry.set(def.type, def);
  return registry;
}

/** One placed node in a graph — the type it is, plus whatever makes this instance different from another of the same type. */
export interface NodeInstance {
  id: string;
  type: string;
  /** Per-instance overrides of defaultParams, and fallback values for unconnected inputs, keyed by socket/param id. */
  params: Record<string, unknown>;
  /** Editor-only — the evaluator never reads this. */
  position: { x: number; y: number };
  /**
   * The graph *inside* this node — present only on a `structure/group`.
   *
   * A group is a real subgraph, not a decorative frame: it is evaluated
   * recursively, and its sockets come from the `structure/group-input` and
   * `structure/group-output` nodes living in here rather than from its type
   * (see groups.ts). Which is why anything that used to resolve a definition
   * with `registry.get(instance.type)` has to go through `resolveDefinition`
   * instead — the type alone can no longer describe an instance.
   *
   * The nodes in here keep globally unique ids, exactly as they had before
   * being grouped. That is what lets keyframes, the per-node-id GPU caches
   * (nodeCaches.ts), exposed HUD params and undo keep working across a
   * grouping with no migration at all — grouping only re-parents instances.
   * The price is that duplicating a group deep-copies it with fresh ids
   * rather than producing a linked instance.
   */
  subgraph?: Graph;
}

export interface Connection {
  id: string;
  fromNode: string;
  fromSocket: string;
  toNode: string;
  toSocket: string;
}

/** What a Timeline shows: a frame, or the way from another pose to it. */
export interface ClipPose {
  frame: number;
  fade?: ClipFade;
}

export interface ClipFade {
  from: ClipPose;
  /** 0 still there, 1 arrived. */
  weight: number;
}

export type EasingType =
  | "smooth"
  | "linear"
  | "hold"
  | "expo"
  | "back"
  | "bounce"
  | "elastic"
  | "bezier";

export interface Keyframe {
  frame: number;
  value: any;
  /** The easing used to arrive at this keyframe — the only easing a keyframe carries. */
  easeIn?: EasingType;
  /** Expo contrast (1..~20, default 10). Higher = more aggressive exponential deceleration. Ignored for other easings. */
  easeStrength?: number;
  /** Custom cubic-bezier control points (x1, y1, x2, y2) — used when easeIn = "bezier". */
  easeBezier?: [number, number, number, number];
}

/** Keyframes store keyed by nodeId -> paramKey -> array of Keyframe sorted by frame ascending. */
export type KeyframeStore = Record<string, Record<string, Keyframe[]>>;

/** A param pinned to the viewport HUD, independent of graph selection. */
export interface ExposedParamRef {
  nodeId: string;
  paramId: string;
  /** Overrides field.label for the HUD row; falls back to the field's own label when absent. */
  label?: string;
  /** A MIDI controller's knob, fader or button driving it (midiBinding.ts). */
  midi?: MidiBinding;
}

/** A timeline marker — a labeled point in time, à la After Effects layer markers. */
export interface Marker {
  frame: number;
  label?: string;
  /** On a Timeline: what the sequence it starts is wired by, kept when it is renamed (clipSequences.ts). */
  id?: string;
  /** On a Timeline: the sequence it starts goes round until told otherwise. */
  loop?: boolean;
  /** On a Timeline: played once, that sequence stops on its own last frame; otherwise it arrives at the next one's first. */
  ownEnd?: boolean;
  /** On a Timeline's own timeline: what happens as its playhead gets here, one step per line (game/cards/markerCards.ts). */
  then?: string;
}

export interface Graph {
  nodes: NodeInstance[];
  connections: Connection[];
  keyframes?: KeyframeStore;
  markers?: Marker[];
  exposedParams?: ExposedParamRef[];
}

export function emptyGraph(): Graph {
  return { nodes: [], connections: [], keyframes: {}, markers: [] as Marker[], exposedParams: [] };
}

/**
 * How many canvases a project holds. Fixed rather than grown on demand —
 * the same "scene list" model OpenVMap 2D already has, and what makes a
 * canvas addressable by a stable number from anywhere (the selector, a Go To
 * Canvas node, a key binding later) instead of by an identity that shifts as
 * canvases are added and removed.
 */
export const CANVAS_COUNT = 6;

/**
 * A whole document: several independent node trees, one shown at a time.
 *
 * Each canvas is a complete Graph of its own — its own nodes, wires,
 * keyframes and markers, its own Render node holding its output settings.
 * Not one big graph partitioned by a per-node tag: BIBLE.md's scene model is
 * "multiple independent trees, not one mega-graph", and it is what keeps a
 * canvas's membership a matter of *which tree a node is in* rather than
 * something that has to be wired or tagged.
 *
 * Only the active canvas is evaluated and drawn. Node ids are UUIDs
 * (GraphEditor.tsx), so the per-node-id caches that hold meshes and other GPU
 * resources (nodeCaches.ts) can't collide across canvases — an inactive
 * canvas keeps its objects, and switching back to it costs one evaluation
 * rather than a rebuild.
 */
export interface Project {
  canvases: Graph[];
  /** Index into `canvases` — the one being edited, evaluated and rendered. */
  activeCanvas: number;
  /** The files a packed project carries, in base64, by the path its nodes name them by (see packProject.ts). Only as read from a file. */
  files?: Record<string, string>;
}

export function emptyProject(): Project {
  return { canvases: Array.from({ length: CANVAS_COUNT }, emptyGraph), activeCanvas: 0 };
}

/** Pads/trims a canvas list to exactly CANVAS_COUNT — what a file loaded from any version gets normalized through. */
export function normalizeCanvases(canvases: Graph[]): Graph[] {
  return Array.from({ length: CANVAS_COUNT }, (_, i) => canvases[i] ?? emptyGraph());
}

/** True when nothing has been built in this canvas yet — drives the dimmed slots in the canvas selector. */
export function isCanvasEmpty(graph: Graph | undefined): boolean {
  return !graph || graph.nodes.length === 0;
}
