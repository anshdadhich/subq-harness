import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import type { ApprovalView } from "@harness/core/projection";
import type { AppActions } from "../../lib/contracts";

interface ApprovalCardProps {
  approval: ApprovalView;
  actions: AppActions;
}

export function ApprovalCard({ approval, actions }: ApprovalCardProps) {
  const [resolving, setResolving] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const decide = (decision: "approved" | "denied", scope: "once" | "session" | "always") => {
    if (resolving) return;
    setResolving(true);
    actions.resolveApproval(approval.approvalId, decision, scope);
    timer.current = window.setTimeout(() => setResolving(false), 5000);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (resolving) return;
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

  return (
    <section
      className={`approval${resolving ? " is-resolving" : ""}`}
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
          <span className="badge badge--warn">Approval needed</span>
        </div>
        <span className="grow" />
        {expiry && <span className="approval__expiry">expires {expiry}</span>}
      </header>

      <p className="approval__summary">{approval.summary}</p>
      {approval.displayReason && <p className="approval__reason">{approval.displayReason}</p>}

      <div className="approval__actions">
        <button type="button" className="btn btn--sm btn--primary" disabled={resolving} onClick={() => decide("approved", "once")}>
          Allow once
          <kbd>↵</kbd>
        </button>
        <button type="button" className="btn btn--sm" disabled={resolving} onClick={() => decide("approved", "session")}>
          Allow for session
        </button>
        <button type="button" className="btn btn--sm" disabled={resolving} onClick={() => decide("approved", "always")}>
          Always allow
        </button>
        <span className="grow" />
        <button type="button" className="btn btn--sm btn--ghost" disabled={resolving} onClick={() => decide("denied", "once")}>
          Deny
          <kbd>Esc</kbd>
        </button>
      </div>
    </section>
  );
}
