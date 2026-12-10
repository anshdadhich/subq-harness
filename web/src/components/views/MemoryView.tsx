import { useId, useMemo, useState } from "react";
import type { FormEvent, KeyboardEvent } from "react";
import type { MemoryEntry } from "@harness/protocol";
import type { ViewProps } from "../../lib/contracts";
import "../../styles/views.css";

function sourceLabel(source: string): string {
  if (source === "project") return "Project instructions";
  if (source === "user") return "User memory";
  if (source === "global") return "Global memory";
  return source;
}

function relativeTime(ts: number): string {
  const diff = Math.max(0, Date.now() - ts);
  if (diff < 60_000) return "just now";
  const minutes = Math.floor(diff / 60_000);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function TrashIcon() {
  return (
    <svg className="icon icon--sm" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3 4.5h10M6.5 2.5h3M4.5 4.5l.6 8.5a1 1 0 0 0 1 .9h3.8a1 1 0 0 0 1-.9l.6-8.5M6.8 7v4M9.2 7v4" />
    </svg>
  );
}

function FolderIcon() {
  return (
    <svg className="icon icon--sm" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M2 4.5a1 1 0 0 1 1-1h3l1.5 1.5H13a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1Z" />
    </svg>
  );
}

interface MemoryGroup {
  source: string;
  entries: MemoryEntry[];
}

export function MemoryView({ view, actions }: ViewProps) {
  const [draft, setDraft] = useState("");
  const inputId = useId();
  const memory = view.workspace?.memory ?? [];
  const projectPath = view.workspace?.workspace.path ?? view.projection?.cwd;
  const canAdd = view.workspace !== undefined;

  const groups = useMemo<MemoryGroup[]>(() => {
    const bySource = new Map<string, MemoryEntry[]>();
    for (const entry of memory) {
      const list = bySource.get(entry.source);
      if (list) list.push(entry);
      else bySource.set(entry.source, [entry]);
    }
    return [...bySource.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([source, entries]) => ({
        source,
        entries: [...entries].sort((a, b) => Number(b.pinned ?? false) - Number(a.pinned ?? false) || b.createdAt - a.createdAt),
      }));
  }, [memory]);

  function addMemory(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = draft.trim();
    if (!text || !canAdd) return;
    actions.addMemory(text);
    setDraft("");
  }

  function onComposerKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
    }
  }

  return (
    <div className="view">
      <header className="view__head">
        <div className="view__title-group">
          <h2 className="view__title">Project memory</h2>
          <p className="view__sub">Durable rules and facts injected into the agent's context.</p>
        </div>
        <span className="badge num">
          {memory.length} {memory.length === 1 ? "entry" : "entries"}
        </span>
      </header>

      {projectPath ? (
        <div className="memory-path">
          <FolderIcon />
          <span className="mono" title={projectPath}>
            {projectPath}
          </span>
        </div>
      ) : null}

      <form className="memory-add" onSubmit={addMemory}>
        <label className="sr-only" htmlFor={inputId}>
          Add a memory entry for this project
        </label>
        <textarea
          id={inputId}
          className="textarea memory-add__input"
          rows={2}
          placeholder="Add a durable rule or fact for this project…"
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={onComposerKeyDown}
          disabled={!canAdd}
        />
        <div className="memory-add__bar">
          <span className="view__hint">Stored in project memory and injected into future context.</span>
          <button className="btn btn--primary btn--sm" type="submit" disabled={!canAdd || draft.trim().length === 0}>
            Add memory
          </button>
        </div>
      </form>

      {memory.length === 0 ? (
        <div className="empty">
          <span className="empty__icon" aria-hidden="true">
            <svg className="icon" viewBox="0 0 16 16">
              <ellipse cx="8" cy="4.2" rx="4.8" ry="2" />
              <path d="M3.2 4.2v7.6c0 1.1 2.15 2 4.8 2s4.8-.9 4.8-2V4.2M3.2 8c0 1.1 2.15 2 4.8 2s4.8-.9 4.8-2" />
            </svg>
          </span>
          <span className="empty__title">No memory entries yet</span>
          <p className="empty__text">Add a rule or architectural fact above and it will be available to the agent in this project.</p>
        </div>
      ) : (
        groups.map((group) => (
          <section className="memory-group" key={group.source} aria-label={sourceLabel(group.source)}>
            <div className="memory-group__head">
              <h3>{sourceLabel(group.source)}</h3>
              <span className="badge num">{group.entries.length}</span>
            </div>
            <div className="card-list">
              {group.entries.map((entry) => (
                <article className="card memory-card" key={entry.id}>
                  <div className="memory-card__head">
                    {entry.pinned ? <span className="badge badge--live">Pinned</span> : null}
                    <span className="grow" />
                    <span className="memory-card__time">{relativeTime(entry.createdAt)}</span>
                    <button
                      type="button"
                      className="btn btn--ghost btn--sm btn--icon"
                      aria-label={`Remove memory: ${entry.text.slice(0, 60)}`}
                      title="Remove memory"
                      onClick={() => actions.removeMemory(entry.id)}
                    >
                      <TrashIcon />
                    </button>
                  </div>
                  <p className="memory-card__text">{entry.text}</p>
                </article>
              ))}
            </div>
          </section>
        ))
      )}
    </div>
  );
}
