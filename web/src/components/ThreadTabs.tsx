import { useEffect, useState } from "react";
import type { ViewProps } from "../lib/contracts";
import "../styles/shell.css";

const STORAGE_KEY = "subq:tabs";

function loadTabs(): string[] {
  try {
    const raw: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? "[]");
    return Array.isArray(raw) ? raw.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

export function ThreadTabs({ view, actions }: ViewProps) {
  const [tabs, setTabs] = useState<string[]>(loadTabs);
  const active = view.activeSessionId;

  useEffect(() => {
    if (!active) return;
    setTabs((prev) => (prev.includes(active) ? prev : [...prev, active]));
  }, [active]);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(tabs));
    } catch {
      // Tabs are a convenience; the workspace still works without persistence.
    }
  }, [tabs]);

  useEffect(() => {
    if (view.sessions.length === 0) return;
    const known = new Set(view.sessions.map((session) => session.id));
    if (active) known.add(active);
    setTabs((prev) => {
      const next = prev.filter((id) => known.has(id));
      return next.length === prev.length ? prev : next;
    });
  }, [view.sessions, active]);

  if (tabs.length === 0) return null;

  const close = (id: string) => {
    const index = tabs.indexOf(id);
    const next = tabs.filter((entry) => entry !== id);
    setTabs(next);
    if (id === active && next.length > 0) {
      const neighbor = next[Math.min(index, next.length - 1)] ?? next[next.length - 1];
      if (neighbor) actions.selectSession(neighbor);
    }
  };

  const summaryById = new Map(view.sessions.map((session) => [session.id, session]));

  return (
    <nav className="thread-tabs" aria-label="Open sessions">
      {tabs.map((id) => {
        const summary = summaryById.get(id);
        const isActive = id === active;
        return (
          <div key={id} className={`thread-tab ${isActive ? "is-active" : ""}`}>
            <button
              type="button"
              className="thread-tab__main"
              aria-current={isActive ? "page" : undefined}
              onClick={() => actions.selectSession(id)}
              onAuxClick={(event) => {
                if (event.button === 1) close(id);
              }}
              title={summary?.title ?? id}
            >
              {summary?.status === "running" ? <span className="thread-tab__dot" aria-label="Working" /> : null}
              <span className="thread-tab__title">{summary?.title ?? id.slice(0, 10)}</span>
            </button>
            <button
              type="button"
              className="thread-tab__close"
              aria-label={`Close ${summary?.title ?? id}`}
              onClick={() => close(id)}
            >
              ×
            </button>
          </div>
        );
      })}
      <button type="button" className="thread-tab__new" aria-label="New session" onClick={() => actions.newSession()}>
        +
      </button>
    </nav>
  );
}
