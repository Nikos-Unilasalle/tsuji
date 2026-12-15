import fs from "node:fs";
import { defineConfig } from "vite";
import { configDefaults } from "vitest/config";
import react from "@vitejs/plugin-react";

// @ts-expect-error process is a nodejs global
const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
/**
 * Dev server only: the music engine spike (src/shared/music/spike) posts its log lines here, so what it measures inside
 * Tauri's WKWebView, which has no console on stdout, lands in the dev server's output.
 */
const musicSpikeLog = {
  name: "tsuji-music-spike-log",
  apply: "serve" as const,
  configureServer(server: { middlewares: { use: (path: string, fn: (req: any, res: any) => void) => void } }) {
    server.middlewares.use("/__music-spike-log", (req, res) => {
      let body = "";
      req.on("data", (c: { toString(): string }) => (body += c.toString()));
      req.on("end", () => {
        console.log(`[music-spike] ${req.headers["user-agent"]?.includes("Chrome") ? "chrome" : "webkit"} · ${body}`);
        res.end();
      });
    });
  },
};

/**
 * MotionBricks (rig/motionbricks): ONNX Runtime Web and the character GLBs are served from node_modules under
 * vendor/ rather than fetched from jsDelivr, so the runtime is the one pinned in package.json and works offline
 * (only the model itself still downloads). Only the two ORT builds three-motionbricks imports are shipped: the
 * WebAssembly one and the WebGPU one, each with the .mjs/.wasm pair it loads next to itself.
 */
const VENDOR_FILES: Record<string, string> = {
  "vendor/ort/ort.wasm.min.mjs": "node_modules/onnxruntime-web/dist/ort.wasm.min.mjs",
  "vendor/ort/ort-wasm-simd-threaded.mjs": "node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.mjs",
  "vendor/ort/ort-wasm-simd-threaded.wasm": "node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm",
  "vendor/ort/ort.webgpu.min.mjs": "node_modules/onnxruntime-web/dist/ort.webgpu.min.mjs",
  "vendor/ort/ort-wasm-simd-threaded.asyncify.mjs": "node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.mjs",
  "vendor/ort/ort-wasm-simd-threaded.asyncify.wasm": "node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.asyncify.wasm",
};
const MOTIONBRICKS_ASSETS = "node_modules/three-motionbricks/assets";
const MOTIONBRICKS_ASSET_FILES = [
  "unitree_g1.glb",
  "robots/unitree_h1.glb",
  "robots/booster_t1.glb",
  "robots/robotis_op3.glb",
  "characters/robot_expressive.glb",
  "characters/astronaut.glb",
  "characters/polybot.glb",
];
for (const f of MOTIONBRICKS_ASSET_FILES) VENDOR_FILES[`vendor/motionbricks/${f}`] = `${MOTIONBRICKS_ASSETS}/${f}`;

/** Model packs made by tools/pack-motionbricks-soma.sh, when they exist (git-ignored, so a fresh checkout has none). */
const MODEL_PACKS: Record<string, string> = { "vendor/models/soma/": "models/motionbricks/soma/" };
function vendorSource(path: string): string | undefined {
  if (VENDOR_FILES[path]) return VENDOR_FILES[path];
  for (const [url, dir] of Object.entries(MODEL_PACKS)) {
    if (!path.startsWith(url)) continue;
    const rest = path.slice(url.length);
    if (!rest || rest.includes("..") || rest.includes("/")) return undefined;
    const file = dir + rest;
    return fs.existsSync(file) ? file : undefined;
  }
  return undefined;
}
function packFiles(): [string, string][] {
  return Object.entries(MODEL_PACKS).flatMap(([url, dir]) =>
    fs.existsSync(dir) ? fs.readdirSync(dir).map((f): [string, string] => [url + f, dir + f]) : [],
  );
}

const motionBricksVendor = {
  name: "tsuji-motionbricks-vendor",
  configureServer(server: { middlewares: { use: (fn: (req: any, res: any, next: () => void) => void) => void } }) {
    server.middlewares.use((req, res, next) => {
      const path = decodeURIComponent(String(req.url ?? "").split("?")[0]).replace(/^\//, "");
      const source = vendorSource(path);
      if (!source) return next();
      const type = path.endsWith(".wasm")
        ? "application/wasm"
        : path.endsWith(".mjs")
          ? "text/javascript"
          : path.endsWith(".glb")
            ? "model/gltf-binary"
            : path.endsWith(".json")
              ? "application/json"
              : "application/octet-stream";
      res.setHeader("Content-Type", type);
      fs.createReadStream(source).pipe(res);
    });
  },
  generateBundle(this: { emitFile: (f: { type: "asset"; fileName: string; source: Uint8Array }) => void }) {
    for (const [fileName, source] of [...Object.entries(VENDOR_FILES), ...packFiles()]) {
      this.emitFile({ type: "asset", fileName, source: fs.readFileSync(source) });
    }
  },
};

export default defineConfig(async () => ({
  base: "./",
  plugins: [react(), musicSpikeLog, motionBricksVendor],

  // @xyflow/react pulls its own nested copy of react/react-dom as a
  // dependency (visible in `npm ls` even though npm dedupes it on disk) —
  // without this, Vite's dev-time dependency pre-bundler can resolve that
  // nested copy as a module instance distinct from the app's own, and every
  // hook inside ReactFlow throws "Invalid hook call" against the wrong
  // React. Forces one resolved instance regardless of which import path led
  // there.
  resolve: {
    dedupe: ["react", "react-dom"],
  },

  // Belt and suspenders alongside dedupe: force react/react-dom/@xyflow/react
  // into the SAME pre-bundle pass. A partial pre-bundle — some deps
  // optimized, others loaded as raw ESM straight from node_modules — is a
  // separate, well-documented way to end up with two live React module
  // instances even when dedupe is set and disk-level resolution is already
  // deduped.
  optimizeDeps: {
    include: ["react", "react-dom", "@xyflow/react"],
    // Its worker sits next to it (new URL("motionbricks.worker.js", import.meta.url)); pre-bundling would move
    // the module into .vite/deps and the worker URL would 404.
    exclude: ["three-motionbricks"],
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },

  test: {
    environment: "node",
    testTimeout: 15_000,
    // Other checkouts (git worktrees) hold their own copy of every test; only this tree's count.
    exclude: [...configDefaults.exclude, ".claude/worktrees/**"],
  },
}));
