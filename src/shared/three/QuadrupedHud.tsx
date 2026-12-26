import type { NodeInstance } from "../graph/types";
import { QUADRUPED_GAITS, RUN_GAITS, type QuadrupedGaitKey } from "../graph/ik/quadrupedGait";
import { RIG_QUADRUPED_MOTION_NODE, type QuadrupedInfo } from "../graph/nodes/quadruped";
import { Choice, StateButtons, StateStyle, useLiveInfo } from "./BipedHud";
import { HUD_PANEL_STYLE, HudBar, HudSeparator } from "./HudToolbars";
import { CommitSlider } from "./RigHuds";

const LOCOMOTIONS = [
  ["follow", "Follow", "The body goes where the node's pose (or a path) puts it; the gait reads its speed and turns"],
  ["drive", "Drive", "The body goes forward by itself at Speed, turning at Turn Rate"],
  ["inPlace", "In Place", "A treadmill: the body stays, the legs cycle under it"],
] as const;
const RUNS = RUN_GAITS.map((k) => (k === "auto" ? (["auto", "Trot → Gallop", "Trots, and gallops once that is quicker"] as const) : ([k, QUADRUPED_GAITS[k as QuadrupedGaitKey].label, `Always runs at a ${k}`] as const)));

/** Quadruped Motion's palette: the state being set, how the body is moved, its speed, and which paws are down. */
export function QuadrupedHud({ node, readInfo, onParams }: { node: NodeInstance; readInfo: () => QuadrupedInfo | null; onParams: (params: Record<string, unknown>, nodeId: string) => void }) {
  const info = useLiveInfo(readInfo);
  const p = node.params;
  const show = String(p.show ?? "auto");
  const set = (params: Record<string, unknown>) => onParams(params, node.id);
  const locomotion = (LOCOMOTIONS.find(([v]) => v === p.locomotion)?.[0] ?? "follow") as (typeof LOCOMOTIONS)[number][0];
  const speedId = show === "run" ? "runSpeed" : "speed";
  const row = (label: string, value: string, title: string) => (
    <div style={{ display: "flex", justifyContent: "space-between", gap: 14 }} title={title}>
      <span style={{ color: "#94a3b8" }}>{label}</span>
      <span style={{ fontVariantNumeric: "tabular-nums" }}>{value}</span>
    </div>
  );
  return (
    <>
      <HudBar>
        <StateButtons value={show} onChange={(v) => set({ show: v })} />
        <HudSeparator />
        <StateStyle def={RIG_QUADRUPED_MOTION_NODE} params={p} show={show} onParams={set} />
        {show === "auto" && <Choice value={locomotion} options={LOCOMOTIONS} onChange={(v) => set({ locomotion: v })} title="How the body moves" />}
        {(show === "auto" || show === "run") && <Choice value={String(p.runGait ?? "auto")} options={RUNS} onChange={(v) => set({ runGait: v })} title="Its running gait" />}
        {(show === "walk" || show === "run" || (show === "auto" && locomotion !== "follow")) && (
          <CommitSlider label="m/s" value={Number(p[speedId] ?? (show === "run" ? 5 : 1.2))} min={0} max={16} step={0.1} title="Speed. Stride and cadence follow from it and from the animal's size" onCommit={(speed) => set({ [speedId]: speed })} />
        )}
        {show === "auto" && locomotion === "drive" && (
          <CommitSlider label="°/s" value={Number(p.turnRate ?? 0)} min={-180} max={180} step={5} title="Turn rate: positive turns left" onCommit={(turnRate) => set({ turnRate })} />
        )}
      </HudBar>
      <div className="viewport-gp-hud" style={{ ...HUD_PANEL_STYLE, position: "absolute", top: 60, right: 12, padding: "8px 10px", minWidth: 180, display: "flex", flexDirection: "column", gap: 3 }}>
        {!info ? (
          <span style={{ color: "#94a3b8" }}>Wire a Quadruped Skeleton into Skeleton</span>
        ) : (
          <>
            <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 2 }}>
              <span style={{ fontWeight: 600 }}>{info.state}</span>
              <span style={{ display: "grid", gridTemplateColumns: "9px 9px", gap: 3, marginLeft: "auto" }} title="Paws on the ground, front pair above">
                {info.swing.map((up, i) => (
                  <span key={i} style={{ width: 9, height: 9, borderRadius: 4, background: up ? "rgba(255,255,255,0.15)" : "#22c55e" }} />
                ))}
              </span>
            </div>
            {row("Speed", `${info.speed.toFixed(2)} m/s`, "How fast the body is going")}
            {row("Strides", info.cadence > 0 ? `${info.cadence.toFixed(1)} /s` : "—", "Full strides a second: speed ÷ stride length")}
            {row("Stride", info.cadence > 0 ? `${info.stride.toFixed(2)} m` : "—", "From one paw's fall to its next")}
            {row("Ground contact", `${Math.round(info.duty * 100)} %`, "Share of the stride each paw is down")}
            {row("Natural pace", `${info.pace.walk.toFixed(1)} · ${info.pace.run.toFixed(1)} m/s`, `Its easy walk and its gallop, for a hip ${info.hipHeight.toFixed(2)} m high`)}
          </>
        )}
      </div>
    </>
  );
}
