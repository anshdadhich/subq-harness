import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import type { PermissionMode } from "@harness/protocol";

export const AUTONOMY_LEVELS = ["Ask first", "Edit files", "Run tests", "Open PRs", "Deploy"] as const;

const LAST_LEVEL = AUTONOMY_LEVELS.length - 1;

const PERMISSION_MODES: ReadonlyArray<{ id: PermissionMode; label: string; hint: string }> = [
  { id: "ask", label: "Ask", hint: "Approve every tool call" },
  { id: "auto", label: "Auto", hint: "Allow actions up to the autonomy level" },
  { id: "full", label: "Full", hint: "Allow every tool call" },
];

export interface AutonomySliderProps {
  value: number;
  onChange(level: number): void;
}

export interface PermissionControlProps {
  value: PermissionMode;
  onChange(mode: PermissionMode): void;
}

export default function AutonomySlider({ value, onChange }: AutonomySliderProps) {
  const clamped = Math.max(0, Math.min(LAST_LEVEL, Math.round(value)));
  const [draft, setDraft] = useState(clamped);

  useEffect(() => {
    setDraft(clamped);
  }, [clamped]);

  const commit = (level: number) => {
    const next = Math.max(0, Math.min(LAST_LEVEL, level));
    setDraft(next);
    if (next !== clamped) onChange(next);
  };

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    let next: number | undefined;
    if (event.key === "ArrowRight" || event.key === "ArrowUp") next = Math.min(LAST_LEVEL, draft + 1);
    else if (event.key === "ArrowLeft" || event.key === "ArrowDown") next = Math.max(0, draft - 1);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = LAST_LEVEL;
    if (next === undefined) return;
    event.preventDefault();
    commit(next);
  };

  const label = AUTONOMY_LEVELS[draft] ?? AUTONOMY_LEVELS[0];

  return (
    <div
      className="inspector-row autonomy"
      role="slider"
      tabIndex={0}
      aria-label="Autonomy"
      aria-orientation="horizontal"
      aria-valuemin={1}
      aria-valuemax={AUTONOMY_LEVELS.length}
      aria-valuenow={draft + 1}
      aria-valuetext={label}
      onKeyDown={onKeyDown}
    >
      <span className="inspector-row__label">Autonomy</span>
      <span className="autonomy__segments">
        {AUTONOMY_LEVELS.map((level, index) => (
          <button
            key={level}
            type="button"
            tabIndex={-1}
            className={`autonomy__seg${index <= draft ? " is-filled" : ""}`}
            title={level}
            aria-label={level}
            onClick={() => commit(index)}
          />
        ))}
      </span>
      <span className="inspector-row__value autonomy__value">{label}</span>
    </div>
  );
}

export function PermissionControl({ value, onChange }: PermissionControlProps) {
  const groupRef = useRef<HTMLDivElement>(null);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const current = PERMISSION_MODES.findIndex((mode) => mode.id === value);
    let next: PermissionMode | undefined;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      next = PERMISSION_MODES[(current + 1) % PERMISSION_MODES.length]?.id;
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      next = PERMISSION_MODES[(current - 1 + PERMISSION_MODES.length) % PERMISSION_MODES.length]?.id;
    } else if (event.key === "Home") {
      next = PERMISSION_MODES[0]?.id;
    } else if (event.key === "End") {
      next = PERMISSION_MODES[PERMISSION_MODES.length - 1]?.id;
    }
    if (!next) return;
    event.preventDefault();
    if (next !== value) onChange(next);
    groupRef.current?.querySelector<HTMLButtonElement>(`[data-mode="${next}"]`)?.focus();
  };

  return (
    <div className="inspector-row permission" role="radiogroup" aria-label="Permission mode">
      <span className="inspector-row__label">Permission</span>
      <div ref={groupRef} className="seg permission__seg" onKeyDown={onKeyDown}>
        {PERMISSION_MODES.map((mode) => (
          <button
            key={mode.id}
            type="button"
            role="radio"
            data-mode={mode.id}
            tabIndex={value === mode.id ? 0 : -1}
            aria-checked={value === mode.id}
            className={value === mode.id ? "is-active" : undefined}
            title={mode.hint}
            onClick={() => {
              if (value !== mode.id) onChange(mode.id);
            }}
          >
            {mode.label}
          </button>
        ))}
      </div>
    </div>
  );
}

export const EFFORT_LEVELS = [
  { id: "low", label: "Low", hint: "Fast, minimal reasoning" },
  { id: "medium", label: "Medium", hint: "Balanced reasoning" },
  { id: "high", label: "High", hint: "Deep reasoning, slower" },
] as const;

export interface EffortControlProps {
  value?: string;
  onChange(effort: string): void;
}

export function EffortControl({ value, onChange }: EffortControlProps) {
  return (
    <div className="inspector-row permission" role="radiogroup" aria-label="Reasoning effort">
      <span className="inspector-row__label">Effort</span>
      <div className="seg permission__seg">
        {EFFORT_LEVELS.map((level) => (
          <button
            key={level.id}
            type="button"
            role="radio"
            tabIndex={value === level.id ? 0 : -1}
            aria-checked={value === level.id}
            className={value === level.id ? "is-active" : undefined}
            title={level.hint}
            onClick={() => {
              if (value !== level.id) onChange(level.id);
            }}
          >
            {level.label}
          </button>
        ))}
      </div>
    </div>
  );
}
