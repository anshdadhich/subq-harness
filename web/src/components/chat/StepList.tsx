import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import type { UiToolCall } from "@harness/core/projection";
import { Spinner, ToolBody, formatDuration, metaNumber, toolActivity, toolTarget } from "./ToolCard";

const AUTO_FOLD_MS = 7000;

export function StepList({ calls }: { calls: UiToolCall[] }) {
  const listRef = useRef<HTMLOListElement>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [pillY, setPillY] = useState<number | null>(null);
  const [folded, setFolded] = useState(false);
  const settled = calls.every((call) => call.status !== "running");
  const failed = calls.some((call) => call.status === "error");

  useEffect(() => {
    if (!settled || openId) {
      setFolded(false);
      return;
    }
    const timer = window.setTimeout(() => setFolded(true), AUTO_FOLD_MS);
    return () => window.clearTimeout(timer);
  }, [settled, openId, calls.length]);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const measure = () => {
      const step = openId ? list.querySelector<HTMLElement>(`[data-call-id="${CSS.escape(openId)}"]`) : null;
      const y = step ? step.offsetTop : null;
      setPillY((prev) => (prev === y ? prev : y));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    return () => observer.disconnect();
  }, [openId, calls]);

  const openCall = openId ? calls.find((call) => call.callId === openId) : undefined;
  const totalMs = calls.reduce((sum, call) => sum + (call.durationMs ?? 0), 0);

  if (folded) {
    return (
      <button
        type="button"
        className="step-fold"
        aria-expanded={false}
        title={calls.map((call) => call.name).join(", ")}
        onClick={() => setFolded(false)}
      >
        <StepMarker status={failed ? "error" : "done"} />
        <span className="step-fold__count">
          {calls.length} step{calls.length === 1 ? "" : "s"}
        </span>
        <span className="step-fold__hint">{failed ? "finished with errors" : "finished"}</span>
        {totalMs > 0 && <time className="step-fold__time">{formatDuration(totalMs)}</time>}
        <svg className="icon icon--sm step-fold__chev" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M4.5 6.5 8 10l3.5-3.5" />
        </svg>
      </button>
    );
  }

  return (
    <ol
      ref={listRef}
      className="steps step-list"
      aria-label="Tool steps"
      data-pill={pillY === null ? "off" : "on"}
      data-live={openCall?.status === "running" ? "on" : "off"}
      style={{ "--step-pill-y": `${pillY ?? 0}px` } as CSSProperties}
    >
      {calls.map((call) => (
        <Step
          key={call.callId}
          call={call}
          open={openId === call.callId}
          onToggle={() => setOpenId((current) => (current === call.callId ? null : call.callId))}
        />
      ))}
    </ol>
  );
}

function Step({ call, open, onToggle }: { call: UiToolCall; open: boolean; onToggle: () => void }) {
  const now = useTicker(call.status === "running");
  const target = toolTarget(call);
  const time =
    call.status === "running"
      ? `${Math.max(0, Math.round((now - call.startedAt) / 1000))}s`
      : formatDuration(call.durationMs);

  return (
    <li
      className={`step${call.status === "running" ? " is-live" : ""}${call.status === "error" ? " is-error" : ""}${
        open ? " is-selected" : ""
      }`}
      data-call-id={call.callId}
    >
      <button type="button" className="step__row" aria-expanded={open} onClick={onToggle}>
        <StepMarker status={call.status} />
        <span className="step__main">
          <code className="step__tool">{call.name}</code>
          {target && <span className="step__note">{target}</span>}
          <StepTag call={call} />
        </span>
        <time className="step__time">{time}</time>
      </button>
      {call.status === "running" && (
        <ul className="checks">
          <li className="is-done">
            <CheckIcon />
            Arguments received
          </li>
          <li className="is-running">
            <Spinner />
            {toolActivity(call)}
          </li>
        </ul>
      )}
      {call.status === "error" && (
        <ul className="checks checks--error">
          <li className="is-error">
            <XIcon />
            {errorLine(call)}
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

function StepTag({ call }: { call: UiToolCall }): ReactNode {
  if (call.status !== "done") return null;
  const additions = metaNumber(call.meta, "additions", "added", "linesAdded");
  const deletions = metaNumber(call.meta, "deletions", "removed", "linesRemoved");
  if (additions !== undefined) {
    return (
      <span className="tag tag--num">
        <span className="tag__add">+{additions}</span>
        <span className="tag__del">−{deletions ?? 0}</span>
      </span>
    );
  }
  if (call.name === "shell") {
    const exit = /^\[exit code: (-?\d+)\]$/m.exec(call.output ?? "")?.[1];
    if (exit !== undefined) {
      return <span className={`tag tag--num${exit === "0" ? "" : " tag--warn"}`}>exit {exit}</span>;
    }
  }
  return null;
}

function errorLine(call: UiToolCall): string {
  const line = (call.output ?? "").trim().split("\n")[0] ?? "";
  return line || "Tool call failed";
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
