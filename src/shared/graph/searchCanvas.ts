import { GROUP_INPUT_TYPE, GROUP_OUTPUT_TYPE, resolveDefinition } from "./groups";
import { FRAME_TYPE } from "./nodes/frame";
import { isTeleport, teleportSource } from "./nodes/teleport";
import { Graph, NodeDefinition, NodeInstance, NodeRegistry, ParamFieldDef } from "./types";

/**
 * Finding a node already on the canvas — by the name it was given, by what it is, or by something written in it (a
 * line of a story, a file name, an expression) — at whatever depth it sits.
 */

export interface CanvasMatch {
  nodeId: string;
  /** Group node ids leading to the level that holds it, as graphAtPath reads them. */
  path: string[];
  /** The same path, in the groups' names. */
  trail: string[];
  title: string;
  /** What kind of node it is, when the title is a name of its own. */
  kind: string;
  category?: NodeDefinition["category"];
  /** Where the words were found, when it was neither the name nor the kind. */
  found?: { field: string; text: string };
}

/** Longer than any text someone wrote: embedded data. */
const MAX_TEXT = 200_000;
const SNIPPET = 64;

/** Case and accents don't count: "echo" finds "Écho". */
export function plain(text: string): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

const hasAll = (text: string, words: string[]) => words.every((w) => text.includes(w));

function nameScore(name: string, query: string, words: string[]): number {
  const n = plain(name);
  if (!n || !hasAll(n, words)) return 0;
  if (n === query) return 100;
  if (n.startsWith(query)) return 80;
  return n.split(/[^\p{L}\p{N}]+/u).some((w) => w.startsWith(words[0])) ? 60 : 40;
}

function snippetOf(text: string, words: string[]): string {
  const lines = text.split("\n");
  const line = (lines.find((l) => hasAll(plain(l), words)) ?? lines.find((l) => plain(l).includes(words[0])) ?? "").trim();
  if (line.length <= SNIPPET) return line;
  const at = plain(line).indexOf(words[0]);
  const start = Math.max(0, Math.min(at - 16, line.length - SNIPPET));
  return `${start > 0 ? "…" : ""}${line.slice(start, start + SNIPPET).trim()}${start + SNIPPET < line.length ? "…" : ""}`;
}

/** The fields a person writes in, as opposed to picking from. */
function writtenFields(def: NodeDefinition | undefined, node: NodeInstance): ParamFieldDef[] {
  const fields = def?.dynamicParamFields?.(node) ?? def?.paramFields ?? [];
  return fields.filter((f) => f.kind === "text" || f.kind === "cards" || f.kind === "story" || f.kind === "file");
}

const ownName = (node: NodeInstance): string => {
  const raw = node.type === FRAME_TYPE ? node.params.title : node.params.name;
  return typeof raw === "string" ? raw.trim() : "";
};

/** Best first; at equal merit, nodes of the level on screen (`currentPath`) come before the others. */
export function searchCanvas(root: Graph, registry: NodeRegistry, rawQuery: string, currentPath: readonly string[] = []): CanvasMatch[] {
  const query = plain(rawQuery.trim());
  if (!query) return [];
  const words = query.split(/\s+/);
  const here = currentPath.join("/");
  const matches: { match: CanvasMatch; score: number; order: number }[] = [];

  const visit = (graph: Graph, path: string[], trail: string[]) => {
    for (const node of graph.nodes) {
      const def = resolveDefinition(node, registry);
      if (node.type !== GROUP_INPUT_TYPE && node.type !== GROUP_OUTPUT_TYPE) {
        const source = isTeleport(node) ? graph.nodes.find((n) => n.id === teleportSource(node)) : undefined;
        const kind = def?.label ?? node.type;
        const name = ownName(node) || (source ? ownName(source) || (resolveDefinition(source, registry)?.label ?? "") : "");
        let score = Math.max(nameScore(name, query, words), nameScore(kind, query, words) * 0.9);
        if (score === 0 && hasAll(plain(`${name} ${kind}`), words)) score = 30;
        let found: CanvasMatch["found"];
        if (score === 0) {
          for (const field of writtenFields(def, node)) {
            const text = node.params[field.id];
            if (typeof text !== "string" || text.length > MAX_TEXT || text.startsWith("data:") || !hasAll(plain(text), words)) continue;
            score = 10;
            found = { field: field.label, text: snippetOf(text, words) };
            break;
          }
        }
        if (score > 0) {
          matches.push({
            match: { nodeId: node.id, path, trail, title: name || kind, kind: name ? kind : "", category: def?.category, found },
            score: score + (path.join("/") === here ? 0.5 : 0),
            order: matches.length,
          });
        }
      }
      if (node.subgraph) visit(node.subgraph, [...path, node.id], [...trail, ownName(node) || "Group"]);
    }
  };
  visit(root, [], []);
  return matches.sort((a, b) => b.score - a.score || a.order - b.order).map((m) => m.match);
}
