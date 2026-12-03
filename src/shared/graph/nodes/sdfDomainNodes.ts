import * as THREE from "three";
import type { NodeDefinition, NodeInstance, ParamFieldDef } from "../types";
import type { SocketDef } from "../sockets";
import { findFirstMesh } from "../meshRequired";
import { transformSdfTree, type SdfDomainKind, type SdfTree } from "../mesh/sdfTree";
import { degreesInput, primitiveOutputs } from "./object";
import { asVector3 } from "./transform";
import { createTreeStates, emitTree, NEW_NODE_PARAMS, num, PREVIEW_DEFAULTS, PREVIEW_FIELDS, readSdfTreeOrGrid, statuses, statusFields, type Line } from "./sdfTreeNodes";

/*
 * Domain nodes (phase 5 of docs/sdf-csg-plan.md): Mirror, Repeat, Twist,
 * Bend, Shell and Displace wrap the SDF wired in (a tree, or a grid from
 * Mesh to SDF) in one domain of the tree — still analytic, still raymarched
 * or meshed at any resolution, and blendable afterwards in SDF Combine.
 *
 * Each places its effect in the input's own frame: a centre (the mirror's
 * plane, the twist's or bend's origin) and, for the effects that have one,
 * an axis. The input is re-expressed in that frame
 * (the domain node's child), so the effect stays put when the shapes move.
 */

const AXES = ["x", "y", "z"] as const;
type Axis = (typeof AXES)[number];

function axisOf(raw: unknown, fallback: Axis): Axis {
  return (AXES as readonly string[]).includes(String(raw)) ? (raw as Axis) : fallback;
}

/** Turns the domain's `from` axis (its own X or Y) onto `to`. */
function aligning(from: "x" | "y", to: Axis): THREE.Matrix4 {
  const m = new THREE.Matrix4();
  if (from === "y") {
    if (to === "x") m.makeRotationZ(-Math.PI / 2);
    if (to === "z") m.makeRotationX(Math.PI / 2);
  } else {
    if (to === "y") m.makeRotationZ(Math.PI / 2);
    if (to === "z") m.makeRotationY(-Math.PI / 2);
  }
  return m;
}

interface DomainSpec {
  type: string;
  label: string;
  domain: SdfDomainKind;
  /** Value sockets besides the SDF input, each driving the param of the same id. */
  inputs: SocketDef[];
  /** Angle params (stored in radians): their sockets read the wire in degrees, like every angle socket (degreesInput). */
  degrees?: string[];
  defaults: Record<string, unknown>;
  fields: ParamFieldDef[];
  /** The domain's params from the node's resolved values. */
  params: (value: (id: string) => unknown) => number[];
  /** Domain frame → input frame. */
  frame: (value: (id: string) => unknown) => THREE.Matrix4;
}

const CENTER_FIELD: ParamFieldDef = { id: "center", label: "Center", kind: "vector", step: 0.01 };
const AXIS_FIELD = (label: string): ParamFieldDef => ({ id: "axis", label, kind: "select", options: [...AXES], optionLabels: ["X", "Y", "Z"] });

function centered(value: (id: string) => unknown): THREE.Matrix4 {
  const c = asVector3(value("center"), new THREE.Vector3());
  return new THREE.Matrix4().makeTranslation(c.x, c.y, c.z);
}

function makeDomainNode(spec: DomainSpec): NodeDefinition {
  const states = createTreeStates();
  const def: NodeDefinition = {
    type: spec.type,
    label: spec.label,
    category: "volume",
    pure: true,
    sdfSource: true,
    inputs: [{ id: "geometry", label: "SDF", type: "geometry", owns: true, readsSdf: true }, ...spec.inputs],
    outputs: [
      { id: "geometry", label: "SDF", type: "geometry" },
      { id: "matrix", label: "Matrix", type: "matrix" },
    ],
    defaultParams: { ...spec.defaults, ...PREVIEW_DEFAULTS },
    newNodeParams: NEW_NODE_PARAMS,
    paramFields: [],
    dynamicParamFields: (instance: NodeInstance) => [...spec.fields, ...PREVIEW_FIELDS, ...statusFields(instance.id)],
    evaluate: (inputs, params, ctx) => {
      const a = inputs.geometry;
      if (!(a instanceof THREE.Object3D)) {
        statuses.set(ctx.nodeId, [{ text: "Connect an SDF (an SDF node, or a mesh through Mesh to SDF)", warn: false }]);
        return { geometry: null, matrix: new THREE.Matrix4() };
      }
      const child = readSdfTreeOrGrid(a, { base: true });
      const aMesh = findFirstMesh(a);
      if (!child || !aMesh) {
        statuses.set(ctx.nodeId, [{ text: "The input is not an SDF: wire an SDF node, or a mesh through Mesh to SDF", warn: true }]);
        return primitiveOutputs(a);
      }
      const value = (id: string) =>
        spec.degrees?.includes(id)
          ? degreesInput(inputs, params, id, ctx, Number(spec.defaults[id]) || 0)
          : inputs[id] !== undefined && inputs[id] !== null
            ? inputs[id]
            : params[id] ?? spec.defaults[id];
      const frame = spec.frame(value);
      const tree: SdfTree = {
        kind: "domain",
        domain: spec.domain,
        params: spec.params(value),
        matrix: frame.elements,
        child: transformSdfTree(child, frame.clone().invert().elements),
      };
      const notes: Line[] = [];
      return emitTree(states, ctx, params, a, aMesh, tree, notes);
    },
  };
  return def;
}

export const SDF_MIRROR_NODE = makeDomainNode({
  type: "volume/sdf-mirror",
  label: "SDF Mirror",
  domain: "mirror",
  inputs: [{ id: "smooth", label: "Smooth", type: "value" }],
  defaults: { axis: "x", center: new THREE.Vector3(0, 0, 0), smooth: 0 },
  fields: [AXIS_FIELD("Mirror Across"), CENTER_FIELD, { id: "smooth", label: "Seam Smoothing", kind: "number", step: 0.005 }],
  params: (v) => [AXES.indexOf(axisOf(v("axis"), "x")), Math.max(0, num(v("smooth"), 0))],
  frame: centered,
});

export const SDF_REPEAT_NODE = makeDomainNode({
  type: "volume/sdf-repeat",
  label: "SDF Repeat",
  domain: "repeat",
  inputs: [{ id: "spacing", label: "Spacing", type: "vector" }],
  // No centre: repetition folds space around the domain's origin, so the
  // copies spread around the input's own origin (an SDF Shape's centre) —
  // anything off it would fall outside the fold and be cut.
  defaults: { spacing: new THREE.Vector3(1, 0, 0), count: new THREE.Vector3(3, 1, 1) },
  fields: [
    { id: "count", label: "Copies (x, y, z)", kind: "vector", step: 1 },
    { id: "spacing", label: "Spacing", kind: "vector", step: 0.01 },
  ],
  params: (v) => {
    const s = asVector3(v("spacing"), new THREE.Vector3(1, 0, 0));
    const c = asVector3(v("count"), new THREE.Vector3(3, 1, 1));
    const n = (x: number) => Math.max(1, Math.min(64, Math.round(x)));
    return [Math.max(0, s.x), Math.max(0, s.y), Math.max(0, s.z), n(c.x), n(c.y), n(c.z)];
  },
  frame: () => new THREE.Matrix4(),
});

export const SDF_TWIST_NODE = makeDomainNode({
  type: "volume/sdf-twist",
  label: "SDF Twist",
  domain: "twist",
  inputs: [{ id: "angle", label: "Angle", type: "value" }],
  degrees: ["angle"],
  defaults: { axis: "y", center: new THREE.Vector3(0, 0, 0), angle: Math.PI / 2 },
  fields: [AXIS_FIELD("Twist Around"), { id: "angle", label: "Turn per Unit (°)", kind: "number", step: 1, degrees: true }, CENTER_FIELD],
  params: (v) => [num(v("angle"), Math.PI / 2)],
  frame: (v) => centered(v).multiply(aligning("y", axisOf(v("axis"), "y"))),
});

export const SDF_BEND_NODE = makeDomainNode({
  type: "volume/sdf-bend",
  label: "SDF Bend",
  domain: "bend",
  inputs: [{ id: "angle", label: "Angle", type: "value" }],
  degrees: ["angle"],
  defaults: { axis: "x", center: new THREE.Vector3(0, 0, 0), angle: Math.PI / 4 },
  fields: [AXIS_FIELD("Bend Along"), { id: "angle", label: "Bend per Unit (°)", kind: "number", step: 1, degrees: true }, CENTER_FIELD],
  params: (v) => [num(v("angle"), Math.PI / 4)],
  frame: (v) => centered(v).multiply(aligning("x", axisOf(v("axis"), "x"))),
});

export const SDF_SHELL_NODE = makeDomainNode({
  type: "volume/sdf-shell",
  label: "SDF Shell",
  domain: "shell",
  inputs: [{ id: "thickness", label: "Thickness", type: "value" }],
  defaults: { thickness: 0.03 },
  fields: [{ id: "thickness", label: "Thickness", kind: "number", step: 0.005 }],
  params: (v) => [Math.max(0, num(v("thickness"), 0.03))],
  frame: () => new THREE.Matrix4(),
});

export const SDF_DISPLACE_NODE = makeDomainNode({
  type: "volume/sdf-displace",
  label: "SDF Displace",
  domain: "displace",
  inputs: [{ id: "amount", label: "Amount", type: "value" }],
  defaults: { amount: 0.05, frequency: 3, octaves: 3, seed: 0 },
  fields: [
    { id: "amount", label: "Amount", kind: "number", step: 0.005 },
    { id: "frequency", label: "Frequency", kind: "number", step: 0.1 },
    { id: "octaves", label: "Octaves", kind: "number", step: 1 },
    { id: "seed", label: "Seed", kind: "number", step: 1 },
  ],
  params: (v) => [num(v("amount"), 0.05), Math.max(0, num(v("frequency"), 3)), Math.max(1, Math.min(4, Math.round(num(v("octaves"), 3)))), Math.round(num(v("seed"), 0))],
  frame: () => new THREE.Matrix4(),
});

export const SDF_DOMAIN_NODES: NodeDefinition[] = [SDF_MIRROR_NODE, SDF_REPEAT_NODE, SDF_TWIST_NODE, SDF_BEND_NODE, SDF_SHELL_NODE, SDF_DISPLACE_NODE];
