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

function fileTitle(source: string): string {
  const parts = source.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? source;
}

function isPathSource(source: string): boolean {
  return /^([A-Za-z]:[\\/]|[\\/]|~)/.test(source);
}

export function MemoryView({ view, actions }: ViewProps) {
  const [draft, setDraft] = useState("");
  const [openFiles, setOpenFiles] = useState<Set<string>>(() => new Set());
  const inputId = useId();
  const memory = view.workspace?.memory ?? [];
  const projectPath = view.workspace?.workspace.path ?? view.projection?.cwd;
  const canAdd = view.workspace !== undefined;

  const toggleFile = (source: string): void => {
    setOpenFiles((prev) => {
      const next = new Set(prev);
      if (next.has(source)) next.delete(source);
      else next.add(source);
      return next;
    });
  };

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
        groups.map((group) => {
          const isOpen = openFiles.has(group.source);
          const title = isPathSource(group.source) ? fileTitle(group.source) : sourceLabel(group.source);
          return (
            <section className="memory-file" key={group.source} aria-label={title}>
              <button
                type="button"
                className="memory-file__head"
                aria-expanded={isOpen}
                onClick={() => toggleFile(group.source)}
              >
                <svg className={`icon icon--sm memory-file__chev${isOpen ? " is-open" : ""}`} viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M6.5 4.5 10 8l-3.5 3.5" />
                </svg>
                <svg className="icon icon--sm" viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M4.4 2.2h4.5l3.3 3.3v7.1c0 .66-.54 1.2-1.2 1.2H4.4c-.66 0-1.2-.54-1.2-1.2V3.4c0-.66.54-1.2 1.2-1.2Z" />
                  <path d="M8.8 2.4v2.2c0 .55.45 1 1 1H12" />
                </svg>
                <span className="memory-file__name">{title}</span>
                <span className="memory-file__path truncate" title={group.source}>
                  {isPathSource(group.source) ? group.source : ""}
                </span>
                <span className="badge num">{group.entries.length}</span>
              </button>
              {isOpen ? (
                <div className="memory-file__body">
                  {group.entries.map((entry) => (
                    <article className="memory-entry" key={entry.id}>
                      <div className="memory-entry__head">
                        {entry.pinned ? <span className="badge badge--live">Pinned</span> : null}
                        <span className="grow" />
                        <span className="memory-entry__time">{relativeTime(entry.createdAt)}</span>
                        {entry.id.startsWith("file_") ? null : (
                          <button
                            type="button"
                            className="btn btn--ghost btn--sm btn--icon"
                            aria-label={`Remove memory: ${entry.text.slice(0, 60)}`}
                            title="Remove memory"
                            onClick={() => actions.removeMemory(entry.id)}
                          >
                            <TrashIcon />
                          </button>
                        )}
                      </div>
                      <pre className="memory-entry__text">{entry.text}</pre>
                    </article>
                  ))}
                </div>
              ) : null}
            </section>
          );
        })
      )}
    </div>
  );
}
