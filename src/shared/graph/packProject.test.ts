import { afterEach, describe, expect, it, vi } from "vitest";
import { clearBrowserFolder, findBrowserFile, packedFilesOf, setPackedFiles } from "./browserFiles";
import { packProject, toBase64 } from "./packProject";
import { countUnreadableFiles, rehydrateFileNodesFromDisk } from "./rehydrateFiles";
import { deserializeProject, serializeProject } from "./storage";
import { emptyGraph, normalizeCanvases, type Graph, type Project } from "./types";
import { readProgress, writeProgress } from "../game/levelChooser";
import { setSaveScope } from "../saveScope";

const bytes = (text: string) => new TextEncoder().encode(text);
const node = (id: string, type: string, params: Record<string, unknown>) => ({ id, type, params, position: { x: 0, y: 0 } });
const graph = (...nodes: ReturnType<typeof node>[]): Graph => ({ ...emptyGraph(), nodes });
const project = (...canvases: Graph[]): Project => ({ canvases: normalizeCanvases(canvases), activeCanvas: 0 });
const disk: Record<string, string> = {
  "/Users/ada/games/data.csv": "a,b\n1,2",
  "/Users/ada/other/data.csv": "c\n3",
  "/Users/ada/ship/ship.gltf": JSON.stringify({ buffers: [{ uri: "ship.bin" }], images: [{ uri: "textures/my%20hull.png" }, { uri: "data:image/png;base64,AA==" }] }),
  "/Users/ada/ship/ship.bin": "BIN",
  "/Users/ada/ship/textures/my hull.png": "PNG",
};
const read = async (path: string) => (path in disk ? bytes(disk[path]) : null);

describe("a project in one file", () => {
  afterEach(() => {
    setPackedFiles(undefined);
    clearBrowserFolder();
  });

  it("carries its files under names of their own, and nothing of its author's disk", async () => {
    const mine = project(
      graph(
        node("a", "io/csv-reader", { filePath: "/Users/ada/games/data.csv" }),
        node("b", "io/csv-reader", { filePath: "/Users/ada/other/data.csv" }),
        node("again", "io/csv-reader", { filePath: "/Users/ada/games/data.csv" }),
        node("ship", "object/gltf", { filePath: "/Users/ada/ship/ship.gltf" }),
        node("ours", "object/gltf", { filePath: "demos/well.glb" }),
        node("lost", "io/csv-reader", { filePath: "/Users/ada/games/lost.csv" }),
      ),
      graph(node("draft", "io/csv-reader", { filePath: "/Users/ada/secret.csv" })),
    );
    const before = serializeProject(mine);
    const packed = await packProject(mine, read);
    expect(serializeProject(mine)).toBe(before);
    expect(packed).toMatchObject({ files: 5, missing: ["lost.csv"] });
    expect(packed.text).not.toMatch(/Users|ada|secret/);

    const theirs = deserializeProject(packed.text);
    expect(theirs.canvases[1].nodes).toEqual([]);
    setPackedFiles(theirs.files);
    const path = (id: string) => String(theirs.canvases[0].nodes.find((n) => n.id === id)!.params.filePath);
    expect(path("a")).toBe(path("again"));
    expect(path("a")).not.toBe(path("b"));
    expect(path("ours")).toBe("demos/well.glb");
    expect(await findBrowserFile(path("a"))!.text()).toBe("a,b\n1,2");
    expect(await findBrowserFile(path("b"))!.text()).toBe("c\n3");
    expect(await findBrowserFile(path("ship").replace("ship.gltf", "textures/my hull.png"))!.text()).toBe("PNG");
    expect(countUnreadableFiles([{ ...theirs.canvases[0], nodes: theirs.canvases[0].nodes.filter((n) => n.type === "io/csv-reader") }])).toBe(1);
    expect(await rehydrateFileNodesFromDisk(graph(node("a", "io/csv-reader", { filePath: path("a") })))).toMatchObject({ succeeded: 1, missing: 0 });
  });

  it("keeps them when it is opened, changed and packed or saved again", async () => {
    const first = await packProject(project(graph(node("a", "io/csv-reader", { filePath: "/Users/ada/games/data.csv" }), node("b", "io/csv-reader", { filePath: "/Users/ada/other/data.csv" }))), read);
    const opened = deserializeProject(first.text);
    setPackedFiles(opened.files);
    opened.canvases[0].nodes.pop();
    // Only what is still named is written again.
    expect(Object.keys(packedFilesOf(serializeProject(opened)))).toEqual(["files/1/data.csv"]);
    const again = await packProject(opened);
    expect(again).toMatchObject({ files: 1, missing: [] });
    expect(deserializeProject(again.text).files).toEqual({ "files/1/data.csv": toBase64(bytes(disk["/Users/ada/games/data.csv"])) });
  });

  it("brings the other canvases along when a Go To Canvas may lead there", async () => {
    const { text } = await packProject(project(graph(node("go", "canvas/goto", { canvas: 2 })), graph(node("there", "value/constant", {}))), read);
    expect(deserializeProject(text).canvases[1].nodes).toHaveLength(1);
  });

  it("is large without trouble", () => {
    const big = new Uint8Array(300_000).map((_, i) => i % 251);
    expect(Uint8Array.from(atob(toBase64(big)), (c) => c.charCodeAt(0))).toEqual(big);
  });
});

describe("the saved games of a shared project", () => {
  afterEach(() => {
    setSaveScope("");
    vi.unstubAllGlobals();
  });
  it("are its own", () => {
    const kept = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
    writeProgress("rooms", { at: 3, won: {} });
    setSaveScope("dl.dropboxusercontent.com/x.tsuji");
    expect(readProgress("rooms").at).toBe(0);
    writeProgress("rooms", { at: 1, won: {} });
    setSaveScope("");
    expect(readProgress("rooms").at).toBe(3);
  });
});
