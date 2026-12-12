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
import { depthSourceFor, renderSceneDepth } from "./depthCapture";
import { edgeMap } from "./edges";

export const FAL_KEY_STORAGE = "tsuji_pref_fal_api_key";
export const FAL_MODEL_STORAGE = "tsuji_pref_fal_model";

/** Everything a preset may put in its request. */
export interface FalInputArgs {
  prompt: string;
  /** The captured view (JPEG data URI). */
  imageUrl: string;
  /** Scene depth from the same camera, same size (PNG data URI) — null when the pane can't render one. */
  depthUrl: string | null;
  /** Contours of the capture + depth silhouettes, same size (PNG data URI) — null if unavailable. */
  edgesUrl: string | null;
  /** img2img: how far the result may drift from the capture (0–1). */
  strength: number;
  /** ControlNet: how tightly the result follows the structure (0–1). */
  structure: number;
  /** Exact output size — the capture's, so the result lines up with the view. */
  width: number;
  height: number;
}

export interface FalModelPreset {
  id: string;
  label: string;
  hint: string;
  /** Output keeps the view's framing: same size, same geometry in the same place. */
  aligned: boolean;
  usesStrength: boolean;
  usesStructure: boolean;
  buildInput: (args: FalInputArgs) => Record<string, unknown>;
}

/** Hugging Face path of the FLUX ControlNet Union fal loads for the depth-locked preset. */
export const FLUX_CONTROLNET_UNION = "InstantX/FLUX.1-dev-Controlnet-Union";

/**
 * Presets, measured against real fal.ai runs on a Camera-view capture (Dec 2026):
 * - FLUX + ControlNet Union in "depth" mode fed our own rendered depth keeps
 *   every silhouette in place while repainting the scene — the superposable one.
 * - FLUX img2img alone stays aligned only at moderate strength.
 * - Z-Image Turbo ControlNet ignored the structure (a different, bigger subject
 *   every time) and `fal-ai/flux-lora-depth` is gone (410), so neither is offered.
 * Note: `control_mode` names what the control image *is* — it does not
 * preprocess it, so only a real depth map may go in as "depth".
 */
export const FAL_MODEL_PRESETS: FalModelPreset[] = [
  {
    id: "fal-ai/flux-general/image-to-image#depth",
    label: "FLUX.1 [dev] · Depth lock",
    hint: "Repaints the view from your prompt while a ControlNet holds it to the scene's real depth, rendered from the view's camera: every object stays in place. Strength sets how much is reinvented, Structure how tightly the depth is followed.",
    aligned: true,
    usesStrength: true,
    usesStructure: true,
    buildInput: ({ prompt, imageUrl, depthUrl, edgesUrl, strength, structure, width, height }) => ({
      prompt,
      image_url: imageUrl,
      strength,
      image_size: { width, height },
      num_images: 1,
      ...unionControls(depthUrl, edgesUrl, structure),
    }),
  },
  {
    id: "fal-ai/flux-general/image-to-image",
    label: "FLUX.1 [dev] image-to-image",
    hint: "Repaints the capture itself, keeping its colours. Superposable up to ~0.7 Strength; above that things start to move.",
    aligned: true,
    usesStrength: true,
    usesStructure: false,
    buildInput: ({ prompt, imageUrl, strength, width, height }) => ({
      prompt,
      image_url: imageUrl,
      strength,
      image_size: { width, height },
      num_images: 1,
    }),
  },
  {
    id: "fal-ai/nano-banana/edit",
    label: "Nano Banana Edit",
    hint: "Free reinterpretation from an instruction. Reframes at will — not superposable.",
    aligned: false,
    usesStrength: false,
    usesStructure: false,
    buildInput: ({ prompt, imageUrl }) => ({ prompt, image_urls: [imageUrl], num_images: 1 }),
  },
  {
    id: "fal-ai/flux-pro/kontext",
    label: "FLUX.1 Kontext [pro]",
    hint: "Context-aware editing; keeps the layout roughly but not to the pixel — not superposable.",
    aligned: false,
    usesStrength: false,
    usesStructure: false,
    buildInput: ({ prompt, imageUrl }) => ({ prompt, image_url: imageUrl, num_images: 1 }),
  },
];

/**
 * Depth holds the volumes, edges hold the silhouettes: depth alone let thin
 * or low-contrast parts drift (a white subject on a white floor), edges alone
 * were too sparse to hold anything. Together, at strength 1, the subject
 * landed exactly on itself while the whole scene was repainted.
 */
export function unionControls(depthUrl: string | null, edgesUrl: string | null, structure: number): Record<string, unknown> {
  const controls: Array<Record<string, unknown>> = [];
  if (depthUrl) controls.push({ control_image_url: depthUrl, control_mode: "depth", conditioning_scale: structure });
  if (edgesUrl) controls.push({ control_image_url: edgesUrl, control_mode: "canny", conditioning_scale: Math.round(structure * 0.85 * 100) / 100 });
  return controls.length ? { controlnet_unions: [{ path: FLUX_CONTROLNET_UNION, controls }] } : {};
}

/** The fal endpoint a model id calls — preset ids may carry a "#variant" suffix (same endpoint, different input). */
export function falEndpoint(modelId: string): string {
  return modelId.split("#")[0];
}

export const DEFAULT_FAL_MODEL = FAL_MODEL_PRESETS[0].id;

export function findFalPreset(modelId: string): FalModelPreset | undefined {
  return FAL_MODEL_PRESETS.find((p) => p.id === modelId);
}

/** Input body for any endpoint — an unknown (custom) one gets both image field spellings and the exact size. */
export function buildFalInput(modelId: string, args: FalInputArgs): Record<string, unknown> {
  const preset = findFalPreset(modelId);
  if (preset) return preset.buildInput(args);
  return {
    prompt: args.prompt,
    image_url: args.imageUrl,
    image_urls: [args.imageUrl],
    image_size: { width: args.width, height: args.height },
    num_images: 1,
  };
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

/** Generation size for a frame: fits `maxSide`, both sides a multiple of 16 (what FLUX/Z-Image produce exactly). */
export function generationSize(w: number, h: number, maxSide: number): { width: number; height: number } {
  const fit = fitSize(w, h, maxSide);
  const r16 = (v: number) => Math.max(256, Math.round(v / 16) * 16);
  return { width: r16(fit.width), height: r16(fit.height) };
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

/** Screen rect (CSS px) of the frame drawn in a view pane — where a result is overlaid. */
export function frameScreenRect(kind: CaptureViewKind): DOMRect | null {
  const canvas = visiblePaneCanvas(kind);
  if (!canvas) return null;
  const r = canvas.getBoundingClientRect();
  const v = (canvas.dataset.tsujiFrame ?? "").split(",").map(Number);
  if (v.length !== 6 || v.some((n) => !Number.isFinite(n)) || v[4] <= 0 || v[5] <= 0) return r;
  const [x, y, w, h, paneW, paneH] = v;
  const kx = r.width / paneW;
  const ky = r.height / paneH;
  return new DOMRect(r.left + x * kx, r.top + (paneH - y - h) * ky, w * kx, h * ky);
}

export interface ViewCapture {
  kind: CaptureViewKind;
  /** JPEG data URI at width×height. */
  image: string;
  /** Scene depth from the same camera at width×height (PNG data URI), or null. */
  depth: string | null;
  /** Edge map at width×height (PNG data URI), or null. */
  edges: string | null;
  /** Generation size (multiple of 16). */
  width: number;
  height: number;
  /** The frame's real pixel size in the canvas — results are saved at this size so they composite 1:1 with renders. */
  frameWidth: number;
  frameHeight: number;
}

const nextFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

function cameraKey(src: HTMLCanvasElement): string | null {
  const cam = depthSourceFor(src)?.camera;
  if (!cam) return null;
  cam.updateMatrixWorld(true);
  return [...cam.matrixWorld.elements, ...cam.projectionMatrix.elements].map((v) => v.toFixed(5)).join(",");
}

/**
 * Snapshot of the view pane — the drawn frame only (letterbox bars cropped)
 * — plus its depth from the same camera, both at the same generation size.
 * The renderer keeps `preserveDrawingBuffer`, so the last frame is readable
 * at any time.
 *
 * The depth shader may still be compiling the first time (the browser
 * compiles in parallel and the first renders come back empty), so depth is
 * retried for a few frames — and dropped if the camera moves meanwhile,
 * since a depth from another pose would no longer match the image.
 */
export async function captureView(kind: CaptureViewKind, maxSide = 1280): Promise<ViewCapture | null> {
  const src = visiblePaneCanvas(kind);
  if (!src) return null;
  const crop = frameCrop(src.dataset.tsujiFrame, src.width, src.height);
  const { width, height } = generationSize(crop.sw, crop.sh, maxSide);
  const out = document.createElement("canvas");
  out.width = width;
  out.height = height;
  const ctx = out.getContext("2d");
  if (!ctx) return null;
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(src, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, width, height);
  const image = out.toDataURL("image/jpeg", 0.92);
  const pose = cameraKey(src);

  let depth: string | null = null;
  try {
    for (let attempt = 0; attempt < 12 && pose; attempt++) {
      if (attempt > 0) {
        await nextFrame();
        if (cameraKey(src) !== pose) break;
      }
      const source = depthSourceFor(src);
      const depthCanvas = source ? renderSceneDepth(source, width, height) : null;
      if (depthCanvas) {
        depth = depthCanvas.toDataURL("image/png");
        break;
      }
    }
  } catch (e) {
    console.warn("AI Render: depth capture failed", e);
  }
  let edges: string | null = null;
  try {
    edges = await edgeMap(image, depth, width, height);
  } catch (e) {
    console.warn("AI Render: edge map failed", e);
  }
  return { kind, image, depth, edges, width, height, frameWidth: crop.sw, frameHeight: crop.sh };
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
  const submit = await doFetch(`${QUEUE_BASE}/${falEndpoint(modelId).replace(/^\/+|\/+$/g, "")}`, {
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
export async function saveGeneratedImage(
  url: string,
  baseName = "tsuji_ai_render",
  /** Resample to this size (the view frame's pixel size) so the file composites 1:1 with renders. */
  size?: { width: number; height: number },
): Promise<string | null> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not download the image (${res.status}).`);
  let blob = await res.blob();
  if (size && size.width > 0 && size.height > 0) {
    const bitmap = await createImageBitmap(blob);
    if (bitmap.width !== size.width || bitmap.height !== size.height) {
      const c = document.createElement("canvas");
      c.width = size.width;
      c.height = size.height;
      const ctx = c.getContext("2d");
      if (ctx) {
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(bitmap, 0, 0, size.width, size.height);
        blob = await new Promise<Blob>((resolve, reject) =>
          c.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not encode the image."))), "image/png"),
        );
      }
    }
    bitmap.close();
  }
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
