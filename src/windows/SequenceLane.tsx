import { useEffect, useRef, useState } from "react";
import type { ClipSequence } from "../shared/graph/clipSequences";
import "./sequence-lane.css";

/** One colour each, in the order they come. */
export const sequenceColor = (i: number): string => ["#f472b6", "#38bdf8", "#facc15", "#4ade80", "#c084fc", "#fb923c"][i % 6];

export interface SequenceTools {
  sequences: ClipSequence[];
  /** The one being previewed, by its key. */
  previewing: string | null;
  onPreview: (sequence: ClipSequence) => void;
  onLoop: (sequence: ClipSequence, loop: boolean) => void;
  onOwnEnd: (sequence: ClipSequence, ownEnd: boolean) => void;
  onLength: (frames: number) => void;
}

interface SequenceLaneProps extends SequenceTools {
  length: number;
  pixelsPerFrame: number;
  width: number;
  /** Scrolled along with the keys below it. */
  scrollRef: React.RefObject<HTMLDivElement | null>;
  onFrameChange: (frame: number) => void;
}

/** A Timeline's sequences, under its ruler: what each one covers, a button to watch it, another to have it go round. */
export function SequenceLane({ sequences, previewing, onPreview, onLoop, onOwnEnd, onLength, length, pixelsPerFrame, width, scrollRef, onFrameChange }: SequenceLaneProps) {
  /** The length being dragged to, committed when let go: one undo step. */
  const [dragged, setDragged] = useState<number | null>(null);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);
  const end = dragged ?? length;

  const dragLength = (e: React.PointerEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const from = e.clientX;
    let next = length;
    const move = (m: PointerEvent) => setDragged((next = Math.max(1, Math.round(length + (m.clientX - from) / pixelsPerFrame))));
    const up = () => {
      stop.current?.();
      if (next !== length) onLength(next);
    };
    stop.current = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      stop.current = null;
      setDragged(null);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
  };

  return (
    <div ref={scrollRef} className="sequence-lane">
      <div style={{ position: "relative", width, height: "100%" }}>
        {sequences.length === 0 && <span className="sequence-lane-hint">Double-click the ruler for a marker, then double-click the marker to name it: a sequence starts there.</span>}
        {sequences.map((s, i) => {
          const playing = previewing === s.key;
          return (
            <div
              key={s.key}
              className={`sequence-band${playing ? " sequence-band-playing" : ""}`}
              style={{ left: s.start * pixelsPerFrame, width: Math.max(4, s.span * pixelsPerFrame - 1), ["--sequence" as string]: sequenceColor(i) }}
              title={`${s.label}: frames ${s.start} to ${s.end}${s.loop ? ", in a loop" : ""}`}
              onClick={() => onFrameChange(s.start)}
            >
              <button type="button" aria-label={playing ? `Stop ${s.label}` : `Watch ${s.label}`} title={playing ? "Stop" : "Watch this sequence, without playing the project"} onClick={(e) => { e.stopPropagation(); onPreview(s); }}>
                {playing ? "■" : "▶"}
              </button>
              <button type="button" aria-label={`Loop ${s.label}`} aria-pressed={s.loop} title={s.loop ? "Goes round until told otherwise — click for once" : "Plays once — click to have it go round"} onClick={(e) => { e.stopPropagation(); onLoop(s, !s.loop); }}>
                ⟳
              </button>
              {s.ownEnd !== null && !s.loop && (
                <button
                  type="button" aria-label={`${s.label} ends on its own pose`} aria-pressed={s.ownEnd}
                  title={s.ownEnd ? "Stops on its own last frame — click to arrive at the next sequence's first pose" : "Arrives at the next sequence's first pose — click to stop on its own last frame"}
                  onClick={(e) => { e.stopPropagation(); onOwnEnd(s, !s.ownEnd); }}
                >
                  ⇥
                </button>
              )}
              <span>{s.label}</span>
            </div>
          );
        })}
        <div className="sequence-lane-end" style={{ left: end * pixelsPerFrame }} title="Drag to change how long this Timeline is" onPointerDown={dragLength}>
          {dragged !== null && <span>{dragged} f</span>}
        </div>
      </div>
    </div>
  );
}
