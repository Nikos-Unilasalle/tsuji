import { readFile } from "@tauri-apps/plugin-fs";
import { isTauri } from "../isTauri";
import { findBrowserFile, PACKED_FOLDER } from "./browserFiles";
import { externalResourceUris, resolveSiblingPath } from "./nodes/gltfExternalResources";
import { walkNodes } from "./groups";
import { CANVAS_GOTO_NODE } from "./nodes/canvas";
import { fileParams, isFetchablePath, resolveProjectPath } from "./rehydrateFiles";
import { deserializeProject, serializeProject } from "./storage";
import { emptyGraph, type Project } from "./types";

/**
 * A project in one file, to be given away: the canvas on screen and, inside it, every model, picture and sound it uses.
 * The other canvases stay home, unless a Go To Canvas may lead to them.
 *
 * A project only names its files, by where they are on its author's disk. Here they come along under names of their own,
 * which also keeps that disk's folders out of what is published.
 */
export interface PackedProject {
  text: string;
  files: number;
  /** The files that could not be read, by name: they would be missing for whoever opens it. */
  missing: string[];
}

export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  // By handfuls: a call takes only so many arguments.
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

async function readAnywhere(path: string): Promise<Uint8Array | null> {
  try {
    const known = findBrowserFile(path);
    if (known && (!isTauri() || path.startsWith(PACKED_FOLDER))) return new Uint8Array(await known.arrayBuffer());
    return isTauri() ? await readFile(resolveProjectPath(path)) : null;
  } catch {
    return null;
  }
}

const nameOf = (path: string) => path.split(/[\\/]/).pop() || "file";

export async function packProject(project: Project, read: (path: string) => Promise<Uint8Array | null> = readAnywhere): Promise<PackedProject> {
  // A copy: the document being worked on keeps its own paths.
  const travels = walkNodes(project.canvases[project.activeCanvas]).some((n) => n.type === CANVAS_GOTO_NODE.type);
  const copy = deserializeProject(serializeProject({ ...project, canvases: project.canvases.map((c, i) => (travels || i === project.activeCanvas ? c : emptyGraph())) }));
  const files: Record<string, string> = {};
  const taken = new Map<string, string | null>();
  const missing = new Set<string>();
  for (const { node, fieldId, path } of copy.canvases.flatMap(fileParams)) {
    // What the site serves itself, or is already on the net, is read from there.
    if (isFetchablePath(path)) continue;
    if (!taken.has(path)) {
      const bytes = await read(path);
      if (!bytes) {
        missing.add(nameOf(path));
        taken.set(path, null);
      } else {
        const to = `${PACKED_FOLDER}${taken.size + 1}/${nameOf(path)}`;
        files[to] = toBase64(bytes);
        taken.set(path, to);
        if (/\.gltf$/i.test(path)) {
          for (const uri of besides(bytes)) {
            const sibling = await read(resolveSiblingPath(path, uri));
            if (sibling) files[resolveSiblingPath(to, uri)] = toBase64(sibling);
            else missing.add(nameOf(uri));
          }
        }
      }
    }
    // One that is missing leaves its name only.
    node.params[fieldId] = taken.get(path) ?? nameOf(path);
  }
  const text = JSON.stringify({ ...JSON.parse(serializeProject(copy)), ...(Object.keys(files).length > 0 ? { files } : {}) });
  return { text, files: Object.keys(files).length, missing: [...missing] };
}

function besides(gltf: Uint8Array): string[] {
  try {
    return externalResourceUris(JSON.parse(new TextDecoder().decode(gltf)));
  } catch {
    return [];
  }
}
