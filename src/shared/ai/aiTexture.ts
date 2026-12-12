/**
 * The AI Texture node's generation job: prompt + style preset → fal.ai →
 * an image stored in the node's `imageData` param (a data URI, so it saves
 * with the project exactly like Texture Paint's canvas).
 *
 * Runs from the node's Generate button (App's onParamAction), never from
 * evaluate — a generation costs money and takes seconds, so it must only
 * happen when asked. Progress and errors go to a per-node status the node
 * shows in its panel.
 */
import * as THREE from "three";
import { copyTextureToCanvas } from "../graph/gpuTexture";
import { getFalKey, runFal, saveGeneratedImage } from "./falImage";
import { buildTexturePrompt } from "./textureStyles";

export const AI_TEXTURE_GENERATE_ACTION = "aiTextureGenerate";
export const AI_TEXTURE_CANCEL_ACTION = "aiTextureCancel";
export const AI_TEXTURE_SAVE_ACTION = "aiTextureSave";

export interface AiTextureModel {
  id: string;
  label: string;
  /** Endpoint for prompt-only generation. */
  textEndpoint: string;
  /** Endpoint used when a Reference texture is wired. */
  editEndpoint: string;
  /** "aspect": takes an aspect_ratio enum; "size": takes an exact image_size. */
  sizing: "aspect" | "size";
}

export const AI_TEXTURE_MODELS: AiTextureModel[] = [
  { id: "nano-banana", label: "Nano Banana", textEndpoint: "fal-ai/nano-banana", editEndpoint: "fal-ai/nano-banana/edit", sizing: "aspect" },
  { id: "flux-dev", label: "FLUX.1 [dev]", textEndpoint: "fal-ai/flux/dev", editEndpoint: "fal-ai/flux-general/image-to-image", sizing: "size" },
  { id: "flux-schnell", label: "FLUX.1 [schnell] (fast)", textEndpoint: "fal-ai/flux/schnell", editEndpoint: "fal-ai/flux-general/image-to-image", sizing: "size" },
];

export const AI_TEXTURE_ASPECTS = ["1:1", "4:3", "3:4", "16:9", "9:16", "3:2", "2:3"] as const;

export function findAiTextureModel(id: string): AiTextureModel {
  return AI_TEXTURE_MODELS.find((m) => m.id === id) ?? AI_TEXTURE_MODELS[0];
}

/** Pixel size for an aspect at a given long side, both multiples of 16. */
export function aspectSize(aspect: string, longSide: number): { width: number; height: number } {
  const [a, b] = aspect.split(":").map(Number);
  const ratio = a > 0 && b > 0 ? a / b : 1;
  const r16 = (v: number) => Math.max(256, Math.round(v / 16) * 16);
  return ratio >= 1 ? { width: r16(longSide), height: r16(longSide / ratio) } : { width: r16(longSide * ratio), height: r16(longSide) };
}

export interface AiTextureRequestArgs {
  prompt: string;
  style: string;
  tileable: boolean;
  model: string;
  aspect: string;
  resolution: number;
  /** Negative = random. */
  seed: number;
  /** Data URI of the wired Reference texture, or null. */
  referenceUrl: string | null;
  /** How far the result may drift from the reference (FLUX only). */
  referenceStrength: number;
}

export function buildAiTextureRequest(args: AiTextureRequestArgs): { endpoint: string; input: Record<string, unknown> } {
  const model = findAiTextureModel(args.model);
  const prompt = buildTexturePrompt(args.prompt, args.style, args.tileable);
  const seed = args.seed >= 0 ? { seed: Math.floor(args.seed) } : {};
  const aspect = (AI_TEXTURE_ASPECTS as readonly string[]).includes(args.aspect) ? args.aspect : "1:1";

  if (model.sizing === "aspect") {
    return args.referenceUrl
      ? { endpoint: model.editEndpoint, input: { prompt, image_urls: [args.referenceUrl], aspect_ratio: aspect, num_images: 1, ...seed } }
      : { endpoint: model.textEndpoint, input: { prompt, aspect_ratio: aspect, num_images: 1, ...seed } };
  }
  const image_size = aspectSize(aspect, args.resolution);
  return args.referenceUrl
    ? {
        endpoint: model.editEndpoint,
        input: { prompt, image_url: args.referenceUrl, strength: args.referenceStrength, image_size, num_images: 1, ...seed },
      }
    : { endpoint: model.textEndpoint, input: { prompt, image_size, num_images: 1, ...seed } };
}

/**
 * Makes an image tile: a copy shifted by half a period has continuous edges
 * (they were the original's middle), so it is used near the borders and
 * the original in the centre, crossfaded with a soft box mask. The shifted
 * copy's own seam, now in the middle, stays hidden under the original.
 * `blend` is the crossfade width as a fraction of each half (0–1).
 */
export function makeSeamless(src: Uint8ClampedArray, w: number, h: number, blend = 0.5): Uint8ClampedArray {
  const out = new Uint8ClampedArray(src.length);
  const hw = w / 2;
  const hh = h / 2;
  const fade = Math.max(0.01, Math.min(1, blend));
  const ramp = (d: number) => {
    // d: 0 at the edge, 1 at the centre.
    const t = Math.min(1, d / fade);
    return t * t * (3 - 2 * t);
  };
  for (let y = 0; y < h; y++) {
    const dy = 1 - Math.abs(y + 0.5 - hh) / hh;
    const sy = (y + Math.floor(hh)) % h;
    for (let x = 0; x < w; x++) {
      const dx = 1 - Math.abs(x + 0.5 - hw) / hw;
      const m = Math.min(ramp(dx), ramp(dy));
      const sx = (x + Math.floor(hw)) % w;
      const i = (y * w + x) * 4;
      const j = (sy * w + sx) * 4;
      for (let c = 0; c < 4; c++) out[i + c] = src[i + c] * m + src[j + c] * (1 - m);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

export interface AiTextureStatus {
  state: "running" | "error" | "done";
  message: string;
}

const statuses = new Map<string, AiTextureStatus>();
const running = new Map<string, AbortController>();

export function aiTextureStatus(nodeId: string): AiTextureStatus | undefined {
  return statuses.get(nodeId);
}

export function cancelAiTexture(nodeId: string): void {
  running.get(nodeId)?.abort();
}

// ---------------------------------------------------------------------------
// Job
// ---------------------------------------------------------------------------

function textureToDataUrl(texture: THREE.Texture, maxSide = 1024): string | null {
  const full = document.createElement("canvas");
  if (!copyTextureToCanvas(texture, full) || full.width === 0 || full.height === 0) return null;
  const k = Math.min(1, maxSide / Math.max(full.width, full.height));
  const out = document.createElement("canvas");
  out.width = Math.max(1, Math.round(full.width * k));
  out.height = Math.max(1, Math.round(full.height * k));
  const ctx = out.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(full, 0, 0, out.width, out.height);
  return out.toDataURL("image/png");
}

async function downloadToDataUrl(url: string, tileable: boolean, signal: AbortSignal): Promise<{ dataUrl: string; width: number; height: number }> {
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`Could not download the image (${res.status}).`);
  const bitmap = await createImageBitmap(await res.blob());
  const c = document.createElement("canvas");
  c.width = bitmap.width;
  c.height = bitmap.height;
  const ctx = c.getContext("2d");
  if (!ctx) throw new Error("Canvas unavailable.");
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  if (tileable) {
    const img = ctx.getImageData(0, 0, c.width, c.height);
    img.data.set(makeSeamless(img.data, c.width, c.height));
    ctx.putImageData(img, 0, 0);
  }
  // JPEG keeps a 1024² texture around a few hundred KB inside the project file.
  return { dataUrl: c.toDataURL("image/jpeg", 0.92), width: c.width, height: c.height };
}

export interface GenerateAiTextureOptions {
  nodeId: string;
  params: Record<string, unknown>;
  reference: THREE.Texture | null;
  /** Writes the result into the node (one undoable param change). */
  onImage: (dataUrl: string) => void;
  /** Re-renders whatever shows the status. */
  onStatus?: () => void;
}

export async function generateAiTexture(opts: GenerateAiTextureOptions): Promise<void> {
  const { nodeId, params } = opts;
  const setStatus = (s: AiTextureStatus) => {
    statuses.set(nodeId, s);
    opts.onStatus?.();
  };
  if (running.has(nodeId)) return;
  const apiKey = getFalKey();
  if (!apiKey) {
    setStatus({ state: "error", message: "No fal.ai API key — add one in Preferences → AI." });
    return;
  }
  const subject = String(params.prompt ?? "").trim();
  if (!subject) {
    setStatus({ state: "error", message: "Write a prompt first." });
    return;
  }

  const ctrl = new AbortController();
  running.set(nodeId, ctrl);
  try {
    let referenceUrl: string | null = null;
    if (opts.reference) {
      referenceUrl = textureToDataUrl(opts.reference);
      if (!referenceUrl) throw new Error("The Reference texture could not be read.");
    }
    const tileable = params.tileable !== false && params.tileable !== 0;
    const { endpoint, input } = buildAiTextureRequest({
      prompt: subject,
      style: String(params.style ?? "none"),
      tileable,
      model: String(params.model ?? ""),
      aspect: String(params.aspect ?? "1:1"),
      resolution: Number(params.resolution) || 1024,
      seed: Number.isFinite(Number(params.seed)) ? Number(params.seed) : -1,
      referenceUrl,
      referenceStrength: Math.max(0.05, Math.min(1, Number(params.referenceStrength) || 0.75)),
    });
    const t0 = performance.now();
    const images = await runFal({
      apiKey,
      modelId: endpoint,
      input,
      signal: ctrl.signal,
      onStatus: (s, pos) =>
        setStatus({
          state: "running",
          message:
            s === "SUBMITTING" ? "Sending…" : s === "IN_QUEUE" ? `In queue${pos ? ` (position ${pos})` : ""}…` : s === "IN_PROGRESS" ? "Generating…" : "Fetching result…",
        }),
    });
    const { dataUrl, width, height } = await downloadToDataUrl(images[0].url, tileable, ctrl.signal);
    opts.onImage(dataUrl);
    setStatus({ state: "done", message: `Generated ${width}×${height} in ${((performance.now() - t0) / 1000).toFixed(1)} s` });
  } catch (e) {
    const err = e as Error;
    setStatus(err.name === "AbortError" ? { state: "done", message: "Cancelled." } : { state: "error", message: err.message || String(e) });
  } finally {
    running.delete(nodeId);
  }
}

/** File name from the prompt: "Mossy cobblestones, wet!" → "ai_texture_mossy_cobblestones_wet". */
export function aiTextureFileName(prompt: string): string {
  const slug = prompt
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40)
    .replace(/_+$/, "");
  return slug ? `ai_texture_${slug}` : "ai_texture";
}

/** Saves the node's current image (native save dialog in the app, a download in the browser). */
export async function saveAiTexture(nodeId: string, params: Record<string, unknown>, onStatus?: () => void): Promise<void> {
  const dataUrl = String(params.imageData ?? "");
  const setStatus = (s: AiTextureStatus) => {
    statuses.set(nodeId, s);
    onStatus?.();
  };
  if (!dataUrl) {
    setStatus({ state: "error", message: "Nothing to save yet — press Generate first." });
    return;
  }
  try {
    const name = await saveGeneratedImage(dataUrl, aiTextureFileName(String(params.prompt ?? "")));
    if (name) setStatus({ state: "done", message: `Saved ${name}` });
  } catch (e) {
    setStatus({ state: "error", message: (e as Error).message || String(e) });
  }
}
