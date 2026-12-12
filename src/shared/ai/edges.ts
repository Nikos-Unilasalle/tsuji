/**
 * Edge map for the AI Render "canny" control: white contours on black.
 *
 * Built from two sources and merged — the capture's luminance (texture,
 * shading, outlines) and the scene depth's discontinuities (silhouettes,
 * which stay sharp even for a white object against a white background,
 * where the colour alone has almost no edge).
 */

/** Luma of RGBA bytes. */
export function luminance(rgba: Uint8ClampedArray, w: number, h: number): Float32Array {
  const g = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) g[i] = 0.299 * rgba[i * 4] + 0.587 * rgba[i * 4 + 1] + 0.114 * rgba[i * 4 + 2];
  return g;
}

/**
 * Sobel gradient magnitude of a 3×3-blurred image, normalised to [0, 1] by
 * its own maximum. Border pixels are 0.
 */
export function sobelMagnitude(src: Float32Array, w: number, h: number): Float32Array {
  const b = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      let s = 0;
      for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) s += src[(y + j) * w + x + k];
      b[y * w + x] = s / 9;
    }
  }
  const mag = new Float32Array(w * h);
  let max = 0;
  for (let y = 2; y < h - 2; y++) {
    for (let x = 2; x < w - 2; x++) {
      const i = y * w + x;
      const gx = -b[i - w - 1] - 2 * b[i - 1] - b[i + w - 1] + b[i - w + 1] + 2 * b[i + 1] + b[i + w + 1];
      const gy = -b[i - w - 1] - 2 * b[i - w] - b[i - w + 1] + b[i + w - 1] + 2 * b[i + w] + b[i + w + 1];
      const m = Math.hypot(gx, gy);
      mag[i] = m;
      if (m > max) max = m;
    }
  }
  if (max > 0) for (let i = 0; i < mag.length; i++) mag[i] /= max;
  return mag;
}

/** Binary edges (255/0) where any of the normalised magnitudes passes its threshold. */
export function mergeEdges(maps: Array<{ mag: Float32Array; threshold: number }>, size: number): Uint8Array {
  const out = new Uint8Array(size);
  for (const { mag, threshold } of maps) {
    for (let i = 0; i < size; i++) if (mag[i] > threshold) out[i] = 255;
  }
  return out;
}

async function pixels(dataUrl: string, w: number, h: number): Promise<Uint8ClampedArray | null> {
  const img = new Image();
  img.src = dataUrl;
  await img.decode();
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0, w, h);
  return ctx.getImageData(0, 0, w, h).data;
}

/** Edge map (PNG data URI) of the capture, plus the depth's silhouettes when there is a depth. */
export async function edgeMap(imageUrl: string, depthUrl: string | null, w: number, h: number): Promise<string | null> {
  const rgb = await pixels(imageUrl, w, h);
  if (!rgb) return null;
  const maps = [{ mag: sobelMagnitude(luminance(rgb, w, h), w, h), threshold: 0.12 }];
  if (depthUrl) {
    const d = await pixels(depthUrl, w, h);
    if (d) maps.push({ mag: sobelMagnitude(luminance(d, w, h), w, h), threshold: 0.08 });
  }
  const edges = mergeEdges(maps, w * h);
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  const ctx = c.getContext("2d");
  if (!ctx) return null;
  const img = ctx.createImageData(w, h);
  for (let i = 0; i < w * h; i++) {
    img.data[i * 4] = img.data[i * 4 + 1] = img.data[i * 4 + 2] = edges[i];
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return c.toDataURL("image/png");
}
