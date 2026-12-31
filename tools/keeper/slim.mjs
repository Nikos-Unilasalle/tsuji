/**
 * Makes the models of The Keeper's Memory light to download: node tools/keeper/slim.mjs [FILE.glb …]
 *
 * Run it last, after prep.py and pieces.py; a file already done is left alone. The geometry is packed by meshopt and the
 * pictures become WebP, which three.js opens by itself. The numbers stay plain floats once opened, only rounded, so the
 * nodes that read a model's vertices see no difference. Needs `cwebp`.
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MeshoptEncoder } from "meshoptimizer/encoder";

const DEMOS = join(import.meta.dirname, "../../public/demos");
const PACK = "EXT_meshopt_compression", WEBP = "EXT_texture_webp";
/** Bits kept: a tenth of a millimetre across a whole room, a fraction of a pixel in its pictures. */
const BITS = { POSITION: 17, NORMAL: 10, TEXCOORD_0: 17 };
const QUALITY = 78;

await MeshoptEncoder.ready;
const work = mkdtempSync(join(tmpdir(), "slim-"));

function webp(bytes) {
  const from = join(work, "in"), to = join(work, "out.webp");
  writeFileSync(from, bytes);
  execFileSync("cwebp", ["-quiet", "-m", "6", "-sharp_yuv", "-q", String(QUALITY), from, "-o", to]);
  return readFileSync(to);
}

function slim(file) {
  const data = readFileSync(file);
  const size = data.readUInt32LE(12);
  const gltf = JSON.parse(data.subarray(20, 20 + size).toString());
  if (gltf.extensionsUsed?.includes(PACK)) return null;
  const blob = data.subarray(28 + size);
  const raw = (view) => blob.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength);
  const chunks = [], views = [], accessors = [];
  let length = 0, unpacked = 0;
  const put = (bytes) => {
    const at = length;
    chunks.push(bytes, Buffer.alloc(-bytes.length & 3));
    length += bytes.length + (-bytes.length & 3);
    return { buffer: 0, byteOffset: at, byteLength: bytes.length };
  };
  const packed = (bytes, count, byteStride, mode, filter) => {
    const encoded = Buffer.from(MeshoptEncoder.encodeGltfBuffer(bytes, count, byteStride, mode));
    const view = { buffer: 1, byteOffset: unpacked, byteLength: count * byteStride, ...(mode === "ATTRIBUTES" && { byteStride }) };
    unpacked += (count * byteStride + 3) & ~3;
    views.push({ ...view, extensions: { [PACK]: { ...put(encoded), byteStride, count, mode, ...(filter && { filter }) } } });
    return views.length - 1;
  };

  for (const mesh of gltf.meshes) for (const part of mesh.primitives) {
    const read = (index) => {
      const a = gltf.accessors[index], width = { SCALAR: 1, VEC2: 2, VEC3: 3 }[a.type];
      const Kind = { 5126: Float32Array, 5125: Uint32Array, 5123: Uint16Array }[a.componentType];
      const view = raw(gltf.bufferViews[a.bufferView]);
      if (!Kind || !width || gltf.bufferViews[a.bufferView].byteStride) throw new Error(`${file}: a layout this does not read`);
      const start = view.byteOffset + (a.byteOffset ?? 0), bytes = a.count * width * Kind.BYTES_PER_ELEMENT;
      return { a, width, values: new Kind(view.buffer.slice(start, start + bytes)) };
    };
    // Triangles in an order that packs well, then corners in the order they are met.
    const ordered = Uint32Array.from(read(part.indices).values);
    const [order, kept] = MeshoptEncoder.reorderMesh(ordered, true, true);
    for (const [name, at] of Object.entries(part.attributes)) {
      const { a, width, values } = read(at);
      const moved = new Float32Array(kept * width);
      for (let i = 0; i < a.count; i++) if (order[i] !== 0xffffffff) moved.set(values.subarray(i * width, (i + 1) * width), order[i] * width);
      const stride = width * 4;
      const bits = BITS[name];
      if (!bits || a.componentType !== 5126) throw new Error(`${file}: ${name} is not expected`);
      const rounded = MeshoptEncoder.encodeFilterExp(moved, kept, stride, bits, "SharedComponent");
      const accessor = { bufferView: packed(rounded, kept, stride, "ATTRIBUTES", "EXPONENTIAL"), componentType: 5126, count: kept, type: a.type };
      if (name === "POSITION") Object.assign(accessor, { min: a.min, max: a.max });
      part.attributes[name] = accessors.push(accessor) - 1;
    }
    const wide = kept > 65535;
    const corners = wide ? ordered : Uint16Array.from(ordered);
    part.indices = accessors.push({ bufferView: packed(new Uint8Array(corners.buffer), corners.length, wide ? 4 : 2, "TRIANGLES"), componentType: wide ? 5125 : 5123, count: corners.length, type: "SCALAR" }) - 1;
  }

  // The same picture is kept once, however many materials wear it.
  const seen = new Map(), images = [];
  const moved = (gltf.images ?? []).map((image) => {
    const bytes = raw(gltf.bufferViews[image.bufferView]);
    const key = createHash("sha1").update(bytes).digest("hex");
    if (!seen.has(key)) {
      views.push(put(webp(bytes)));
      seen.set(key, images.push({ mimeType: "image/webp", bufferView: views.length - 1, ...(image.name && { name: image.name }) }) - 1);
    }
    return seen.get(key);
  });
  const textures = gltf.textures?.map(({ source, ...rest }) => ({ ...rest, extensions: { [WEBP]: { source: moved[source] } } }));

  const needs = [PACK, ...(textures ? [WEBP] : [])];
  Object.assign(gltf, {
    accessors, bufferViews: views, ...(textures && { textures, images }),
    buffers: [{ byteLength: length }, { byteLength: unpacked, extensions: { [PACK]: { fallback: true } } }],
    extensionsUsed: [...(gltf.extensionsUsed ?? []), ...needs], extensionsRequired: [...(gltf.extensionsRequired ?? []), ...needs],
  });
  let text = Buffer.from(JSON.stringify(gltf));
  text = Buffer.concat([text, Buffer.alloc(-text.length & 3, " ")]);
  const word = (...n) => Buffer.from(Uint32Array.from(n).buffer);
  const out = Buffer.concat([word(0x46546c67, 2, 28 + text.length + length, text.length, 0x4e4f534a), text, word(length, 0x004e4942), ...chunks]);
  writeFileSync(file, out);
  return [data.length, out.length];
}

const named = process.argv.slice(2);
const files = named.length ? named : readdirSync(DEMOS).filter((f) => /^keeper.*\.glb$/.test(f)).map((f) => join(DEMOS, f));
let before = 0, after = 0;
for (const file of files) {
  const sizes = slim(file);
  if (!sizes) continue;
  before += sizes[0], after += sizes[1];
  console.log(file.split("/").pop(), ...sizes.map((s) => `${Math.round(s / 1024)} KB`));
}
rmSync(work, { recursive: true });
console.log(`${Math.round(before / 1024)} KB → ${Math.round(after / 1024)} KB`);
