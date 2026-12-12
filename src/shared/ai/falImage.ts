/**
 * AI Render — image-to-image through fal.ai's queue API.
 *
 * The user's fal key lives in localStorage next to the other `tsuji_pref_*`
 * preferences (see PreferencesModal's "AI" tab) and is sent straight from the
 * webview to queue.fal.run, which answers CORS for both the dev server and
 * the Tauri origin — no Rust proxy needed.
 *
 * Flow: capture a view pane's WebGL canvas (captureView) → POST it as a data
 * URI with the prompt → poll the request's status_url → GET its response_url.
 */
import { save as dialogSave } from "@tauri-apps/plugin-dialog";
import { writeFile } from "@tauri-apps/plugin-fs";
import { isTauri } from "../isTauri";

export const FAL_KEY_STORAGE = "tsuji_pref_fal_api_key";
export const FAL_MODEL_STORAGE = "tsuji_pref_fal_model";

export interface FalModelPreset {
  id: string;
  label: string;
  hint: string;
  /** Whether the model reads `strength` (how far it may drift from the capture). */
  usesStrength: boolean;
  buildInput: (args: { prompt: string; imageUrl: string; strength: number }) => Record<string, unknown>;
}

export const FAL_MODEL_PRESETS: FalModelPreset[] = [
  {
    id: "fal-ai/nano-banana/edit",
    label: "Nano Banana Edit",
    hint: "Instruction-based editing: reinterprets and completes the view from a description.",
    usesStrength: false,
    buildInput: ({ prompt, imageUrl }) => ({ prompt, image_urls: [imageUrl], num_images: 1 }),
  },
  {
    id: "fal-ai/flux-pro/kontext",
    label: "FLUX.1 Kontext [pro]",
    hint: "Context-aware editing that keeps the composition and layout of the view.",
    usesStrength: false,
    buildInput: ({ prompt, imageUrl }) => ({ prompt, image_url: imageUrl, num_images: 1 }),
  },
  {
    id: "fal-ai/flux/dev/image-to-image",
    label: "FLUX.1 [dev] image-to-image",
    hint: "Classic img2img: Strength sets how far the result may drift from the capture.",
    usesStrength: true,
    buildInput: ({ prompt, imageUrl, strength }) => ({
      prompt,
      image_url: imageUrl,
      strength,
      num_images: 1,
    }),
  },
];

export const DEFAULT_FAL_MODEL = FAL_MODEL_PRESETS[0].id;

export function findFalPreset(modelId: string): FalModelPreset | undefined {
  return FAL_MODEL_PRESETS.find((p) => p.id === modelId);
}

/** Input body for any endpoint — an unknown (custom) one gets both image field spellings. */
export function buildFalInput(modelId: string, prompt: string, imageUrl: string, strength: number): Record<string, unknown> {
  const preset = findFalPreset(modelId);
  if (preset) return preset.buildInput({ prompt, imageUrl, strength });
  return { prompt, image_url: imageUrl, image_urls: [imageUrl], num_images: 1 };
}

export function getFalKey(): string {
  try {
    return localStorage.getItem(FAL_KEY_STORAGE)?.trim() ?? "";
  } catch {
    return "";
  }
}

export function setFalKey(key: string): void {
  const trimmed = key.trim();
  if (trimmed) localStorage.setItem(FAL_KEY_STORAGE, trimmed);
  else localStorage.removeItem(FAL_KEY_STORAGE);
}

export function getFalModel(): string {
  try {
    return localStorage.getItem(FAL_MODEL_STORAGE)?.trim() || DEFAULT_FAL_MODEL;
  } catch {
    return DEFAULT_FAL_MODEL;
  }
}

export function setFalModel(modelId: string): void {
  const trimmed = modelId.trim();
  if (trimmed && trimmed !== DEFAULT_FAL_MODEL) localStorage.setItem(FAL_MODEL_STORAGE, trimmed);
  else localStorage.removeItem(FAL_MODEL_STORAGE);
}

// ---------------------------------------------------------------------------
// Capture
// ---------------------------------------------------------------------------

export type CaptureViewKind = "3d" | "camera";

function visiblePaneCanvas(kind: CaptureViewKind): HTMLCanvasElement | null {
  const panes = Array.from(document.querySelectorAll<HTMLElement>(`[data-tsuji-view="${kind}"]`));
  for (const pane of panes) {
    const canvas = pane.querySelector<HTMLCanvasElement>("canvas[data-tsuji-viewport-canvas]");
    if (canvas && canvas.getClientRects().length > 0 && canvas.width > 0 && canvas.height > 0) return canvas;
  }
  return null;
}

/** Which of the two views are on screen right now. */
export function availableViews(): CaptureViewKind[] {
  return (["camera", "3d"] as const).filter((k) => visiblePaneCanvas(k) !== null);
}

/** Fits (w, h) inside a `maxSide` square, never upscaling. */
export function fitSize(w: number, h: number, maxSide: number): { width: number; height: number } {
  const s = Math.min(1, maxSide / Math.max(w, h));
  return { width: Math.max(1, Math.round(w * s)), height: Math.max(1, Math.round(h * s)) };
}

/**
 * Source rect (canvas px, top-left origin) of the frame actually drawn, from
 * the `data-tsuji-frame` tag Viewport sets when the camera view is
 * letterboxed: "x,y,w,h,paneW,paneH" in CSS px with GL's bottom-left origin.
 * No/invalid tag → the whole canvas.
 */
export function frameCrop(tag: string | undefined, canvasW: number, canvasH: number): { sx: number; sy: number; sw: number; sh: number } {
  const full = { sx: 0, sy: 0, sw: canvasW, sh: canvasH };
  const v = (tag ?? "").split(",").map(Number);
  if (v.length !== 6 || v.some((n) => !Number.isFinite(n))) return full;
  const [x, y, w, h, paneW, paneH] = v;
  if (w <= 0 || h <= 0 || paneW <= 0 || paneH <= 0) return full;
  const kx = canvasW / paneW;
  const ky = canvasH / paneH;
  const sx = Math.max(0, Math.round(x * kx));
  const sy = Math.max(0, Math.round((paneH - y - h) * ky));
  const sw = Math.min(canvasW - sx, Math.round(w * kx));
  const sh = Math.min(canvasH - sy, Math.round(h * ky));
  return sw > 0 && sh > 0 ? { sx, sy, sw, sh } : full;
}

/**
 * Snapshot of the view pane as a JPEG data URI, downscaled so the request
 * stays small. The renderer keeps `preserveDrawingBuffer`, so the last drawn
 * frame is readable at any time.
 */
export function captureView(kind: CaptureViewKind, maxSide = 1280): string | null {
  const src = visiblePaneCanvas(kind);
  if (!src) return null;
  const crop = frameCrop(src.dataset.tsujiFrame, src.width, src.height);
  const { width, height } = fitSize(crop.sw, crop.sh, maxSide);
  const out = document.createElement("canvas");
  out.width = width;
  out.height = height;
  const ctx = out.getContext("2d");
  if (!ctx) return null;
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(src, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, width, height);
  return out.toDataURL("image/jpeg", 0.92);
}

// ---------------------------------------------------------------------------
// Queue API
// ---------------------------------------------------------------------------

export type FalStatus = "SUBMITTING" | "IN_QUEUE" | "IN_PROGRESS" | "COMPLETED";

export interface FalRunOptions {
  apiKey: string;
  modelId: string;
  input: Record<string, unknown>;
  signal?: AbortSignal;
  onStatus?: (status: FalStatus, queuePosition?: number) => void;
  /** ms between status polls. */
  pollInterval?: number;
  fetchImpl?: typeof fetch;
}

export interface FalImageResult {
  url: string;
  width?: number;
  height?: number;
}

const QUEUE_BASE = "https://queue.fal.run";

async function readError(res: Response): Promise<string> {
  let detail = "";
  try {
    const text = await res.text();
    try {
      const json = JSON.parse(text) as { detail?: unknown; error?: unknown; message?: unknown };
      const d = json.detail ?? json.error ?? json.message;
      detail = typeof d === "string" ? d : d ? JSON.stringify(d) : text;
    } catch {
      detail = text;
    }
  } catch {
    /* body unreadable */
  }
  if (res.status === 401 || res.status === 403) return `fal.ai rejected the API key (${res.status}). Check it in Preferences → AI.`;
  return `fal.ai error ${res.status}${detail ? `: ${detail.slice(0, 300)}` : ""}`;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException("Aborted", "AbortError"));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        reject(new DOMException("Aborted", "AbortError"));
      },
      { once: true },
    );
  });
}

/** Pulls the image list out of a model's output, whatever shape of the two fal uses. */
export function extractImages(output: unknown): FalImageResult[] {
  const o = output as { images?: unknown; image?: unknown } | null;
  const raw = Array.isArray(o?.images) ? o!.images : o?.image ? [o.image] : [];
  return (raw as Array<{ url?: unknown; width?: unknown; height?: unknown }>)
    .filter((img) => img && typeof img.url === "string")
    .map((img) => ({
      url: img.url as string,
      width: typeof img.width === "number" ? img.width : undefined,
      height: typeof img.height === "number" ? img.height : undefined,
    }));
}

export async function runFal(opts: FalRunOptions): Promise<FalImageResult[]> {
  const { apiKey, modelId, input, signal, onStatus, pollInterval = 1000 } = opts;
  const doFetch = opts.fetchImpl ?? fetch;
  if (!apiKey) throw new Error("No fal.ai API key. Add one in Preferences → AI.");
  const headers = { Authorization: `Key ${apiKey}` };

  onStatus?.("SUBMITTING");
  const submit = await doFetch(`${QUEUE_BASE}/${modelId.replace(/^\/+|\/+$/g, "")}`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(input),
    signal,
  });
  if (!submit.ok) throw new Error(await readError(submit));
  const queued = (await submit.json()) as { request_id?: string; status_url?: string; response_url?: string; cancel_url?: string };
  if (!queued.status_url || !queued.response_url) throw new Error("fal.ai returned no request to follow.");

  const cancel = () => {
    if (queued.cancel_url) void doFetch(queued.cancel_url, { method: "PUT", headers }).catch(() => {});
  };
  signal?.addEventListener("abort", cancel, { once: true });

  try {
    for (;;) {
      const res = await doFetch(queued.status_url, { headers, signal });
      if (!res.ok) throw new Error(await readError(res));
      const st = (await res.json()) as { status?: string; queue_position?: number; error?: unknown };
      if (st.status === "COMPLETED") {
        onStatus?.("COMPLETED");
        if (st.error) throw new Error(`fal.ai: ${typeof st.error === "string" ? st.error : JSON.stringify(st.error)}`);
        break;
      }
      onStatus?.(st.status === "IN_PROGRESS" ? "IN_PROGRESS" : "IN_QUEUE", st.queue_position);
      await sleep(pollInterval, signal);
    }

    const out = await doFetch(queued.response_url, { headers, signal });
    if (!out.ok) throw new Error(await readError(out));
    const images = extractImages(await out.json());
    if (images.length === 0) throw new Error("fal.ai finished but returned no image.");
    return images;
  } finally {
    signal?.removeEventListener("abort", cancel);
  }
}

// ---------------------------------------------------------------------------
// Saving
// ---------------------------------------------------------------------------

function extensionFor(contentType: string): string {
  if (contentType.includes("png")) return "png";
  if (contentType.includes("webp")) return "webp";
  return "jpg";
}

/** Downloads a generated image and saves it (native dialog in Tauri, browser download otherwise). Returns the file name, or null if cancelled. */
export async function saveGeneratedImage(url: string, baseName = "tsuji_ai_render"): Promise<string | null> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not download the image (${res.status}).`);
  const blob = await res.blob();
  const ext = extensionFor(blob.type || url);
  const suggested = `${baseName}.${ext}`;

  if (!isTauri()) {
    const objectUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = objectUrl;
    a.download = suggested;
    a.click();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
    return suggested;
  }

  const filePath = await dialogSave({
    defaultPath: suggested,
    filters: [{ name: "Image", extensions: [ext] }],
  });
  if (!filePath) return null;
  await writeFile(filePath, new Uint8Array(await blob.arrayBuffer()));
  const parts = filePath.split(/[\/\\]/);
  return parts[parts.length - 1] || suggested;
}
