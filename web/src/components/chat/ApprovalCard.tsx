import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import type { ApprovalView } from "@harness/core/projection";
import type { AppActions } from "../../lib/contracts";
import { Spinner } from "./ToolCard";

interface ApprovalCardProps {
  approval: ApprovalView;
  actions: AppActions;
}

type Decision = "approved" | "denied";
type Scope = "once" | "session" | "always";

const SCOPE_LABEL: Record<Scope, string> = {
  once: "once",
  session: "for this session",
  always: "always",
};

export function ApprovalCard({ approval, actions }: ApprovalCardProps) {
  const [choice, setChoice] = useState<{ decision: Decision; scope: Scope } | undefined>(undefined);
  const [phase, setPhase] = useState<"idle" | "resolving" | "resolved">("idle");
  const settleTimer = useRef<number | undefined>(undefined);
  const resetTimer = useRef<number | undefined>(undefined);

  useEffect(
    () => () => {
      window.clearTimeout(settleTimer.current);
      window.clearTimeout(resetTimer.current);
    },
    [],
  );

  const decide = (decision: Decision, scope: Scope) => {
    if (phase !== "idle") return;
    setChoice({ decision, scope });
    setPhase("resolving");
    actions.resolveApproval(approval.approvalId, decision, scope);
    settleTimer.current = window.setTimeout(() => setPhase("resolved"), 700);
    resetTimer.current = window.setTimeout(() => {
      setPhase("idle");
      setChoice(undefined);
    }, 6000);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (phase !== "idle") return;
    if (event.key === "Escape") {
      event.preventDefault();
      decide("denied", "once");
      return;
    }
    if (event.key === "Enter" && !(event.target as HTMLElement).closest("button")) {
      event.preventDefault();
      decide("approved", "once");
    }
  };

  const expiry = approval.expiresAt
    ? new Date(approval.expiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
    : undefined;
  const resolving = phase === "resolving";
  const resolved = phase === "resolved";
  const denied = choice?.decision === "denied";

  return (
    <section
      className={`approval${resolving ? " is-resolving" : ""}${resolved ? " is-resolved" : ""}${resolved && denied ? " is-denied" : ""}`}
      aria-label="Approval required"
      aria-busy={resolving}
      onKeyDown={onKeyDown}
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

      <p className="approval__summary">{approval.summary}</p>
      {approval.displayReason && <p className="approval__reason">{approval.displayReason}</p>}

      {resolved && choice ? (
        <div className={`approval__state${denied ? " is-denied" : ""}`}>
          {denied ? <XIcon /> : <CheckIcon />}
          <span>{denied ? "Denied" : `Allowed ${SCOPE_LABEL[choice.scope]}`}</span>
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
