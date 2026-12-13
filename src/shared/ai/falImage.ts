/**
 * fal.ai client — the queue API plus saving, used by the AI Texture node.
 *
 * The user's fal key lives in localStorage next to the other `tsuji_pref_*`
 * preferences (see PreferencesModal's "AI" tab) and is sent straight from the
 * webview to queue.fal.run, which answers CORS for both the dev server and
 * the Tauri origin — no Rust proxy needed.
 *
 * Flow: POST the input → poll the request's status_url → GET its response_url.
 */
import { save as dialogSave } from "@tauri-apps/plugin-dialog";
import { writeFile } from "@tauri-apps/plugin-fs";
import { isTauri } from "../isTauri";

export const FAL_KEY_STORAGE = "tsuji_pref_fal_api_key";

/** Endpoint id without a local `#variant` suffix. */
export function falEndpoint(modelId: string): string {
  return modelId.split("#")[0].trim();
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
  baseName = "tsuji_ai_image",
  /** Resample to this size (e.g. the texture's size). */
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
