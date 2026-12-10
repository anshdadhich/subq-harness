import { useEffect, useState } from "react";
import type { UiToolCall } from "@harness/core/projection";
import { Spinner, ToolBody, formatDuration, toolTarget, toolTitle } from "./ToolCard";

export function StepList({ calls }: { calls: UiToolCall[] }) {
  return (
    <ol className="steps step-list" aria-label="Tool steps">
      {calls.map((call) => (
        <Step key={call.callId} call={call} />
      ))}
    </ol>
  );
}

function Step({ call }: { call: UiToolCall }) {
  const [open, setOpen] = useState(false);
  const now = useTicker(call.status === "running");
  const target = toolTarget(call);
  const time =
    call.status === "running"
      ? `${Math.max(0, Math.round((now - call.startedAt) / 1000))}s`
      : formatDuration(call.durationMs);

  return (
    <li
      className={`step${call.status === "running" ? " is-live" : ""}${call.status === "done" ? " is-done" : ""}${
        call.status === "error" ? " is-error" : ""
      }`}
    >
      <button type="button" className="step__row" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <StepMarker status={call.status} />
        <span className="step__main">
          <b>{toolTitle(call.name)}</b>
          {target && <span className="step__note">{target}</span>}
        </span>
        <span className="step__time">{time}</span>
      </button>
      {call.status === "running" && (
        <ul className="checks">
          <li className="is-done">
            <CheckIcon />
            Arguments received
          </li>
          <li className="is-running">
            <Spinner />
            {target ? `Working on ${target}` : `Running ${call.name}`}
          </li>
        </ul>
      )}
      {open && (
        <div className="step__body">
          <ToolBody call={call} />
        </div>
      )}
    </li>
  );
}

function useTicker(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}

function StepMarker({ status }: { status: UiToolCall["status"] }) {
  if (status === "running") return <Spinner />;
  if (status === "error") {
    return (
      <span className="node node--error">
        <XIcon />
      </span>
    );
  }
  return (
    <span className="node">
      <CheckIcon />
    </span>
  );
}

function CheckIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d="m3.8 8.4 2.7 2.7 5.7-6" />
    </svg>
  );
}

function XIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d="m4.3 4.3 7.4 7.4M11.7 4.3l-7.4 7.4" />
    </svg>
  );
}
