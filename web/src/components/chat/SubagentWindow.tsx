import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import * as api from "../../lib/api";
import { useSubagentSession } from "../../lib/useSubagentSession";
import { AgentTurn, UserMessage } from "./Message";
import { QuestionCard } from "./QuestionCard";

type Scope = "once" | "session" | "always";

export interface SubagentWindowEntry {
  sessionId: string;
  title: string;
}

export function SubagentWindow({
  sessions,
  activeId,
  onSelect,
  onClose,
}: {
  sessions: SubagentWindowEntry[];
  activeId?: string;
  onSelect(sessionId: string): void;
  onClose(sessionId: string): void;
}) {
  const active = sessions.find((entry) => entry.sessionId === activeId) ?? sessions[0];
  const sessionId = active?.sessionId;
  const { projection, queue, error: loadError } = useSubagentSession(sessionId);
  const [error, setError] = useState<string | undefined>(undefined);
  const failure = error ?? loadError;
  const status = projection?.status ?? "running";
  const pending = projection?.approvals[0];
  const pendingRef = useRef(pending);
  pendingRef.current = pending;

  const decide = useCallback(
    (approvalId: string, decision: "approved" | "denied", scope: Scope): void => {
      if (!sessionId) return;
      void api.resolveApproval(sessionId, approvalId, decision, scope).then((result) => {
        if (!result.ok || result.data?.resolved === false) {
          setError(result.error ?? "Could not resolve this approval");
          return;
        }
        setError(undefined);
      });
    },
    [sessionId],
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const current = pendingRef.current;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (event.key === "Escape" && current) {
        event.preventDefault();
        decide(current.approvalId, "denied", "once");
        return;
      }
      if (event.key === "Enter" && current && !target?.closest("button, input, textarea, select, [contenteditable='true']")) {
        event.preventDefault();
        decide(current.approvalId, "approved", "once");
        return;
      }
      if (event.key === "Escape" && sessionId) onClose(sessionId);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose, decide, sessionId]);

  if (!active || !sessionId) return null;

  const messages = projection?.messages ?? [];
  const model = [...messages].reverse().find((message) => message.model)?.model;
  const toolCalls = messages.reduce((sum, message) => sum + message.toolCalls.length, 0);
  const tokens = messages.reduce(
    (sum, message) => sum + (message.usage ? message.usage.inputTokens + message.usage.outputTokens : 0),
    0,
  );
  const report = [...messages].reverse().find((message) => message.role === "assistant" && message.text)?.text;
  const queued = (queue ?? []).filter((item) => item.status === "queued");

  return createPortal(
    <div
      className="backdrop"
      role="presentation"
      onClick={() => {
        if (!pending) onClose(sessionId);
      }}
    >
      <div
        className="dialog dialog--lg subagent-window"
        role="dialog"
        aria-modal="true"
        aria-label={`Subagent: ${active.title}`}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="dialog__header">
          <h2 className="dialog__title truncate" title={active.title}>
            Subagent: {active.title}
          </h2>
          {model ? <span className="subagent-window__meta truncate">{model}</span> : null}
          {toolCalls > 0 ? <span className="subagent-window__meta">{toolCalls} tools</span> : null}
          {tokens > 0 ? <span className="subagent-window__meta">{tokens} tok</span> : null}
          <span className={`badge ${status === "waiting" ? "badge--warn" : status === "error" ? "badge--danger" : status === "running" ? "badge--live" : ""}`}>
            {status}
          </span>
        </div>
        {sessions.length > 1 ? (
          <div className="subagent-window__tabs" role="tablist" aria-label="Subagent sessions">
            {sessions.map((entry) => (
              <button
                key={entry.sessionId}
                type="button"
                role="tab"
                aria-selected={entry.sessionId === sessionId}
                className={`subagent-window__tab${entry.sessionId === sessionId ? " is-active" : ""}`}
                onClick={() => onSelect(entry.sessionId)}
              >
                {entry.title}
              </button>
            ))}
          </div>
        ) : null}
        <div className="dialog__body subagent-window__body">
          {failure && projection ? (
            <p className="folder-picker__error" role="alert">
              {failure}
            </p>
          ) : null}
          {failure && !projection ? (
            <p className="folder-picker__error" role="alert">
              {failure}
            </p>
          ) : !projection ? (
            <div className="tool-running">
              <span className="spinner spinner--sm" />
              <span>Loading subagent session</span>
            </div>
          ) : (
            <>
              {projection.approvals.map((approval) => (
                <div className="subagent-approval" key={approval.approvalId}>
                  <div className="subagent-approval__head">
                    <span className="badge badge--warn">Approval needed</span>
                    <b>{approval.toolName}</b>
                  </div>
                  <p className="subagent-approval__summary">{approval.detail ?? approval.summary}</p>
                  <div className="subagent-approval__acts">
                    <button
                      type="button"
                      className="btn btn--sm btn--primary"
                      onClick={() => decide(approval.approvalId, "approved", "once")}
                    >
                      Allow once
                      <kbd>↵</kbd>
                    </button>
                    <button
                      type="button"
                      className="btn btn--sm"
                      onClick={() => decide(approval.approvalId, "approved", "session")}
                    >
                      Allow session
                    </button>
                    <button
                      type="button"
                      className="btn btn--sm"
                      onClick={() => decide(approval.approvalId, "approved", "always")}
                    >
                      Always
                    </button>
                    <button
                      type="button"
                      className="btn btn--sm"
                      onClick={() => decide(approval.approvalId, "denied", "once")}
                    >
                      Deny
                      <kbd>Esc</kbd>
                    </button>
                  </div>
                </div>
              ))}
              {projection.questions.map((question) => (
                <QuestionCard
                  key={question.questionId}
                  question={question}
                  actions={{
                    answerQuestion: (questionId, answers) =>
                      api.answerQuestion(sessionId, questionId, answers).then(
                        (result) => result.ok && result.data?.answered !== false,
                      ),
                  }}
                />
              ))}
              {queued.length > 0 ? (
                <div className="subagent-window__queue">
                  <span className="subagent-window__meta">Queued ({queued.length})</span>
                  {queued.map((item) => (
                    <span className="badge truncate" key={item.id} title={item.text}>
                      {item.text}
                    </span>
                  ))}
                </div>
              ) : null}
              {projection.messages.length === 0 ? (
                <p className="inspector-empty">No messages yet.</p>
              ) : (
                projection.messages.map((message) =>
                  message.role === "user" ? (
                    <UserMessage key={message.id} message={message} />
                  ) : (
                    <AgentTurn key={message.id} messages={[message]} />
                  ),
                )
              )}
            </>
          )}
        </div>
        <div className="dialog__footer">
          <span className="grow" />
          <button
            type="button"
            className="btn btn--sm"
            onClick={() => void api.interruptSession(sessionId)}
            disabled={status === "idle"}
            title="Stop this subagent"
          >
            Stop
          </button>
          <button
            type="button"
            className="btn btn--sm"
            disabled={!report}
            onClick={() => {
              if (report) void navigator.clipboard?.writeText(report);
            }}
          >
            Copy report
          </button>
          <button type="button" className="btn btn--ghost" onClick={() => onClose(sessionId)}>
            Close
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export default SubagentWindow;
