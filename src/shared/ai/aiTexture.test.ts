import { describe, expect, it } from "vitest";
import { aiTextureFileName, aspectSize, buildAiTextureRequest, makeSeamless } from "./aiTexture";
import { TEXTURE_STYLES, buildTexturePrompt } from "./textureStyles";
import { AI_TEXTURE_NODE } from "../graph/nodes/aiTexture";

const BASE = {
  prompt: "mossy cobblestones",
  style: "none",
  tileable: false,
  model: "nano-banana",
  aspect: "1:1",
  resolution: 1024,
  seed: -1,
  referenceUrl: null as string | null,
  referenceStrength: 0.75,
};

describe("buildTexturePrompt", () => {
  it("keeps the subject first and appends the style", () => {
    const p = buildTexturePrompt("a dragon", "watercolor", false);
    expect(p.startsWith("a dragon, watercolor painting")).toBe(true);
  });

  it("adds tiling constraints and negatives when tileable", () => {
    const p = buildTexturePrompt("bricks", "none", true);
    expect(p).toContain("seamless tileable texture");
    expect(p).toContain("avoid: border");
  });

  it("falls back to no style for an unknown id", () => {
    expect(buildTexturePrompt("x", "does-not-exist", false)).toBe("x");
  });

  it("has unique style ids and many presets", () => {
    const ids = TEXTURE_STYLES.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.length).toBeGreaterThan(40);
  });
});

describe("buildAiTextureRequest", () => {
  it("nano banana: aspect ratio, no size", () => {
    const r = buildAiTextureRequest({ ...BASE, aspect: "16:9" });
    expect(r.endpoint).toBe("fal-ai/nano-banana");
    expect(r.input).toMatchObject({ aspect_ratio: "16:9", num_images: 1 });
    expect(r.input).not.toHaveProperty("image_size");
    expect(r.input).not.toHaveProperty("seed");
  });

  it("nano banana with a reference goes to edit", () => {
    const r = buildAiTextureRequest({ ...BASE, referenceUrl: "data:ref" });
    expect(r.endpoint).toBe("fal-ai/nano-banana/edit");
    expect(r.input).toMatchObject({ image_urls: ["data:ref"] });
  });

  it("flux: exact size and seed; reference uses img2img strength", () => {
    const r = buildAiTextureRequest({ ...BASE, model: "flux-dev", aspect: "4:3", seed: 7 });
    expect(r.endpoint).toBe("fal-ai/flux/dev");
    expect(r.input).toMatchObject({ image_size: { width: 1024, height: 768 }, seed: 7 });
    const ref = buildAiTextureRequest({ ...BASE, model: "flux-schnell", referenceUrl: "data:ref", referenceStrength: 0.5 });
    expect(ref.endpoint).toBe("fal-ai/flux-general/image-to-image");
    expect(ref.input).toMatchObject({ image_url: "data:ref", strength: 0.5 });
  });

  it("rejects an unknown aspect", () => {
    expect(buildAiTextureRequest({ ...BASE, aspect: "7:1" }).input).toMatchObject({ aspect_ratio: "1:1" });
  });
});

describe("aspectSize", () => {
  it("long side on the wider axis, multiples of 16", () => {
    expect(aspectSize("16:9", 1024)).toEqual({ width: 1024, height: 576 });
    expect(aspectSize("9:16", 1024)).toEqual({ width: 576, height: 1024 });
    expect(aspectSize("1:1", 1000)).toEqual({ width: 1008, height: 1008 });
  });
});

describe("makeSeamless", () => {
  const rgba = (w: number, h: number, f: (x: number, y: number) => number) => {
    const a = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const v = f(x, y);
        a.set([v, v, v, 255], (y * w + x) * 4);
      }
    return a;
  };

  it("makes opposite edges match on a gradient that did not tile", () => {
    const w = 64;
    const h = 64;
    const out = makeSeamless(rgba(w, h, (x) => (x / (w - 1)) * 255), w, h);
    for (let y = 0; y < h; y += 8) {
      const left = out[(y * w + 0) * 4];
      const right = out[(y * w + w - 1) * 4];
      expect(Math.abs(left - right)).toBeLessThan(12);
    }
  });

  it("leaves a flat image unchanged", () => {
    const src = rgba(16, 16, () => 100);
    expect(Array.from(makeSeamless(src, 16, 16))).toEqual(Array.from(src));
  });
});

describe("AI_TEXTURE_NODE", () => {
  const CTX = { time: 0, step: 0, nodeId: "ai-test" };

  it("evaluates with no image and nothing wired", () => {
    const out = AI_TEXTURE_NODE.evaluate({}, AI_TEXTURE_NODE.defaultParams, CTX);
    expect(out.aspectRatio).toBe(1);
    expect(out.texture).toBeDefined();
  });

  it("offers every style in its Style select", () => {
    const fields = AI_TEXTURE_NODE.dynamicParamFields!({ id: "x", type: "texture/ai", params: {}, position: { x: 0, y: 0 } } as never);
    const style = fields.find((f) => f.id === "style");
    expect(style && style.kind === "select" ? style.options.length : 0).toBe(TEXTURE_STYLES.length);
  });
});

describe("aiTextureFileName", () => {
  it("slugs the prompt", () => {
    expect(aiTextureFileName("Mossy cobblestones, wet!")).toBe("ai_texture_mossy_cobblestones_wet");
    expect(aiTextureFileName("Pavés éclatés")).toBe("ai_texture_paves_eclates");
  });

  it("falls back without a prompt and stays short", () => {
    expect(aiTextureFileName("  ")).toBe("ai_texture");
    expect(aiTextureFileName("a ".repeat(60)).length).toBeLessThanOrEqual(51);
  });
});

describe("AI_TEXTURE_NODE save button", () => {
  const fieldsFor = (params: Record<string, unknown>) =>
    AI_TEXTURE_NODE.dynamicParamFields!({ id: "x", type: "texture/ai", params, position: { x: 0, y: 0 } } as never).map((f) => f.id);

  it("appears only once there is an image", () => {
    expect(fieldsFor({ imageData: "" })).not.toContain("saveButton");
    expect(fieldsFor({ imageData: "data:image/jpeg;base64,AA" })).toContain("saveButton");
  });
});
