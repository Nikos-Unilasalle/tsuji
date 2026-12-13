import { describe, expect, it, vi } from "vitest";
import { extractImages, falEndpoint, runFal } from "./falImage";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

describe("falEndpoint", () => {
  it("drops a local #variant suffix", () => {
    expect(falEndpoint("fal-ai/flux-general/image-to-image#depth")).toBe("fal-ai/flux-general/image-to-image");
    expect(falEndpoint("fal-ai/nano-banana")).toBe("fal-ai/nano-banana");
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
