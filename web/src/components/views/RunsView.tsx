import { useMemo, useState } from "react";
import type { SessionSummary, ViewProps } from "../../lib/contracts";
import "../../styles/views.css";

const STATUS: Record<SessionSummary["status"], { label: string; badge: string }> = {
  idle: { label: "Idle", badge: "" },
  running: { label: "Running", badge: "badge--live" },
  waiting: { label: "Waiting", badge: "badge--warn" },
  error: { label: "Error", badge: "badge--danger" },
};

function relativeTime(ts: number): string {
  const diff = Math.max(0, Date.now() - ts);
  if (diff < 60_000) return "just now";
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function formatTokens(tokens: number): string {
  if (tokens < 1000) return String(tokens);
  if (tokens < 1_000_000) return `${(tokens / 1000).toFixed(tokens < 10_000 ? 1 : 0)}k`;
  return `${(tokens / 1_000_000).toFixed(1)}M`;
}

function folderName(cwd: string): string {
  const parts = cwd.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? cwd;
}

function PlusIcon() {
  return (
    <svg className="icon icon--sm" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M8 3.5v9M3.5 8h9" />
    </svg>
  );
}

function SearchIcon() {
  return (
    <svg className="icon icon--sm" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="7" cy="7" r="4.2" />
      <path d="m10.2 10.2 3 3" />
    </svg>
  );
}

export function RunsView({ view, actions }: ViewProps) {
  const [query, setQuery] = useState("");
  const sessions = view.sessions;
  const workspacePath = view.workspace?.workspace.path;

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const sorted = [...sessions].sort((a, b) => b.createdAt - a.createdAt);
    if (!q) return sorted;
    return sorted.filter(
      (session) =>
        session.title.toLowerCase().includes(q) ||
        session.model.toLowerCase().includes(q) ||
        session.id.toLowerCase().includes(q) ||
        session.cwd.toLowerCase().includes(q),
    );
  }, [sessions, query]);

  return (
    <div className="view">
      <header className="view__head">
        <div className="view__title-group">
          <h2 className="view__title">Runs</h2>
          <p className="view__sub">Every session across workspaces, including subagent runs.</p>
        </div>
        <button className="btn btn--primary btn--sm" type="button" onClick={() => actions.newSession()}>
          <PlusIcon />
          New run
        </button>
      </header>

      <div className="view__toolbar">
        <label className="input-group runs__search">
          <SearchIcon />
          <input
            className="input input--well input--sm"
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search runs…"
            aria-label="Search runs"
          />
        </label>
        <span className="section-sub">
          {filtered.length} of {sessions.length}
        </span>
      </div>

      {filtered.length === 0 ? (
        sessions.length === 0 ? (
          <div className="empty">
            <span className="empty__icon" aria-hidden="true">
              <svg className="icon" viewBox="0 0 16 16">
                <path d="M5.2 3.5v9a.7.7 0 0 0 1.07.6l7-4.5a.7.7 0 0 0 0-1.2l-7-4.5a.7.7 0 0 0-1.07.6Z" />
              </svg>
            </span>
            <span className="empty__title">No runs yet</span>
            <p className="empty__text">Start a run to give the agent something to work on.</p>
            <div className="empty__actions">
              <button className="btn btn--primary" type="button" onClick={() => actions.newSession()}>
                New run
              </button>
            </div>
          </div>
        ) : (
          <div className="empty">
            <span className="empty__title">No runs match “{query}”</span>
            <p className="empty__text">Search covers titles, models, ids, and working directories.</p>
            <div className="empty__actions">
              <button className="btn btn--sm" type="button" onClick={() => setQuery("")}>
                Clear search
              </button>
            </div>
          </div>
        )
      ) : (
        <div className="card-list">
          {filtered.map((session) => {
            const status = STATUS[session.status];
            const current = session.id === view.activeSessionId;
            return (
              <button
                key={session.id}
                type="button"
                className={`card run-card ${current ? "is-current" : ""}`}
                aria-current={current ? "true" : undefined}
                onClick={() => actions.selectSession(session.id)}
              >
                <span className="run-card__main">
                  <span className="run-card__title-row">
                    <span className="run-card__title">{session.title || "Untitled run"}</span>
                    {current ? <span className="badge badge--solid">Current</span> : null}
                    {session.parentSessionId ? (
                      <span className="badge" title={`Spawned by ${session.parentSessionId}`}>
                        Subagent
                      </span>
                    ) : null}
                    {session.archived ? <span className="badge">Archived</span> : null}
                    {workspacePath && session.cwd && session.cwd !== workspacePath ? (
                      <span className="badge" title={`Belongs to ${session.cwd}`}>
                        {folderName(session.cwd)}
                      </span>
                    ) : null}
                  </span>
                  <span className="run-card__meta">
                    <span className={`badge ${status.badge}`}>{status.label}</span>
                    <span>{session.model || "No model"}</span>
                    <span>
                      {session.turnCount} {session.turnCount === 1 ? "turn" : "turns"}
                    </span>
                    {session.tokens !== undefined ? <span>{formatTokens(session.tokens)} tokens</span> : null}
                  </span>
                </span>
                <span className="run-card__side">
                  <span>{relativeTime(session.createdAt)}</span>
                  <span className="run-card__id mono" title={session.id}>
                    {session.id}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
