import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import type { ViewProps } from "../../lib/contracts";
import type { FileView } from "../../lib/contracts";
import type { FileSummary } from "@harness/core/projection";
import { appendComposer } from "../chat/Composer";
import "../../styles/views.css";

interface DiffRow {
  kind: "hunk" | "add" | "del" | "ctx" | "meta";
  oldNo?: number;
  newNo?: number;
  text: string;
}

function parseDiff(diff: string): DiffRow[] {
  const rows: DiffRow[] = [];
  let oldNo = 0;
  let newNo = 0;
  let inHunk = false;
  const lines = diff.endsWith("\n") ? diff.slice(0, -1).split("\n") : diff.split("\n");
  for (const raw of lines) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (hunk) {
      oldNo = Number(hunk[1] ?? 0);
      newNo = Number(hunk[2] ?? 0);
      inHunk = true;
      rows.push({ kind: "hunk", text: raw });
      continue;
    }
    if (!inHunk || raw.startsWith("\\")) {
      rows.push({ kind: "meta", text: raw });
      continue;
    }
    if (raw.startsWith("+")) {
      rows.push({ kind: "add", newNo, text: raw.slice(1) });
      newNo += 1;
    } else if (raw.startsWith("-")) {
      rows.push({ kind: "del", oldNo, text: raw.slice(1) });
      oldNo += 1;
    } else {
      rows.push({ kind: "ctx", oldNo, newNo, text: raw.startsWith(" ") ? raw.slice(1) : raw });
      oldNo += 1;
      newNo += 1;
    }
  }
  return rows;
}

function kindLetter(kind: "add" | "modify" | "delete"): string {
  return kind === "add" ? "A" : kind === "delete" ? "D" : "M";
}

function kindBadge(kind: "add" | "modify" | "delete"): string {
  return kind === "add" ? "badge--ok" : kind === "delete" ? "badge--danger" : "badge--live";
}

function CopyIcon() {
  return (
    <svg className="icon icon--sm" viewBox="0 0 16 16" aria-hidden="true">
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
      <path d="M10.5 5.5v-1a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v4a2 2 0 0 0 2 2h1" />
    </svg>
  );
}

export function ArtifactsView({ view, actions }: ViewProps) {
  const files = view.projection?.files ?? [];
  const [selected, setSelected] = useState<string>();
  const [file, setFile] = useState<FileView>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  const [nonce, setNonce] = useState(0);
  const [selection, setSelection] = useState<{ start: number; end: number }>();
  const [viewed, setViewed] = useState<Set<string>>(new Set());
  const [hideViewed, setHideViewed] = useState(false);
  const viewedKey = `subq:viewed:${view.activeSessionId ?? "workspace"}`;
  const baseId = useId();

  useEffect(() => {
    try {
      const raw: unknown = JSON.parse(window.localStorage.getItem(viewedKey) ?? "[]");
      setViewed(new Set(Array.isArray(raw) ? raw.filter((item): item is string => typeof item === "string") : []));
    } catch {
      setViewed(new Set());
    }
  }, [viewedKey]);

  function toggleViewed(target: string) {
    setViewed((prev) => {
      const next = new Set(prev);
      if (next.has(target)) next.delete(target);
      else next.add(target);
      try {
        window.localStorage.setItem(viewedKey, JSON.stringify([...next]));
      } catch {
        // Persisting which files were reviewed is a convenience only.
      }
      return next;
    });
  }

  function markAllViewed() {
    const next = new Set(scopedFiles.map((entry) => entry.path));
    setViewed(next);
    try {
      window.localStorage.setItem(viewedKey, JSON.stringify([...next]));
    } catch {
      // Persisting which files were reviewed is a convenience only.
    }
  }

  const [scope, setScope] = useState<"all" | "latest">("all");
  const latestFiles = view.projection?.latestTurnFiles ?? [];
  const projectionSeq = view.projection?.lastSeq;
  const scopedFiles: FileSummary[] = useMemo(() => {
    if (scope === "all" || latestFiles.length === 0) return files;
    const map = new Map<string, FileSummary>();
    for (const change of latestFiles) {
      const existing = map.get(change.path);
      map.set(change.path, {
        ...change,
        additions: (existing?.additions ?? 0) + change.additions,
        deletions: (existing?.deletions ?? 0) + change.deletions,
        touches: (existing?.touches ?? 0) + 1,
      });
    }
    return [...map.values()];
    // latestFiles mutates in place; the projection sequence is the invalidation signal.
  }, [scope, files, projectionSeq]);
  const visibleFiles = hideViewed ? scopedFiles.filter((entry) => !viewed.has(entry.path)) : scopedFiles;
  const activePath = selected && visibleFiles.some((entry) => entry.path === selected) ? selected : visibleFiles[0]?.path;
  const activeIndex = visibleFiles.findIndex((entry) => entry.path === activePath);
  const current = activeIndex >= 0 ? visibleFiles[activeIndex] : undefined;
  const latestMode = scope === "latest";
  const shownFile: FileView | undefined = latestMode
    ? current
      ? { path: current.path, content: "", ...(current.diff ? { diff: current.diff } : {}) }
      : undefined
    : file;

  const loadFileRef = useRef(actions.loadFile);
  useEffect(() => {
    loadFileRef.current = actions.loadFile;
  }, [actions.loadFile]);

  useEffect(() => {
    if (latestMode) {
      setFile(undefined);
      setError(undefined);
      setLoading(false);
      return;
    }
    if (!activePath) {
      setFile(undefined);
      setError(undefined);
      setLoading(false);
      return;
    }
    let live = true;
    setLoading(true);
    setError(undefined);
    setFile(undefined);
    loadFileRef
      .current(activePath)
      .then((result) => {
        if (!live) return;
        if (!result) {
          setError(`“${activePath}” could not be loaded. It may have been moved or deleted.`);
          return;
        }
        setFile(result);
      })
      .catch((cause: unknown) => {
        if (!live) return;
        setError(cause instanceof Error ? cause.message : "The file could not be loaded.");
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [activePath, nonce, latestMode]);

  const totals = scopedFiles.reduce(
    (acc, entry) => ({ additions: acc.additions + entry.additions, deletions: acc.deletions + entry.deletions }),
    { additions: 0, deletions: 0 },
  );

  async function copyPatch() {
    const text = shownFile?.diff ?? shownFile?.content;
    if (!text) return;
    if (!navigator.clipboard) {
      actions.toast("Clipboard is not available in this browser context");
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      actions.toast(`Copied ${activePath ?? "file"} to the clipboard`);
    } catch {
      actions.toast("Could not copy to the clipboard");
    }
  }

  function onTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const last = visibleFiles.length - 1;
    let next: number;
    if (event.key === "ArrowRight") next = index === last ? 0 : index + 1;
    else if (event.key === "ArrowLeft") next = index === 0 ? last : index - 1;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = last;
    else return;
    event.preventDefault();
    const target = visibleFiles[next];
    if (!target) return;
    setSelected(target.path);
    const tabs = event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    tabs?.[next]?.focus();
  }

  const diffRows = file?.diff ? parseDiff(file.diff) : [];

  useEffect(() => {
    setSelection(undefined);
  }, [activePath]);

  const selectedRange = selection
    ? { start: Math.min(selection.start, selection.end), end: Math.max(selection.start, selection.end) }
    : undefined;

  function onRowClick(index: number, shiftKey: boolean, row: DiffRow) {
    if (row.kind === "meta" || row.kind === "hunk") return;
    setSelection((prev) => (!prev || !shiftKey ? { start: index, end: index } : { start: prev.start, end: index }));
  }

  function quotedSelection(): string | undefined {
    if (!selectedRange || !activePath) return undefined;
    const rows = diffRows
      .slice(selectedRange.start, selectedRange.end + 1)
      .filter((row) => row.kind === "add" || row.kind === "del" || row.kind === "ctx");
    if (rows.length === 0) return undefined;
    const numbers = rows.flatMap((row) =>
      [row.oldNo, row.newNo].filter((value): value is number => typeof value === "number"),
    );
    const first = numbers.length > 0 ? Math.min(...numbers) : undefined;
    const last = numbers.length > 0 ? Math.max(...numbers) : undefined;
    const range = first === undefined ? "" : last === undefined || last === first ? `:${first}` : `:${first}-${last}`;
    const body = rows
      .map((row) => `${row.kind === "add" ? "+" : row.kind === "del" ? "-" : " "}${row.text}`)
      .join("\n");
    return `${activePath}${range}\n\`\`\`diff\n${body}\n\`\`\``;
  }

  function quoteSelection() {
    const text = quotedSelection();
    if (!text) return;
    appendComposer(text);
    actions.toast("Added the selection to the prompt");
    setSelection(undefined);
  }

  async function copySelection() {
    const text = quotedSelection();
    if (!text) return;
    if (!navigator.clipboard) {
      actions.toast("Clipboard is not available in this browser context");
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      actions.toast("Copied the selection");
    } catch {
      actions.toast("Could not copy to the clipboard");
    }
  }

  const viewedCount = scopedFiles.filter((entry) => viewed.has(entry.path)).length;

  function stepFile(offset: number) {
    if (visibleFiles.length === 0) return;
    const index = activeIndex >= 0 ? activeIndex : 0;
    const next = visibleFiles[(index + offset + visibleFiles.length) % visibleFiles.length];
    if (next) setSelected(next.path);
  }

  function stepToUnviewed() {
    if (visibleFiles.length === 0) return;
    const order = [...visibleFiles.slice(activeIndex + 1), ...visibleFiles.slice(0, activeIndex + 1)];
    const next = order.find((entry) => !viewed.has(entry.path));
    if (next) setSelected(next.path);
  }

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      const target = event.target;
      if (target instanceof HTMLElement && target.closest("input, textarea, select, [contenteditable='true']")) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "]" || event.key === "ArrowDown" && event.shiftKey) {
        stepFile(1);
      } else if (event.key === "[" || event.key === "ArrowUp" && event.shiftKey) {
        stepFile(-1);
      } else if (event.key.toLowerCase() === "v" && activePath) {
        toggleViewed(activePath);
      } else if (event.key.toLowerCase() === "u") {
        stepToUnviewed();
      } else {
        return;
      }
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  return (
    <div className="view">
      <header className="view__head">
        <div className="view__title-group">
          <h2 className="view__title">Artifacts &amp; diffs</h2>
          <p className="view__sub">
            {scopedFiles.length === 0
              ? "No files changed yet."
              : `${scopedFiles.length} ${latestMode ? "in the latest turn" : "changed"} ${scopedFiles.length === 1 ? "file" : "files"} · +${totals.additions} −${totals.deletions} · ${viewedCount}/${scopedFiles.length} viewed${visibleFiles.length > 1 ? " · [ ] switch · v viewed · u next" : ""}`}
          </p>
        </div>
        <div className="row">
          <div className="row" role="group" aria-label="Diff scope">
            <button
              className={`btn btn--sm ${latestMode ? "btn--ghost" : ""}`}
              type="button"
              aria-pressed={!latestMode}
              onClick={() => setScope("all")}
            >
              All changes
            </button>
            <button
              className={`btn btn--sm ${latestMode ? "" : "btn--ghost"}`}
              type="button"
              aria-pressed={latestMode}
              disabled={latestFiles.length === 0}
              title={view.projection?.latestTurnId}
              onClick={() => setScope("latest")}
            >
              Latest turn
            </button>
          </div>
          {scopedFiles.length > 0 ? (
            <button
              className={`btn btn--sm btn--ghost ${hideViewed ? "is-active" : ""}`}
              type="button"
              aria-pressed={hideViewed}
              onClick={() => setHideViewed((value) => !value)}
              disabled={viewedCount === 0 && !hideViewed}
            >
              Hide viewed
            </button>
          ) : null}
          {scopedFiles.length > 0 ? (
            <button className="btn btn--sm btn--ghost" type="button" onClick={markAllViewed} disabled={viewedCount === scopedFiles.length}>
              Mark all viewed
            </button>
          ) : null}
          <button className="btn btn--sm" type="button" onClick={copyPatch} disabled={!shownFile || loading}>
            <CopyIcon />
            Copy patch
          </button>
        </div>
      </header>

      {files.length === 0 ? (
        <div className="empty">
          <span className="empty__icon" aria-hidden="true">
            <svg className="icon" viewBox="0 0 16 16">
              <path d="M9 1.5H4.5a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h7a1 1 0 0 0 1-1V5Z" />
              <path d="M9 1.5V5h3.5M6 8.5h4M6 11h4" />
            </svg>
          </span>
          <span className="empty__title">No artifacts yet</span>
          <p className="empty__text">Files the agent creates, edits, or deletes show up here with their diffs.</p>
        </div>
      ) : visibleFiles.length === 0 ? (
        <div className="empty">
          <span className="empty__title">All files reviewed</span>
          <p className="empty__text">Every changed file is marked viewed.</p>
          <div className="empty__actions">
            <button className="btn btn--sm" type="button" onClick={() => setHideViewed(false)}>
              Show them again
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="artifact-tabs" role="tablist" aria-label="Changed files">
            {visibleFiles.map((entry, index) => {
              const active = entry.path === activePath;
              return (
                <button
                  key={entry.path}
                  type="button"
                  role="tab"
                  id={`${baseId}-tab-${index}`}
                  aria-selected={active}
                  aria-controls={`${baseId}-panel`}
                  tabIndex={active ? 0 : -1}
                  className={`artifact-tab ${active ? "is-active" : ""} ${viewed.has(entry.path) ? "is-viewed" : ""}`}
                  onClick={() => setSelected(entry.path)}
                  onKeyDown={(event) => onTabKeyDown(event, index)}
                  title={entry.path}
                >
                  <span className={`badge ${kindBadge(entry.kind)}`}>{kindLetter(entry.kind)}</span>
                  <span className="artifact-tab__path">{entry.path}</span>
                  <span className="artifact-tab__stats num">
                    +{entry.additions} −{entry.deletions}
                  </span>
                </button>
              );
            })}
          </div>

          <div
            id={`${baseId}-panel`}
            className="artifact-panel"
            role="tabpanel"
            aria-labelledby={activeIndex >= 0 ? `${baseId}-tab-${activeIndex}` : undefined}
          >
            {loading ? (
              <div className="artifact-loading" aria-busy="true">
                <span className="sr-only">Loading file…</span>
                <div className="skeleton skeleton--title" />
                <div className="skeleton skeleton--block" />
                <div className="skeleton skeleton--text" />
              </div>
            ) : error ? (
              <div className="empty">
                <span className="empty__title">Could not load this artifact</span>
                <p className="empty__text">{error}</p>
                <div className="empty__actions">
                  <button className="btn btn--sm" type="button" onClick={() => setNonce((value) => value + 1)}>
                    Retry
                  </button>
                </div>
              </div>
            ) : shownFile ? (
              shownFile.diff ? (
                <div className="diff artifact-diff">
                  <div className="diff__head">
                    <span className="diff__file" title={shownFile.path}>
                      {shownFile.path}
                    </span>
                    <span className="row">
                      {current ? <span className="badge">{kindLetter(current.kind)}</span> : null}
                      {current ? (
                        <span className="badge num">
                          +{current.additions} −{current.deletions}
                        </span>
                      ) : null}
                      <button
                        type="button"
                        className={`btn btn--sm btn--ghost ${viewed.has(shownFile.path) ? "is-active" : ""}`}
                        aria-pressed={viewed.has(shownFile.path)}
                        onClick={() => toggleViewed(shownFile.path)}
                      >
                        {viewed.has(shownFile.path) ? "✓ Viewed" : "Mark viewed"}
                      </button>
                    </span>
                  </div>
                  <div className="diff__code">
                    {diffRows.map((row, index) => {
                      const selectable = row.kind === "add" || row.kind === "del" || row.kind === "ctx";
                      const selected =
                        selectedRange !== undefined && index >= selectedRange.start && index <= selectedRange.end;
                      return (
                        <div
                          key={index}
                          className={`diff__line diff__line--dual ${row.kind === "meta" ? "is-meta" : `is-${row.kind}`}${selected ? " is-selected" : ""}`}
                          onClick={selectable ? (event) => onRowClick(index, event.shiftKey, row) : undefined}
                          role={selectable ? "button" : undefined}
                          tabIndex={selectable ? 0 : undefined}
                          onKeyDown={
                            selectable
                              ? (event) => {
                                  if (event.key !== "Enter" && event.key !== " ") return;
                                  event.preventDefault();
                                  onRowClick(index, event.shiftKey, row);
                                }
                              : undefined
                          }
                        >
                          <span className="diff__ln">{row.oldNo ?? ""}</span>
                          <span className="diff__ln">{row.newNo ?? ""}</span>
                          <span className="diff__sign">
                            {row.kind === "add" ? "+" : row.kind === "del" ? "−" : row.kind === "ctx" ? " " : ""}
                          </span>
                          <span className="diff__text">{row.text || " "}</span>
                        </div>
                      );
                    })}
                  </div>
                  {selectedRange ? (
                    <div className="artifact-selection" role="status">
                      <span className="artifact-selection__label mono">{quotedSelection()?.split("\n")[0] ?? "selection"}</span>
                      <span className="grow" />
                      <button type="button" className="btn btn--sm" onClick={quoteSelection}>
                        Add to prompt
                      </button>
                      <button type="button" className="btn btn--sm btn--ghost" onClick={() => void copySelection()}>
                        Copy
                      </button>
                      <button
                        type="button"
                        className="btn btn--sm btn--ghost"
                        aria-label="Clear selection"
                        onClick={() => setSelection(undefined)}
                      >
                        Clear
                      </button>
                    </div>
                  ) : null}
                </div>
              ) : (
                <div className="code artifact-raw">
                  <div className="code__head">
                    <span className="mono">{shownFile.path}</span>
                    <span className="grow" />
                    {latestMode ? <span>no text diff</span> : <span>{shownFile.content.split("\n").length} lines</span>}
                  </div>
                  <pre className="code__body">
                    {latestMode ? "(no text diff recorded for this file in the latest turn)" : shownFile.content || "(empty file)"}
                  </pre>
                </div>
              )
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}
