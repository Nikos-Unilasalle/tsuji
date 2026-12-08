import { OPC_COMBINE, OPC_SHAPE, SDF_RECORD, sdShape, type SdfProgram } from "../graph/mesh/sdfTree";
import { guardedOperands } from "./sdfRaymarch";

/*
 * The plain field exactly as the unrolled GLSL computes it, guards included
 * (sdfRaymarch.ts unrolled, SDF_GUARD_FAR), replayed on the CPU — for tests
 * and work counts. Programs with guards hold no domains or grids, so shapes
 * and combines are all it needs to run.
 */
export function guardedField(program: SdfProgram, eps: number, useGuards = true) {
  const r = program.records;
  const guards = useGuards ? guardedOperands(program) : new Map<number, { combine: number; a: number; b: number }>();
  let skipped = 0;
  let shapes = 0;
  const d: number[] = [];
  const at = (px: number, py: number, pz: number): number => {
    let sp = 0;
    for (let i = 0; i < program.count; i++) {
      const g = guards.get(i);
      if (g) {
        const c = g.combine * SDF_RECORD;
        const k = r[c + 2];
        const reach = r[c + 1] === 0 ? Math.min(d[g.a], eps * 100 + 2 * k) : -d[g.a];
        const gb =
          r[c + 11] > 0.5
            ? Math.hypot(px - Math.min(Math.max(px, r[c + 4]), r[c + 8]), py - Math.min(Math.max(py, r[c + 5]), r[c + 9]), pz - Math.min(Math.max(pz, r[c + 6]), r[c + 10]))
            : 0;
        const gd = gb > 0 ? gb - r[c + 7] : -1e30;
        if (gd >= reach + k) {
          d[g.b] = gd;
          sp = g.b + 1;
          i = g.combine - 1; // resume at the combine
          skipped++;
          continue;
        }
      }
      const o = i * SDF_RECORD;
      if (r[o] === OPC_SHAPE) {
        shapes++;
        const lx = r[o + 2] * px + r[o + 3] * py + r[o + 4] * pz + r[o + 5];
        const ly = r[o + 6] * px + r[o + 7] * py + r[o + 8] * pz + r[o + 9];
        const lz = r[o + 10] * px + r[o + 11] * py + r[o + 12] * pz + r[o + 13];
        d[sp++] = sdShape(r[o + 1], lx, ly, lz, r[o + 15], r[o + 16], r[o + 17], r[o + 18]) * r[o + 14];
        continue;
      }
      if (r[o] !== OPC_COMBINE) throw new Error(`opcode ${r[o]} not replayed`);
      const op = r[o + 1], k = r[o + 2];
      const a = sp - 2, b = sp - 1;
      const x0 = op === 0 ? d[a] : -d[a];
      const y0 = op === 2 ? -d[b] : d[b];
      let h: number, v: number;
      if (k > 0) {
        h = Math.max(0, Math.min(1, 0.5 + (0.5 * (y0 - x0)) / k));
        v = x0 * h + y0 * (1 - h) - k * h * (1 - h);
      } else {
        h = x0 < y0 ? 1 : 0;
        v = h ? x0 : y0;
      }
      d[a] = op === 0 ? v : -v;
      sp--;
    }
    return d[0];
  };
  return { at, skipped: () => skipped, shapes: () => shapes };
}
