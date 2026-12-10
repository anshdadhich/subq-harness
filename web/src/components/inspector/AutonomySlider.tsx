import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from "react";
import type { PermissionMode } from "@harness/protocol";

export const ACCESS_LEVELS: { id: PermissionMode; label: string; hint: string }[] = [
  { id: "ask", label: "Ask", hint: "Asks before every edit and before risky shell commands. Safe reads run freely." },
  { id: "auto", label: "Auto edits", hint: "Edits files and runs tests automatically, still asks for risky commands." },
  { id: "full", label: "Full access", hint: "Runs everything without asking." },
];

const LAST_LEVEL = ACCESS_LEVELS.length - 1;

export interface AutonomySliderProps {
  value: PermissionMode;
  onChange(mode: PermissionMode): void;
}

export default function AutonomySlider({ value, onChange }: AutonomySliderProps) {
  const index = Math.max(0, ACCESS_LEVELS.findIndex((level) => level.id === value));
  const [draft, setDraft] = useState(index);
  const trackRef = useRef<HTMLSpanElement>(null);
  const dragging = useRef(false);
  const emitted = useRef(index);

  useEffect(() => {
    emitted.current = index;
    if (!dragging.current) setDraft(index);
  }, [index]);

  const emit = (level: number) => {
    const next = Math.max(0, Math.min(LAST_LEVEL, level));
    setDraft(next);
    if (next === emitted.current) return;
    emitted.current = next;
    const mode = ACCESS_LEVELS[next]?.id;
    if (mode) onChange(mode);
  };

  const levelAt = (clientX: number): number => {
    const track = trackRef.current;
    if (!track) return draft;
    const rect = track.getBoundingClientRect();
    if (rect.width === 0) return draft;
    const ratio = (clientX - rect.left) / rect.width;
    return Math.max(0, Math.min(LAST_LEVEL, Math.round(ratio * LAST_LEVEL)));
  };

  const startDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    dragging.current = true;
    event.currentTarget.setPointerCapture(event.pointerId);
    event.currentTarget.focus({ preventScroll: true });
    emit(levelAt(event.clientX));
    event.preventDefault();
  };

  const moveDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return;
    emit(levelAt(event.clientX));
  };

  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return;
    dragging.current = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    let next: number | undefined;
    if (event.key === "ArrowRight" || event.key === "ArrowUp") next = Math.min(LAST_LEVEL, draft + 1);
    else if (event.key === "ArrowLeft" || event.key === "ArrowDown") next = Math.max(0, draft - 1);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = LAST_LEVEL;
    if (next === undefined) return;
    event.preventDefault();
    emit(next);
  };

  const level = ACCESS_LEVELS[draft] ?? ACCESS_LEVELS[0];
  const label = level?.label ?? "Ask";
  const percent = (draft / LAST_LEVEL) * 100;

  return (
    <div className="inspector-row autonomy">
      <span className="inspector-row__label">Autonomy</span>
      <div
        className="autonomy__slider"
        role="slider"
        tabIndex={0}
        aria-label="Autonomy"
        aria-orientation="horizontal"
        aria-valuemin={0}
        aria-valuemax={LAST_LEVEL}
        aria-valuenow={draft}
        aria-valuetext={label}
        aria-description={level?.hint}
        onKeyDown={onKeyDown}
        onPointerDown={startDrag}
        onPointerMove={moveDrag}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      >
        <span ref={trackRef} className="autonomy__track" aria-hidden="true">
          <span className="autonomy__fill" style={{ width: `${percent}%` }} />
          {ACCESS_LEVELS.map((entry, stop) => (
            <span
              key={entry.id}
              className={`autonomy__stop${stop <= draft ? " is-filled" : ""}`}
              style={{ left: `${(stop / LAST_LEVEL) * 100}%` }}
              title={entry.hint}
            />
          ))}
          <span className="autonomy__thumb" style={{ left: `${percent}%` }} />
        </span>
      </div>
      <span className="autonomy__value">{label}</span>
    </div>
  );
}
