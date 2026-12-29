import { describe, expect, it } from "vitest";
import { DEFAULT_REGISTRY } from "./nodes";
import { searchCanvas } from "./searchCanvas";
import { Graph, NodeInstance, emptyGraph } from "./types";

const node = (id: string, type: string, params: Record<string, unknown> = {}, subgraph?: Graph): NodeInstance => ({ id, type, params, position: { x: 0, y: 0 }, subgraph });
const graphOf = (nodes: NodeInstance[]): Graph => ({ ...emptyGraph(), nodes });
const find = (g: Graph, q: string, path: string[] = []) => searchCanvas(g, DEFAULT_REGISTRY, q, path);

const graph = graphOf([
  node("plain", "object/box"),
  node("named", "object/box", { name: "Écho du volcan" }),
  node("frame", "utility/frame", { title: "Volcan" }),
  node("tele", "utility/teleport", { source: "named", ports: [] }),
  node("text", "object/box", { name: "data:zzz" }),
  node(
    "G",
    "structure/group",
    { name: "Décor" },
    graphOf([
      node("gi", "structure/group-input", { ports: [] }),
      node("deep", "object/box", { name: "Rocher" }),
      node("H", "structure/group", {}, graphOf([node("deeper", "object/box", { name: "Rocher noir" })])),
    ]),
  ),
]);

describe("searchCanvas", () => {
  it("finds by name, whatever the case and the accents, best first", () => {
    expect(find(graph, "volcan").map((m) => m.nodeId)).toEqual(["frame", "named", "tele"]);
    expect(find(graph, "ECHO").map((m) => m.nodeId)).toEqual(["named", "tele"]);
  });

  it("finds by what a node is, and shows its own name", () => {
    const hits = find(graph, "box");
    expect(hits[0]).toMatchObject({ nodeId: "plain", title: "Box", kind: "" });
    expect(hits.find((m) => m.nodeId === "deep")).toMatchObject({ title: "Rocher", kind: "Box" });
  });

  it("looks inside groups and says how to get there", () => {
    expect(find(graph, "noir")).toEqual([expect.objectContaining({ nodeId: "deeper", path: ["G", "H"], trail: ["Décor", "Group"] })]);
    expect(find(graph, "rocher box").map((m) => m.nodeId)).toEqual(["deep", "deeper"]);
  });

  it("puts the level on screen first at equal merit", () => {
    const twin = graphOf([node("top", "object/box"), node("G", "structure/group", {}, graphOf([node("in", "object/box")]))]);
    expect(find(twin, "box").map((m) => m.nodeId)).toEqual(["top", "in"]);
    expect(find(twin, "box", ["G"]).map((m) => m.nodeId)).toEqual(["in", "top"]);
  });

  it("finds what is written in a node, and quotes the line", () => {
    const type = [...DEFAULT_REGISTRY.values()].find((d) => d.paramFields?.some((f) => f.kind === "story"))!;
    const field = type.paramFields!.find((f) => f.kind === "story")!;
    const g = graphOf([node("s", type.type, { [field.id]: "début\nLa pierre se souvient de tout\nfin" })]);
    expect(find(g, "souvient pierre")[0]).toMatchObject({ nodeId: "s", found: { field: field.label, text: "La pierre se souvient de tout" } });
  });

  it("never lists a group's boundary nodes, and nothing for an empty query", () => {
    expect(find(graph, "group input")).toEqual([]);
    expect(find(graph, "  ")).toEqual([]);
  });
});
