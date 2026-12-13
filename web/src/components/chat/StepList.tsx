import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import type { UiToolCall } from "@harness/core/projection";
import { isResizing, onResizeEnd } from "../../lib/useResizable";
import * as api from "../../lib/api";
import { useSubagentSession } from "../../lib/useSubagentSession";
import { Spinner, ToolBody, ToolStatusMark, describeToolCounts, formatDuration, metaNumber, toolActivity, toolTarget } from "./ToolCard";

const AUTO_FOLD_MS = 7000;

export interface SubagentAccess {
  ids: ReadonlyMap<string, string>;
  statuses: ReadonlyMap<string, string>;
  inspect(sessionId: string, title: string): void;
}

export function StepList({ calls, subagents }: { calls: UiToolCall[]; subagents?: SubagentAccess }) {
  const listRef = useRef<HTMLOListElement>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [pillY, setPillY] = useState<number | null>(null);
  const [folded, setFolded] = useState(false);
  const settled = calls.every((call) => call.status !== "running");
  const failed = calls.some((call) => call.status === "error");
  const groups = groupCalls(calls);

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
    let pending = false;
    const measure = () => {
      if (isResizing()) {
        pending = true;
        return;
      }
      const step = openId ? list.querySelector<HTMLElement>(`[data-call-id="${CSS.escape(openId)}"]`) : null;
      const y = step ? step.offsetTop : null;
      setPillY((prev) => (prev === y ? prev : y));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    const off = onResizeEnd(() => {
      if (!pending) return;
      pending = false;
      measure();
    });
    return () => {
      observer.disconnect();
      off();
    };
  }, [openId, calls]);

  const openGroup = openId ? groups.find((group) => group[0]?.callId === openId) : undefined;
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
        <ToolStatusMark status={failed ? "error" : "done"} />
        <span className="step-fold__count">{describeToolCounts(calls)}</span>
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
      data-live={openGroup?.some((call) => call.status === "running") ? "on" : "off"}
      style={{ "--step-pill-y": `${pillY ?? 0}px` } as CSSProperties}
    >
      {groups.map((group) => (
        <Step
          key={group[0]?.callId}
          calls={group}
          open={openId === group[0]?.callId}
          subagents={subagents}
          onToggle={() => setOpenId((current) => (current === group[0]?.callId ? null : (group[0]?.callId ?? null)))}
        />
      ))}
    </ol>
  );
}

function Step({
  calls,
  open,
  subagents,
  onToggle,
}: {
  calls: UiToolCall[];
  open: boolean;
  subagents?: SubagentAccess;
  onToggle: () => void;
}) {
  const call = calls[calls.length - 1];
  const runningCall = calls.find((entry) => entry.status === "running");
  const running = runningCall !== undefined;
  const failed = calls.some((entry) => entry.status === "error");
  const status = running ? "running" : failed ? "error" : "done";
  const now = useTicker(running);
  const target = call ? toolTarget(call) : "";
  const totalMs = calls.reduce((sum, entry) => sum + (entry.durationMs ?? 0), 0);
  const time = running && runningCall
    ? `${Math.max(0, Math.round((now - runningCall.startedAt) / 1000))}s`
    : calls.some((entry) => entry.durationMs !== undefined)
      ? formatDuration(totalMs)
      : "";
  const isTask = call?.name === "task";
  const childId = isTask && target ? subagents?.ids.get(target) : undefined;
  const childStatus = isTask && target ? subagents?.statuses.get(target) : undefined;
  const childRunning = childStatus === "running";
  const live = running || childRunning;
  const taskType = isTask ? inputValue(call, "type") : undefined;
  const taskBackground = isTask && call?.input && typeof call.input === "object"
    ? (call.input as Record<string, unknown>).background === true
    : false;

  return (
    <li
      className={`step${live ? " is-live" : ""}${failed ? " is-error" : ""}${open ? " is-selected" : ""}${isTask ? " step--agent" : ""}`}
      data-call-id={calls[0]?.callId}
    >
      <button type="button" className="step__row" aria-expanded={open} onClick={onToggle}>
        <ToolStatusMark status={live ? "running" : status} />
        <span className="step__main">
          <code className="step__tool">{isTask ? "Subagent" : call?.name}</code>
          {target && <span className="step__note">{target}</span>}
          {calls.length > 1 && <span className="tag tag--num">{calls.length}×</span>}
          {taskType && <span className="tag">{taskType}</span>}
          {taskBackground && <span className="tag">background</span>}
          {childRunning && <span className="tag">running</span>}
          {call && <StepTag call={call} />}
        </span>
        <time className="step__time">{childRunning ? "running" : time}</time>
      </button>
      {running && runningCall && !isTask && (
        <ul className="checks">
          <li className="is-done">
            <CheckIcon />
            Arguments received
          </li>
          <li className="is-running">
            <Spinner />
            {toolActivity(runningCall)}
          </li>
        </ul>
      )}
      {failed && (
        <ul className="checks checks--error">
          {calls
            .filter((entry) => entry.status === "error")
            .map((entry) => (
              <li className="is-error" key={entry.callId}>
                <XIcon />
                {errorLine(entry)}
              </li>
            ))}
        </ul>
      )}
      {open && (
        <div className="step__body">
          {calls.map((entry) => (
            <ToolBody key={entry.callId} call={entry} />
          ))}
        </div>
      )}
      {isTask && childId && running ? <SubagentApproval sessionId={childId} /> : null}
      {isTask && childId ? (
        <div className="step__agent-link">
          <button type="button" className="step__agent-open" onClick={() => subagents?.inspect(childId, target)}>
            Inspect subagent
          </button>
        </div>
      ) : null}
    </li>
  );
}

function SubagentApproval({ sessionId }: { sessionId: string }) {
  const { projection } = useSubagentSession(sessionId);
  const approvals = projection?.approvals ?? [];
  if (approvals.length === 0) return null;
  const decide = (approvalId: string, decision: "approved" | "denied"): void => {
    void api.resolveApproval(sessionId, approvalId, decision, "once");
  };
  return (
    <>
      {approvals.map((approval) => (
        <div className="step__approval" key={approval.approvalId}>
          <span className="badge badge--warn">Needs approval</span>
          <span className="step__approval-tool truncate" title={approval.summary}>
            {approval.toolName}
          </span>
          <span className="grow" />
          <button type="button" className="btn btn--sm btn--primary" onClick={() => decide(approval.approvalId, "approved")}>
            Allow
          </button>
          <button type="button" className="btn btn--sm" onClick={() => decide(approval.approvalId, "denied")}>
            Deny
          </button>
        </div>
      ))}
    </>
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

function groupCalls(calls: UiToolCall[]): UiToolCall[][] {
  const groups: UiToolCall[][] = [];
  for (const call of calls) {
    const last = groups[groups.length - 1];
    const previous = last?.[0];
    const target = toolTarget(call);
    if (last && previous && target && previous.name === call.name && toolTarget(previous) === target) {
      last.push(call);
    } else {
      groups.push([call]);
    }
  }
  return groups;
}

function inputValue(call: UiToolCall | undefined, key: string): string | undefined {
  if (!call || !call.input || typeof call.input !== "object") return undefined;
  const value = (call.input as Record<string, unknown>)[key];
  return typeof value === "string" ? value : undefined;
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
