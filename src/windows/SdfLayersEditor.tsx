import * as THREE from "three";
import { SDF_SHAPES, SDF_TREE_OPS, type SdfShapeKind, type SdfTreeOp } from "../shared/graph/mesh/sdfTree";
import {
  addLayer,
  duplicateLayer,
  makeLayer,
  moveLayer,
  readLayers,
  removeLayer,
  updateLayer,
  type SdfLayer,
} from "../shared/graph/nodes/sdfStack";
import { ColorPickerInput } from "./ColorPickerInput";
import { DragNumberInput } from "./DragNumberInput";
import "./sdf-layers-editor.css";

/**
 * SDF Stack's layer list, MagicaCSG style: one row per layer (top of the
 * list = first applied), the active one expanded below with its settings.
 * Every edit is one patch of `layers` / `active` / `solo`, so one undo step.
 */

const SHAPE_LABELS: Record<SdfShapeKind, string> = {
  sphere: "Sphere",
  box: "Box",
  cylinder: "Cylinder",
  capsule: "Capsule",
  torus: "Torus",
  cone: "Cone",
  ellipsoid: "Ellipsoid",
  roundCone: "Round Cone",
};

const OP_LABELS: Record<SdfTreeOp, string> = { union: "Add", subtract: "Carve", intersect: "Intersect" };
const OP_GLYPH: Record<SdfTreeOp, string> = { union: "+", subtract: "−", intersect: "∩" };

interface SdfLayersEditorProps {
  params: Record<string, unknown>;
  onChange: (patch: Record<string, unknown>) => void;
}

const DEG = 180 / Math.PI;

function VectorRow({ label, value, step, scale = 1, onChange }: { label: string; value: [number, number, number]; step: number; scale?: number; onChange: (v: [number, number, number]) => void }) {
  return (
    <div className="sdf-layers-field">
      <span className="sdf-layers-label">{label}</span>
      <div className="sdf-layers-vector">
        {[0, 1, 2].map((k) => (
          <DragNumberInput
            key={k}
            isVector
            step={step}
            value={Number((value[k] * scale).toFixed(4))}
            onChange={(v) => {
              const next = [...value] as [number, number, number];
              next[k] = v / scale;
              onChange(next);
            }}
          />
        ))}
      </div>
    </div>
  );
}

function NumberRow({ label, value, step, min, onChange }: { label: string; value: number; step: number; min?: number; onChange: (v: number) => void }) {
  return (
    <div className="sdf-layers-field">
      <span className="sdf-layers-label">{label}</span>
      <DragNumberInput step={step} min={min} value={value} onChange={onChange} />
    </div>
  );
}

function hexOf(color: string): string {
  return `#${new THREE.Color(color).getHexString()}`;
}

export function SdfLayersEditor({ params, onChange }: SdfLayersEditorProps) {
  const layers = readLayers(params.layers);
  const active = layers.length ? Math.max(0, Math.min(layers.length - 1, Math.round(Number(params.active) || 0))) : -1;
  const soloRaw = Math.round(Number(params.solo ?? -1));
  const solo = soloRaw >= 0 && soloRaw < layers.length ? soloRaw : -1;
  const layer: SdfLayer | undefined = layers[active];

  const edit = (patch: Partial<SdfLayer>) => onChange({ layers: updateLayer(layers, active, patch) });
  const add = (shape: SdfShapeKind) => {
    const r = addLayer(layers, makeLayer(shape), active);
    onChange({ layers: r.layers, active: r.active, solo: solo > active ? solo + 1 : solo });
  };

  return (
    <div className="sdf-layers">
      <div className="sdf-layers-list" role="listbox" aria-label="Layers">
        {layers.length === 0 && <div className="sdf-layers-empty">No layers yet — add a shape below.</div>}
        {layers.map((l, i) => (
          <div
            key={l.id}
            role="option"
            aria-selected={i === active}
            className={"sdf-layers-row" + (i === active ? " active" : "") + (!l.visible || (solo >= 0 && solo !== i) ? " muted" : "")}
            onClick={() => onChange({ active: i })}
          >
            <span className={"sdf-layers-op op-" + l.op} title={OP_LABELS[l.op]}>
              {OP_GLYPH[l.op]}
            </span>
            <span className="sdf-layers-swatch" style={{ background: l.paint ? hexOf(l.color) : "transparent" }} />
            <span className="sdf-layers-name">{l.name}</span>
            <button
              type="button"
              className={"sdf-layers-icon" + (solo === i ? " on" : "")}
              title={solo === i ? "Leave solo" : "Solo: show this layer alone"}
              onClick={(e) => {
                e.stopPropagation();
                onChange({ solo: solo === i ? -1 : i });
              }}
            >
              S
            </button>
            <button
              type="button"
              className={"sdf-layers-icon" + (l.visible ? " on" : "")}
              title={l.visible ? "Hide" : "Show"}
              onClick={(e) => {
                e.stopPropagation();
                onChange({ layers: updateLayer(layers, i, { visible: !l.visible }) });
              }}
            >
              {l.visible ? "●" : "○"}
            </button>
          </div>
        ))}
      </div>

      <div className="sdf-layers-toolbar">
        <select
          className="sdf-layers-add"
          value=""
          onChange={(e) => {
            if (e.target.value) add(e.target.value as SdfShapeKind);
          }}
        >
          <option value="">+ Add layer…</option>
          {SDF_SHAPES.map((s) => (
            <option key={s} value={s}>
              {SHAPE_LABELS[s]}
            </option>
          ))}
        </select>
        <button type="button" title="Move up" disabled={active <= 0} onClick={() => onChange(moveLayer(layers, active, -1, active, solo))}>
          ↑
        </button>
        <button type="button" title="Move down" disabled={active < 0 || active >= layers.length - 1} onClick={() => onChange(moveLayer(layers, active, 1, active, solo))}>
          ↓
        </button>
        <button type="button" title="Duplicate" disabled={!layer} onClick={() => onChange(duplicateLayer(layers, active))}>
          ⧉
        </button>
        <button type="button" title="Delete" disabled={!layer} onClick={() => onChange(removeLayer(layers, active, active, solo))}>
          ✕
        </button>
      </div>

      {layer && (
        <div className="sdf-layers-detail">
          <div className="sdf-layers-field">
            <span className="sdf-layers-label">Name</span>
            <input className="param-text-input" value={layer.name} onChange={(e) => edit({ name: e.target.value })} />
          </div>
          <div className="sdf-layers-field">
            <span className="sdf-layers-label">Shape</span>
            <select value={layer.shape} onChange={(e) => edit({ shape: e.target.value as SdfShapeKind })}>
              {SDF_SHAPES.map((s) => (
                <option key={s} value={s}>
                  {SHAPE_LABELS[s]}
                </option>
              ))}
            </select>
          </div>
          <div className="sdf-layers-field">
            <span className="sdf-layers-label">Operation</span>
            <select value={layer.op} onChange={(e) => edit({ op: e.target.value as SdfTreeOp })}>
              {SDF_TREE_OPS.map((o) => (
                <option key={o} value={o}>
                  {OP_LABELS[o]}
                </option>
              ))}
            </select>
          </div>
          <NumberRow label="Blend" value={layer.blend} step={0.01} min={0} onChange={(v) => edit({ blend: v })} />
          {["sphere", "cylinder", "capsule", "torus", "cone", "roundCone"].includes(layer.shape) && <NumberRow label="Radius" value={layer.radius} step={0.01} min={0} onChange={(v) => edit({ radius: v })} />}
          {["torus", "cone", "roundCone"].includes(layer.shape) && (
            <NumberRow label={layer.shape === "torus" ? "Tube Radius" : "Top Radius"} value={layer.radius2} step={0.01} min={0} onChange={(v) => edit({ radius2: v })} />
          )}
          {["cylinder", "capsule", "cone", "roundCone"].includes(layer.shape) && <NumberRow label="Height" value={layer.height} step={0.01} min={0} onChange={(v) => edit({ height: v })} />}
          {["box", "ellipsoid"].includes(layer.shape) && <VectorRow label="Size" value={layer.size} step={0.01} onChange={(v) => edit({ size: v })} />}
          {["box", "cylinder", "cone"].includes(layer.shape) && <NumberRow label="Rounding" value={layer.round} step={0.005} min={0} onChange={(v) => edit({ round: v })} />}
          <div className="sdf-layers-field">
            <span className="sdf-layers-label">Color</span>
            <ColorPickerInput value={layer.color} onChange={(c) => edit({ color: `#${c.getHexString()}` })} />
            <label className="sdf-layers-check" title="Off: the layer shapes without colouring">
              <input type="checkbox" checked={layer.paint} onChange={(e) => edit({ paint: e.target.checked })} /> Paint
            </label>
          </div>
          <VectorRow label="Location" value={layer.location} step={0.01} onChange={(v) => edit({ location: v })} />
          <VectorRow label="Rotation (°)" value={layer.rotation} step={1} scale={DEG} onChange={(v) => edit({ rotation: v })} />
        </div>
      )}
    </div>
  );
}
