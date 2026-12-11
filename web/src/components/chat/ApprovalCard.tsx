import { useCallback, useEffect, useState } from "react";
import type { ApprovalView } from "@harness/core/projection";
import type { AppActions } from "../../lib/contracts";
import { CopyButton, Spinner } from "./ToolCard";

interface ApprovalCardProps {
  approval: ApprovalView;
  actions: AppActions;
  primary?: boolean;
}

type Decision = "approved" | "denied";
type Scope = "once" | "session" | "always";

const SCOPE_LABEL: Record<Scope, string> = {
  once: "once",
  session: "for this session",
  always: "always",
};

export function ApprovalCard({ approval, actions, primary = false }: ApprovalCardProps) {
  const [choice, setChoice] = useState<{ decision: Decision; scope: Scope; pattern?: string } | undefined>(undefined);
  const [phase, setPhase] = useState<"idle" | "resolving" | "resolved">("idle");
  const [error, setError] = useState<string | undefined>(undefined);

  const decide = useCallback(
    (decision: Decision, scope: Scope, pattern?: string) => {
      if (phase !== "idle") return;
      setChoice({ decision, scope, ...(pattern ? { pattern } : {}) });
      setPhase("resolving");
      setError(undefined);
      void actions.resolveApproval(approval.approvalId, decision, scope, pattern).then((ok) => {
        if (ok) {
          setPhase("resolved");
          return;
        }
        setPhase("idle");
        setChoice(undefined);
        setError("Could not resolve this approval. Check the connection and try again.");
      });
    },
    [actions, approval.approvalId, phase],
  );

  useEffect(() => {
    if (!primary) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Enter" && event.key !== "Escape") return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable='true']")) return;
      event.preventDefault();
      if (event.key === "Enter") decide("approved", "once");
      else decide("denied", "once");
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [primary, decide]);

  const expiry = approval.expiresAt
    ? new Date(approval.expiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : undefined;
  const resolving = phase === "resolving";
  const resolved = phase === "resolved";
  const denied = choice?.decision === "denied";
  const suggested = approval.toolName === "shell" && approval.detail ? suggestPattern(approval.detail) : undefined;

  return (
    <section
      className={`approval${resolving ? " is-resolving" : ""}${resolved ? " is-resolved" : ""}${resolved && denied ? " is-denied" : ""}`}
      aria-label="Approval required"
      aria-busy={resolving}
      data-approval-id={approval.approvalId}
    >
      <header className="approval__head">
        <span className="approval__icon" aria-hidden="true">
          <svg className="icon" viewBox="0 0 16 16">
            <path d="M8 1.8 13 3.6v3.9c0 3.1-2 5.6-5 6.7-3-1.1-5-3.6-5-6.7V3.6L8 1.8Z" />
            <path d="M8 6v2.6M8 10.6v.4" />
          </svg>
        </span>
        <div className="approval__title">
          <b>{approval.toolName}</b>
          <span className={`badge ${resolved ? (denied ? "badge--danger" : "badge--ok") : "badge--warn"}`}>
            {resolved ? (denied ? "Denied" : "Approved") : "Approval needed"}
          </span>
        </div>
        <span className="grow" />
        {expiry && <span className="approval__expiry">expires {expiry}</span>}
      </header>

      {approval.toolName === "shell" && approval.detail ? (
        <div className="approval__command">
          <div className="approval__command-head">
            <span>Command</span>
            <CopyButton text={approval.detail} label="Copy command" iconOnly />
          </div>
          <pre className="approval__command-body">
            <span className="approval__prompt">$</span> {approval.detail}
          </pre>
        </div>
      ) : (
        <p className="approval__summary">
          {approval.detail ?? approval.summary}
          {approval.detail && approval.detail !== approval.summary && (
            <span className="approval__summary-tool"> · {approval.toolName}</span>
          )}
        </p>
      )}
      {approval.displayReason && <p className="approval__reason">{approval.displayReason}</p>}
      {error && (
        <p className="approval__error" role="alert">
          {error}
        </p>
      )}

      {resolved && choice ? (
        <div className={`approval__state${denied ? " is-denied" : ""}`}>
          {denied ? <XIcon /> : <CheckIcon />}
          <span>{denied ? "Denied" : choice.pattern ? `Allowed ${choice.pattern}` : `Allowed ${SCOPE_LABEL[choice.scope]}`}</span>
        </div>
      ) : (
        <div className="approval__actions">
          <button
            type="button"
            className="btn btn--sm btn--primary"
            disabled={resolving}
            onClick={() => decide("approved", "once")}
          >
            Allow once
            <kbd>↵</kbd>
          </button>
          <button type="button" className="btn btn--sm" disabled={resolving} onClick={() => decide("approved", "session")}>
            Allow for session
          </button>
          <button type="button" className="btn btn--sm" disabled={resolving} onClick={() => decide("approved", "always")}>
            Always allow
          </button>
          {suggested && (
            <button
              type="button"
              className="btn btn--sm"
              disabled={resolving}
              title={`Always allow commands matching ${suggested}`}
              onClick={() => decide("approved", "always", suggested)}
            >
              Allow <code className="approval__pattern">{suggested}</code>
            </button>
          )}
          {resolving && (
            <span className="approval__resolving" aria-live="polite">
              <Spinner />
              <span>{denied ? "Denying" : "Allowing"}</span>
            </span>
          )}
          <span className="grow" />
          <button type="button" className="btn btn--sm btn--ghost" disabled={resolving} onClick={() => decide("denied", "once")}>
            Deny
            <kbd>Esc</kbd>
          </button>
        </div>
      )}
    </section>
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

function suggestPattern(command: string): string | undefined {
  const trimmed = command.trim();
  const tokens = trimmed.split(/\s+/);
  if (tokens.length < 2) return undefined;
  const prefix = tokens.slice(0, 2).join(" ");
  return prefix === trimmed ? undefined : `${prefix}*`;
}
