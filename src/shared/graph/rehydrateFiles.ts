import { readFile, readTextFile } from "@tauri-apps/plugin-fs";
import { walkNodes } from "./groups";
import { DEFAULT_REGISTRY } from "./nodes";
import { findBrowserFile, PACKED_FOLDER } from "./browserFiles";
import { isTauri } from "./storage";
import { Graph, type NodeInstance } from "./types";

/**
 * Every "file" param field (CSV Reader's filePath, OBJ Model's filePath/
 * texturePath/normalMapPath, Image Texture's filePath, Audio Player's
 * filePath, ...) only ever populates its node's actual data — parsed CSV
 * rows, a decoded THREE.Texture, a loaded THREE.OBJLoader group, an audio
 * Blob URL — via its `onLoaded` callback, fired from the file picker
 * button (see ParamPanel's fileField). serializeGraph only round-trips the
 * path string through the saved .ovm, never that data (see storage.ts),
 * and it all lives in module-level caches that don't survive a reload.
 * So a freshly opened project has every file-backed node's path pointing
 * at the right file but nothing actually loaded: its geometry/texture/
 * audio evaluates to whatever empty fallback the node uses, even though
 * the param panel's file button still shows the correct filename.
 *
 * Called once after a graph loads, this re-reads every such field's file
 * from disk and re-fires its own onLoaded — the exact same path a manual
 * re-pick takes — so every node's cache is populated before the first
 * tick() evaluates the graph. Generic over node type: it drives whatever
 * `dynamicParamFields` + `onLoaded` a node already defines for its own
 * file-picking, rather than special-casing CSV/OBJ/texture/audio here.
 */
const BINARY_EXTENSIONS = new Set([
  "png", "jpg", "jpeg", "webp", "bmp", "hdr", "exr", "tif", "tiff",
  "mp3", "wav", "ogg", "flac", "m4a", "aac",
  "glb", "fbx", "ply", "mp4", "webm", "mov", "m4v", "ttf", "otf", "woff",
]);

/**
 * Result of re-reading a project's file-backed nodes from disk.
 * `attempted` is how many files were actually read (0 when the project has no
 * file nodes, or we're running in a plain browser). `failed` counts the reads
 * that errored. An app that wants the UI to reflect that a reload *happened*
 * should refresh whenever `attempted > 0`, regardless of `failed` — a failed
 * read still "did something" and should clear any loading state; treating a
 * zero-job graph the same as an aborted one was the confusion the old boolean
 * return caused.
 */
export interface RehydrateFileResult {
  attempted: number;
  succeeded: number;
  failed: number;
  /** Browser only: files the project names that are not in the folder the user chose (or no folder was chosen yet). */
  missing: number;
}

/**
 * Folder of the project file last opened (desktop only). A file param that is not an absolute path —
 * `assets/photo.png` — is read relative to it, so a project and its `assets/` folder can move together.
 */
let projectDirectory: string | null = null;

export function setProjectDirectory(projectFilePath: string | null): void {
  const cut = projectFilePath ? Math.max(projectFilePath.lastIndexOf("/"), projectFilePath.lastIndexOf("\\")) : -1;
  projectDirectory = projectFilePath && cut >= 0 ? projectFilePath.slice(0, cut) : null;
}

export function resolveProjectPath(path: string): string {
  const absolute = path.startsWith("/") || path.startsWith("\\") || /^[A-Za-z]:[\\/]/.test(path);
  if (absolute || !projectDirectory) return path;
  return `${projectDirectory}/${path.replace(/^\.\//, "")}`;
}

/**
 * A path the app can fetch itself — an http(s) URL, or a file under the bundled `demos/`, `hdri/`, or `img/` folders —
 * as opposed to a file on the user's disk. The browser build cannot read the disk, and the desktop app fetches bundled
 * assets from the app origin rather than the OS filesystem.
 */
export function isFetchablePath(path: string): boolean {
  return /^(https?:\/\/|\.?\/?(demos|hdri|img)\/)/.test(path);
}

async function fetchFile(path: string, binary: boolean): Promise<Uint8Array | string> {
  const res = await fetch(new URL(path.replace(/^\//, ""), document.baseURI).href);
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  return binary ? new Uint8Array(await res.arrayBuffer()) : res.text();
}

/** Every file param that names a path, as [node id, param id, path, onLoaded] — interiors of groups included. */
export function fileParams(graph: Graph): { node: NodeInstance; nodeId: string; fieldId: string; path: string; onLoaded: (nodeId: string, path: string, content: unknown) => void }[] {
  const out: ReturnType<typeof fileParams> = [];
  for (const node of walkNodes(graph)) {
    const def = DEFAULT_REGISTRY.get(node.type);
    for (const field of def?.dynamicParamFields?.(node) ?? []) {
      if (field.kind !== "file" || !field.onLoaded) continue;
      const path = node.params?.[field.id];
      if (typeof path === "string" && path) out.push({ node, nodeId: node.id, fieldId: field.id, path, onLoaded: field.onLoaded });
    }
  }
  return out;
}

/**
 * Browser only: how many distinct files of these graphs cannot be read yet — they are neither served by the app nor in a folder the
 * user chose. Non-zero is the cue to ask for the project folder (see browserFiles.pickProjectFolder).
 */
export function countUnreadableFiles(graphs: Graph[]): number {
  if (isTauri()) return 0;
  const paths = new Set<string>();
  for (const graph of graphs) {
    for (const { path } of fileParams(graph)) {
      if (!isFetchablePath(path) && !findBrowserFile(path)) paths.add(path);
    }
  }
  return paths.size;
}

export async function rehydrateFileNodesFromDisk(graph: Graph): Promise<RehydrateFileResult> {
  const desktop = isTauri();
  let missing = 0;

  const jobs: Promise<boolean>[] = [];
  // Interiors included: a CSV Reader or a GLTF loader inside a group has the
  // same path in its params and the same nothing-in-memory problem on load.
  for (const { nodeId, fieldId, path, onLoaded } of fileParams(graph)) {
    const fetchable = isFetchablePath(path);
    // A plain browser reads what the app serves, or what is in the folder the user chose; the desktop app reads the disk.
    // What came inside the project itself is at hand in both.
    const picked = !fetchable && (!desktop || path.startsWith(PACKED_FOLDER)) ? findBrowserFile(path) : null;
    if (!fetchable && !desktop && !picked) {
      missing++;
      continue;
    }

    jobs.push(
      (async () => {
        try {
          const ext = path.split(".").pop()?.toLowerCase() ?? "";
          const binary = BINARY_EXTENSIONS.has(ext);
          let content: unknown;
          if (picked) content = binary ? new Uint8Array(await picked.arrayBuffer()) : await picked.text();
          else if (fetchable) content = await fetchFile(path, binary);
          else {
            const real = resolveProjectPath(path);
            content = binary ? await readFile(real) : await readTextFile(real);
          }
          onLoaded(nodeId, path, content);
          return true;
        } catch (err) {
          console.error(`Failed to reload file for node ${nodeId} (${fieldId}) from ${path}:`, err);
          return false;
        }
      })(),
    );
  }

  const results = await Promise.all(jobs);
  return {
    attempted: results.length,
    succeeded: results.filter(Boolean).length,
    failed: results.length - results.filter(Boolean).length,
    missing,
  };
}
