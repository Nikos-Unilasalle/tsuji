import { describe, expect, it, vi } from "vitest";
import { FAL_MODEL_PRESETS, buildFalInput, extractImages, falEndpoint, fitSize, frameCrop, generationSize, runFal } from "./falImage";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

const ARGS = {
  prompt: "p",
  imageUrl: "data:img",
  depthUrl: "data:depth" as string | null,
  edgesUrl: "data:edges" as string | null,
  strength: 1,
  structure: 0.6,
  width: 1280,
  height: 720,
};

const DEPTH_LOCK = "fal-ai/flux-general/image-to-image#depth";

describe("buildFalInput", () => {
  it("locks FLUX to the scene depth and edges through the ControlNet Union, at the exact size", () => {
    expect(buildFalInput(DEPTH_LOCK, ARGS)).toEqual({
      prompt: "p",
      image_url: "data:img",
      strength: 1,
      image_size: { width: 1280, height: 720 },
      num_images: 1,
      controlnet_unions: [
        {
          path: "InstantX/FLUX.1-dev-Controlnet-Union",
          controls: [
            { control_image_url: "data:depth", control_mode: "depth", conditioning_scale: 0.6 },
            { control_image_url: "data:edges", control_mode: "canny", conditioning_scale: 0.51 },
          ],
        },
      ],
    });
  });

  it("drops the ControlNet when there is neither depth nor edges", () => {
    expect(buildFalInput(DEPTH_LOCK, { ...ARGS, depthUrl: null, edgesUrl: null })).not.toHaveProperty("controlnet_unions");
  });

  it("calls the endpoint without the #variant suffix", () => {
    expect(falEndpoint(DEPTH_LOCK)).toBe("fal-ai/flux-general/image-to-image");
    expect(falEndpoint("fal-ai/nano-banana/edit")).toBe("fal-ai/nano-banana/edit");
  });

  it("forces the exact size on every aligned preset", () => {
    for (const p of FAL_MODEL_PRESETS.filter((m) => m.aligned)) {
      expect(p.buildInput(ARGS).image_size).toEqual({ width: 1280, height: 720 });
    }
  });

  it("plain img2img sends no control", () => {
    const input = buildFalInput("fal-ai/flux-general/image-to-image", ARGS);
    expect(input).toMatchObject({ image_url: "data:img", strength: 1 });
    expect(input).not.toHaveProperty("controlnet_unions");
  });

  it("uses image_urls for nano-banana edit", () => {
    expect(buildFalInput("fal-ai/nano-banana/edit", ARGS)).toEqual({ prompt: "p", image_urls: ["data:img"], num_images: 1 });
  });

  it("sends both image spellings and the size to an unknown endpoint", () => {
    expect(buildFalInput("someone/custom", ARGS)).toMatchObject({
      image_url: "data:img",
      image_urls: ["data:img"],
      image_size: { width: 1280, height: 720 },
    });
  });
});

describe("generationSize", () => {
  it("fits and snaps both sides to multiples of 16", () => {
    expect(generationSize(1078, 606, 1280)).toEqual({ width: 1072, height: 608 });
    expect(generationSize(2560, 1440, 1280)).toEqual({ width: 1280, height: 720 });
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
