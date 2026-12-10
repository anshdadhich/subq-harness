import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from "react";

export const AUTONOMY_LEVELS = ["Ask first", "Edit files", "Run tests", "Open PRs", "Deploy"] as const;

const DETENT_PCT = [28, 41, 54, 67, 80];

export interface AutonomySliderProps {
  value: number;
  onChange(level: number): void;
}

export default function AutonomySlider({ value, onChange }: AutonomySliderProps) {
  const clamped = Math.max(0, Math.min(AUTONOMY_LEVELS.length - 1, Math.round(value)));
  const [draft, setDraft] = useState(clamped);
  const dragging = useRef(false);
  const sliderRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!dragging.current) setDraft(clamped);
  }, [clamped]);

  const levelFromClientX = (clientX: number): number => {
    const rect = sliderRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return draft;
    const pct = ((clientX - rect.left) / rect.width) * 100;
    let best = 0;
    for (let index = 1; index < DETENT_PCT.length; index++) {
      const candidate = DETENT_PCT[index];
      const bestPct = DETENT_PCT[best];
      if (candidate === undefined || bestPct === undefined) continue;
      if (Math.abs(candidate - pct) < Math.abs(bestPct - pct)) best = index;
    }
    return best;
  };

  const commit = (level: number) => {
    setDraft(level);
    if (level !== clamped) onChange(level);
  };

  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    dragging.current = true;
    event.currentTarget.setPointerCapture(event.pointerId);
    setDraft(levelFromClientX(event.clientX));
  };

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return;
    setDraft(levelFromClientX(event.clientX));
  };

  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return;
    dragging.current = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    commit(levelFromClientX(event.clientX));
  };

  const onPointerCancel = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragging.current) return;
    dragging.current = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    setDraft(clamped);
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    let next: number | undefined;
    if (event.key === "ArrowRight" || event.key === "ArrowUp") next = Math.min(AUTONOMY_LEVELS.length - 1, draft + 1);
    else if (event.key === "ArrowLeft" || event.key === "ArrowDown") next = Math.max(0, draft - 1);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = AUTONOMY_LEVELS.length - 1;
    if (next === undefined) return;
    event.preventDefault();
    commit(next);
  };

  const label = AUTONOMY_LEVELS[draft] ?? "Ask first";

  return (
    <div
      ref={sliderRef}
      className="inspector-row autonomy"
      role="slider"
      tabIndex={0}
      aria-label="Autonomy"
      aria-orientation="horizontal"
      aria-valuemin={1}
      aria-valuemax={AUTONOMY_LEVELS.length}
      aria-valuenow={draft + 1}
      aria-valuetext={label}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onKeyDown={onKeyDown}
    >
      <span className="inspector-row__fill autonomy__fill" style={{ width: `${(DETENT_PCT[draft] ?? 28) + 4}%` }} />
      {DETENT_PCT.map((pct, index) => (
        <i key={pct} className="autonomy__detent" style={{ left: `${pct}%`, opacity: index <= draft ? 0 : 1 }} aria-hidden="true" />
      ))}
      <span className="inspector-row__label">Autonomy</span>
      <span className="inspector-row__value">{label}</span>
    </div>
  );
}
