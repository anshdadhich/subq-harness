import { useMemo, useState } from "react";
import type { ViewProps } from "../../lib/contracts";
import "../../styles/views.css";

const LANES = [
  { id: "all", label: "All" },
  { id: "model", label: "Model" },
  { id: "tools", label: "Tools" },
  { id: "files", label: "Files" },
  { id: "human", label: "Human" },
] as const;

type LaneId = (typeof LANES)[number]["id"];

const ROW_CAP = 500;

function formatElapsed(ms: number): string {
  const seconds = Math.max(0, ms) / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
}

function formatMs(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m${String(Math.round(seconds % 60)).padStart(2, "0")}s`;
}

function SearchIcon() {
  return (
    <svg className="icon icon--sm" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="7" cy="7" r="4.2" />
      <path d="m10.2 10.2 3 3" />
    </svg>
  );
}

export function TracesView({ view }: ViewProps) {
  const traces = view.projection?.traces ?? [];
  const [lane, setLane] = useState<LaneId>("all");
  const [query, setQuery] = useState("");
  const [openSeq, setOpenSeq] = useState<number | null>(null);

  const origin = view.projection?.startedAt ?? traces[0]?.ts ?? 0;

  const counts = useMemo<Record<LaneId, number>>(() => {
    const result: Record<LaneId, number> = { all: traces.length, model: 0, tools: 0, files: 0, human: 0 };
    for (const trace of traces) result[trace.lane] += 1;
    return result;
  }, [traces]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return traces.filter((trace) => {
      if (lane !== "all" && trace.lane !== lane) return false;
      if (!q) return true;
      return trace.name.toLowerCase().includes(q) || (trace.detail ?? "").toLowerCase().includes(q);
    });
  }, [traces, lane, query]);

  const shown = filtered.slice(0, ROW_CAP);

  function clearFilters() {
    setLane("all");
    setQuery("");
  }

  return (
    <div className="view">
      <header className="view__head">
        <div className="view__title-group">
          <h2 className="view__title">Execution traces</h2>
          <p className="view__sub">Model calls, tool invocations, file writes, and human decisions.</p>
        </div>
      </header>

      <div className="view__toolbar">
        <label className="trace-search">
          <SearchIcon />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Filter events…"
            aria-label="Filter traces"
          />
        </label>
        <div className="pill-bar" role="group" aria-label="Filter by lane">
          {LANES.map((entry) => (
            <button
              key={entry.id}
              type="button"
              className={`pill ${lane === entry.id ? "is-active" : ""}`}
              aria-pressed={lane === entry.id}
              onClick={() => setLane(entry.id)}
            >
              {entry.label}
              <span className="pill__count num">{counts[entry.id]}</span>
            </button>
          ))}
        </div>
      </div>

      {traces.length === 0 ? (
        <div className="empty">
          <span className="empty__icon" aria-hidden="true">
            <svg className="icon" viewBox="0 0 16 16">
              <path d="M2.5 4h11M2.5 8h7M2.5 12h9" />
            </svg>
          </span>
          <span className="empty__title">No traces yet</span>
          <p className="empty__text">Events appear here as the run makes model calls, runs tools, and writes files.</p>
        </div>
      ) : filtered.length === 0 ? (
        <div className="empty">
          <span className="empty__title">No matching events</span>
          <p className="empty__text">Try a different lane or search term.</p>
          <div className="empty__actions">
            <button className="btn btn--sm" type="button" onClick={clearFilters}>
              Clear filters
            </button>
          </div>
        </div>
      ) : (
        <div className="trace">
          {shown.map((trace) => {
            const open = openSeq === trace.seq;
            return (
              <div className="trace__entry" key={trace.seq}>
                <button
                  type="button"
                  className={`trace__row trace__row--button ${open ? "is-open" : ""}`}
                  aria-expanded={open}
                  onClick={() => setOpenSeq(open ? null : trace.seq)}
                >
                  <span className="trace__time">{formatElapsed(trace.ts - origin)}</span>
                  <span className={`trace__lane trace__lane--${trace.lane}`}>{trace.lane}</span>
                  <span className="trace__msg">
                    {trace.name}
                    {trace.detail ? <span className="trace__sub"> · {trace.detail}</span> : null}
                  </span>
                  <span className="trace__dur">{trace.durationMs !== undefined ? formatMs(trace.durationMs) : "–"}</span>
                </button>
                {open ? (
                  <div className="trace__detail" role="region" aria-label={`Details for ${trace.name}`}>
                    <div className="trace__detail-meta">
                      <span>#{trace.seq}</span>
                      <span>{new Date(trace.ts).toLocaleTimeString()}</span>
                      <span>{trace.status ?? "ok"}</span>
                      {trace.durationMs !== undefined ? <span>{formatMs(trace.durationMs)}</span> : null}
                    </div>
                    <pre className="trace__detail-body">{trace.detail?.trim() ? trace.detail : "No additional detail recorded."}</pre>
                  </div>
                ) : null}
              </div>
            );
          })}
          {filtered.length > ROW_CAP ? (
            <div className="trace__notice">
              Showing the first {ROW_CAP} of {filtered.length} matching events. Narrow the filter to see the rest.
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
