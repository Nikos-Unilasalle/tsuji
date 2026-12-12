import { describe, expect, it, vi } from "vitest";
import { buildFalInput, extractImages, fitSize, frameCrop, runFal } from "./falImage";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("buildFalInput", () => {
  it("uses image_urls for nano-banana edit", () => {
    expect(buildFalInput("fal-ai/nano-banana/edit", "p", "data:x", 0.5)).toEqual({
      prompt: "p",
      image_urls: ["data:x"],
      num_images: 1,
    });
  });

  it("passes strength only to flux img2img", () => {
    expect(buildFalInput("fal-ai/flux/dev/image-to-image", "p", "data:x", 0.7)).toMatchObject({
      image_url: "data:x",
      strength: 0.7,
    });
    expect(buildFalInput("fal-ai/flux-pro/kontext", "p", "data:x", 0.7)).not.toHaveProperty("strength");
  });

  it("sends both image spellings to an unknown endpoint", () => {
    expect(buildFalInput("someone/custom", "p", "u", 0.5)).toMatchObject({ image_url: "u", image_urls: ["u"] });
  });
});

describe("fitSize", () => {
  it("downscales the long side and never upscales", () => {
    expect(fitSize(2560, 1440, 1280)).toEqual({ width: 1280, height: 720 });
    expect(fitSize(800, 600, 1280)).toEqual({ width: 800, height: 600 });
  });
});

describe("extractImages", () => {
  it("reads images[] and a single image", () => {
    expect(extractImages({ images: [{ url: "a", width: 1, height: 2 }] })).toEqual([{ url: "a", width: 1, height: 2 }]);
    expect(extractImages({ image: { url: "b" } })).toEqual([{ url: "b", width: undefined, height: undefined }]);
    expect(extractImages({})).toEqual([]);
  });
});

describe("runFal", () => {
  it("submits, polls until COMPLETED, then fetches the result", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const statuses = ["IN_QUEUE", "IN_PROGRESS", "COMPLETED"];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url === "https://queue.fal.run/fal-ai/nano-banana/edit") {
        return jsonResponse({ request_id: "r1", status_url: "S", response_url: "R", cancel_url: "C" });
      }
      if (url === "S") return jsonResponse({ status: statuses.shift(), queue_position: 0 });
      if (url === "R") return jsonResponse({ images: [{ url: "https://fal.media/out.png" }] });
      throw new Error(`unexpected ${url}`);
    }) as unknown as typeof fetch;

    const seen: string[] = [];
    const images = await runFal({
      apiKey: "k",
      modelId: "fal-ai/nano-banana/edit",
      input: { prompt: "p" },
      pollInterval: 0,
      fetchImpl,
      onStatus: (s) => seen.push(s),
    });

    expect(images).toEqual([{ url: "https://fal.media/out.png", width: undefined, height: undefined }]);
    expect(seen).toEqual(["SUBMITTING", "IN_QUEUE", "IN_PROGRESS", "COMPLETED"]);
    expect((calls[0].init?.headers as Record<string, string>).Authorization).toBe("Key k");
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ prompt: "p" });
  });

  it("explains a rejected key", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ detail: "nope" }, 401)) as unknown as typeof fetch;
    await expect(runFal({ apiKey: "bad", modelId: "m/x", input: {}, fetchImpl })).rejects.toThrow(/API key/);
  });

  it("refuses to run without a key", async () => {
    await expect(runFal({ apiKey: "", modelId: "m/x", input: {} })).rejects.toThrow(/Preferences/);
  });
});

describe("frameCrop", () => {
  it("flips the GL bottom-left rect to canvas pixels", () => {
    // 400x300 pane at 2x, 16:9 frame letterboxed vertically: 400x225 at y=37.5 from the bottom.
    expect(frameCrop("0,37.5,400,225,400,300", 800, 600)).toEqual({ sx: 0, sy: 75, sw: 800, sh: 450 });
  });

  it("falls back to the whole canvas", () => {
    expect(frameCrop("", 800, 600)).toEqual({ sx: 0, sy: 0, sw: 800, sh: 600 });
    expect(frameCrop("1,2,3", 800, 600)).toEqual({ sx: 0, sy: 0, sw: 800, sh: 600 });
  });
});
