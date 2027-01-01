import { GroupHelpButton } from "./GroupHelp";
import { ExpressionHelpButton } from "./ExpressionHelp";
import { groupPreview } from "../shared/graph/groupPreviewStore";
import { isKeyReservedForPlayback } from "../shared/graph/playbackKeys";
import { Fragment, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { vectorAxes } from "../shared/graph/exposedComponent";
import { open } from "@tauri-apps/plugin-dialog";
import { readFile, readTextFile } from "@tauri-apps/plugin-fs";
import * as THREE from "three";
import { addBrowserFiles } from "../shared/graph/browserFiles";
import { isTauri } from "../shared/graph/storage";
import { CATEGORY_COLOR, NodeCategory, UNKNOWN_CATEGORY_COLOR } from "../shared/graph/categories";
import { GroupPort, portsOf } from "../shared/graph/groups";
import { getGroupName } from "./paramGroups";
import { SOCKET_COLOR } from "../shared/graph/sockets";
import { KeyframeStore, ParamFieldDef } from "../shared/graph/types";
import { ColorPickerInput } from "./ColorPickerInput";
import { CurveProfileEditor } from "./CurveProfileEditor";
import { ColorRampEditor } from "./ColorRampEditor";
import { TopographyBandsEditor } from "./TopographyBandsEditor";
import { SdfLayersEditor } from "./SdfLayersEditor";
import { CARD_SCHEMAS, ScriptCards } from "./ScriptCards";
import { TileLevelsEditor } from "./TileLevelsEditor";
import { StoryField } from "./StoryEditor";
import { nodeIssues, subscribeIssues } from "../shared/graph/nodeIssues";
import { PLAY_FROM_ACTION } from "../shared/game/storyRuntime";
import { DragNumberInput } from "./DragNumberInput";
import "./param-panel.css";
import "./graph-editor.css";

/**
 * The ports of a group's boundary, edited from the boundary node itself —
 * the way Blender does it, and the reason a group's sockets need no separate
 * editor: `ports` is an ordinary param on an ordinary node, so it saves,
 * undoes and travels with the group like everything else.
 *
 * A port's *id* is fixed once created: every wire on both sides of the
 * boundary refers to it, and renaming it would silently drop them. The label
 * is what shows on the socket, so that is what is editable here.
 */
function GroupPortsEditor({
  ports,
  onChange,
}: {
  ports: GroupPort[];
  onChange: (next: GroupPort[]) => void;
}) {
  const move = (index: number, delta: number) => {
    const target = index + delta;
    if (target < 0 || target >= ports.length) return;
    const next = [...ports];
    [next[index], next[target]] = [next[target], next[index]];
    onChange(next);
  };

  return (
    <div className="param-group">
      <div className="param-group-header" style={{ cursor: "default" }}>
        <span className="param-group-title">Ports</span>
        <span className="param-group-count">({ports.length})</span>
      </div>
      <div className="param-group-body">
        {ports.length === 0 && <div className="param-panel-empty">No ports on this boundary.</div>}
        {ports.map((port, index) => (
          <div className="param-row param-port-row" key={port.id}>
            <span className="param-port-swatch" style={{ background: SOCKET_COLOR[port.type] }} title={port.type} />
            <input
              type="text"
              className="param-text-input"
              value={port.label}
              title={`Socket id: ${port.id} (fixed — wires refer to it)`}
              onChange={(e) =>
                onChange(ports.map((p, i) => (i === index ? { ...p, label: e.target.value } : p)))
              }
            />
            <button type="button" title="Move up" disabled={index === 0} onClick={() => move(index, -1)}>
              ↑
            </button>
            <button
              type="button"
              title="Move down"
              disabled={index === ports.length - 1}
              onClick={() => move(index, 1)}
            >
              ↓
            </button>
            <button
              type="button"
              title="Remove this port — the wires on both sides of it go with it"
              onClick={() => onChange(ports.filter((_, i) => i !== index))}
            >
              ✕
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

/** Cards of a param. The open one is kept in the node's `active` when it has one, so the view shows its handles. */
function CardsField({ schema, text, active, param, onChange }: { schema: string; text: string; active?: number; param: string; onChange: (patch: Record<string, unknown>) => void }) {
  const [own, setOwn] = useState(-1);
  return (
    <ScriptCards
      schema={CARD_SCHEMAS[schema]}
      text={text}
      active={active ?? own}
      onChange={(next, line) => {
        if (active === undefined) setOwn(line);
        const patch: Record<string, unknown> = {};
        if (next !== text) patch[param] = next;
        if (active !== undefined && line !== active) patch.active = line;
        if (Object.keys(patch).length > 0) onChange(patch);
      }}
    />
  );
}

function NodeIssues({ nodeId }: { nodeId: string }) {
  const list = useSyncExternalStore(subscribeIssues, () => nodeIssues(nodeId));
  if (list.length === 0) return null;
  return <div className="param-note param-note-warn">{list.slice(0, 5).map((t) => <div key={t}>{t}</div>)}</div>;
}

interface ParamPanelProps {
  nodeId: string;
  label: string;
  /** What the node does, in a sentence or two — shown under the title. */
  description?: string;
  category?: NodeCategory;
  fields: ParamFieldDef[];
  params: Record<string, unknown>;
  keyframes?: KeyframeStore;
  currentFrame?: number;
  keyframesEnabled?: boolean;
  /**
   * A single param, or a patch of several at once — the visual editors (see
   * `topography_bands`) drive a whole rule set from one drag, and one patch
   * is one undo step instead of six.
   */
  onChange: (paramId: string | Record<string, unknown>, value?: unknown) => void;
  onToggleKeyframe?: (nodeId: string, paramKey: string, frame: number, currentValue: any) => void;
  /** Fired by a "button" field — see ParamFieldDef. */
  onAction?: (nodeId: string, action: string) => void;
  /**
   * Input sockets of this node that have a wire in them. Such a field shows
   * the value arriving through the wire, not the param under it, so it is
   * marked and made non-interactive: editing it would look like it worked
   * and be overwritten on the next evaluation.
   */
  connectedSockets?: Set<string>;
  /** paramIds of *this* node currently pinned to the viewport HUD — for the pin button's active state. */
  exposedKeys?: Set<string>;
  onToggleExposed?: (nodeId: string, paramId: string) => void;
  /** Params that can be opened as an input socket (see paramInputs.ts), and those open now. */
  socketable?: ReadonlySet<string>;
  socketed?: ReadonlySet<string>;
  onToggleSocket?: (paramId: string) => void;
}

export type KeyframeStatus = "none" | "exact" | "interpolated";

export function getKeyframeStatus(
  keyframes: KeyframeStore | undefined,
  nodeId: string,
  paramKey: string,
  currentFrame: number | undefined,
): KeyframeStatus {
  if (!keyframes || currentFrame === undefined || currentFrame < 0) return "none";
  const list = keyframes[nodeId]?.[paramKey];
  if (!list || list.length === 0) return "none";
  if (list.some((k) => k.frame === currentFrame)) return "exact";
  return "interpolated";
}

/** Field kinds simple enough to render as a compact HUD row — see ViewportParamHUD. */
export const EXPOSABLE_KINDS = new Set(["number", "vector", "boolean", "select", "color"]);

/**
 * How many texture layers a layered node currently has, read off its params.
 *
 * The panel never sees the node definition, so it counts the per-layer keys
 * the node writes rather than asking how many sockets are wired.
 */
function layerCountOf(params: Record<string, unknown>): number {
  let max = 3;
  for (const key of Object.keys(params)) {
    if (!key.startsWith("uvScale")) continue;
    const idx = parseInt(key.slice("uvScale".length), 10);
    if (!Number.isNaN(idx)) max = Math.max(max, idx + 1);
  }
  return max;
}

export function booleanField(value: unknown, onChange: (v: unknown) => void) {
  return <input type="checkbox" checked={!!value} onChange={(e) => onChange(e.target.checked ? 1 : 0)} />;
}

/**
 * What picking `value` in a select writes: just its own param, or — for an
 * option with a preset — its own param and every one the preset sets, as one
 * patch (one undo step).
 */
export function selectChange(field: ParamFieldDef & { kind: "select" }, value: unknown): string | Record<string, unknown> {
  const preset = field.presets?.[String(value)];
  return preset ? { ...preset, [field.id]: value } : field.id;
}

export function selectField(field: ParamFieldDef & { kind: "select" }, value: unknown, onChange: (v: unknown) => void) {
  return (
    <select value={String(value)} onChange={(e) => onChange(e.target.value)}>
      {field.options.map((opt, i) => (
        <option key={opt} value={opt}>
          {/* A stored value and what the artist reads are not always the same
              thing: a layer param holds an index, but "Rock" is what means
              something on screen. */}
          {field.optionLabels?.[i] ?? opt}
        </option>
      ))}
    </select>
  );
}

function fileField(nodeId: string, field: ParamFieldDef & { kind: "file" }, value: unknown, onChange: (v: unknown) => void) {
  const hasFile = typeof value === "string" && value.length > 0;
  const fileName = hasFile ? (value.split(/[\\/]/).pop() ?? value) : "Choose file…";

  const handleClear = (e: React.MouseEvent) => {
    e.stopPropagation();
    field.onLoaded?.(nodeId, "", "");
    onChange("");
  };

  return (
    <div className="param-file-container">
      <button
        type="button"
        className="param-file-button"
        onClick={async () => {
          const rawExtensions = field.accept?.map((ext) => ext.replace(/^\./, "")) ?? [];
          const acceptAttr = field.accept?.map((ext) => (ext.startsWith(".") ? ext : `.${ext}`)).join(",");

          if (!isTauri()) {
            const input = document.createElement("input");
            input.type = "file";
            if (acceptAttr) input.accept = acceptAttr;
            input.onchange = async () => {
              const file = input.files?.[0];
              if (!file) return;
              const path = file.name;
              // Kept within reach: packing the project for others reads it again.
              addBrowserFiles([{ path, file }]);
              const ext = path.split(".").pop()?.toLowerCase() ?? "";
              const isBinary = [
                "png", "jpg", "jpeg", "webp", "bmp", "hdr", "exr", "tif", "tiff",
                "mp3", "wav", "ogg", "flac", "m4a", "aac", "glb", "fbx", "ply", "mp4", "webm", "mov", "m4v", "ttf", "otf", "woff",
              ].includes(ext);

              if (isBinary) {
                const buffer = await file.arrayBuffer();
                const bytes = new Uint8Array(buffer);
                field.onLoaded?.(nodeId, path, bytes);
              } else {
                const content = await file.text();
                field.onLoaded?.(nodeId, path, content);
              }
              onChange(path);
            };
            input.click();
            return;
          }

          try {
            const path = await open({
              multiple: false,
              filters: rawExtensions.length ? [{ name: "File", extensions: rawExtensions }] : undefined,
            });
            if (!path || Array.isArray(path)) return;
            const ext = path.split(".").pop()?.toLowerCase() ?? "";
            const isBinary = [
              "png", "jpg", "jpeg", "webp", "bmp", "hdr", "exr", "tif", "tiff",
              "mp3", "wav", "ogg", "flac", "m4a", "aac", "glb", "fbx", "ply", "mp4", "webm", "mov", "m4v", "ttf", "otf", "woff",
            ].includes(ext);

            if (isBinary) {
              const bytes = await readFile(path);
              field.onLoaded?.(nodeId, path, bytes);
            } else {
              const content = await readTextFile(path);
              field.onLoaded?.(nodeId, path, content);
            }
            onChange(path);
          } catch (err) {
            console.warn("Tauri dialog error, falling back to browser picker:", err);
            const input = document.createElement("input");
            input.type = "file";
            if (acceptAttr) input.accept = acceptAttr;
            input.onchange = async () => {
              const file = input.files?.[0];
              if (!file) return;
              const path = file.name;
              // Kept within reach: packing the project for others reads it again.
              addBrowserFiles([{ path, file }]);
              const ext = path.split(".").pop()?.toLowerCase() ?? "";
              const isBinary = [
                "png", "jpg", "jpeg", "webp", "bmp", "hdr", "exr", "tif", "tiff",
                "mp3", "wav", "ogg", "flac", "m4a", "aac", "glb", "fbx", "ply", "mp4", "webm", "mov", "m4v", "ttf", "otf", "woff",
              ].includes(ext);

              if (isBinary) {
                const buffer = await file.arrayBuffer();
                const bytes = new Uint8Array(buffer);
                field.onLoaded?.(nodeId, path, bytes);
              } else {
                const content = await file.text();
                field.onLoaded?.(nodeId, path, content);
              }
              onChange(path);
            };
            input.click();
          }
        }}
      >
        {fileName}
      </button>
      {hasFile && (
        <button
          type="button"
          className="param-file-clear-button"
          onClick={handleClear}
          title="Remove file / texture"
        >
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>
      )}
    </div>
  );
}

const RAD_TO_DEG = 180 / Math.PI;

export function toDisplayUnit(value: number, degrees?: boolean, percent?: boolean): number {
  if (degrees) return value * RAD_TO_DEG;
  if (percent) return value * 100;
  return value;
}

export function toStoredUnit(value: number, degrees?: boolean, percent?: boolean): number {
  if (degrees) return value / RAD_TO_DEG;
  if (percent) return value / 100;
  return value;
}

export function parseVector3(value: unknown): THREE.Vector3 {
  if (value instanceof THREE.Vector3) return value.clone();
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const x = Number(obj.x);
    const y = Number(obj.y);
    const z = Number(obj.z);
    return new THREE.Vector3(
      Number.isFinite(x) ? x : 0,
      Number.isFinite(y) ? y : 0,
      Number.isFinite(z) ? z : 0
    );
  }
  if (Array.isArray(value)) {
    const x = Number(value[0]);
    const y = Number(value[1]);
    const z = Number(value[2]);
    return new THREE.Vector3(
      Number.isFinite(x) ? x : 0,
      Number.isFinite(y) ? y : 0,
      Number.isFinite(z) ? z : 0
    );
  }
  return new THREE.Vector3(0, 0, 0);
}

interface VectorFieldControlProps {
  field: ParamFieldDef & { kind: "vector" };
  value: unknown;
  onChange: (v: unknown) => void;
  nodeId: string;
  keyframes: KeyframeStore | undefined;
  currentFrame: number | undefined;
  keyframesEnabled: boolean;
  onHoverKey: (key: string | null) => void;
  onRequestKeyframeMenu?: (paramKey: string, x: number, y: number) => void;
}

export function VectorFieldControl({
  field,
  value,
  onChange,
  nodeId,
  keyframes,
  currentFrame,
  keyframesEnabled,
  onHoverKey,
  onRequestKeyframeMenu,
}: VectorFieldControlProps) {
  const is2D =
    (value instanceof THREE.Vector2) ||
    (value && typeof value === "object" && "x" in value && "y" in value && !("z" in value)) ||
    (Array.isArray(value) && value.length === 2);

  const axes: ("x" | "y" | "z")[] = is2D ? ["x", "y"] : ["x", "y", "z"];
  const v = parseVector3(value);

  // Snapshot of vector components in display units captured when dragging begins
  const startVectorRef = useRef<Record<string, number> | null>(null);

  const handleDragStart = () => {
    const snap: Record<string, number> = {};
    for (const k of axes) {
      snap[k] = toDisplayUnit(v[k], field.degrees);
    }
    startVectorRef.current = snap;
  };

  const handleDragEnd = () => {
    startVectorRef.current = null;
  };

  return (
    <div className="param-vector">
      {axes.map((axisKey) => {
        const fullKey = `${field.id}.${axisKey}`;
        const status = keyframesEnabled ? getKeyframeStatus(keyframes, nodeId, fullKey, currentFrame) : "none";
        return (
          <DragNumberInput
            key={axisKey}
            value={toDisplayUnit(v[axisKey], field.degrees)}
            step={field.step}
            status={status}
            isVector={true}
            onDragStart={handleDragStart}
            onDragEnd={handleDragEnd}
            onMouseEnter={() => onHoverKey(fullKey)}
            onMouseLeave={() => onHoverKey(null)}
            onContextMenu={
              onRequestKeyframeMenu
                ? (e) => onRequestKeyframeMenu(fullKey, e.clientX, e.clientY)
                : undefined
            }
            onChange={(next, meta) => {
              if (meta?.isDrag && meta.shiftKey) {
                const startSnap = startVectorRef.current ?? {
                  x: toDisplayUnit(v.x, field.degrees),
                  y: toDisplayUnit(v.y, field.degrees),
                  z: toDisplayUnit(v.z, field.degrees),
                };
                const startVal = startSnap[axisKey] ?? 0;
                const updated = v.clone();

                // Move every axis by the same amount the dragged axis moved,
                // so they rise together regardless of starting value — a
                // proportional scale would leave a zero-valued axis stuck at
                // zero (0 * factor is always 0) even while the others climb.
                const delta = next - startVal;
                for (const k of axes) {
                  const disp = k === axisKey ? next : startSnap[k] + delta;
                  updated[k] = toStoredUnit(disp, field.degrees);
                }

                if (is2D) {
                  if (value instanceof THREE.Vector2) onChange(new THREE.Vector2(updated.x, updated.y));
                  else if (Array.isArray(value)) onChange([updated.x, updated.y]);
                  else onChange({ x: updated.x, y: updated.y });
                } else {
                  onChange(updated);
                }
              } else {
                const updated = v.clone();
                updated[axisKey] = toStoredUnit(next, field.degrees);
                if (is2D) {
                  if (value instanceof THREE.Vector2) onChange(new THREE.Vector2(updated.x, updated.y));
                  else if (Array.isArray(value)) onChange([updated.x, updated.y]);
                  else onChange({ x: updated.x, y: updated.y });
                } else {
                  onChange(updated);
                }
              }
            }}
          />
        );
      })}
    </div>
  );
}

export function vectorField(
  field: ParamFieldDef & { kind: "vector" },
  value: unknown,
  onChange: (v: unknown) => void,
  nodeId: string,
  keyframes: KeyframeStore | undefined,
  currentFrame: number | undefined,
  keyframesEnabled: boolean,
  onHoverKey: (key: string | null) => void,
  onRequestKeyframeMenu?: (paramKey: string, x: number, y: number) => void,
) {
  return (
    <VectorFieldControl
      key={field.id}
      field={field}
      value={value}
      onChange={onChange}
      nodeId={nodeId}
      keyframes={keyframes}
      currentFrame={currentFrame}
      keyframesEnabled={keyframesEnabled}
      onHoverKey={onHoverKey}
      onRequestKeyframeMenu={onRequestKeyframeMenu}
    />
  );
}


export function ParamPanel({
  nodeId,
  label,
  description,
  category,
  fields,
  params,
  keyframes,
  currentFrame,
  keyframesEnabled = true,
  onChange,
  onToggleKeyframe,
  onAction,
  connectedSockets,
  exposedKeys,
  onToggleExposed,
  socketable,
  socketed,
  onToggleSocket,
}: ParamPanelProps) {
  const categoryColor = category ? CATEGORY_COLOR[category] : UNKNOWN_CATEGORY_COLOR;
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({ Transform: true });
  const [hoveredParamKey, setHoveredParamKey] = useState<string | null>(null);
  const [numContextMenu, setNumContextMenu] = useState<{ x: number; y: number; paramKey: string } | null>(null);
  /** The vector whose pin was clicked: its row shows which of it to pin — the whole, or an axis alone. */
  const [axisPinFor, setAxisPinFor] = useState<string | null>(null);

  const valueToStoreForKey = (paramKey: string): any => {
    if (paramKey.includes(".")) {
      const [baseKey, comp] = paramKey.split(".");
      const baseVal = parseVector3(params[baseKey]);
      return (baseVal as any)[comp] ?? 0;
    }
    return params[paramKey];
  };

  const addKeyframeForKey = (paramKey: string) => {
    if (currentFrame === undefined || currentFrame < 0 || !onToggleKeyframe) return;
    onToggleKeyframe(nodeId, paramKey, currentFrame, valueToStoreForKey(paramKey));
  };

  const canKeyframe = keyframesEnabled && currentFrame !== undefined && currentFrame >= 0 && !!onToggleKeyframe;

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (!keyframesEnabled || !hoveredParamKey || currentFrame === undefined || currentFrame < 0 || !onToggleKeyframe) return;
      if ((e.key === "k" || e.key === "K") && !isKeyReservedForPlayback(e)) {
        const activeEl = document.activeElement;
        if (activeEl instanceof HTMLElement) {
          activeEl.blur();
        }
        e.preventDefault();
        addKeyframeForKey(hoveredParamKey);
      }
    }
    window.addEventListener("keydown", handleKeyDown, true);
    return () => window.removeEventListener("keydown", handleKeyDown, true);
  }, [keyframesEnabled, hoveredParamKey, currentFrame, nodeId, params, onToggleKeyframe]);

  useEffect(() => {
    if (!numContextMenu) return;
    function handleDismiss(e: MouseEvent | KeyboardEvent) {
      if (e instanceof KeyboardEvent && e.key !== "Escape") return;
      setNumContextMenu(null);
    }
    window.addEventListener("pointerdown", handleDismiss);
    window.addEventListener("keydown", handleDismiss);
    return () => {
      window.removeEventListener("pointerdown", handleDismiss);
      window.removeEventListener("keydown", handleDismiss);
    };
  }, [numContextMenu]);

  const toggleGroup = (groupName: string) => {
    setOpenGroups((prev) => ({ ...prev, [groupName]: !prev[groupName] }));
  };

  const groupsMap: Map<string, ParamFieldDef[]> = new Map();
  for (const field of fields) {
    // A field that only applies to another mode of this node stays hidden.
    if (field.showIf && !Object.entries(field.showIf).every(([param, values]) => values.includes(params[param] as string | number | boolean))) continue;
    const groupName = getGroupName(field);
    if (!groupsMap.has(groupName)) {
      groupsMap.set(groupName, []);
    }
    groupsMap.get(groupName)!.push(field);
  }

  const groups = Array.from(groupsMap.entries());

  const [isHovered, setIsHovered] = useState(false);
  const [isPinned, setIsPinned] = useState(false);
  const [justSelected, setJustSelected] = useState(true);
  const leaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const selectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setJustSelected(true);
    if (selectTimerRef.current) clearTimeout(selectTimerRef.current);
    selectTimerRef.current = setTimeout(() => {
      setJustSelected(false);
    }, 2500);
    return () => {
      if (selectTimerRef.current) clearTimeout(selectTimerRef.current);
    };
  }, [nodeId]);

  useEffect(() => {
    const handlePointerDown = (e: PointerEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        setJustSelected(false);
      }
    };
    window.addEventListener("pointerdown", handlePointerDown);
    return () => window.removeEventListener("pointerdown", handlePointerDown);
  }, []);

  useEffect(() => {
    return () => {
      if (leaveTimerRef.current) clearTimeout(leaveTimerRef.current);
      if (selectTimerRef.current) clearTimeout(selectTimerRef.current);
    };
  }, []);

  const handleMouseEnter = () => {
    if (leaveTimerRef.current) {
      clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
    setIsHovered(true);
  };

  const handleMouseLeave = () => {
    if (panelRef.current && panelRef.current.contains(document.activeElement)) {
      return;
    }
    if (leaveTimerRef.current) clearTimeout(leaveTimerRef.current);
    leaveTimerRef.current = setTimeout(() => {
      setIsHovered(false);
      setJustSelected(false);
    }, 180);
  };

  const isVisible = isPinned || isHovered || justSelected;

  return (
    <>
      {!isVisible && (
        <button
          type="button"
          className="param-panel-tab"
          onMouseEnter={handleMouseEnter}
          onClick={() => {
            setIsHovered(true);
          }}
          title={`${label} — Open parameters`}
        >
          <span className="param-panel-tab-dot" style={{ backgroundColor: categoryColor }} />
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z" />
          </svg>
          <span className="param-panel-tab-label">{label}</span>
        </button>
      )}

      <div
        ref={panelRef}
        className={`param-panel ${!isVisible ? "param-panel-hidden" : ""}`}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
      >
        <div className="param-panel-title" style={{ color: categoryColor }}>
          <span className="param-panel-title-text">{label}</span>
          <div className="param-panel-title-actions">
            <button
              type="button"
              className={`param-panel-pin-btn-header ${isPinned ? "param-panel-pin-btn-header-active" : ""}`}
              onClick={() => setIsPinned((p) => !p)}
              title={isPinned ? "Auto-hide disabled (click to enable auto-hide)" : "Pin panel (keep visible)"}
            >
              <svg width="12" height="12" viewBox="0 0 24 24" fill={isPinned ? "currentColor" : "none"} stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <line x1="12" y1="17" x2="12" y2="22" />
                <path d="M5 17h14v-2l-2-2V5h1V3H6v2h1v8l-2 2v2z" />
              </svg>
            </button>
          </div>
        </div>

        {description && <p className="param-panel-description">{description}</p>}
        <NodeIssues nodeId={nodeId} />

        <div className="param-name-section">
          <div className="param-row">
            <label title="Custom name displayed under the node on the canvas">
              <span>Name</span>
            </label>
            <input
              type="text"
              className="param-text-input"
              placeholder=""
              value={String(params.name ?? "")}
              onChange={(e) => onChange("name", e.target.value)}
            />
          </div>
        </div>

        {Array.isArray(params.ports) && (
          <GroupPortsEditor
            ports={portsOf({ id: nodeId, type: "", params, position: { x: 0, y: 0 } })}
            onChange={(next) => onChange("ports", next)}
          />
        )}

        {fields.length === 0 && !Array.isArray(params.ports) && (
          <div className="param-panel-empty">No other editable parameters.</div>
        )}

      {groups.map(([groupName, groupFields]) => {
        const isOpen =
          openGroups[groupName] !== undefined
            ? openGroups[groupName]
            : groupName.includes("Transform") || groupName === "General";

        return (
          <div className="param-group" key={groupName}>
            <button
              type="button"
              className="param-group-header"
              onClick={() => toggleGroup(groupName)}
              title={isOpen ? "Collapse category" : "Expand category"}
            >
              <span className="param-group-arrow">{isOpen ? "▼" : "▶"}</span>
              <span className="param-group-title">{groupName}</span>
              <span className="param-group-count">({groupFields.length})</span>
            </button>

            {isOpen && (
              <div className="param-group-body">
                {groupFields.map((field) => {
                  const useKey = "use" + field.id.toUpperCase();
                  const hasUseToggle = (field.kind === "number" || field.kind === "vector") && params[useKey] !== undefined;
                  const status = keyframesEnabled ? getKeyframeStatus(keyframes, nodeId, field.id, currentFrame) : "none";
                  const isDriven = connectedSockets?.has(field.id) ?? false;

                  // A note carries no value and no control — it gets the whole
                  // row so its text can wrap instead of being clipped to the
                  // label column.
                  if (field.kind === "note") {
                    return (
                      <div
                        className={"param-note" + (field.tone === "warn" ? " param-note-warn" : "")}
                        key={field.id}
                      >
                        {field.label}
                      </div>
                    );
                  }

                  // An editor that is itself the control needs the whole row:
                  // squeezed beside a label column it loses half its width and
                  // the label ends up ellipsed to one letter.
                  const isWideEditor = field.kind === "topography_bands" || field.kind === "sdf_layers" || field.kind === "cards" || field.kind === "tile_levels" || field.kind === "story" || (field.kind === "text" && !!field.multiline);
                  const axes = field.kind === "vector" ? vectorAxes(params[field.id]) : [];
                  const pinnedAxes = axes.filter((a) => exposedKeys?.has(`${field.id}.${a}`));
                  const isExposed = !!exposedKeys?.has(field.id) || pinnedAxes.length > 0;

                  return (
                    <Fragment key={field.id}>
                    <div
                      className={
                        "param-row" +
                        (isDriven ? " param-row-driven" : "") +
                        (isWideEditor ? " param-row-wide" : "")
                      }
                      title={isDriven ? `${field.label} comes from the wire plugged into this node — unplug it to set a value here` : undefined}
                    >
                      <label style={{ display: "flex", alignItems: "center", gap: "6px", minWidth: 0 }}>
                        {hasUseToggle && (
                          <input
                            type="checkbox"
                            checked={!!params[useKey]}
                            onChange={(e) => onChange(useKey, e.target.checked ? 1 : 0)}
                            title={`Enable ${field.label}`}
                            style={{ cursor: "pointer", accentColor: "var(--accent-color)", flex: "0 0 auto" }}
                          />
                        )}
                        <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {field.kind !== "button" && field.label}
                        </span>
                        {field.kind === "text" && field.help === "expression" && (
                          <ExpressionHelpButton onPick={(formula) => onChange(field.id, formula)} />
                        )}
                        {field.kind === "text" && field.help === "group" && (
                          <GroupHelpButton
                            onPick={(expression) => onChange(field.id, expression)}
                            onHover={(expression) =>
                              groupPreview.hoverExpression(expression === null ? null : { nodeId, fieldId: field.id, expression })
                            }
                          />
                        )}
                      </label>
                      {EXPOSABLE_KINDS.has(field.kind) && onToggleExposed && (
                        <button
                          type="button"
                          className={"param-pin-btn" + (isExposed ? " param-pin-btn-active" : "")}
                          title={
                            field.kind === "vector"
                              ? "Pin to viewport HUD — the whole vector, or one axis alone (a number a MIDI knob can drive)"
                              : isExposed
                                ? "Unpin from viewport HUD"
                                : "Pin to viewport HUD"
                          }
                          onClick={() =>
                            field.kind === "vector"
                              ? setAxisPinFor((f) => (f === field.id ? null : field.id))
                              : onToggleExposed(nodeId, field.id)
                          }
                        >
                          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <line x1="12" y1="17" x2="12" y2="22" />
                            <path d="M5 17h14l-1.4-1.4A2 2 0 0 1 17 14.2V9a5 5 0 0 0-10 0v5.2a2 2 0 0 1-.6 1.4L5 17z" />
                          </svg>
                        </button>
                      )}
                      {socketable?.has(field.id) && onToggleSocket && (
                        <button
                          type="button"
                          className={"param-pin-btn" + (socketed?.has(field.id) ? " param-pin-btn-active" : "")}
                          disabled={isDriven}
                          title={
                            isDriven
                              ? "An input — a wire is plugged in: unplug it to close the input"
                              : socketed?.has(field.id)
                                ? "Close the input on the node"
                                : field.kind === "select"
                                  ? "Open as an input on the node — a number picks the choice (0 the first, wrapping)"
                                  : field.kind === "boolean"
                                    ? "Open as an input on the node — above 0 is on"
                                    : "Open as an input on the node, to drive it with a wire"
                          }
                          onClick={() => onToggleSocket(field.id)}
                        >
                          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <circle cx="5" cy="12" r="3" />
                            <line x1="8" y1="12" x2="21" y2="12" />
                            <line x1="17" y1="8" x2="21" y2="12" />
                            <line x1="17" y1="16" x2="21" y2="12" />
                          </svg>
                        </button>
                      )}
                      {field.kind === "number" && (
                        <DragNumberInput
                          value={toDisplayUnit(Number(params[field.id]) || 0, field.degrees, field.percent)}
                          step={field.step}
                          status={status}
                          onMouseEnter={() => setHoveredParamKey(field.id)}
                          onMouseLeave={() => setHoveredParamKey((prev) => (prev === field.id ? null : prev))}
                          onContextMenu={
                            canKeyframe
                              ? (e) => setNumContextMenu({ x: e.clientX, y: e.clientY, paramKey: field.id })
                              : undefined
                          }
                          onChange={(v) => onChange(field.id, toStoredUnit(v, field.degrees, field.percent))}
                        />
                      )}
                      {field.kind === "vector" &&
                        vectorField(
                          field,
                          params[field.id],
                          (v) => onChange(field.id, v),
                          nodeId,
                          keyframes,
                          currentFrame,
                          keyframesEnabled,
                          setHoveredParamKey,
                          canKeyframe ? (paramKey, x, y) => setNumContextMenu({ x, y, paramKey }) : undefined,
                        )}
                      {field.kind === "boolean" && booleanField(params[field.id], (v) => onChange(field.id, v))}
                      {field.kind === "select" &&
                        selectField(field, params[field.id], (v) => {
                          const patch = selectChange(field, v);
                          if (typeof patch === "string") onChange(patch, v);
                          else onChange(patch);
                        })}
                      {field.kind === "color" && (
                        <ColorPickerInput value={params[field.id]} onChange={(v) => onChange(field.id, v)} />
                      )}
                      {field.kind === "text" && field.multiline && (
                        <textarea
                          className="param-text-input param-textarea"
                          rows={4}
                          value={String(params[field.id] ?? "")}
                          onChange={(e) => onChange(field.id, e.target.value)}
                          onKeyDown={(e) => e.stopPropagation()}
                        />
                      )}
                      {field.kind === "text" && !field.multiline && (
                        <input
                          type="text"
                          className="param-text-input"
                          value={String(params[field.id] ?? "")}
                          onChange={(e) => onChange(field.id, e.target.value)}
                        />
                      )}
                      {field.kind === "curve_profile" && (
                        <CurveProfileEditor
                          value={params[field.id] as any}
                          onChange={(v) => onChange(field.id, v)}
                        />
                      )}
                      {field.kind === "topography_bands" && (
                        <TopographyBandsEditor
                          params={params}
                          layerCount={layerCountOf(params)}
                          onChange={(patch) => onChange(patch)}
                        />
                      )}
                      {field.kind === "sdf_layers" && <SdfLayersEditor params={params} onChange={(patch) => onChange(patch)} />}
                      {field.kind === "cards" && CARD_SCHEMAS[field.schema] && (
                        <CardsField schema={field.schema} text={String(params[field.id] ?? "")} active={"active" in params ? Number(params.active) : undefined} onChange={(patch) => onChange(patch)} param={field.id} />
                      )}
                      {field.kind === "tile_levels" && <TileLevelsEditor params={params} onChange={(patch) => onChange(patch)} />}
                      {field.kind === "story" && <StoryField text={String(params[field.id] ?? "")} onChange={(v) => onChange(field.id, v)} onPlayFrom={(scene) => onAction?.(nodeId, `${PLAY_FROM_ACTION}${scene}`)} />}
                      {field.kind === "color_ramp" && (
                        <ColorRampEditor
                          value={params[field.id] as any}
                          onChange={(v) => onChange(field.id, v)}
                        />
                      )}
                      {field.kind === "file" && fileField(nodeId, field, params[field.id], (v) => onChange(field.id, v))}
                      {field.kind === "button" && (
                        <button type="button" className="param-file-button" onClick={() => onAction?.(nodeId, field.action)}>
                          {field.label}
                        </button>
                      )}
                    </div>
                    {field.kind === "vector" && onToggleExposed && axisPinFor === field.id && (
                      <div className="param-pin-axes">
                        <span>Pin</span>
                        {[null, ...axes].map((axis) => {
                          const id = axis ? `${field.id}.${axis}` : field.id;
                          const on = !!exposedKeys?.has(id);
                          return (
                            <button
                              type="button"
                              key={id}
                              className={on ? "active" : undefined}
                              title={`${on ? "Unpin" : "Pin"} ${axis ? `${field.label} ${axis.toUpperCase()} alone` : `all of ${field.label}`}`}
                              onClick={() => onToggleExposed(nodeId, id)}
                            >
                              {axis ? axis.toUpperCase() : axes.map((a) => a.toUpperCase()).join("")}
                            </button>
                          );
                        })}
                      </div>
                    )}
                    </Fragment>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}

    </div>

    {numContextMenu && (
      <div
        className="graph-context-menu"
        style={{
          left: Math.min(numContextMenu.x, window.innerWidth - 180),
          top: Math.min(numContextMenu.y, window.innerHeight - 150),
        }}
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          className="graph-context-menu-item"
          onClick={() => {
            addKeyframeForKey(numContextMenu.paramKey);
            setNumContextMenu(null);
          }}
        >
          <span>Add Keyframe</span>
          <span className="graph-context-menu-shortcut">K</span>
        </button>
      </div>
    )}
    </>
  );
}
