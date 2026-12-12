import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import * as api from "../../lib/api";
import { useSubagentSession } from "../../lib/useSubagentSession";
import { AgentTurn, UserMessage } from "./Message";

export function SubagentWindow({
  sessionId,
  title,
  onClose,
}: {
  sessionId: string;
  title: string;
  onClose(): void;
}) {
  const { projection, error: loadError } = useSubagentSession(sessionId, 1500);
  const [error, setError] = useState<string | undefined>(undefined);
  const failure = error ?? loadError;

  const decide = (approvalId: string, decision: "approved" | "denied"): void => {
    void api.resolveApproval(sessionId, approvalId, decision, "once").then((result) => {
      if (!result.ok || result.data?.resolved === false) {
        setError(result.error ?? "Could not resolve this approval");
        return;
      }
      setError(undefined);
    });
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const pending = projection?.approvals[0];
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (event.key === "Escape" && pending) {
        event.preventDefault();
        decide(pending.approvalId, "denied");
        return;
      }
      if (event.key === "Enter" && pending && !target?.closest("button, input, textarea, select, [contenteditable='true']")) {
        event.preventDefault();
        decide(pending.approvalId, "approved");
        return;
      }
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [onClose, projection, decide]);

  const status = projection?.status ?? "running";

  return createPortal(
    <div className="backdrop" role="presentation" onClick={onClose}>
      <div
        className="dialog dialog--lg subagent-window"
        role="dialog"
        aria-modal="true"
        aria-label={`Subagent: ${title}`}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="dialog__header">
          <h2 className="dialog__title truncate" title={title}>
            Subagent: {title}
          </h2>
          <span className={`badge ${status === "waiting" ? "badge--warn" : status === "error" ? "badge--danger" : status === "running" ? "badge--live" : ""}`}>
            {status}
          </span>
        </div>
        <div className="dialog__body subagent-window__body">
          {failure ? (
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
                    <button type="button" className="btn btn--sm btn--primary" onClick={() => decide(approval.approvalId, "approved")}>
                      Allow once
                      <kbd>↵</kbd>
                    </button>
                    <button type="button" className="btn btn--sm" onClick={() => decide(approval.approvalId, "denied")}>
                      Deny
                      <kbd>Esc</kbd>
                    </button>
                  </div>
                </div>
              ))}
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
          <button type="button" className="btn btn--ghost" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export default SubagentWindow;
