import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "vitest";
import type { Mat4, SdfShapeKind, SdfTree } from "../mesh/sdfTree";
import { UV_DENSITY } from "../mesh/uv";
import { lastSdfTreeMeshStats, polygonizeSdfTree, sdfTreeJobFor } from "./sdfTreeMesh";
import { instantiateWasmKernelsSync } from "./wasmKernels";

/**
 * The SDF tree mesher, JS and WASM, on a smooth union of N random primitives.
 * Skipped by plain `npm test`. Run with:
 *
 *   TSUJI_KERNEL_BENCH=1 npx vitest run src/shared/graph/offthread/sdfTreeMesh.bench.test.ts
 */
const ENABLED = process.env.TSUJI_KERNEL_BENCH === "1";

const KINDS: SdfShapeKind[] = ["sphere", "box", "cylinder", "capsule", "torus", "cone", "ellipsoid"];

function randomTree(count: number, seed = 3): SdfTree {
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const children: SdfTree[] = Array.from({ length: count }, (_, i) => ({
    kind: "shape",
    shape: KINDS[i % KINDS.length],
    size: [0.3 + rnd() * 0.3, 0.2 + rnd() * 0.3, 0.2 + rnd() * 0.2],
    round: 0.05,
    matrix: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, rnd() * 3 - 1.5, rnd() * 3 - 1.5, rnd() * 3 - 1.5, 1] as Mat4,
    color: i % 3 ? [rnd(), rnd(), rnd()] : null,
  }));
  return { kind: "op", op: "union", blend: 0.2, children };
}

function time(run: () => unknown): number {
  run();
  const samples: number[] = [];
  const deadline = performance.now() + 1500;
  while (samples.length < 3 || (performance.now() < deadline && samples.length < 20)) {
    const t = performance.now();
    run();
    samples.push(performance.now() - t);
  }
  samples.sort((a, b) => a - b);
  return samples[Math.floor(samples.length / 2)];
}

describe.skipIf(!ENABLED)("sdf tree kernel bench", () => {
  it("times the brick-pruned mesher, JS and WASM", () => {
    const wasm = instantiateWasmKernelsSync(readFileSync(join(__dirname, "tsuji_kernels.wasm")));
    const rows = ["| shapes | res | verts | bricks sampled / total | records per brick / total | JS ms | WASM ms |", "|---|---|---|---|---|---|---|"];
    for (const [shapes, resolution] of [
      [5, 64],
      [5, 128],
      [20, 64],
      [20, 128],
      [20, 256],
      [20, 512],
    ]) {
      const tree = randomTree(shapes);
      const job = () => sdfTreeJobFor(tree, resolution, UV_DENSITY);
      const js = time(() => polygonizeSdfTree(job()));
      const mesh = polygonizeSdfTree(job());
      const st = { ...lastSdfTreeMeshStats };
      const w = time(() => wasm.sdfTree(job()));
      rows.push(`| ${shapes} | ${resolution} | ${mesh.count} | ${st.sampledBricks} / ${st.totalBricks} | ${st.meanBrickRecords.toFixed(1)} / ${st.records} | ${js.toFixed(1)} | ${w.toFixed(1)} |`);
    }
    process.stdout.write(`\n${rows.join("\n")}\n\n`);
  }, 600000);
});
