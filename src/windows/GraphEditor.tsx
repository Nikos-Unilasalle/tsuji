import { canConnectSockets } from "../shared/graph/socketCoercion";
import { TELEPORT_TYPE, isTeleport, teleportSource } from "../shared/graph/nodes/teleport";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { setDropProjector } from "../shared/graph/imageDrop";
import { useStableHandler } from "../shared/useStableHandler";
import {
  Background,
  Connection as FlowConnection,
  Edge,
  EdgeMouseHandler,
  Node,
  NodeChange,
  OnConnect,
  ReactFlow,
  ReactFlowProvider,
  SelectionMode,
  applyEdgeChanges,
  applyNodeChanges,
  useEdgesState,
  useNodesState,
  useReactFlow,
  useViewport,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { DEFAULT_PICKS } from "../shared/graph/calibration/picks";
import {
  freshSubgraph,
  getGraphClipboard,
  GraphClipboardData,
  markOwnClipboardPayload,
  MAX_SYSTEM_CLIPBOARD_CHARS,
  resolvePasteClipboard,
  serializeGraphClipboard,
  setGraphClipboard,
} from "../shared/graph/clipboard";
import { cloneKeyframes, cloneParams, cloneParamValue, newNodeParams } from "../shared/graph/cloneGraph";
import { moveIntoGroup, whyNotIntoGroup } from "../shared/graph/moveIntoGroup";
import type { CanvasMatch } from "../shared/graph/searchCanvas";
import { isClip } from "../shared/graph/clipPlayback";
import { wiresOnDrop } from "../shared/graph/dropWires";
import { rehydrateFileNodesFromDisk } from "../shared/graph/rehydrateFiles";
import { playerNodes } from "../shared/graph/playerGroup";
import { emptyTimeline, groupSelection, materializeNewPort, ungroupNode, withWhatServesOnly } from "../shared/graph/groupSelection";
import {
  boundaryNodes,
  collectAllNodeIds,
  GROUP_INPUT_TYPE,
  GROUP_OUTPUT_TYPE,
  GROUP_TYPE,
  graphAtPath,
  isGroupInstance,
  replaceGraphAtPath,
  TIMELINE_TYPE,
  PLAYER_GROUP_TYPE,
  updateNodeDeep,
  resolveDefinition,
} from "../shared/graph/groups";
import { findCompatibleSocket, segmentIntersectsRect } from "../shared/graph/insertOnWire";
import { getInputZone, isGraphZone, isTimelineZone, isViewportZone, setInputZone } from "../shared/graph/inputZoneStore";
import { isKeyReservedForPlayback } from "../shared/graph/playbackKeys";
import { randomId } from "../shared/randomId";
import { isTauri } from "../shared/isTauri";
import { readClipboardText, writeClipboardText } from "../shared/systemClipboard";
import { SOCKET_COLOR, SocketDef } from "../shared/graph/sockets";
import { Connection, ExposedParamRef, Graph, KeyframeStore, Marker, NodeInstance, NodeRegistry } from "../shared/graph/types";
import { FRAME_TYPE, frameSize } from "../shared/graph/nodes/frame";
import { parseColorToHex } from "./color-utils";
import {
  FrameActions,
  FrameActionsContext,
  GraphNode,
  GraphNodeData,
  groupFolderSize,
  NodeActions,
  NodeActionsContext,
} from "./GraphNode";
import { canApplyTransform, resetActionOf } from "../shared/graph/nodeActions";
import { NodePalette } from "./NodePalette";
import { QuickAddToolbar } from "./QuickAddToolbar";
import { NodeSearchModal } from "./NodeSearchModal";
import { CanvasSearch } from "./CanvasSearch";
import "./graph-editor.css";

/** Yellow spawn cursor crosshair (#f2c14e matching scalar sockets) */
function SpawnCursorMarker({ position }: { position: { x: number; y: number } }) {
  const { x, y, zoom } = useViewport();

  return (
    <div
      style={{
        position: "absolute",
        left: x + position.x * zoom,
        top: y + position.y * zoom,
        transform: "translate(-50%, -50%)",
        pointerEvents: "none",
        zIndex: 0,
      }}
    >
      <svg width="24" height="24" viewBox="-12 -12 24 24" style={{ overflow: "visible" }}>
        {/* Crisp 1px crosshair in yellow scalar socket color (#f2c14e) */}
        <path
          d="M -10 0 L 10 0 M 0 -10 L 0 10"
          stroke="#f2c14e"
          strokeWidth="1"
          vectorEffect="non-scaling-stroke"
        />
        {/* Center dot */}
        <circle cx="0" cy="0" r="1.5" fill="#f2c14e" />
      </svg>
    </div>
  );
}

const NODE_TYPES = { graphNode: GraphNode };
// Module-level so their identity never changes: React Flow syncs every prop
// into its store by reference, and a fresh array/object each render is an
// update every subscriber re-renders for.
const MULTI_SELECTION_KEYS = ["Shift", "Meta", "Control"];
const PAN_ON_DRAG = [1, 2];
const FIT_VIEW_OPTIONS = { padding: 0.25 };

/**
 * Well below every real node (0) even after React Flow adds its +1000 for a
 * selected one, so a Frame never covers — or intercepts — what it frames.
 */
const FRAME_Z_INDEX = -2000;

/** React Flow props a Frame needs on top of a plain node: size, bottom layer, title-bar-only drag. */
function frameFlowProps(instance: NodeInstance): Partial<Node<GraphNodeData>> {
  if (instance.type !== FRAME_TYPE) return {};
  const { width, height } = frameSize(instance.params);
  return { width, height, zIndex: FRAME_Z_INDEX, dragHandle: ".graph-frame-titlebar", className: "graph-frame-node" };
}

function frameData(instance: NodeInstance): Partial<GraphNodeData> {
  if (instance.type !== FRAME_TYPE) return {};
  const title = instance.params?.title;
  return { frameTitle: typeof title === "string" ? title : "Frame", frameColor: parseColorToHex(instance.params?.color) };
}
/**
 * React Flow props a group's folder needs: its size, so the resize handle has
 * something to resize and the folder fills it. `rows` is the longer of its
 * two socket lists, which sets how short it may get.
 */
function groupFlowProps(instance: NodeInstance, rows: number): Partial<Node<GraphNodeData>> {
  if (instance.type !== GROUP_TYPE) return {};
  const { width, height } = groupFolderSize(instance.params, rows);
  return { width, height, className: "graph-group-node" };
}

function groupData(instance: NodeInstance): Partial<GraphNodeData> {
  if (instance.type !== GROUP_TYPE) return {};
  const color = instance.params?.folderColor;
  return { groupColor: typeof color === "string" && color ? color : undefined, groupTimeline: isClip(instance) };
}

/** What a group holds, not counting its own Group Input/Output. */
function innerNodeCount(subgraph: Graph): number {
  return subgraph.nodes.filter((n) => n.type !== GROUP_INPUT_TYPE && n.type !== GROUP_OUTPUT_TYPE).length;
}

/** Node types that only ever exist because a group put them there. */
const GROUP_INTERNAL_TYPES = new Set([GROUP_TYPE, GROUP_INPUT_TYPE, GROUP_OUTPUT_TYPE]);
const EDGE_STROKE_WIDTH = 3;

/** Nodes worth teleporting: anything with outputs that isn't a group's own boundary or a canvas frame. */
function canTeleport(node: NodeInstance | undefined): boolean {
  if (!node || GROUP_INTERNAL_TYPES.has(node.type) || node.type === FRAME_TYPE || node.type === "utility/reroute") return false;
  return true;
}
const DEFAULT_NODE_WIDTH = 160;
const DEFAULT_NODE_HEIGHT = 90;

/**
 * Name, colour and custom name a node shows. A teleport takes its source's,
 * so it reads as that node seen from somewhere else (or "Teleport (source
 * deleted)" when the source is gone).
 */
function teleportLook(
  graph: Graph,
  registry: NodeRegistry,
  instance: NodeInstance,
  label: string,
  category: GraphNodeData["category"],
): Pick<GraphNodeData, "label" | "customName" | "category"> {
  const ownName = typeof instance.params?.name === "string" ? instance.params.name : "";
  if (!isTeleport(instance)) return { label, customName: ownName, category };
  const source = graph.nodes.find((n) => n.id === teleportSource(instance));
  const sourceDef = source ? resolveDefinition(source, registry) : undefined;
  if (!source || !sourceDef) return { label: "Teleport (source deleted)", customName: ownName, category };
  const sourceName = typeof source.params?.name === "string" ? source.params.name : "";
  return { label: sourceDef.label, customName: sourceName, category: sourceDef.category };
}

function toFlowNodes(graph: Graph, registry: NodeRegistry, selectedIds?: Set<string>): Node<GraphNodeData>[] {
  return graph.nodes.map((instance) => {
    const def = resolveDefinition(instance, registry);
    let inputs = def?.inputs ?? [];
    if (def?.dynamicInputs) {
      inputs = def.dynamicInputs([], [], instance.params);
    }
    let outputs = def?.outputs ?? [];
    if (def?.dynamicOutputs) {
      outputs = def.dynamicOutputs([], [], instance.params);
    }
    return {
      id: instance.id,
      type: "graphNode",
      position: instance.position,
      selected: selectedIds ? selectedIds.has(instance.id) : false,
      ...frameFlowProps(instance),
      ...groupFlowProps(instance, Math.max(inputs.length, outputs.length)),
      data: {
        ...frameData(instance),
        ...groupData(instance),
        nodeId: instance.id,
        nodeType: instance.type,
        ...teleportLook(graph, registry, instance, def?.label ?? `${instance.type} (unknown)`, def?.category),
        inputs,
        outputs,
        ...(instance.subgraph ? { groupSize: innerNodeCount(instance.subgraph) } : {}),
      },
    };
  });
}

function edgeColor(nodes: Node<GraphNodeData>[], nodeId: string, socketId: string): string {
  const socket = nodes.find((n) => n.id === nodeId)?.data.outputs.find((s) => s.id === socketId);
  return socket ? SOCKET_COLOR[socket.type] : "#6b7280";
}

function toFlowEdges(graph: Graph, flowNodes: Node<GraphNodeData>[]): Edge[] {
  return graph.connections.map((conn) => ({
    id: conn.id,
    source: conn.fromNode,
    sourceHandle: conn.fromSocket,
    target: conn.toNode,
    targetHandle: conn.toSocket,
    style: { stroke: edgeColor(flowNodes, conn.fromNode, conn.fromSocket), strokeWidth: EDGE_STROKE_WIDTH },
  }));
}

function refreshDynamicSockets(
  flowNodes: Node<GraphNodeData>[],
  flowEdges: Edge[],
  baseNodes: NodeInstance[],
  registry: NodeRegistry,
): Node<GraphNodeData>[] {
  return flowNodes.map((flowNode) => {
    const instance = baseNodes.find((n) => n.id === flowNode.id);
    const def = resolveDefinition(instance, registry);
    if (!def?.dynamicInputs && !def?.dynamicOutputs) return flowNode;

    const nodeIncomingConnections = flowEdges.filter((e) => e.target === flowNode.id);
    const nodeIncomingWithTypes = nodeIncomingConnections.map((e) => {
      const sourceNode = flowNodes.find((n) => n.id === e.source);
      const sourceSocketDef = sourceNode?.data.outputs.find((s) => s.id === e.sourceHandle);
      return {
        connection: {
          id: e.id,
          fromNode: e.source,
          fromSocket: e.sourceHandle ?? "",
          toNode: e.target,
          toSocket: e.targetHandle ?? "",
        },
        sourceSocketType: sourceSocketDef?.type || ("any" as const),
      };
    });

    const nodeAllConnections = flowEdges.filter((e) => e.target === flowNode.id || e.source === flowNode.id);
    const nodeAllWithTypes = nodeAllConnections.map((e) => {
      const sourceNode = flowNodes.find((n) => n.id === e.source);
      const sourceSocketDef = sourceNode?.data.outputs.find((s) => s.id === e.sourceHandle);
      return {
        connection: {
          id: e.id,
          fromNode: e.source,
          fromSocket: e.sourceHandle ?? "",
          toNode: e.target,
          toSocket: e.targetHandle ?? "",
        },
        sourceSocketType: sourceSocketDef?.type || ("any" as const),
      };
    });

    const incomingConnList = nodeIncomingWithTypes.map((ct) => ct.connection);
    const allConnList = nodeAllWithTypes.map((ct) => ct.connection);

    let nextInputs = flowNode.data.inputs;
    if (def.dynamicInputs) {
      nextInputs = def.dynamicInputs(incomingConnList, nodeIncomingWithTypes, instance?.params);
    }

    let nextOutputs = flowNode.data.outputs;
    if (def.dynamicOutputs) {
      nextOutputs = def.dynamicOutputs(allConnList, nodeAllWithTypes, instance?.params);
    }

    return {
      ...flowNode,
      data: {
        ...flowNode.data,
        inputs: nextInputs,
        outputs: nextOutputs,
      },
    };
  });
}

/** Shallow, with socket lists compared socket by socket (dynamic sockets are rebuilt on every sync). */
function sameNodeData(a: GraphNodeData, b: GraphNodeData): boolean {
  const keys = Object.keys(b);
  if (Object.keys(a).length !== keys.length) return false;
  for (const key of keys) {
    const x = a[key];
    const y = b[key];
    if (x === y) continue;
    if ((key === "inputs" || key === "outputs") && Array.isArray(x) && Array.isArray(y) && sameSockets(x, y)) continue;
    return false;
  }
  return true;
}

function sameSockets(a: SocketDef[], b: SocketDef[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i] as unknown as Record<string, unknown>;
    const y = b[i] as unknown as Record<string, unknown>;
    if (x === y) continue;
    const keys = Object.keys(y);
    if (Object.keys(x).length !== keys.length || keys.some((k) => x[k] !== y[k])) return false;
  }
  return true;
}

/**
 * True when a rebuilt flow node draws exactly like the one React Flow already
 * holds. Keeping the old object then keeps its identity, and the memoized
 * node skips its render — a param edit re-renders the node it touched, not
 * all of them.
 */
function sameFlowNode(a: Node<GraphNodeData>, b: Node<GraphNodeData>): boolean {
  return (
    a.selected === b.selected &&
    a.position.x === b.position.x &&
    a.position.y === b.position.y &&
    a.width === b.width &&
    a.height === b.height &&
    a.zIndex === b.zIndex &&
    a.dragHandle === b.dragHandle &&
    a.className === b.className &&
    sameNodeData(a.data, b.data)
  );
}

export function toGraph(
  baseNodes: NodeInstance[],
  flowNodes: Node<GraphNodeData>[],
  flowEdges: Edge[],
  existingKeyframes?: KeyframeStore,
  existingMarkers?: Marker[],
  existingExposedParams?: ExposedParamRef[],
): Graph {
  const flowNodeIds = new Set(flowNodes.map((f) => f.id));
  const nodes = baseNodes
    .filter((n) => flowNodeIds.has(n.id))
    .map((n) => {
      const flowNode = flowNodes.find((f) => f.id === n.id);
      return flowNode ? { ...n, position: flowNode.position } : n;
    });
  const connections: Connection[] = flowEdges
    .filter((e) => flowNodeIds.has(e.source) && flowNodeIds.has(e.target))
    .map((e) => ({
      id: e.id,
      fromNode: e.source,
      fromSocket: e.sourceHandle ?? "",
      toNode: e.target,
      toSocket: e.targetHandle ?? "",
    }));

  // Keyframes and pins are kept for every node still in the document, at any depth: a grouped node's live on the
  // level that owns the timeline (see groupSelection.ts), and checking them against this canvas's own nodes alone
  // threw them away at the next edit made outside the group.
  const keptIds = new Set(collectAllNodeIds({ nodes, connections: [] }));
  const keyframes: KeyframeStore = {};
  if (existingKeyframes) {
    for (const nodeId of Object.keys(existingKeyframes)) {
      if (keptIds.has(nodeId)) {
        keyframes[nodeId] = existingKeyframes[nodeId];
      }
    }
  }

  const exposedParams = (existingExposedParams ?? []).filter((e) => keptIds.has(e.nodeId));

  return { nodes, connections, keyframes, markers: existingMarkers ?? [], exposedParams };
}

interface GraphEditorProps {
  graph: Graph;
  registry: NodeRegistry;
  onGraphChange?: (graph: Graph) => void;
  onSelectNode: (nodeId: string | null) => void;
  selectedNodeId?: string | null;
  onSelectNodes?: (nodeIds: string[]) => void;
  selectedNodeIds?: string[];
  /** How many canvases the document holds — the selector draws one tab each. Omit to hide the selector entirely. */
  canvasCount?: number;
  /** Index of the canvas this editor is showing. */
  activeCanvas?: number;
  /** Per canvas: whether it's still empty, so untouched slots read as available rather than identical to the one in use. */
  emptyCanvases?: boolean[];
  onSelectCanvas?: (index: number) => void;
  /** The icons under a node on hover — Freeze, Reset (see nodeActions.ts). Omit to hide them. */
  onNodeAction?: (nodeId: string, action: string) => void;
  /** The innermost Timeline the canvas is showing the inside of, or null: whose keys the timeline bar edits. */
  onOpenClip?: (clipId: string | null) => void;
  /** Where the canvas was, kept by whoever mounts it: a rebuilt canvas (undo) opens there again. */
  pathRef?: React.RefObject<string[]>;
}

function GraphEditorContent({
  graph: rootGraph,
  registry,
  onGraphChange: onRootGraphChange,
  onSelectNode,
  selectedNodeId,
  onSelectNodes,
  selectedNodeIds: _selectedNodeIds,
  canvasCount,
  activeCanvas = 0,
  emptyCanvases,
  onSelectCanvas,
  onOpenClip,
  pathRef,
}: GraphEditorProps) {
  const { screenToFlowPosition } = useReactFlow();

  /**
   * Which group the canvas is showing the inside of — a path of group node
   * ids, empty at the top level.
   *
   * Diving into a group is an editor state, not a document one: the rest of
   * the app (the viewport, the timeline, undo) goes on working with the whole
   * root graph, and every edit made down here is lifted back into it before
   * it leaves this component. That is what keeps a group from needing its own
   * evaluation pass, its own history stack or its own selection model.
   */
  const [graphPath, setGraphPath] = useState<string[]>(() => pathRef?.current ?? []);
  if (pathRef) pathRef.current = graphPath;
  const graph = useMemo(() => graphAtPath(rootGraph, graphPath) ?? rootGraph, [rootGraph, graphPath]);

  // The group being edited can vanish under us — deleted from a second pane,
  // or undone away. Surfacing at the root beats drawing a level that no
  // longer exists.
  useEffect(() => {
    if (graphPath.length > 0 && !graphAtPath(rootGraph, graphPath)) setGraphPath([]);
  }, [rootGraph, graphPath]);

  let openClip: string | null = null;
  for (let i = 1, level: Graph | undefined = rootGraph; i <= graphPath.length && level; i++) {
    const node: NodeInstance | undefined = level.nodes.find((n) => n.id === graphPath[i - 1]);
    if (isClip(node)) openClip = graphPath[i - 1];
    level = node?.subgraph;
  }
  useEffect(() => {
    onOpenClip?.(openClip);
    return () => onOpenClip?.(null);
  }, [openClip, onOpenClip]);

  const onGraphChange = useCallback(
    (next: Graph) => {
      onRootGraphChange?.(graphPath.length === 0 ? next : replaceGraphAtPath(rootGraph, graphPath, next));
    },
    [onRootGraphChange, rootGraph, graphPath],
  );

  const breadcrumb = useMemo(() => {
    const trail: { id: string; label: string }[] = [];
    let level: Graph | undefined = rootGraph;
    for (const nodeId of graphPath) {
      const node: NodeInstance | undefined = level?.nodes.find((n) => n.id === nodeId);
      const name = typeof node?.params?.name === "string" && node.params.name ? node.params.name : "Group";
      trail.push({ id: nodeId, label: name });
      level = node?.subgraph;
    }
    return trail;
  }, [rootGraph, graphPath]);


  const initialSelectedIds = useMemo(() => {
    const set = new Set<string>();
    if (_selectedNodeIds && _selectedNodeIds.length > 0) {
      _selectedNodeIds.forEach((id) => set.add(id));
    } else if (selectedNodeId) {
      set.add(selectedNodeId);
    }
    return set;
  }, [selectedNodeId, _selectedNodeIds]);

  const initialNodes = useMemo(() => {
    const raw = toFlowNodes(graph, registry, initialSelectedIds);
    return refreshDynamicSockets(raw, toFlowEdges(graph, raw), graph.nodes, registry);
  }, [graph, registry, initialSelectedIds]);
  const [nodes, setNodes] = useNodesState(initialNodes);
  const [edges, setEdges] = useEdgesState(useMemo(() => toFlowEdges(graph, initialNodes), [graph, initialNodes]));

  /**
   * Which node ids are currently selected, mirrored outside React state.
   *
   * The graph-sync effect below (position/param reconciliation, triggered
   * whenever `graph` changes) needs to know this too, so it can carry
   * selection forward instead of dropping it — but reading it off whatever
   * `prevNodes` snapshot that effect's own setNodes happens to be holding is
   * not safe: StrictMode double-invokes effects in dev, and one of the two
   * invocations can run against a snapshot taken *before* a marquee-select's
   * setNodes call had applied, silently reverting the selection a box-drag
   * had just computed. Updated synchronously in onNodesChange, so it is
   * never behind the change that produced it.
   */
  const selectedIdsRef = useRef<Set<string>>(new Set(initialSelectedIds));

  useEffect(() => {
    if (_selectedNodeIds && _selectedNodeIds.length > 0) {
      selectedIdsRef.current = new Set(_selectedNodeIds);
    } else if (selectedNodeId) {
      selectedIdsRef.current = new Set([selectedNodeId]);
    } else {
      selectedIdsRef.current = new Set();
    }
  }, [selectedNodeId, _selectedNodeIds]);

  const connectingHandleRef = useRef<{
    nodeId: string;
    handleId: string;
    handleType: "source" | "target";
  } | null>(null);
  const connectFiredRef = useRef(false);

  const [pendingWireConnection, setPendingWireConnection] = useState<{
    nodeId: string;
    handleId: string;
    handleType: "source" | "target";
    position: { x: number; y: number };
  } | null>(null);

  useEffect(() => {
    const rawNodes = toFlowNodes(graph, registry, selectedIdsRef.current);
    const flowEdges = toFlowEdges(graph, rawNodes);
    const nextNodes = refreshDynamicSockets(rawNodes, flowEdges, graph.nodes, registry);

    setNodes((prevNodes) => {
      const prevIds = prevNodes.map((n) => n.id).join(",");
      const nextIds = nextNodes.map((n) => n.id).join(",");
      if (prevIds !== nextIds) {
        return nextNodes.map((n) => ({ ...n, selected: selectedIdsRef.current.has(n.id) }));
      }
      let changed = false;
      const merged = prevNodes.map((fn) => {
        const graphNode = graph.nodes.find((gn) => gn.id === fn.id);
        if (!graphNode) return fn;
        const nextNode = nextNodes.find((n) => n.id === fn.id);
        const rebuilt: Node<GraphNodeData> = {
          ...fn,
          // Sourced from the ref, not `fn.selected` off `prevNodes`: this
          // effect's own setNodes call can run — twice, under StrictMode's
          // deliberate double-invoke — against a `prevNodes` snapshot taken
          // *before* a marquee-select's own setNodes had applied, silently
          // reverting the selection a box-drag had just computed. The ref is
          // updated synchronously inside onNodesChange, so it can't be
          // behind whatever snapshot this effect happens to be holding.
          selected: selectedIdsRef.current.has(fn.id),
          position: graphNode.position,
          ...frameFlowProps(graphNode),
          ...(nextNode
            ? groupFlowProps(graphNode, Math.max(nextNode.data.inputs.length, nextNode.data.outputs.length))
            : {}),
          data: {
            ...fn.data,
            ...frameData(graphNode),
            ...groupData(graphNode),
            ...(nextNode ? nextNode.data : {}),
            params: graphNode.params,
            customName: typeof graphNode.params?.name === "string" ? graphNode.params.name : "",
          },
        };
        if (sameFlowNode(fn, rebuilt)) return fn;
        changed = true;
        return rebuilt;
      });
      return changed ? merged : prevNodes;
    });

    setEdges((prevEdges) => {
      const unchanged =
        prevEdges.length === flowEdges.length &&
        prevEdges.every(
          (e, i) =>
            e.id === flowEdges[i].id &&
            e.source === flowEdges[i].source &&
            e.sourceHandle === flowEdges[i].sourceHandle &&
            e.target === flowEdges[i].target &&
            e.targetHandle === flowEdges[i].targetHandle,
        );
      return unchanged ? prevEdges : flowEdges;
    });
  }, [graph, registry, setNodes, setEdges]);

  const commit = useCallback(
    (nextNodes: Node<GraphNodeData>[], nextEdges: Edge[]) => {
      onGraphChange?.(toGraph(graph.nodes, nextNodes, nextEdges, graph.keyframes, graph.markers, graph.exposedParams));
    },
    [graph.nodes, graph.keyframes, graph.markers, onGraphChange],
  );

  const onNodesChange = useCallback(
    (changes: NodeChange<Node<GraphNodeData>>[]) => {
      for (const change of changes) {
        if (change.type === "select") {
          if (change.selected) selectedIdsRef.current.add(change.id);
          else selectedIdsRef.current.delete(change.id);
        } else if (change.type === "remove") {
          selectedIdsRef.current.delete(change.id);
        }
      }
      const next = applyNodeChanges(changes, nodes);
      setNodes(next);
    },
    [nodes, setNodes],
  );

  const onEdgesChange = useCallback(
    (changes: any) => {
      const nextEdges = applyEdgeChanges(changes, edges);
      const nextNodes = refreshDynamicSockets(nodes, nextEdges, graph.nodes, registry);
      setNodes(nextNodes);
      setEdges(nextEdges);
      commit(nextNodes, nextEdges);
    },
    [commit, edges, graph.nodes, nodes, registry, setEdges, setNodes],
  );

  const onNodesDelete = useCallback(
    (deletedNodes: Node<GraphNodeData>[]) => {
      // Cache disposal is deliberately NOT done here. It is reconciled
      // against the graph in App.tsx instead, so that undo, redo, New, Open
      // and any other way a node can leave are covered by the same rule
      // rather than each needing to remember to call it.
      const deletedIds = new Set(deletedNodes.map((n) => n.id));
      // A node's teleports go with it.
      for (const n of graph.nodes) if (isTeleport(n) && deletedIds.has(teleportSource(n))) deletedIds.add(n.id);
      for (const id of deletedIds) selectedIdsRef.current.delete(id);

      const nextNodes = nodes.filter((n) => !deletedIds.has(n.id));
      const nextEdges = edges.filter((e) => !deletedIds.has(e.source) && !deletedIds.has(e.target));

      const updatedGraphNodes = graph.nodes
        .filter((n) => !deletedIds.has(n.id))
        .map((n) => {
          if (n.type === "camera") {
            const hasRefPoints = nextEdges.some((e) => e.target === n.id && e.targetHandle === "refPoints");
            if (!hasRefPoints) {
              return { ...n, params: { ...n.params, calibrationPicks: { ...DEFAULT_PICKS } } };
            }
          }
          return n;
        });

      const refreshedNodes = refreshDynamicSockets(nextNodes, nextEdges, updatedGraphNodes, registry);
      setNodes(refreshedNodes);
      setEdges(nextEdges);
      onGraphChange?.(toGraph(updatedGraphNodes, refreshedNodes, nextEdges, graph.keyframes, graph.markers, graph.exposedParams));
    },
    [edges, graph.nodes, graph.keyframes, graph.markers, nodes, onGraphChange, registry, setEdges, setNodes],
  );

  const onEdgesDelete = useCallback(
    (deletedEdges: Edge[]) => {
      const deletedIds = new Set(deletedEdges.map((e) => e.id));
      let nextEdges = edges.filter((e) => !deletedIds.has(e.id));
      const nextNodes = refreshDynamicSockets(nodes, nextEdges, graph.nodes, registry);

      // Auto-prune any edges whose socket handles disappeared after dynamic socket contraction
      nextEdges = nextEdges.filter((e) => {
        const srcNode = nextNodes.find((n) => n.id === e.source);
        const tgtNode = nextNodes.find((n) => n.id === e.target);
        if (!srcNode || !tgtNode) return false;
        const srcHasSocket = srcNode.data.outputs.some((s) => s.id === e.sourceHandle);
        const tgtHasSocket = tgtNode.data.inputs.some((s) => s.id === e.targetHandle);
        return srcHasSocket && tgtHasSocket;
      });

      setNodes(nextNodes);
      setEdges(nextEdges);
      commit(nextNodes, nextEdges);
    },
    [commit, edges, graph.nodes, nodes, registry, setEdges, setNodes],
  );

  const isValidConnection = useCallback(
    (connection: FlowConnection | Edge) => {
      if (!connection.source || !connection.target || !connection.sourceHandle || !connection.targetHandle) {
        return false;
      }
      const sourceSocket = nodes
        .find((n) => n.id === connection.source)
        ?.data.outputs.find((s) => s.id === connection.sourceHandle);
      const targetSocket = nodes
        .find((n) => n.id === connection.target)
        ?.data.inputs.find((s) => s.id === connection.targetHandle);
      if (!sourceSocket || !targetSocket) return false;
      // Same type, "any", or one of the shapes that convert on the wire (points ↔ mesh, curve ↔ list).
      return canConnectSockets(sourceSocket.type, targetSocket.type);
    },
    [nodes],
  );

  const onConnectStart = useCallback((_: any, { nodeId, handleId, handleType }: any) => {
    connectingHandleRef.current = nodeId && handleId && handleType ? { nodeId, handleId, handleType } : null;
    connectFiredRef.current = false;
  }, []);

  const onConnect: OnConnect = useCallback(
    (connection) => {
      connectFiredRef.current = true;
      if (!connection.source || !connection.target || !connection.sourceHandle || !connection.targetHandle) return;

      // Dropped on a boundary's empty socket: the port has to exist before
      // the wire can point at it, and both live in the graph rather than in
      // the flow nodes — so this path writes the graph directly and lets the
      // sync effect rebuild the canvas from it.
      const materialized = materializeNewPort(
        graph,
        {
          fromNode: connection.source,
          fromSocket: connection.sourceHandle,
          toNode: connection.target,
          toSocket: connection.targetHandle,
        },
        registry,
        randomId,
      );
      if (materialized) {
        const kept = materialized.graph.connections.filter(
          (c) => !(c.toNode === materialized.connection.toNode && c.toSocket === materialized.connection.toSocket),
        );
        onGraphChange?.({ ...materialized.graph, connections: [...kept, materialized.connection] });
        return;
      }

      const withoutConflict = edges.filter(
        (e) => !(e.target === connection.target && e.targetHandle === connection.targetHandle),
      );
      const newEdge: Edge = {
        id: `${connection.source}.${connection.sourceHandle}->${connection.target}.${connection.targetHandle}`,
        source: connection.source!,
        sourceHandle: connection.sourceHandle,
        target: connection.target!,
        targetHandle: connection.targetHandle,
        style: { stroke: edgeColor(nodes, connection.source!, connection.sourceHandle!), strokeWidth: EDGE_STROKE_WIDTH },
      };
      const nextEdges = [...withoutConflict, newEdge];
      const nextNodes = refreshDynamicSockets(nodes, nextEdges, graph.nodes, registry);
      setNodes(nextNodes);
      setEdges(nextEdges);
      commit(nextNodes, nextEdges);
    },
    [commit, edges, graph, nodes, onGraphChange, registry, setEdges, setNodes],
  );

  const edgeReconnectSuccessful = useRef(true);

  const onReconnectStart = useCallback(() => {
    edgeReconnectSuccessful.current = false;
  }, []);

  const onReconnect = useCallback(
    (oldEdge: Edge, newConnection: FlowConnection) => {
      edgeReconnectSuccessful.current = true;
      if (!newConnection.source || !newConnection.target || !newConnection.sourceHandle || !newConnection.targetHandle) return;
      const withoutConflict = edges.filter(
        (e) => e.id !== oldEdge.id && !(e.target === newConnection.target && e.targetHandle === newConnection.targetHandle),
      );
      const newEdge: Edge = {
        id: `${newConnection.source}.${newConnection.sourceHandle}->${newConnection.target}.${newConnection.targetHandle}`,
        source: newConnection.source!,
        sourceHandle: newConnection.sourceHandle,
        target: newConnection.target!,
        targetHandle: newConnection.targetHandle,
        style: { stroke: edgeColor(nodes, newConnection.source!, newConnection.sourceHandle!), strokeWidth: EDGE_STROKE_WIDTH },
      };
      let nextEdges = [...withoutConflict, newEdge];
      const nextNodes = refreshDynamicSockets(nodes, nextEdges, graph.nodes, registry);

      nextEdges = nextEdges.filter((e) => {
        const srcNode = nextNodes.find((n) => n.id === e.source);
        const tgtNode = nextNodes.find((n) => n.id === e.target);
        if (!srcNode || !tgtNode) return false;
        const srcHasSocket = srcNode.data.outputs.some((s) => s.id === e.sourceHandle);
        const tgtHasSocket = tgtNode.data.inputs.some((s) => s.id === e.targetHandle);
        return srcHasSocket && tgtHasSocket;
      });

      setNodes(nextNodes);
      setEdges(nextEdges);
      commit(nextNodes, nextEdges);
    },
    [commit, edges, graph.nodes, nodes, registry, setEdges, setNodes],
  );

  const onReconnectEnd = useCallback(
    (_: any, edge: Edge) => {
      if (!edgeReconnectSuccessful.current) {
        let nextEdges = edges.filter((e) => e.id !== edge.id);
        const nextNodes = refreshDynamicSockets(nodes, nextEdges, graph.nodes, registry);

        nextEdges = nextEdges.filter((e) => {
          const srcNode = nextNodes.find((n) => n.id === e.source);
          const tgtNode = nextNodes.find((n) => n.id === e.target);
          if (!srcNode || !tgtNode) return false;
          const srcHasSocket = srcNode.data.outputs.some((s) => s.id === e.sourceHandle);
          const tgtHasSocket = tgtNode.data.inputs.some((s) => s.id === e.targetHandle);
          return srcHasSocket && tgtHasSocket;
        });

        setNodes(nextNodes);
        setEdges(nextEdges);
        commit(nextNodes, nextEdges);
      }
      edgeReconnectSuccessful.current = true;
    },
    [commit, edges, graph.nodes, nodes, registry, setEdges, setNodes],
  );

  const [searchModalOpen, setSearchModalOpen] = useState(false);

  const onConnectEnd = useCallback(
    (event: any) => {
      const handleInfo = connectingHandleRef.current;
      connectingHandleRef.current = null;

      if (!handleInfo || connectFiredRef.current) return;

      let clientX = 0;
      let clientY = 0;
      if (event && "clientX" in event && typeof event.clientX === "number") {
        clientX = event.clientX;
        clientY = event.clientY;
      } else if (event && "changedTouches" in event && event.changedTouches?.length) {
        clientX = event.changedTouches[0].clientX;
        clientY = event.changedTouches[0].clientY;
      }

      const position = screenToFlowPosition({ x: clientX, y: clientY });

      setPendingWireConnection({
        nodeId: handleInfo.nodeId,
        handleId: handleInfo.handleId,
        handleType: handleInfo.handleType,
        position,
      });
      setSearchModalOpen(true);
    },
    [screenToFlowPosition],
  );

  const onEdgeContextMenu: EdgeMouseHandler = useCallback(
    (event, edge) => {
      event.preventDefault();
      const nextEdges = applyEdgeChanges([{ type: "remove", id: edge.id }], edges);
      const nextNodes = refreshDynamicSockets(nodes, nextEdges, graph.nodes, registry);
      setNodes(nextNodes);
      setEdges(nextEdges);
      commit(nextNodes, nextEdges);
    },
    [commit, edges, graph.nodes, nodes, registry, setEdges, setNodes],
  );

  const onEdgeClick: EdgeMouseHandler = useCallback(
    (event, edge) => {
      if (event.metaKey || event.ctrlKey) {
        event.preventDefault();
        event.stopPropagation();

        const position = screenToFlowPosition({ x: event.clientX, y: event.clientY });
        const id = randomId();

        const rerouteDef = registry.get("utility/reroute");
        if (!rerouteDef) return;

        const instance: NodeInstance = {
          id,
          type: "utility/reroute",
          params: {},
          position: { x: position.x - 5, y: position.y - 5 },
        };

        const flowNode: Node<GraphNodeData> = {
          id,
          type: "graphNode",
          position: { x: position.x - 5, y: position.y - 5 },
          data: {
            nodeId: id,
            nodeType: "utility/reroute",
            label: "Reroute",
            category: "structure",
            inputs: [{ id: "in", label: "", type: "any" }],
            outputs: [{ id: "out", label: "", type: "any" }],
          },
        };

        const edge1: Edge = {
          id: `${edge.source}.${edge.sourceHandle}->${id}.in`,
          source: edge.source,
          sourceHandle: edge.sourceHandle,
          target: id,
          targetHandle: "in",
          style: edge.style,
        };

        const edge2: Edge = {
          id: `${id}.out->${edge.target}.${edge.targetHandle}`,
          source: id,
          sourceHandle: "out",
          target: edge.target,
          targetHandle: edge.targetHandle,
          style: edge.style,
        };

        const remainingEdges = edges.filter((e) => e.id !== edge.id);
        const nextEdges = [...remainingEdges, edge1, edge2];
        const unrefreshedNodes = [...nodes, flowNode];
        const nextNodes = refreshDynamicSockets(unrefreshedNodes, nextEdges, [...graph.nodes, instance], registry);

        setNodes(nextNodes);
        setEdges(nextEdges);
        onGraphChange?.(toGraph([...graph.nodes, instance], nextNodes, nextEdges, graph.keyframes, graph.markers, graph.exposedParams));
      } else {
        // Direct left-click on an edge (especially critical for tablet / stylus without right-click) deletes it
        event.preventDefault();
        event.stopPropagation();
        const nextEdges = applyEdgeChanges([{ type: "remove", id: edge.id }], edges);
        const nextNodes = refreshDynamicSockets(nodes, nextEdges, graph.nodes, registry);
        setNodes(nextNodes);
        setEdges(nextEdges);
        commit(nextNodes, nextEdges);
      }
    },
    [commit, edges, graph, nodes, onGraphChange, registry, screenToFlowPosition, setEdges, setNodes],
  );

  /** The folder under the cursor while nodes are dragged, and why it won't take them if it won't. */
  const [dropTarget, setDropTarget] = useState<{ groupId: string; refusal: string | null } | null>(null);

  /** The group whose folder is drawn at this point of the screen — the topmost one. */
  const groupAtPoint = (event: unknown, except: ReadonlySet<string>): string | null => {
    const touch = event && typeof event === "object" && "changedTouches" in event ? (event as TouchEvent).changedTouches[0] : (event as MouseEvent | null);
    if (!touch || typeof touch.clientX !== "number") return null;
    const at = screenToFlowPosition({ x: touch.clientX, y: touch.clientY }, { snapToGrid: false });
    for (let i = nodes.length - 1; i >= 0; i--) {
      const n = nodes[i];
      if (n.data.nodeType !== GROUP_TYPE || except.has(n.id)) continue;
      const width = n.width ?? n.measured?.width ?? DEFAULT_NODE_WIDTH;
      const height = n.height ?? n.measured?.height ?? DEFAULT_NODE_HEIGHT;
      if (at.x >= n.position.x && at.x <= n.position.x + width && at.y >= n.position.y && at.y <= n.position.y + height) return n.id;
    }
    return null;
  };

  /** Shift inserts on a wire instead, and a Comment Frame is laid over what it surrounds: neither is aimed at a folder. */
  const dropTargetOf = (event: unknown, dragged: Node<GraphNodeData>, all: Node<GraphNodeData>[]) => {
    if (dragged.data.nodeType === FRAME_TYPE || (event as MouseEvent | null)?.shiftKey) return null;
    const ids = new Set([dragged.id, ...all.map((n) => n.id)]);
    const groupId = groupAtPoint(event, ids);
    return groupId ? { groupId, refusal: whyNotIntoGroup(graph, [...ids], groupId) } : null;
  };

  const onNodeDrag = useCallback(
    (event: unknown, draggedNode: Node<GraphNodeData>, draggedNodes?: Node<GraphNodeData>[]) => {
      const next = dropTargetOf(event, draggedNode, draggedNodes ?? []);
      setDropTarget((prev) => (prev?.groupId === next?.groupId && prev?.refusal === next?.refusal ? prev : next));
    },
    [graph, nodes],
  );

  const onNodeDragStop = useCallback(
    (event: unknown, draggedNode: Node<GraphNodeData>, draggedNodes?: Node<GraphNodeData>[]) => {
      setDropTarget(null);
      if (event instanceof MouseEvent && event.shiftKey) {
        const nodesById = new Map(nodes.map((n) => [n.id, n]));
        const dimensionsOf = (n: Node<GraphNodeData>) => ({
          width: n.measured?.width ?? DEFAULT_NODE_WIDTH,
          height: n.measured?.height ?? DEFAULT_NODE_HEIGHT,
        });
        const draggedRect = { x: draggedNode.position.x, y: draggedNode.position.y, ...dimensionsOf(draggedNode) };

        const anchor = (n: Node<GraphNodeData>, side: "source" | "target") => {
          const { width, height } = dimensionsOf(n);
          return { x: n.position.x + (side === "source" ? width : 0), y: n.position.y + height / 2 };
        };

        const candidate = edges.find((edge) => {
          if (edge.source === draggedNode.id || edge.target === draggedNode.id) return false;
          const sourceNode = nodesById.get(edge.source);
          const targetNode = nodesById.get(edge.target);
          if (!sourceNode || !targetNode) return false;
          return segmentIntersectsRect(anchor(sourceNode, "source"), anchor(targetNode, "target"), draggedRect);
        });
        if (candidate) {
          const sourceSocket = nodesById.get(candidate.source)?.data.outputs.find((s) => s.id === candidate.sourceHandle);
          const targetSocket = nodesById.get(candidate.target)?.data.inputs.find((s) => s.id === candidate.targetHandle);
          if (sourceSocket && targetSocket) {
            const inSocket = findCompatibleSocket(draggedNode.data.inputs, sourceSocket.type);
            const outSocket = findCompatibleSocket(draggedNode.data.outputs, targetSocket.type);
            if (inSocket && outSocket) {
              const beforeEdge: Edge = {
                id: `${candidate.source}.${candidate.sourceHandle}->${draggedNode.id}.${inSocket.id}`,
                source: candidate.source,
                sourceHandle: candidate.sourceHandle,
                target: draggedNode.id,
                targetHandle: inSocket.id,
                style: candidate.style,
              };
              const afterEdge: Edge = {
                id: `${draggedNode.id}.${outSocket.id}->${candidate.target}.${candidate.targetHandle}`,
                source: draggedNode.id,
                sourceHandle: outSocket.id,
                target: candidate.target,
                targetHandle: candidate.targetHandle,
                style: { stroke: edgeColor(nodes, draggedNode.id, outSocket.id), strokeWidth: EDGE_STROKE_WIDTH },
              };

              const nextEdges = [
                ...edges.filter(
                  (e) => e.id !== candidate.id && !(e.target === draggedNode.id && e.targetHandle === inSocket.id),
                ),
                beforeEdge,
                afterEdge,
              ];
              const nextNodes = refreshDynamicSockets(nodes, nextEdges, graph.nodes, registry);
              setNodes(nextNodes);
              setEdges(nextEdges);
              commit(nextNodes, nextEdges);
              return;
            }
          }
        }
      }

      // Commit dragged positions for all dragged nodes
      const allDragged = draggedNodes && draggedNodes.length > 0 ? draggedNodes : [draggedNode];
      const draggedMap = new Map(allDragged.map((n) => [n.id, n.position]));
      const updatedNodes = graph.nodes.map((n) => {
        const newPos = draggedMap.get(n.id);
        return newPos ? { ...n, position: { x: newPos.x, y: newPos.y } } : n;
      });
      const target = dropTargetOf(event, draggedNode, allDragged);
      const folded = target && !target.refusal ? moveIntoGroup({ ...graph, nodes: updatedNodes }, [...draggedMap.keys()], target.groupId, registry, randomId) : null;
      if (target && folded) {
        selectedIdsRef.current = new Set([target.groupId]);
        onGraphChange?.(folded);
        onSelectNode(target.groupId);
        onSelectNodes?.([target.groupId]);
        return;
      }
      onGraphChange?.(toGraph(updatedNodes, nodes, edges, graph.keyframes, graph.markers, graph.exposedParams));
    },
    [commit, edges, graph, nodes, onGraphChange, onSelectNode, onSelectNodes, registry, setEdges, setNodes],
  );

  const isMountedRef = useRef(false);
  useEffect(() => {
    isMountedRef.current = true;
  }, []);

  const onSelectionChange = useCallback(
    ({ nodes: selectedNodes }: { nodes: Node<GraphNodeData>[] }) => {
      const ids = selectedNodes.map((n) => n.id);
      if (!isMountedRef.current && ids.length === 0 && selectedIdsRef.current.size > 0) {
        return;
      }
      selectedIdsRef.current = new Set(ids);
      onSelectNodes?.(ids);
      if (selectedNodes.length === 1) {
        onSelectNode(selectedNodes[0].id);
      } else if (selectedNodes.length === 0) {
        onSelectNode(null);
      } else {
        onSelectNode(selectedNodes[0].id);
      }
    },
    [onSelectNode, onSelectNodes],
  );

  const [spawnCursorPos, setSpawnCursorPos] = useState<{ x: number; y: number }>({ x: 300, y: 180 });
  const spawnCursorPosRef = useRef(spawnCursorPos);

  const onNodeClick = useCallback(
    (_: React.MouseEvent, node: Node<GraphNodeData>) => {
      selectedIdsRef.current = new Set([node.id]);
      onSelectNode(node.id);
      onSelectNodes?.([node.id]);
    },
    [onSelectNode, onSelectNodes],
  );
  /** Double-clicking a group opens it — the canvas shows its interior, the breadcrumb the way back. */
  const onNodeDoubleClick = useCallback(
    (_: React.MouseEvent, node: Node<GraphNodeData>) => {
      const instance = graph.nodes.find((n) => n.id === node.id);
      if (!isGroupInstance(instance)) return;
      selectedIdsRef.current = new Set();
      onSelectNode(null);
      onSelectNodes?.([]);
      setGraphPath((path) => [...path, node.id]);
    },
    [graph.nodes, onSelectNode, onSelectNodes],
  );

  const onPaneClick = useCallback(
    (event: React.MouseEvent) => {
      selectedIdsRef.current = new Set();
      onSelectNode(null);
      onSelectNodes?.([]);
      if (event && typeof event.clientX === "number") {
        const flowPos = screenToFlowPosition({ x: event.clientX, y: event.clientY });
        spawnCursorPosRef.current = flowPos;
        setSpawnCursorPos(flowPos);
      }
    },
    [onSelectNode, onSelectNodes, screenToFlowPosition],
  );

  const addNode = useCallback(
    (type: string) => {
      const def = registry.get(type);
      if (!def) return;
      const id = randomId();

      const currentSpawnPos = spawnCursorPosRef.current;
      const position = pendingWireConnection
        ? { x: pendingWireConnection.position.x, y: pendingWireConnection.position.y }
        : type === FRAME_TYPE
          ? {
              x: currentSpawnPos.x - frameSize(def.defaultParams).width / 2,
              y: currentSpawnPos.y - frameSize(def.defaultParams).height / 2,
            }
          : { x: currentSpawnPos.x - DEFAULT_NODE_WIDTH / 2, y: currentSpawnPos.y - DEFAULT_NODE_HEIGHT / 2 };

      if (type === TIMELINE_TYPE) {
        const timeline = emptyTimeline(position, randomId);
        selectedIdsRef.current = new Set([timeline.id]);
        onGraphChange?.({ ...graph, nodes: [...graph.nodes, timeline] });
        onSelectNode(timeline.id);
        onSelectNodes?.([timeline.id]);
        setPendingWireConnection(null);
        return;
      }

      if (type === PLAYER_GROUP_TYPE) {
        const { start, body, player, wires } = playerNodes(position, registry, randomId);
        const placed = { ...graph, nodes: [...graph.nodes, start, body, player], connections: [...graph.connections, ...wires] };
        void rehydrateFileNodesFromDisk({ nodes: [body], connections: [] });
        selectedIdsRef.current = new Set([player.id]);
        onGraphChange?.({ ...placed, connections: [...placed.connections, ...wiresOnDrop(placed, new Set([player.id]), registry)] });
        onSelectNode(player.id);
        onSelectNodes?.([player.id]);
        setPendingWireConnection(null);
        return;
      }

      const instance: NodeInstance = {
        id,
        type,
        params: newNodeParams(def),
        position,
      };

      const inputs = def.dynamicInputs ? def.dynamicInputs([]) : def.inputs;
      const outputs = def.outputs;

      const flowNode: Node<GraphNodeData> = {
        id,
        type: "graphNode",
        position,
        ...frameFlowProps(instance),
        data: {
          ...frameData(instance),
          nodeId: id,
          nodeType: type,
          label: def.label,
          category: def.category,
          inputs,
          outputs,
        },
      };

      let nextEdges = [...edges];

      if (pendingWireConnection) {
        const sourceNode = nodes.find((n) => n.id === pendingWireConnection.nodeId);

        if (pendingWireConnection.handleType === "source") {
          const sourceSocket = sourceNode?.data.outputs.find((s) => s.id === pendingWireConnection.handleId);
          const sourceType = sourceSocket?.type || "any";
          const matchingInput =
            inputs.find((s) => s.type === sourceType) ||
            inputs.find((s) => s.type === "any" || sourceType === "any") ||
            inputs.find((s) => canConnectSockets(sourceType, s.type)) ||
            inputs[0];

          if (matchingInput) {
            const newEdge: Edge = {
              id: `${pendingWireConnection.nodeId}.${pendingWireConnection.handleId}->${id}.${matchingInput.id}`,
              source: pendingWireConnection.nodeId,
              sourceHandle: pendingWireConnection.handleId,
              target: id,
              targetHandle: matchingInput.id,
              style: {
                stroke: edgeColor(nodes, pendingWireConnection.nodeId, pendingWireConnection.handleId),
                strokeWidth: EDGE_STROKE_WIDTH,
              },
            };
            nextEdges.push(newEdge);
          }
        } else if (pendingWireConnection.handleType === "target") {
          const targetSocket = sourceNode?.data.inputs.find((s) => s.id === pendingWireConnection.handleId);
          const targetType = targetSocket?.type || "any";
          const matchingOutput =
            outputs.find((s) => s.type === targetType) ||
            outputs.find((s) => s.type === "any" || targetType === "any") ||
            outputs.find((s) => canConnectSockets(s.type, targetType)) ||
            outputs[0];

          if (matchingOutput) {
            const withoutConflict = nextEdges.filter(
              (e) => !(e.target === pendingWireConnection.nodeId && e.targetHandle === pendingWireConnection.handleId),
            );
            const newEdge: Edge = {
              id: `${id}.${matchingOutput.id}->${pendingWireConnection.nodeId}.${pendingWireConnection.handleId}`,
              source: id,
              sourceHandle: matchingOutput.id,
              target: pendingWireConnection.nodeId,
              targetHandle: pendingWireConnection.handleId,
              style: {
                stroke: SOCKET_COLOR[matchingOutput.type] || "#6b7280",
                strokeWidth: EDGE_STROKE_WIDTH,
              },
            };
            nextEdges = [...withoutConflict, newEdge];
          }
        }

        setPendingWireConnection(null);
      }

      const newInstances: NodeInstance[] = [instance];
      const newFlowNodes: Node<GraphNodeData>[] = [flowNode];

      // Auto-couple Directional and Spot Lights with an Empty target object
      if ((type === "light/directional" || type === "light/spot") && !pendingWireConnection) {
        const emptyDef = registry.get("object/empty");
        if (emptyDef) {
          const emptyId = randomId();
          const emptyPos = { x: position.x - 260, y: position.y };
          const emptyInstance: NodeInstance = {
            id: emptyId,
            type: "object/empty",
            params: cloneParams(emptyDef.defaultParams || {}),
            position: emptyPos,
          };
          const emptyFlowNode: Node<GraphNodeData> = {
            id: emptyId,
            type: "graphNode",
            position: emptyPos,
            data: {
              nodeId: emptyId,
              nodeType: "object/empty",
              label: "Target (Empty)",
              category: emptyDef.category,
              inputs: emptyDef.inputs,
              outputs: emptyDef.outputs,
            },
          };
          const targetEdge: Edge = {
            id: `${emptyId}.geometry->${id}.target`,
            source: emptyId,
            sourceHandle: "geometry",
            target: id,
            targetHandle: "target",
            style: {
              stroke: SOCKET_COLOR.geometry || "#22c55e",
              strokeWidth: EDGE_STROKE_WIDTH,
            },
          };
          newInstances.push(emptyInstance);
          newFlowNodes.push(emptyFlowNode);
          nextEdges.push(targetEdge);
        }
      }

      // What the new node looks for and an open Player has, or the other way round, is wired for real.
      const wired = toGraph([...graph.nodes, ...newInstances], [...nodes, ...newFlowNodes], nextEdges, graph.keyframes, graph.markers, graph.exposedParams);
      for (const c of wiresOnDrop(wired, new Set(newInstances.map((n) => n.id)), registry)) {
        nextEdges.push({ id: c.id, source: c.fromNode, sourceHandle: c.fromSocket, target: c.toNode, targetHandle: c.toSocket, style: { stroke: edgeColor([...nodes, ...newFlowNodes], c.fromNode, c.fromSocket), strokeWidth: EDGE_STROKE_WIDTH } });
      }

      const unrefreshedNodes = [...nodes, ...newFlowNodes];
      const finalNodes = refreshDynamicSockets(unrefreshedNodes, nextEdges, [...graph.nodes, ...newInstances], registry);

      setNodes(finalNodes);
      setEdges(nextEdges);
      onGraphChange?.(toGraph([...graph.nodes, ...newInstances], finalNodes, nextEdges, graph.keyframes, graph.markers, graph.exposedParams));
    },
    [graph, nodes, edges, pendingWireConnection, onGraphChange, registry, setNodes, setEdges],
  );

  const getSelectedNodeInstances = useCallback(() => {
    const selectedFlowNodes = nodes.filter((n) => n.selected);
    if (selectedFlowNodes.length > 0) {
      const selectedIds = new Set(selectedFlowNodes.map((n) => n.id));
      return graph.nodes.filter((n) => selectedIds.has(n.id));
    }
    if (selectedNodeId) {
      return graph.nodes.filter((n) => n.id === selectedNodeId);
    }
    return [];
  }, [graph.nodes, nodes, selectedNodeId]);

  /**
   * `toSystem`: also put the nodes on the OS clipboard, for another window,
   * tab or document to paste. Duplicate keeps it off, so Cmd+D never
   * clobbers whatever text the user had copied.
   */
  const copySelected = useCallback((toSystem = true) => {
    const selected = getSelectedNodeInstances();
    if (selected.length === 0) return;

    const selectedIds = new Set(selected.map((n) => n.id));
    const internalConnections = graph.connections.filter(
      (c) => selectedIds.has(c.fromNode) && selectedIds.has(c.toNode),
    );

    // Nodes inside a copied group keep their keyframes too.
    const keyframedIds = collectAllNodeIds({ nodes: selected, connections: [] });
    const relevantKeyframes: KeyframeStore = {};
    if (graph.keyframes) {
      for (const id of keyframedIds) {
        if (graph.keyframes[id]) {
          relevantKeyframes[id] = graph.keyframes[id];
        }
      }
    }

    const data: GraphClipboardData = {
      nodes: selected,
      connections: internalConnections,
      keyframes: relevantKeyframes,
    };
    setGraphClipboard(data);

    if (!toSystem) return;
    try {
      const { text, id } = serializeGraphClipboard(data);
      if (text.length > MAX_SYSTEM_CLIPBOARD_CHARS) return;
      markOwnClipboardPayload(id);
      void writeClipboardText(text);
    } catch (err) {
      // A param JSON can't carry (a cycle): the copy still pastes in this window.
      console.warn("tsuji: copied nodes stay in this window only", err);
    }
  }, [getSelectedNodeInstances, graph.connections, graph.keyframes]);

  const pasteClipboard = useCallback(
    (offset: number | boolean = 30, source?: GraphClipboardData | null) => {
      const clip = source ?? getGraphClipboard();
      if (!clip || clip.nodes.length === 0) return;

      const { nodes: clipNodes, connections: clipConns, keyframes: clipKeyframes } = clip;
      const idMap = new Map<string, string>();
      const px = offset === true ? 30 : offset === false ? 0 : offset;

      const newInstances: NodeInstance[] = clipNodes.map((n: NodeInstance) => {
        const newId = randomId();
        idMap.set(n.id, newId);
        return {
          id: newId,
          type: n.type,
          position: { x: n.position.x + px, y: n.position.y + px },
          params: cloneParams(n.params),
          // Fresh ids inside too: interior ids are unique across the document.
          ...(n.subgraph ? { subgraph: freshSubgraph(n.subgraph, idMap) } : {}),
        };
      });

      // The copies become the selection — this also feeds the graph→flow sync
      // effect (selectedIdsRef), which would otherwise leave the *originals*
      // selected and elevated above the new nodes.
      selectedIdsRef.current = new Set(newInstances.map((n) => n.id));

    const newConnections: Connection[] = clipConns.map((c: Connection) => ({
      id: `${idMap.get(c.fromNode)}.${c.fromSocket}->${idMap.get(c.toNode)}.${c.toSocket}`,
      fromNode: idMap.get(c.fromNode)!,
      fromSocket: c.fromSocket,
      toNode: idMap.get(c.toNode)!,
      toSocket: c.toSocket,
    }));

    const nextKeyframes: KeyframeStore = graph.keyframes ? cloneKeyframes(graph.keyframes)! : {};
    if (clipKeyframes) {
      for (const [oldId, paramMap] of Object.entries(clipKeyframes)) {
        const newId = idMap.get(oldId);
        if (newId) {
          nextKeyframes[newId] = {};
          for (const [paramKey, list] of Object.entries(paramMap)) {
            nextKeyframes[newId][paramKey] = list.map((kf) => ({
              frame: kf.frame,
              value: cloneParamValue(kf.value),
              easeIn: kf.easeIn,
              easeStrength: kf.easeStrength,
              easeBezier: kf.easeBezier ? ([...kf.easeBezier] as [number, number, number, number]) : undefined,
            }));
          }
        }
      }
    }

    const newFlowNodes: Node<GraphNodeData>[] = newInstances.map((instance) => {
      const def = resolveDefinition(instance, registry);
      return {
        id: instance.id,
        type: "graphNode",
        position: instance.position,
        selected: true,
        ...frameFlowProps(instance),
        ...groupFlowProps(instance, Math.max(def?.inputs.length ?? 0, def?.outputs.length ?? 0)),
        data: {
          ...frameData(instance),
          ...groupData(instance),
          ...(instance.subgraph ? { groupSize: innerNodeCount(instance.subgraph) } : {}),
          nodeId: instance.id,
          nodeType: instance.type,
          label: def?.label ?? instance.type,
          category: def?.category,
          inputs: def?.dynamicInputs ? def.dynamicInputs([]) : def?.inputs ?? [],
          outputs: def?.outputs ?? [],
          params: instance.params,
        },
      };
    });

    const unselectedPrevNodes = nodes.map((n) => ({ ...n, selected: false }));
    const nextFlowNodes = [...unselectedPrevNodes, ...newFlowNodes];

    const newEdges: Edge[] = newConnections.map((c) => ({
      id: c.id,
      source: c.fromNode,
      sourceHandle: c.fromSocket,
      target: c.toNode,
      targetHandle: c.toSocket,
      style: {
        stroke: edgeColor(nextFlowNodes, c.fromNode, c.fromSocket),
        strokeWidth: EDGE_STROKE_WIDTH,
      },
    }));

    const nextGraph: Graph = {
      nodes: [...graph.nodes, ...newInstances],
      connections: [...graph.connections, ...newConnections],
      keyframes: nextKeyframes,
      markers: graph.markers,
      exposedParams: graph.exposedParams,
    };

    setNodes(nextFlowNodes);
    setEdges((prevEdges) => [...prevEdges, ...newEdges]);
    onGraphChange?.(nextGraph);

    if (newInstances.length === 1) {
      onSelectNode(newInstances[0].id);
    }

    setGraphClipboard({
      nodes: newInstances,
      connections: newConnections,
      keyframes: clipKeyframes ? Object.fromEntries(
        [...idMap.values()].filter((id) => nextKeyframes[id]).map((id) => [id, nextKeyframes[id]])
      ) : undefined,
    });
  }, [graph, nodes, onGraphChange, onSelectNode, registry, setEdges, setNodes]);

  /**
   * Paste whatever the OS clipboard holds if it is nodes copied in another
   * window or document, else this window's own copy. The desktop app reads
   * the OS clipboard through its plugin; the browser build passes the text
   * from a `paste` event when it has one (no permission prompt), and only
   * falls back to navigator.clipboard (which may prompt) from the menu.
   */
  const pasteClipboardRef = useRef(pasteClipboard);
  pasteClipboardRef.current = pasteClipboard;
  /** Browser only: whether the Cmd/Ctrl+V just pressed produced a `paste` event. */
  const pasteEventSeenRef = useRef(true);
  const pasteFromSystem = useCallback(async (systemText?: string | null) => {
    const text = systemText !== undefined ? systemText : await readClipboardText();
    pasteClipboardRef.current(30, resolvePasteClipboard(text));
  }, []);

  const duplicateSelected = useCallback(() => {
    copySelected(false);
    // In front of the original (selected) but nudged down-right so it's visible.
    pasteClipboard(24);
  }, [copySelected, pasteClipboard]);

  /**
   * Right-click → Teleport: a stand-in carrying `nodeId`'s outputs, placed
   * just under it (drag it wherever its wires are needed). A teleport of a
   * teleport points at the original.
   */
  const createTeleport = useCallback(
    (nodeId: string) => {
      const clicked = graph.nodes.find((n) => n.id === nodeId);
      if (!clicked) return;
      const sourceId = isTeleport(clicked) ? teleportSource(clicked) : clicked.id;
      const sourceFlow = nodes.find((n) => n.id === sourceId);
      const source = graph.nodes.find((n) => n.id === sourceId);
      if (!source || !sourceFlow) return;
      const ports = sourceFlow.data.outputs.map((s) => ({ id: s.id, label: s.label, type: s.type }));
      const id = randomId();
      // Just under the node clicked, clear of its neighbours along the wire.
      const at = clicked.position;
      const clickedFlow = nodes.find((n) => n.id === clicked.id);
      const height = clickedFlow?.measured?.height ?? clickedFlow?.height ?? 160;
      const teleport: NodeInstance = {
        id,
        type: TELEPORT_TYPE,
        params: { source: sourceId, ports },
        position: { x: at.x, y: at.y + height + 30 },
      };
      selectedIdsRef.current = new Set([id]);
      onGraphChange?.({ ...graph, nodes: [...graph.nodes, teleport] });
      onSelectNode(id);
      onSelectNodes?.([id]);
    },
    [graph, nodes, onGraphChange, onSelectNode, onSelectNodes],
  );

  /** Cmd+G — the selection becomes one group node, which then becomes the selection. */
  const groupSelected = useCallback(() => {
    const selected = getSelectedNodeInstances();
    if (selected.length === 0) return;

    const result = groupSelection(graph, selected.map((n) => n.id), registry, randomId);
    if (!result) return;

    selectedIdsRef.current = new Set([result.groupId]);
    onGraphChange?.(result.graph);
    onSelectNode(result.groupId);
    onSelectNodes?.([result.groupId]);
  }, [getSelectedNodeInstances, graph, onGraphChange, onSelectNode, onSelectNodes, registry]);

  /** The selection, and what serves nothing else, in a Timeline: a group with a playhead of its own. A group already there just gets one. */
  const makeTimeline = useCallback(() => {
    const selected = getSelectedNodeInstances();
    const only = selected.length === 1 && isGroupInstance(selected[0]) ? selected[0].id : null;
    const result = only ? { graph, groupId: only } : groupSelection(graph, withWhatServesOnly(graph, selected.map((n) => n.id), registry), registry, randomId);
    if (!result) return;
    selectedIdsRef.current = new Set([result.groupId]);
    onGraphChange?.(
      updateNodeDeep(result.graph, result.groupId, (n) => ({ ...n, params: { ...n.params, timeline: true, ...(only ? {} : { name: "Timeline" }) } })),
    );
    onSelectNode(result.groupId);
    onSelectNodes?.([result.groupId]);
  }, [getSelectedNodeInstances, graph, onGraphChange, onSelectNode, onSelectNodes, registry]);

  /** Cmd+Shift+G — every selected group spills its contents back into this level. */
  /**
   * Ungroups these groups and selects what spills out of them (ids are kept;
   * the boundary Input/Output nodes go), so the freed nodes can be moved
   * together straight away rather than picked out one by one.
   */
  const ungroupGroups = useCallback(
    (groupIds: string[]) => {
      let next = graph;
      const spilled: string[] = [];
      for (const id of groupIds) {
        const group = next.nodes.find((n) => n.id === id);
        if (!group?.subgraph) continue;
        const { input, output } = boundaryNodes(group.subgraph);
        const ungrouped = ungroupNode(next, id);
        if (!ungrouped) continue;
        next = ungrouped;
        for (const n of group.subgraph.nodes) if (n.id !== input?.id && n.id !== output?.id) spilled.push(n.id);
      }
      if (next === graph) return;

      selectedIdsRef.current = new Set(spilled);
      onGraphChange?.(next);
      onSelectNode(spilled.length === 1 ? spilled[0] : null);
      onSelectNodes?.(spilled);
    },
    [graph, onGraphChange, onSelectNode, onSelectNodes],
  );

  const ungroupSelected = useCallback(() => {
    const groups = getSelectedNodeInstances().filter(isGroupInstance);
    if (groups.length > 0) ungroupGroups(groups.map((g) => g.id));
  }, [getSelectedNodeInstances, ungroupGroups]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const activeEl = document.activeElement;
      const isInput =
        activeEl &&
        (activeEl.tagName === "INPUT" ||
          activeEl.tagName === "TEXTAREA" ||
          (activeEl as HTMLElement).isContentEditable);

      if (isInput) return;

      const isCmdOrCtrl = e.metaKey || e.ctrlKey;
      const isShift = e.shiftKey;
      const code = e.code;

      // Cmd+Space (or Ctrl+Space) opens the node search modal everywhere in the app,
      // as long as the user is not typing in a text field.
      if (isCmdOrCtrl && (code === "Space" || e.key === " ")) {
        e.preventDefault();
        setSearchModalOpen(true);
        return;
      }

      // Delete / Backspace: timeline shortcuts own Delete when the cursor is over the timeline.
      // Otherwise, Delete / Backspace deletes selected nodes or edges in the graph.
      if (e.key === "Delete" || e.key === "Backspace") {
        if (isTimelineZone()) return;

        const selNodes = nodes.filter(
          (n) => n.selected || selectedIdsRef.current.has(n.id) || (selectedNodeId && n.id === selectedNodeId),
        );
        const selEdges = edges.filter((ed) => ed.selected);
        if (selNodes.length > 0 || selEdges.length > 0) {
          e.preventDefault();
          if (selNodes.length > 0) onNodesDelete(selNodes);
          if (selEdges.length > 0) onEdgesDelete(selEdges);
        }
        return;
      }

      // Node shortcuts only apply when not over the timeline
      if (isTimelineZone()) return;

      if (isCmdOrCtrl && code === "KeyG") {
        e.preventDefault();
        if (e.altKey) makeTimeline();
        else if (isShift) ungroupSelected();
        else groupSelected();
      } else if (isCmdOrCtrl && isShift && code === "KeyM") {
        e.preventDefault();
        addNode("merge");
      } else if (isCmdOrCtrl && isShift && code === "KeyT") {
        e.preventDefault();
        addNode("structure/geometry-transform");
      } else if (isCmdOrCtrl && isShift && code === "KeyV") {
        e.preventDefault();
        addNode("value/constant");
      } else if (isCmdOrCtrl && !isShift && code === "KeyT") {
        e.preventDefault();
        addNode("transform");
      } else if (isCmdOrCtrl && !isShift && code === "KeyP") {
        e.preventDefault();
        addNode("transform/parent");
      } else if (isCmdOrCtrl && !isShift && code === "KeyM") {
        e.preventDefault();
        addNode("value/math");
      } else if (isCmdOrCtrl && !isShift && code === "KeyD") {
        e.preventDefault();
        duplicateSelected();
      } else if (isCmdOrCtrl && !isShift && code === "KeyC") {
        e.preventDefault();
        copySelected();
      } else if (isCmdOrCtrl && !isShift && code === "KeyV") {
        if (isTauri()) {
          e.preventDefault();
          void pasteFromSystem();
        } else {
          // Left to the `paste` event below, which carries the OS clipboard's
          // text. Should a browser not fire one here, paste this window's copy.
          pasteEventSeenRef.current = false;
          setTimeout(() => {
            if (!pasteEventSeenRef.current) pasteClipboardRef.current();
          }, 0);
        }
      } else if (isCmdOrCtrl && !isShift && e.key.toLowerCase() === "a") {
        if (!isViewportZone()) {
          e.preventDefault();
          setNodes((nds) => nds.map((n) => ({ ...n, selected: true })));
        }
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    addNode,
    copySelected,
    duplicateSelected,
    groupSelected,
    makeTimeline,
    ungroupSelected,
    edges,
    nodes,
    onEdgesDelete,
    onNodesDelete,
    pasteFromSystem,
    selectedNodeId,
    setNodes,
  ]);

  // Browser build: Cmd/Ctrl+V lands here (see the keydown handler above).
  useEffect(() => {
    if (isTauri()) return;
    const handlePaste = (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)
      ) {
        return;
      }
      pasteEventSeenRef.current = true;
      if (isTimelineZone()) return;
      e.preventDefault();
      void pasteFromSystem(e.clipboardData?.getData("text/plain") ?? null);
    };
    window.addEventListener("paste", handlePaste);
    return () => window.removeEventListener("paste", handlePaste);
  }, [pasteFromSystem]);

  const { fitView, setCenter, getViewport, setViewport } = useReactFlow();

  const GRAPH_EDGE_ZOOM_THRESHOLD_PX = 28;
  const GRAPH_EDGE_ZOOM_SENSITIVITY = 0.003;

  /** The small grab-circle that appears near the graph canvas's left/right edge — drag it vertically to zoom around the pane's center, same idea as the 3D viewport's edge-zoom handle. */
  const [edgeZoomHandle, setEdgeZoomHandle] = useState<{ side: "left" | "right"; y: number } | null>(null);
  const edgeZoomDraggingRef = useRef(false);
  const edgeZoomLastYRef = useRef(0);
  const canvasPaneRef = useRef<HTMLDivElement>(null);

  // A file dropped on the node canvas lands where it was released (see shared/graph/imageDrop.ts); a drop elsewhere does not.
  useEffect(() => {
    setDropProjector((clientX, clientY) => {
      const rect = canvasPaneRef.current?.getBoundingClientRect();
      if (!rect || clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) return null;
      return screenToFlowPosition({ x: clientX, y: clientY });
    });
    return () => setDropProjector(null);
  }, [screenToFlowPosition]);
  const edgeZoomHandlersRef = useRef<{ move: (e: PointerEvent) => void; up: () => void } | null>(null);
  useEffect(
    () => () => {
      if (edgeZoomHandlersRef.current) {
        window.removeEventListener("pointermove", edgeZoomHandlersRef.current.move);
        window.removeEventListener("pointerup", edgeZoomHandlersRef.current.up);
        window.removeEventListener("pointercancel", edgeZoomHandlersRef.current.up);
        document.body.style.cursor = "";
        document.body.style.userSelect = "";
        edgeZoomHandlersRef.current = null;
      }
    },
    [],
  );

  const handleGraphEdgeHoverMove = (e: React.MouseEvent) => {
    if (edgeZoomDraggingRef.current) return;
    const rect = canvasPaneRef.current?.getBoundingClientRect();
    if (!rect) return;
    const fromLeft = e.clientX - rect.left;
    const fromRight = rect.right - e.clientX;
    if (fromLeft <= GRAPH_EDGE_ZOOM_THRESHOLD_PX) {
      setEdgeZoomHandle({ side: "left", y: e.clientY - rect.top });
    } else if (fromRight <= GRAPH_EDGE_ZOOM_THRESHOLD_PX) {
      setEdgeZoomHandle({ side: "right", y: e.clientY - rect.top });
    } else {
      setEdgeZoomHandle(null);
    }
  };

  const handleGraphEdgeHoverLeave = () => {
    if (!edgeZoomDraggingRef.current) setEdgeZoomHandle(null);
  };

  const handleGraphEdgeZoomPointerDown = (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    edgeZoomDraggingRef.current = true;
    edgeZoomLastYRef.current = e.clientY;
    document.body.style.cursor = "ns-resize";
    document.body.style.userSelect = "none";

    const onMove = (moveEvent: PointerEvent) => {
      if (!edgeZoomDraggingRef.current) return;
      const deltaY = moveEvent.clientY - edgeZoomLastYRef.current;
      edgeZoomLastYRef.current = moveEvent.clientY;
      const rect = canvasPaneRef.current?.getBoundingClientRect();
      if (deltaY !== 0 && rect) {
        const factor = Math.exp(-deltaY * GRAPH_EDGE_ZOOM_SENSITIVITY);
        const vp = getViewport();
        const newZoom = Math.max(0.05, Math.min(2, vp.zoom * factor));
        const scale = newZoom / vp.zoom;
        const cx = rect.width / 2;
        const cy = rect.height / 2;
        setViewport({
          x: cx - (cx - vp.x) * scale,
          y: cy - (cy - vp.y) * scale,
          zoom: newZoom,
        });
      }
      if (rect) {
        setEdgeZoomHandle((prev) => (prev ? { ...prev, y: moveEvent.clientY - rect.top } : prev));
      }
    };
    const onUp = () => {
      edgeZoomDraggingRef.current = false;
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      edgeZoomHandlersRef.current = null;
      setEdgeZoomHandle(null);
    };
    edgeZoomHandlersRef.current = { move: onMove, up: onUp };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  useEffect(() => {
    const timer = setTimeout(() => {
      fitView({ padding: 0.25, duration: 400 });
    }, 60);
    return () => clearTimeout(timer);
  }, [fitView]);

  // Diving into a group (or climbing back out) swaps the whole content of the
  // canvas while the pan and zoom stay where they were — which lands you
  // looking at empty space next to the level you asked for. Frame it instead.
  const framedPathRef = useRef<string>("");
  useEffect(() => {
    const key = graphPath.join("/");
    if (framedPathRef.current === key) return;
    framedPathRef.current = key;
    const timer = setTimeout(() => fitView({ padding: 0.25, duration: 300 }), 30);
    return () => clearTimeout(timer);
  }, [graphPath, fitView]);

  const [canvasSearchOpen, setCanvasSearchOpen] = useState(false);
  useEffect(() => {
    const handleFind = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== "f") return;
      e.preventDefault();
      setCanvasSearchOpen(true);
      document.querySelector<HTMLInputElement>(".canvas-search-input")?.select();
    };
    window.addEventListener("keydown", handleFind);
    return () => window.removeEventListener("keydown", handleFind);
  }, []);

  /** Opens the level a node sits on, selects it and brings it to the middle. */
  const goToNode = (match: CanvasMatch) => {
    const node = graphAtPath(rootGraph, match.path)?.nodes.find((n) => n.id === match.nodeId);
    if (!node) return;
    selectedIdsRef.current = new Set([node.id]);
    const pathKey = match.path.join("/");
    if (pathKey === graphPath.join("/")) {
      setNodes((all) => all.map((n) => (n.selected === (n.id === node.id) ? n : { ...n, selected: n.id === node.id })));
    } else {
      // Centred on the node below, rather than framing the whole level.
      framedPathRef.current = pathKey;
      setGraphPath(match.path);
    }
    onSelectNode(node.id);
    onSelectNodes?.([node.id]);
    const { width, height } =
      node.type === FRAME_TYPE
        ? frameSize(node.params)
        : node.type === GROUP_TYPE
          ? groupFolderSize(node.params, 0)
          : { width: DEFAULT_NODE_WIDTH, height: DEFAULT_NODE_HEIGHT };
    const pane = canvasPaneRef.current?.getBoundingClientRect();
    const fits = pane ? Math.min(pane.width / (width * 1.2), pane.height / (height * 1.2)) : 1;
    void setCenter(node.position.x + width / 2, node.position.y + height / 2, {
      zoom: Math.min(fits, Math.max(0.8, Math.min(1.2, getViewport().zoom))),
      duration: 300,
    });
  };

  // "F" frames the selected node — only while the mouse is actually over
  // this canvas, so pressing F with the cursor over the 3D viewport (its own
  // "F" binding, see Viewport.tsx) doesn't also yank the graph view.
  useEffect(() => {
    const handleFrameKey = (e: KeyboardEvent) => {
      if (!isGraphZone() || e.key.toLowerCase() !== "f" || e.metaKey || e.ctrlKey || e.altKey) return;
      if (isKeyReservedForPlayback(e)) return;
      const activeEl = document.activeElement;
      const isInput =
        activeEl &&
        (activeEl.tagName === "INPUT" || activeEl.tagName === "TEXTAREA" || (activeEl as HTMLElement).isContentEditable);
      if (isInput || !selectedNodeId) return;

      const node = graph.nodes.find((n) => n.id === selectedNodeId);
      if (!node) return;
      e.preventDefault();
      setCenter(node.position.x + DEFAULT_NODE_WIDTH / 2, node.position.y + DEFAULT_NODE_HEIGHT / 2, {
        zoom: 1.2,
        duration: 400,
      });
    };
    window.addEventListener("keydown", handleFrameKey);
    return () => window.removeEventListener("keydown", handleFrameKey);
  }, [selectedNodeId, graph.nodes, setCenter]);

  // Context Menu state (for node & canvas long-press / right-click)
  const [contextMenu, setContextMenu] = useState<{
    x: number;
    y: number;
    type: "node" | "canvas";
    nodeId?: string;
  } | null>(null);

  const longPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressStartRef = useRef<{ x: number; y: number; nodeId?: string } | null>(null);

  const clearLongPress = useCallback(() => {
    if (longPressTimerRef.current) {
      clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    longPressStartRef.current = null;
  }, []);

  const handleCanvasPointerDown = useCallback((e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const targetEl = e.target as HTMLElement;
    if (
      targetEl.tagName === "INPUT" ||
      targetEl.tagName === "BUTTON" ||
      targetEl.closest("button") ||
      targetEl.closest(".graph-context-menu") ||
      targetEl.closest(".graph-node-palette") ||
      targetEl.closest(".quick-add-toolbar") ||
      targetEl.closest(".react-flow__edge")
    ) {
      return;
    }

    const nodeEl = targetEl.closest(".react-flow__node");
    const nodeId = nodeEl ? nodeEl.getAttribute("data-id") ?? undefined : undefined;

    longPressStartRef.current = {
      x: e.clientX,
      y: e.clientY,
      nodeId,
    };

    if (longPressTimerRef.current) clearTimeout(longPressTimerRef.current);
    longPressTimerRef.current = setTimeout(() => {
      if (!longPressStartRef.current) return;
      const { x, y, nodeId: targetNodeId } = longPressStartRef.current;
      if (targetNodeId) {
        onSelectNode(targetNodeId);
        onSelectNodes?.([targetNodeId]);
        setContextMenu({ x, y, type: "node", nodeId: targetNodeId });
      } else {
        setContextMenu({ x, y, type: "canvas" });
      }
      longPressStartRef.current = null;
      longPressTimerRef.current = null;
    }, 450);
  }, [onSelectNode, onSelectNodes]);

  const handleCanvasPointerMove = useCallback((e: React.PointerEvent) => {
    if (!longPressStartRef.current) return;
    const dx = e.clientX - longPressStartRef.current.x;
    const dy = e.clientY - longPressStartRef.current.y;
    if (Math.hypot(dx, dy) > 8) {
      clearLongPress();
    }
  }, [clearLongPress]);

  const handleCanvasPointerUp = useCallback(
    (e: React.PointerEvent) => {
      if (longPressStartRef.current && !longPressStartRef.current.nodeId) {
        const dx = e.clientX - longPressStartRef.current.x;
        const dy = e.clientY - longPressStartRef.current.y;
        if (Math.hypot(dx, dy) <= 8) {
          // Tapped canvas background with stylus / touch / mouse: place spawn cursor
          const flowPos = screenToFlowPosition({ x: e.clientX, y: e.clientY });
          spawnCursorPosRef.current = flowPos;
          setSpawnCursorPos(flowPos);
          selectedIdsRef.current = new Set();
          onSelectNode(null);
          onSelectNodes?.([]);
        }
      }
      clearLongPress();
    },
    [clearLongPress, onSelectNode, onSelectNodes, screenToFlowPosition],
  );

  useEffect(() => {
    if (!contextMenu) return;
    const handleOutside = (e: MouseEvent | PointerEvent) => {
      const target = e.target as HTMLElement;
      if (!target.closest(".graph-context-menu")) {
        setContextMenu(null);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setContextMenu(null);
    };
    window.addEventListener("pointerdown", handleOutside);
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("pointerdown", handleOutside);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [contextMenu]);

  // Group nodes are built by Cmd+G, boundary nodes by the group that owns
  // them — placing either by hand would produce a node with no interior and
  // no ports, so they stay out of the palette and the search.
  const paletteNodes = useMemo(
    () => [...registry.values()].filter((def) => !GROUP_INTERNAL_TYPES.has(def.type) && !def.hidden),
    [registry],
  );

  // A Frame writes its own title/colour/size back through here. Goes via
  // toGraph so positions the user has dragged since the last commit (a resize
  // from the top/left edge moves the frame too) are kept.
  // Stable for the canvas's lifetime: every Frame node reads this context, so
  // a new value on each drag or selection would re-render them all.
  const updateFrameParams = useStableHandler((nodeId: string, patch: Record<string, unknown>) => {
    const baseNodes = graph.nodes.map((n) => (n.id === nodeId ? { ...n, params: { ...n.params, ...patch } } : n));
    onGraphChange?.(toGraph(baseNodes, nodes, edges, graph.keyframes, graph.markers, graph.exposedParams));
  });
  const frameActions = useMemo<FrameActions>(() => ({ updateParams: updateFrameParams }), [updateFrameParams]);

  // React Flow hands these to every node and edge; stable identities keep a
  // drag, a selection or a graph edit from re-rendering the whole canvas.
  const stableAddNode = useStableHandler(addNode);
  // A node dragged out of the palette: added where it is let go, if that is over the canvas.
  const dropNode = useCallback(
    (type: string, clientX: number, clientY: number) => {
      const rect = canvasPaneRef.current?.getBoundingClientRect();
      if (!rect || clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom) return false;
      const flowPos = screenToFlowPosition({ x: clientX, y: clientY });
      spawnCursorPosRef.current = flowPos;
      setSpawnCursorPos(flowPos);
      addNode(type);
      return true;
    },
    [addNode, screenToFlowPosition],
  );
  const stableDropNode = useStableHandler(dropNode);
  const stableOnNodesChange = useStableHandler(onNodesChange);
  const stableOnEdgesChange = useStableHandler(onEdgesChange);
  const stableOnNodesDelete = useStableHandler(onNodesDelete);
  const stableOnEdgesDelete = useStableHandler(onEdgesDelete);
  const stableOnReconnect = useStableHandler(onReconnect);
  const stableOnReconnectEnd = useStableHandler(onReconnectEnd);
  const stableOnConnect = useStableHandler(onConnect);
  const stableIsValidConnection = useStableHandler(isValidConnection);
  const stableOnEdgeContextMenu = useStableHandler(onEdgeContextMenu);
  const stableOnEdgeClick = useStableHandler(onEdgeClick);
  const stableOnNodeDrag = useStableHandler(onNodeDrag);
  const stableOnNodeDragStop = useStableHandler(onNodeDragStop);
  const stableOnNodeDoubleClick = useStableHandler(onNodeDoubleClick);
  const onNodeContextMenu = useStableHandler((event: React.MouseEvent, node: Node<GraphNodeData>) => {
    event.preventDefault();
    clearLongPress();
    onSelectNode(node.id);
    onSelectNodes?.([node.id]);
    setContextMenu({ x: event.clientX, y: event.clientY, type: "node", nodeId: node.id });
  });
  const onPaneContextMenu = useStableHandler((event: React.MouseEvent | MouseEvent) => {
    event.preventDefault();
    clearLongPress();
    setContextMenu({ x: event.clientX, y: event.clientY, type: "canvas" });
  });

  const drawnNodes = useMemo(
    () =>
      dropTarget
        ? nodes.map((n) =>
            n.id === dropTarget.groupId
              ? { ...n, className: `${n.className ?? ""} ${dropTarget.refusal ? "graph-group-refuses" : "graph-group-receives"}` }
              : n,
          )
        : nodes,
    [nodes, dropTarget],
  );

  return (
    <FrameActionsContext.Provider value={frameActions}>
    <div
      className="graph-editor"
      onMouseEnter={() => setInputZone("graph")}
      onMouseMove={() => {
        if (getInputZone() !== "graph") setInputZone("graph");
      }}
      onPointerDown={() => {
        if (getInputZone() !== "graph") setInputZone("graph");
      }}
      onMouseLeave={() => {
        if (getInputZone() === "graph") setInputZone(null);
      }}
    >
      <NodePalette nodes={paletteNodes} onAddNode={stableAddNode} onDropNode={stableDropNode} />
      <div
        className="graph-editor-canvas"
        ref={canvasPaneRef}
        onPointerDown={handleCanvasPointerDown}
        onPointerMove={handleCanvasPointerMove}
        onPointerUp={handleCanvasPointerUp}
        onPointerCancel={handleCanvasPointerUp}
        onMouseMove={handleGraphEdgeHoverMove}
        onMouseLeave={handleGraphEdgeHoverLeave}
      >
        {edgeZoomHandle && (
          <div
            onPointerDown={handleGraphEdgeZoomPointerDown}
            title="Drag to zoom"
            style={{
              position: "absolute",
              left: edgeZoomHandle.side === "left" ? "6px" : undefined,
              right: edgeZoomHandle.side === "right" ? "6px" : undefined,
              top: `${edgeZoomHandle.y - 9}px`,
              width: "18px",
              height: "18px",
              borderRadius: "50%",
              border: "1.5px solid #38bdf8",
              backgroundColor: "rgba(56, 189, 248, 0.35)",
              cursor: "ns-resize",
              zIndex: 50,
              pointerEvents: "auto",
            }}
          />
        )}
        <QuickAddToolbar
          onAddNode={addNode}
          onOpenSearch={() => setSearchModalOpen(true)}
          onFind={() => setCanvasSearchOpen((open) => !open)}
        />
        <ReactFlow
          nodes={drawnNodes}
          edges={edges}
          nodeTypes={NODE_TYPES}
          onNodesChange={stableOnNodesChange}
          onEdgesChange={stableOnEdgesChange}
          onNodesDelete={stableOnNodesDelete}
          onEdgesDelete={stableOnEdgesDelete}
          onReconnectStart={onReconnectStart}
          onReconnect={stableOnReconnect}
          onReconnectEnd={stableOnReconnectEnd}
          onConnectStart={onConnectStart}
          onConnectEnd={onConnectEnd}
          onConnect={stableOnConnect}
          isValidConnection={stableIsValidConnection}
          onEdgeContextMenu={stableOnEdgeContextMenu}
          onEdgeClick={stableOnEdgeClick}
          onNodeContextMenu={onNodeContextMenu}
          onPaneContextMenu={onPaneContextMenu}
          onNodeDrag={stableOnNodeDrag}
          onNodeDragStop={stableOnNodeDragStop}
          onNodeClick={onNodeClick}
          onNodeDoubleClick={stableOnNodeDoubleClick}
          onPaneClick={onPaneClick}
          onSelectionChange={onSelectionChange}
          selectionOnDrag
          selectionMode={SelectionMode.Partial}
          multiSelectionKeyCode={MULTI_SELECTION_KEYS}
          selectionKeyCode={null}
          deleteKeyCode={null}
          panOnDrag={PAN_ON_DRAG}
          panOnScroll={false}
          minZoom={0.05}
          maxZoom={2}
          fitView
          fitViewOptions={FIT_VIEW_OPTIONS}
          colorMode="dark"
        >
          <Background color="#5b6572" gap={20} />
          <SpawnCursorMarker position={spawnCursorPos} />
        </ReactFlow>
        {breadcrumb.length > 0 && (
          <div className="graph-breadcrumb">
            <button type="button" onClick={() => setGraphPath([])}>
              Root
            </button>
            {breadcrumb.map((crumb, index) => (
              <span key={crumb.id}>
                <span className="graph-breadcrumb-sep">/</span>
                <button
                  type="button"
                  disabled={index === breadcrumb.length - 1}
                  onClick={() => setGraphPath((path) => path.slice(0, index + 1))}
                >
                  {crumb.label}
                </button>
              </span>
            ))}
          </div>
        )}
        {dropTarget && (
          <div className={"graph-drop-hint" + (dropTarget.refusal ? " graph-drop-hint-refused" : "")}>
            {dropTarget.refusal ?? "Drop to put it in this group"}
          </div>
        )}
        {canvasSearchOpen && (
          <CanvasSearch
            graph={rootGraph}
            registry={registry}
            currentPath={graphPath}
            onGoTo={goToNode}
            onClose={() => setCanvasSearchOpen(false)}
          />
        )}
        {canvasCount && onSelectCanvas ? (
          <div className="canvas-selector">
            {Array.from({ length: canvasCount }, (_, index) => (
              <button
                key={index}
                type="button"
                className={
                  "canvas-selector-tab" +
                  (index === activeCanvas ? " canvas-selector-tab-active" : "") +
                  (emptyCanvases?.[index] ? " canvas-selector-tab-empty" : "")
                }
                onClick={() => onSelectCanvas(index)}
                title={`Canvas ${index + 1}${emptyCanvases?.[index] ? " (empty)" : ""}`}
              >
                {index + 1}
              </button>
            ))}
          </div>
        ) : null}

        {contextMenu && (
          <div
            className="graph-context-menu"
            style={{
              left: Math.min(contextMenu.x, window.innerWidth - 180),
              top: Math.min(contextMenu.y, window.innerHeight - 190),
            }}
            onClick={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
          >
            {contextMenu.type === "node" ? (
              <>
                <button
                  type="button"
                  className="graph-context-menu-item"
                  onClick={() => {
                    duplicateSelected();
                    setContextMenu(null);
                  }}
                >
                  <span>Duplicate</span>
                  <span className="graph-context-menu-shortcut">Ctrl+D</span>
                </button>
                <button
                  type="button"
                  className="graph-context-menu-item"
                  onClick={() => {
                    copySelected();
                    setContextMenu(null);
                  }}
                >
                  <span>Copy</span>
                  <span className="graph-context-menu-shortcut">Ctrl+C</span>
                </button>
                {contextMenu.nodeId && canTeleport(graph.nodes.find((n) => n.id === contextMenu.nodeId)) && (
                  <button
                    type="button"
                    className="graph-context-menu-item"
                    title="A copy of this node's outputs to place anywhere — no wire across the canvas"
                    onClick={() => {
                      if (contextMenu.nodeId) createTeleport(contextMenu.nodeId);
                      setContextMenu(null);
                    }}
                  >
                    <span>Teleport</span>
                  </button>
                )}
                {!isClip(graph.nodes.find((n) => n.id === contextMenu.nodeId)) && (
                  <button
                    type="button"
                    className="graph-context-menu-item"
                    title="Puts this and the nodes that serve only it in a group with its own timeline: its keys play, loop and stop apart from the project's"
                    onClick={() => {
                      makeTimeline();
                      setContextMenu(null);
                    }}
                  >
                    <span>Make Timeline</span>
                    <span className="graph-context-menu-shortcut">Ctrl+Alt+G</span>
                  </button>
                )}
                {isGroupInstance(graph.nodes.find((n) => n.id === contextMenu.nodeId)) && (
                  <button
                    type="button"
                    className="graph-context-menu-item"
                    onClick={() => {
                      // The group right-clicked, not whatever else is selected:
                      // spill its contents back onto this level, selected.
                      if (contextMenu.nodeId) ungroupGroups([contextMenu.nodeId]);
                      setContextMenu(null);
                    }}
                  >
                    <span>Ungroup</span>
                    <span className="graph-context-menu-shortcut">Ctrl+Shift+G</span>
                  </button>
                )}
                <div className="graph-context-menu-divider" />
                <button
                  type="button"
                  className="graph-context-menu-item graph-context-menu-item-danger"
                  onClick={() => {
                    const target = nodes.find((n) => n.id === contextMenu.nodeId);
                    if (target) onNodesDelete([target]);
                    setContextMenu(null);
                  }}
                >
                  <span>Delete</span>
                  <span className="graph-context-menu-shortcut">Del</span>
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  className="graph-context-menu-item"
                  onClick={() => {
                    void pasteFromSystem();
                    setContextMenu(null);
                  }}
                >
                  <span>Paste</span>
                  <span className="graph-context-menu-shortcut">Ctrl+V</span>
                </button>
                <div className="graph-context-menu-divider" />
                <button
                  type="button"
                  className="graph-context-menu-item"
                  onClick={() => {
                    setSearchModalOpen(true);
                    setContextMenu(null);
                  }}
                >
                  <span>Add Node...</span>
                  <span className="graph-context-menu-shortcut">Space</span>
                </button>
                <button
                  type="button"
                  className="graph-context-menu-item"
                  onClick={() => {
                    setCanvasSearchOpen(true);
                    setContextMenu(null);
                  }}
                >
                  <span>Find Node...</span>
                  <span className="graph-context-menu-shortcut">Ctrl+F</span>
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {searchModalOpen && (
        <NodeSearchModal
          registry={registry}
          onSelectNodeType={(type) => addNode(type)}
          onClose={() => {
            setSearchModalOpen(false);
            setPendingWireConnection(null);
          }}
        />
      )}
    </div>
    </FrameActionsContext.Provider>
  );
}

/**
 * Memoized: the editor re-renders App on every selection, panel toggle and
 * param edit, and this whole canvas — every node, every edge — has no reason
 * to follow unless its own props changed.
 */
export const GraphEditor = memo(function GraphEditor(props: GraphEditorProps) {
  const { registry, onNodeAction } = props;
  // Every node's hover actions read this context; `run` goes through a stable
  // handler so a new onNodeAction from App doesn't re-render all of them.
  const runNodeAction = useStableHandler((...args: Parameters<NodeActions["run"]>) => onNodeAction?.(...args));
  const hasNodeAction = !!onNodeAction;
  const nodeActions = useMemo<NodeActions | null>(
    () =>
      hasNodeAction
        ? {
            resetAction: (nodeType) => (nodeType ? resetActionOf(registry.get(nodeType)) : null),
            canApply: (nodeType) => (nodeType ? canApplyTransform(registry.get(nodeType)) : false),
            run: runNodeAction,
          }
        : null,
    [registry, hasNodeAction, runNodeAction],
  );
  return (
    <ReactFlowProvider>
      <NodeActionsContext.Provider value={nodeActions}>
        <GraphEditorContent {...props} />
      </NodeActionsContext.Provider>
    </ReactFlowProvider>
  );
});
