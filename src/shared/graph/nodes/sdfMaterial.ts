import * as THREE from "three";
import { materialParamsFromValue } from "./object";
import type { ParamFieldDef } from "../types";

/*
 * A Material wired into an SDF node (SDF Shape, SDF Stack, SDF Combine).
 *
 * The node never draws with the wired material itself: raymarching patches
 * the material it draws with (raymarchMaterial.ts), and a Material node's
 * output may dress any number of other objects. So the node keeps its own
 * material in a slot, matching what is wired: a Standard / Physical / Basic
 * material set from the Material node's values, or a copy of a custom one
 * (Toon, a shader...) refreshed from it on every evaluation.
 *
 * The shapes' colours still tint it (they multiply the material's colour,
 * meshed or raymarched) unless the node's "Tint with shape colours" is off.
 */

export const SDF_MATERIAL_INPUT = { id: "material", label: "Material", type: "material" as const };

export const SDF_MATERIAL_DEFAULTS = { materialTint: true };

export const SDF_MATERIAL_FIELDS: ParamFieldDef[] = [
  {
    id: "materialTint",
    label: "Tint with shape colours (with a Material wired)",
    kind: "boolean",
    group: "Surface",
  },
];

export interface SdfMaterialSlot {
  material?: THREE.Material;
  /** What the slot's material was made for: a custom material wired, or a kind built from values. */
  source?: THREE.Material;
  kind?: "standard" | "physical" | "basic" | "custom";
  /** The custom source's version when last copied: a change in its shader defines needs a recompile here too. */
  version?: number;
}

export interface WiredSdfMaterial {
  material: THREE.Material;
  /** False for a material the raymarch patch can't go into (a raw shader): the node shows its mesh instead. */
  raymarch: boolean;
}

export function disposeSdfMaterialSlot(slot: SdfMaterialSlot): void {
  slot.material?.dispose();
  slot.material = undefined;
  slot.source = undefined;
  slot.kind = undefined;
  slot.version = undefined;
}

/** Whether the node should show shape colours over its material. */
export function sdfMaterialTints(params: Record<string, unknown>): boolean {
  return params.materialTint === undefined ? true : Boolean(params.materialTint);
}

/**
 * The material the node draws with for what is wired into its Material
 * input, or null when nothing usable is (the node then uses its own default).
 * `slot` is the node's: the material returned is always the slot's own.
 */
export function wiredSdfMaterial(slot: SdfMaterialSlot, value: unknown): WiredSdfMaterial | null {
  const p = materialParamsFromValue(value);
  if (!p) {
    disposeSdfMaterialSlot(slot);
    return null;
  }

  if (p.customMaterial) {
    const source = p.customMaterial;
    if (!slot.material || slot.source !== source || slot.kind !== "custom") {
      disposeSdfMaterialSlot(slot);
      slot.material = source.clone();
      slot.source = source;
      slot.kind = "custom";
      slot.version = source.version;
    } else {
      // Refreshed from the source in place, keeping what the node sets on its own copy.
      const own = slot.material;
      const keep = { side: own.side, shadowSide: own.shadowSide, vertexColors: own.vertexColors, onBeforeCompile: own.onBeforeCompile, customProgramCacheKey: own.customProgramCacheKey };
      own.copy(source);
      Object.assign(own, keep);
      if (slot.version !== source.version) {
        slot.version = source.version;
        own.needsUpdate = true;
      }
    }
    // Shared uniforms: whatever animates the source (time, a texture swap) animates the copy.
    if (slot.material instanceof THREE.ShaderMaterial && source instanceof THREE.ShaderMaterial) {
      slot.material.uniforms = source.uniforms;
    }
    return { material: slot.material, raymarch: !(slot.material instanceof THREE.ShaderMaterial) };
  }

  const kind = p.shadeless ? "basic" : p.transmission > 0 ? "physical" : "standard";
  if (!slot.material || slot.kind !== kind) {
    disposeSdfMaterialSlot(slot);
    slot.material =
      kind === "basic" ? new THREE.MeshBasicMaterial() : kind === "physical" ? new THREE.MeshPhysicalMaterial() : new THREE.MeshStandardMaterial();
    slot.kind = kind;
  }
  const m = slot.material as THREE.MeshStandardMaterial & Partial<THREE.MeshPhysicalMaterial>;
  m.color.copy(p.color);
  m.wireframe = p.wireframe;
  m.opacity = p.opacity;
  const transparent = p.opacity < 0.999;
  if (m.transparent !== transparent) {
    m.transparent = transparent;
    m.needsUpdate = true;
  }
  if (kind !== "basic") {
    m.roughness = p.roughness;
    m.metalness = p.metalness;
    m.emissive.copy(p.emissive);
    m.emissiveIntensity = p.emissiveIntensity;
  }
  if (kind === "physical") {
    m.transmission = p.transmission;
    m.thickness = p.thickness;
  }
  return { material: m, raymarch: true };
}
