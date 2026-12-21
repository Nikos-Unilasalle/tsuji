import * as THREE from "three";
import { NodeDefinition, ParamFieldDef } from "../types";
import { createNodeCache } from "../nodeCaches";
import { setTextureUv } from "../textureUv";
import { TEXTURE_STYLES } from "../../ai/textureStyles";
import {
  AI_TEXTURE_ASPECTS,
  AI_TEXTURE_CANCEL_ACTION,
  AI_TEXTURE_GENERATE_ACTION,
  AI_TEXTURE_MODELS,
  AI_TEXTURE_SAVE_ACTION,
  aiTextureStatus,
} from "../../ai/aiTexture";

interface AiTextureState {
  texture: THREE.Texture;
  image?: HTMLImageElement;
  loadedUrl?: string;
  aspectRatio: number;
  lastSig?: string;
}

// No delete-node cleanup beyond what createNodeCache does (known gap shared by every cached node).
const cache = createNodeCache<AiTextureState>((s) => s.texture.dispose());

/**
 * Shown until something is generated. A texture with no image at all, once
 * flagged for upload, throws inside three's renderer and blanks every view.
 */
function placeholderImage(): HTMLCanvasElement | null {
  if (typeof document === "undefined") return null;
  const c = document.createElement("canvas");
  c.width = 2;
  c.height = 2;
  const ctx = c.getContext("2d");
  if (ctx) {
    ctx.fillStyle = "#808080";
    ctx.fillRect(0, 0, 2, 2);
  }
  return c;
}

function getState(nodeId: string): AiTextureState {
  let s = cache.get(nodeId);
  if (!s) {
    const texture = new THREE.Texture();
    texture.colorSpace = THREE.SRGBColorSpace;
    const placeholder = placeholderImage();
    if (placeholder) {
      texture.image = placeholder;
      texture.needsUpdate = true;
    }
    s = { texture, aspectRatio: 1 };
    cache.set(nodeId, s);
  }
  return s;
}

const WRAP: Record<string, THREE.Wrapping> = {
  repeat: THREE.RepeatWrapping,
  clamp: THREE.ClampToEdgeWrapping,
  mirror: THREE.MirroredRepeatWrapping,
};

function statusFields(nodeId: string): ParamFieldDef[] {
  const status = aiTextureStatus(nodeId);
  if (!status) return [];
  const fields: ParamFieldDef[] = [
    {
      id: "_status",
      label: (status.state === "error" ? "⚠ " : "") + status.message,
      kind: "note",
      ...(status.state === "error" ? { tone: "warn" as const } : {}),
      group: "Generate",
    },
  ];
  if (status.state === "running") fields.push({ id: "cancelButton", label: "Cancel", kind: "button", action: AI_TEXTURE_CANCEL_ACTION, group: "Generate" });
  return fields;
}

export const AI_TEXTURE_NODE: NodeDefinition = {
  type: "texture/ai",
  label: "AI Texture",
  category: "texture",
  description:
    "Generates a texture from a prompt with fal.ai (key in Preferences → AI). A style preset sets the look; Tileable makes it repeat without seams. Wire a Reference texture to reinterpret it instead of starting from nothing. Press Generate — the image is saved with the project.",
  inputs: [
    { id: "reference", label: "Reference", type: "texture" },
    { id: "uvScale", label: "UV Scale", type: "vector" },
    { id: "uvOffset", label: "UV Offset", type: "vector" },
  ],
  outputs: [
    { id: "texture", label: "Texture", type: "texture" },
    { id: "aspectRatio", label: "Aspect Ratio", type: "value" },
  ],
  reset: { params: ["imageData"] },
  defaultParams: {
    prompt: "",
    style: "none",
    tileable: true,
    model: AI_TEXTURE_MODELS[0].id,
    aspect: "1:1",
    resolution: 1024,
    seed: -1,
    referenceStrength: 0.75,
    wrapS: "repeat",
    wrapT: "repeat",
    imageData: "",
  },
  dynamicParamFields: (instance) => [
    { id: "prompt", label: "Prompt", kind: "text", multiline: true, group: "Generate" },
    {
      id: "style",
      label: "Style",
      kind: "select",
      options: TEXTURE_STYLES.map((s) => s.id),
      optionLabels: TEXTURE_STYLES.map((s) => (s.group === "—" ? s.label : `${s.group} · ${s.label}`)),
      group: "Generate",
    },
    { id: "tileable", label: "Tileable (seamless)", kind: "boolean", group: "Generate" },
    { id: "generateButton", label: "Generate", kind: "button", action: AI_TEXTURE_GENERATE_ACTION, group: "Generate" },
    ...(instance.params.imageData
      ? [{ id: "saveButton", label: "Save Texture…", kind: "button" as const, action: AI_TEXTURE_SAVE_ACTION, group: "Generate" }]
      : []),
    ...statusFields(instance.id),
    {
      id: "model",
      label: "Model",
      kind: "select",
      options: AI_TEXTURE_MODELS.map((m) => m.id),
      optionLabels: AI_TEXTURE_MODELS.map((m) => m.label),
      group: "Model",
    },
    { id: "aspect", label: "Aspect", kind: "select", options: [...AI_TEXTURE_ASPECTS], group: "Model" },
    {
      id: "resolution",
      label: "Resolution (FLUX)",
      kind: "select",
      options: ["512", "768", "1024", "1536"],
      group: "Model",
    },
    { id: "seed", label: "Seed (-1 = random)", kind: "number", step: 1, group: "Model" },
    { id: "referenceStrength", label: "Reference Strength (FLUX)", kind: "number", step: 0.05, group: "Model" },
    { id: "wrapS", label: "Wrap S", kind: "select", options: ["repeat", "clamp", "mirror"], group: "Texture" },
    { id: "wrapT", label: "Wrap T", kind: "select", options: ["repeat", "clamp", "mirror"], group: "Texture" },
  ],
  evaluate: (inputs, params, ctx) => {
    const state = getState(ctx.nodeId);
    const texture = state.texture;
    const dataUrl = String(params.imageData ?? "");

    if (dataUrl !== state.loadedUrl) {
      state.loadedUrl = dataUrl;
      if (!dataUrl) {
        state.image = undefined;
        state.aspectRatio = 1;
        const placeholder = placeholderImage();
        if (placeholder) {
          texture.dispose();
          texture.image = placeholder;
          texture.needsUpdate = true;
        }
      } else if (typeof Image !== "undefined") {
        const img = new Image();
        state.image = img;
        img.onload = () => {
          if (state.image !== img) return;
          // three allocates GPU texture storage at a fixed size; a new image of
          // another size is only uploaded into a freshly allocated one.
          texture.dispose();
          texture.image = img;
          state.aspectRatio = img.naturalHeight > 0 ? img.naturalWidth / img.naturalHeight : 1;
          texture.needsUpdate = true;
        };
        img.src = dataUrl;
      }
    }

    const wrapS = WRAP[String(params.wrapS || "repeat")] ?? THREE.RepeatWrapping;
    const wrapT = WRAP[String(params.wrapT || "repeat")] ?? THREE.RepeatWrapping;
    const uvScale = inputs.uvScale instanceof THREE.Vector3 ? inputs.uvScale : null;
    const uvOffset = inputs.uvOffset instanceof THREE.Vector3 ? inputs.uvOffset : null;
    const sig = [wrapS, wrapT, uvScale?.toArray().join(",") ?? "", uvOffset?.toArray().join(",") ?? ""].join("|");
    if (sig !== state.lastSig) {
      state.lastSig = sig;
      texture.wrapS = wrapS;
      texture.wrapT = wrapT;
      setTextureUv(texture, uvScale ? uvScale.x : 1, uvScale ? uvScale.y : 1, uvOffset ? uvOffset.x : 0, uvOffset ? uvOffset.y : 0);
      if (texture.image) texture.needsUpdate = true;
    }

    return { texture, aspectRatio: state.aspectRatio };
  },
};
