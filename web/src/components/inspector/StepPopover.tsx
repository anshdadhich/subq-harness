import { useEffect, useState } from "react";
import type { CSSProperties, RefObject } from "react";
import type { StepSummary } from "@harness/core/projection";

export interface StepCallView {
  key: string;
  name: string;
  target: string;
  meta?: string;
  status: "ok" | "error" | "running";
}

export interface StepPopoverProps {
  step: StepSummary;
  index: number;
  total: number;
  spanLabel: string;
  calls: StepCallView[];
  pinned: boolean;
  caretLeft: string;
  rootRef?: RefObject<HTMLDivElement | null>;
  changedFile?: string;
  style?: CSSProperties;
  below?: boolean;
  onPointerEnter?(): void;
  onPointerLeave?(): void;
  onPin(): void;
  onClose(): void;
  onPrev(): void;
  onNext(): void;
  onOpenChat(): void;
  onFork(): void;
  onViewFiles(): void;
}

export default function StepPopover({
  step,
  index,
  total,
  spanLabel,
  calls,
  pinned,
  caretLeft,
  rootRef,
  changedFile,
  style,
  below = false,
  onPointerEnter,
  onPointerLeave,
  onPin,
  onClose,
  onPrev,
  onNext,
  onOpenChat,
  onFork,
  onViewFiles,
}: StepPopoverProps) {
  const [entered, setEntered] = useState(false);

  useEffect(() => {
    const frame = requestAnimationFrame(() => setEntered(true));
    return () => cancelAnimationFrame(frame);
  }, []);

  return (
    <div
      ref={rootRef}
      className={`popover timeline__pop${entered ? " is-entered" : ""}${below ? " is-below" : ""}`}
      style={style}
      id="timeline-step-popover"
      role="dialog"
      aria-label={`Step ${index + 1}: ${step.title}`}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
    >
      <div className="popover__card">
        <div className="popover__head">
          <StepNode status={step.status} />
          <b>{step.title}</b>
          <time>{spanLabel}</time>
          <span className="grow" />
          <button
            className="btn btn--ghost btn--icon btn--sm timeline__pin"
            aria-pressed={pinned}
            aria-label={pinned ? "Unpin step detail" : "Pin step detail"}
            title={pinned ? "Unpin" : "Pin"}
            onClick={onPin}
          >
            <PinIcon />
          </button>
          <button className="btn btn--ghost btn--icon btn--sm" aria-label="Close step detail" onClick={onClose}>
            <CloseIcon />
          </button>
        </div>

        <ul className="popover__list">
          {calls.length === 0 && <li className="is-muted">No tool calls in this step</li>}
          {calls.map((call) => {
            const path = splitTarget(call.target);
            return (
              <li key={call.key}>
                <CallIcon name={call.name} />
                <span className="popover__path">
                  {path.dir && <span>{path.dir}</span>}
                  {path.name || call.name}
                </span>
                {call.meta && <span className="popover__meta">{call.meta}</span>}
                <i className={`call-dot call-dot--${call.status}`} aria-hidden="true" />
              </li>
            );
          })}
        </ul>

        <div className="popover__acts">
          <button className="btn btn--sm" onClick={onOpenChat}>
            <ChatIcon />
            Open in chat
          </button>
          <button className="btn btn--sm" onClick={onFork}>
            <ForkIcon />
            Branch session from here
          </button>
          {changedFile ? (
            <button className="btn btn--sm btn--block" onClick={onViewFiles} title={changedFile}>
              <FileIcon />
              Open changed file
            </button>
          ) : null}
        </div>
      </div>

      <div className="popover__foot">
        <button className="btn btn--ghost btn--icon btn--sm" onClick={onPrev} disabled={index === 0} aria-label="Previous step">
          <LeftIcon />
        </button>
        <span>
          Step {index + 1} of {total}
        </span>
        <button className="btn btn--ghost btn--icon btn--sm" onClick={onNext} disabled={index === total - 1} aria-label="Next step">
          <RightIcon />
        </button>
      </div>

      <i className="popover__caret" style={{ left: caretLeft }} aria-hidden="true" />
    </div>
  );
}

function StepNode({ status }: { status: StepSummary["status"] }) {
  if (status === "running") {
    return (
      <svg className="spinner spinner--sm" viewBox="0 0 16 16" aria-hidden="true">
        <circle className="spinner__track" cx="8" cy="8" r="6.1" />
        <circle className="spinner__head" cx="8" cy="8" r="6.1" />
      </svg>
    );
  }
  return (
    <span className={`node${status === "error" ? " node--error" : ""}`} aria-hidden="true">
      {status === "error" ? <CloseIcon /> : <CheckIcon />}
    </span>
  );
}

function splitTarget(target: string): { dir: string; name: string } {
  const slash = target.lastIndexOf("/");
  if (slash === -1) return { dir: "", name: target };
  return { dir: target.slice(0, slash + 1), name: target.slice(slash + 1) };
}

function CallIcon({ name }: { name: string }) {
  const lower = name.toLowerCase();
  if (/(edit|write|patch|apply|replace|create)/.test(lower)) return <FileIcon />;
  if (/(shell|bash|run|exec|command)/.test(lower)) return <TerminalIcon />;
  if (/(read|grep|glob|search|web|fetch)/.test(lower)) return <SearchIcon />;
  if (/(task|agent|delegate)/.test(lower)) return <AgentsIcon />;
  return <ToolIcon />;
}

function CheckIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d="m3.8 8.4 2.7 2.7 5.7-6" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d="m4.3 4.3 7.4 7.4M11.7 4.3l-7.4 7.4" />
    </svg>
  );
}

function LeftIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M9.5 4.5 6 8l3.5 3.5" />
    </svg>
  );
}

function RightIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M6.5 4.5 10 8l-3.5 3.5" />
    </svg>
  );
}

function PinIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M9.9 1.9 14.1 6.1l-1.5.5L10.2 9l.2 2.6-1.3 1.3-6-6 1.3-1.3L7 5.8l2.4-2.4.5-1.5Z" />
      <path d="M6.1 9.9 2.5 13.5" />
    </svg>
  );
}

function ChatIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3 3.2h10c.66 0 1.2.54 1.2 1.2v5.6c0 .66-.54 1.2-1.2 1.2H7.4l-3 2.4v-2.4H3c-.66 0-1.2-.54-1.2-1.2V4.4c0-.66.54-1.2 1.2-1.2Z" />
    </svg>
  );
}

function ForkIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="4.6" cy="3.7" r="1.6" />
      <circle cx="4.6" cy="12.3" r="1.6" />
      <circle cx="11.4" cy="5.2" r="1.6" />
      <path d="M4.6 5.3v5.4M11.4 6.8c0 2.4-2.2 2.9-4.2 3.1-1.3.15-2.2.4-2.6.9" />
    </svg>
  );
}

function FileIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M4.4 2.2h4.5l3.3 3.3v7.1c0 .66-.54 1.2-1.2 1.2H4.4c-.66 0-1.2-.54-1.2-1.2V3.4c0-.66.54-1.2 1.2-1.2Z" />
      <path d="M8.8 2.4v2.2c0 .55.45 1 1 1H12" />
    </svg>
  );
}

function TerminalIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d="m3.2 4.2 4 3.8-4 3.8M8.8 12h4" />
    </svg>
  );
}

function SearchIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="7" cy="7" r="4.2" />
      <path d="m10.2 10.2 3.2 3.2" />
    </svg>
  );
}

function AgentsIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M8 1.9 13.3 4.95v6.1L8 14.1l-5.3-3.05v-6.1L8 1.9Z" />
      <path d="M2.9 5.1 8 8l5.1-2.9M8 8v5.9" />
    </svg>
  );
}

function ToolIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M6 2.2v2.6M10 2.2v2.6M4.3 4.8h7.4v2.4a3.7 3.7 0 0 1-7.4 0V4.8ZM8 10.9v3" />
    </svg>
  );
}
