import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useDelayedUnmount } from "../../lib/useDelayedUnmount";
import type { ContextSnapshotView, FileSummary } from "@harness/core/projection";
import type { FileView, ViewProps } from "../../lib/contracts";
import { DiffBlock } from "../DiffBlock";
import { runTasks, taskLabel, taskTone } from "../../lib/runTasks";
import AutonomySlider from "./AutonomySlider";
import Timeline from "./Timeline";
import "../../styles/inspector.css";

export interface InspectorProps extends ViewProps {
  open?: boolean;
  onClose?: () => void;
  drawer?: boolean;
}

const STATUS_LABELS = {
  idle: "Idle",
  running: "Running",
  waiting: "Waiting",
  error: "Error",
} as const;

const STATUS_TONES = {
  idle: "idle",
  running: "running",
  waiting: "warn",
  error: "danger",
} as const;

const KIND_LETTERS: Record<FileSummary["kind"], string> = { add: "A", modify: "M", delete: "D" };
const KIND_LABELS: Record<FileSummary["kind"], string> = { add: "Added", modify: "Modified", delete: "Deleted" };

interface LoadedFile {
  status: "loading" | "ready" | "error";
  touches: number;
  file?: FileView;
  error?: string;
}

function prefersReducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function formatClock(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`
    : `${minutes}:${String(seconds).padStart(2, "0")}`;
}

function formatTokens(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 10_000) return `${Math.round(count / 1000)}k`;
  if (count >= 1000) return `${(count / 1000).toFixed(1)}k`;
  return String(count);
}

export function Inspector({ view, actions, open = false, onClose, drawer = false }: InspectorProps) {
  const rawProjection = view.projection;
  const lastProjectionRef = useRef(rawProjection);
  if (rawProjection) lastProjectionRef.current = rawProjection;
  const loading = !rawProjection && !!view.activeSessionId;
  const [loadingVisible, setLoadingVisible] = useState(false);
  useEffect(() => {
    if (!loading) {
      setLoadingVisible(false);
      return;
    }
    const timer = window.setTimeout(() => setLoadingVisible(true), 200);
    return () => window.clearTimeout(timer);
  }, [loading]);
  const projection = rawProjection ?? (loading && !loadingVisible ? lastProjectionRef.current : undefined);
  const status = projection?.status ?? "idle";
  const running = status === "running";

  const changesRef = useRef<HTMLElement>(null);

  const sessionId = view.activeSessionId ?? projection?.id ?? "";
  const title = view.detail?.summary.title ?? projection?.title ?? "New session";
  const startedAt = projection?.startedAt;

  const files = projection?.files ?? [];
  const messages = projection?.messages ?? [];
  const approvals = projection?.approvals ?? [];
  const subagents = projection?.subagents ?? [];
  const jobs = projection?.jobs ?? [];
  const steps = projection?.steps ?? [];
  const projectionSeq = projection?.lastSeq;
  const tasks = useMemo(() => {
    const runningSubagents = new Set(
      (projection?.subagents ?? [])
        .filter((entry) => entry.status === "running" && entry.description)
        .map((entry) => entry.description),
    );
    return runTasks(projection).map((task) => {
      if (task.status !== "completed" || runningSubagents.size === 0) return task;
      for (const description of runningSubagents) {
        if (task.content.includes(description)) return { ...task, status: "in_progress" as const };
      }
      return task;
    });
    // The projection is mutated in place, so the sequence number is the signal.
  }, [projection, projectionSeq]);
  const runningTasks = tasks.filter((task) => task.status === "in_progress").length;
  const hasTodos = (projection?.todos.length ?? 0) > 0;
  const stepIds = new Set(steps.map((step) => step.id));

  const [expandedPath, setExpandedPath] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<Record<string, LoadedFile>>({});
  const [transcriptMenu, setTranscriptMenu] = useState(false);
  const [stepsOpen, setStepsOpen] = useState(false);
  const [changesOpen, setChangesOpen] = useState(false);

  useEffect(() => {
    if (!transcriptMenu) return;
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (target instanceof Element && target.closest(".transcript-row")) return;
      setTranscriptMenu(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") setTranscriptMenu(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [transcriptMenu]);

  const loadChange = async (entry: FileSummary) => {
    setLoaded((prev) => ({ ...prev, [entry.path]: { status: "loading", touches: entry.touches } }));
    try {
      const file = await actions.loadFile(entry.path);
      setLoaded((prev) => ({
        ...prev,
        [entry.path]: file
          ? { status: "ready", touches: entry.touches, file }
          : { status: "error", touches: entry.touches, error: "The file could not be loaded." },
      }));
    } catch (cause) {
      setLoaded((prev) => ({
        ...prev,
        [entry.path]: {
          status: "error",
          touches: entry.touches,
          error: cause instanceof Error ? cause.message : "The file could not be loaded.",
        },
      }));
    }
  };

  const toggleChange = (entry: FileSummary) => {
    if (expandedPath === entry.path) {
      setExpandedPath(null);
      return;
    }
    setExpandedPath(entry.path);
    const current = loaded[entry.path];
    if (current && current.status !== "error" && current.touches === entry.touches) return;
    void loadChange(entry);
  };

  const copyPatch = (file: FileView) => {
    const text = file.diff ?? file.content;
    if (!text) {
      actions.toast("Nothing to copy");
      return;
    }
    if (!navigator.clipboard) {
      actions.toast("Clipboard unavailable");
      return;
    }
    void navigator.clipboard.writeText(text).then(
      () => actions.toast(`Copied ${file.path} to the clipboard`),
      () => actions.toast("Could not copy to the clipboard"),
    );
  };

  const revealApproval = (approvalId: string) => {
    const marked = Array.from(document.querySelectorAll<HTMLElement>("[data-approval-id]"));
    const target =
      marked.find((element) => element.dataset.approvalId === approvalId) ??
      document.querySelector<HTMLElement>(".chat__dock .approval") ??
      document.querySelector<HTMLElement>(".approval");
    target?.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "center" });
  };

  const scrollToChanges = () => {
    setChangesOpen(true);
    changesRef.current?.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "start" });
  };

  const revealStep = (stepId: string) => {
    const target = Array.from(document.querySelectorAll<HTMLElement>("[data-step-id]")).find(
      (element) => element.dataset.stepId === stepId,
    );
    target?.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "center" });
  };

  const openFile = (path: string) => {
    void actions.loadFile(path).then(
      (file) => actions.toast(file ? `Opened ${path}` : `Could not open ${path}`),
      () => actions.toast(`Could not open ${path}`),
    );
  };

  const transcriptText = (): string =>
    messages
      .map((message) => {
        const role = message.role === "user" ? "User" : "Assistant";
        return `${role}${message.model ? ` (${message.model})` : ""}: ${message.text}`;
      })
      .join("\n\n");

  const copyTranscript = () => {
    const text = transcriptText();
    if (!text) {
      actions.toast("Nothing to export yet");
      return;
    }
    if (!navigator.clipboard) {
      actions.toast("Clipboard unavailable");
      return;
    }
    void navigator.clipboard.writeText(text).then(
      () => actions.toast("Transcript copied"),
      () => actions.toast("Could not copy transcript"),
    );
  };

  const downloadTranscript = () => {
    const text = transcriptText();
    if (!text) {
      actions.toast("Nothing to export yet");
      return;
    }
    const blob = new Blob([text], { type: "text/markdown" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `subq-transcript-${sessionId.slice(0, 8) || "session"}.md`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
    actions.toast("Transcript downloaded");
  };

  const totals = useMemo(
    () =>
      files.reduce(
        (acc, entry) => ({ additions: acc.additions + entry.additions, deletions: acc.deletions + entry.deletions }),
        { additions: 0, deletions: 0 },
      ),
    [files],
  );

  return (
    <>
      {drawer ? (
        <div className={`drawer-backdrop${open ? " is-open" : ""}`} onClick={onClose} aria-hidden="true" />
      ) : null}
      <aside className={`inspector${open ? " is-open" : ""}`} aria-label="Run inspector">
        <header className="inspector__head">
          <h2 className="inspector__title truncate" title={sessionId}>
            {title}
          </h2>
          <span className={`run-status run-status--${status}`}>
            {running ? (
              <svg className="spinner spinner--sm" viewBox="0 0 16 16" aria-hidden="true">
                <circle className="spinner__track" cx="8" cy="8" r="6.1" />
                <circle className="spinner__head" cx="8" cy="8" r="6.1" />
              </svg>
            ) : (
              <span className={`status status--${STATUS_TONES[status]}`} aria-hidden="true">
                <span className="status-dot" />
              </span>
            )}
            <b>{STATUS_LABELS[status]}</b>
            {running && startedAt !== undefined && <RunClock startedAt={startedAt} />}
            <button
              className="run-status__btn"
              onClick={() => actions.interrupt()}
              disabled={!running}
              aria-label="Stop run"
              title={running ? "Stop run" : "Run is not active"}
            >
              <StopIcon />
            </button>
          </span>
          {onClose && (
            <button className="btn btn--ghost btn--icon inspector__close" onClick={onClose} aria-label="Close inspector">
              <CloseIcon />
            </button>
          )}
        </header>

        {projection ? (
          <div className="inspector__content">
            {projection.prWatch ? (
              <div className="run-rows">
                <div className="inspector-row" title={`${projection.prWatch.turns} turns · ${projection.prWatch.automaticTurns} automatic`}>
                  <PrIcon />
                  <span>PR watch</span>
                  <span className="inspector-row__value">
                    <span className={`badge ${prWatchBadge(projection.prWatch.tone)}`}>{projection.prWatch.label}</span>
                  </span>
                </div>
              </div>
            ) : null}
            <div className="run-rows">
              <AutonomySlider
                value={projection.permission}
                onChange={(permission) => actions.updateSession({ permission })}
              />
            </div>

            <ContextBlock context={projection.context} workspaceMax={view.workspace?.config.contextWindow} />

            <div className="inspector-label">Outputs</div>
            <div className="run-rows">
              <button className="inspector-row" onClick={scrollToChanges}>
                <FileIcon />
                <span>Files</span>
                <span className="inspector-row__value">
                  <span>{files.length} changed</span>
                </span>
              </button>
              <div className="transcript-row">
                <button
                  className="inspector-row"
                  aria-haspopup="menu"
                  aria-expanded={transcriptMenu}
                  onClick={() => setTranscriptMenu((open) => !open)}
                >
                  <DownloadIcon />
                  <span>Transcript</span>
                  <span className="inspector-row__value">
                    <span>{messages.length} messages</span>
                  </span>
                </button>
                {transcriptMenu && (
                  <div className="transcript-menu" role="menu" aria-label="Transcript actions">
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setTranscriptMenu(false);
                        copyTranscript();
                      }}
                    >
                      <CopyIcon />
                      Copy
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setTranscriptMenu(false);
                        downloadTranscript();
                      }}
                    >
                      <DownloadIcon />
                      Download
                    </button>
                  </div>
                )}
              </div>
              <div className="inspector-row">
                <AgentsIcon />
                <span>Tasks</span>
                <span className="inspector-row__value">
                  <span>
                    {tasks.length} tasks · {subagents.length + jobs.length} background
                  </span>
                </span>
              </div>
            </div>

            {tasks.length > 0 && (
              <section className="inspector-section" aria-label="Tasks">
                <div className="run-rows steps-head">
                  <button
                    type="button"
                    className="inspector-row"
                    aria-expanded={stepsOpen}
                    onClick={() => setStepsOpen((value) => !value)}
                  >
                    <StepsIcon />
                    <span>{hasTodos ? "Tasks" : "Steps"}</span>
                    <span className="inspector-row__value">
                      <span>{runningTasks > 0 ? `${runningTasks} running` : `${tasks.length} total`}</span>
                    </span>
                    <svg
                      className={`icon icon--sm changes__chevron${stepsOpen ? " is-open" : ""}`}
                      viewBox="0 0 16 16"
                      aria-hidden="true"
                    >
                      <path d="M6.5 4.5 10 8l-3.5 3.5" />
                    </svg>
                  </button>
                </div>
                <Collapse open={stepsOpen}>
                  <div className="run-rows steps-rows">
                    {tasks.map((task) => {
                      const tone = taskTone(task.status);
                      const body = (
                        <>
                          {tone === "running" ? (
                            <svg className="spinner spinner--sm" viewBox="0 0 16 16" aria-hidden="true">
                              <circle className="spinner__track" cx="8" cy="8" r="6" />
                              <circle className="spinner__head" cx="8" cy="8" r="6" />
                            </svg>
                          ) : (
                            <span className={`step-dot is-${tone}`} aria-hidden="true">
                              {tone === "error" ? <StepXIcon /> : tone === "done" ? <StepCheckIcon /> : null}
                            </span>
                          )}
                          <span className="step-row__title">{task.content}</span>
                          <span className="inspector-row__value">
                            <span>{taskLabel(task.status)}</span>
                          </span>
                        </>
                      );
                      return stepIds.has(task.id) ? (
                        <button
                          key={task.id}
                          type="button"
                          className={`inspector-row step-row is-${tone}`}
                          onClick={() => revealStep(task.id)}
                          data-tip={task.content}
                        >
                          {body}
                        </button>
                      ) : (
                        <div key={task.id} className={`inspector-row step-row is-${tone}`} data-tip={task.content}>
                          {body}
                        </div>
                      );
                    })}
                  </div>
                </Collapse>
              </section>
            )}

            <section className="inspector-section changes" ref={changesRef} aria-label="Changes">
              <div className="inspector-label">
                <button
                  type="button"
                  className="inspector-label__toggle"
                  aria-expanded={changesOpen}
                  onClick={() => setChangesOpen((value) => !value)}
                >
                  Changes
                  <svg
                    className={`icon icon--sm changes__chevron${changesOpen ? " is-open" : ""}`}
                    viewBox="0 0 16 16"
                    aria-hidden="true"
                  >
                    <path d="M6.5 4.5 10 8l-3.5 3.5" />
                  </svg>
                </button>
                <span>
                  {files.length} files · +{totals.additions} −{totals.deletions}
                </span>
              </div>
              <Collapse open={changesOpen}>
                {files.length === 0 ? (
                  <p className="inspector-empty">No file changes yet.</p>
                ) : (
                  <div className="changes__list">
                    {files.map((entry) => {
                      const expanded = expandedPath === entry.path;
                      const state = loaded[entry.path];
                      return (
                        <div key={entry.path} className={`changes__item${expanded ? " is-open" : ""}`}>
                          <button
                            type="button"
                            className="changes__row"
                            onClick={() => toggleChange(entry)}
                            aria-expanded={expanded}
                            data-tip={entry.path}
                          >
                            <span
                              className={`changes__kind changes__kind--${entry.kind}`}
                              aria-label={KIND_LABELS[entry.kind]}
                            >
                              {KIND_LETTERS[entry.kind]}
                            </span>
                            <span className="changes__path truncate">{entry.path}</span>
                            <span className="changes__stats num">
                              <span className="add">+{entry.additions}</span>
                              <span className="del">−{entry.deletions}</span>
                            </span>
                            <svg
                              className={`icon icon--sm changes__chevron${expanded ? " is-open" : ""}`}
                              viewBox="0 0 16 16"
                              aria-hidden="true"
                            >
                              <path d="M6.5 4.5 10 8l-3.5 3.5" />
                            </svg>
                          </button>
                          <Collapse open={expanded}>
                            <div className="changes__body">
                              {(!state || state.status === "loading") && (
                                <div className="changes__note" aria-busy="true">
                                  <svg className="spinner spinner--sm" viewBox="0 0 16 16" aria-hidden="true">
                                    <circle className="spinner__track" cx="8" cy="8" r="6.1" />
                                    <circle className="spinner__head" cx="8" cy="8" r="6.1" />
                                  </svg>
                                  Loading diff…
                                </div>
                              )}
                              {state?.status === "error" && (
                                <div className="changes__error">
                                  <span>{state.error}</span>
                                  <button type="button" className="btn btn--sm" onClick={() => void loadChange(entry)}>
                                    Retry
                                  </button>
                                </div>
                              )}
                              {state?.status === "ready" && state.file && (
                                <ChangePreview file={state.file} onCopy={copyPatch} />
                              )}
                            </div>
                          </Collapse>
                        </div>
                      );
                    })}
                  </div>
                )}
              </Collapse>
            </section>

            {approvals.length > 0 && (
              <section className="inspector-section" aria-label="Pending approvals">
                <div className="inspector-label">
                  Pending approvals <span>{approvals.length}</span>
                </div>
                <div className="run-rows">
                  {approvals.map((approval) => (
                    <button
                      key={approval.approvalId}
                      type="button"
                      className="inspector-row approval-row"
                      onClick={() => revealApproval(approval.approvalId)}
                      title={approval.summary}
                    >
                      <ShieldIcon />
                      <span className="approval-row__tool">{approval.toolName}</span>
                      <span className="grow truncate approval-row__summary">{approval.summary}</span>
                      <ChevronRightIcon />
                    </button>
                  ))}
                </div>
              </section>
            )}

            <Timeline view={view} actions={actions} onOpenFile={openFile} />
          </div>
        ) : view.activeSessionId ? (
          <div className="empty" aria-busy="true">
            <span className="empty__icon">
              <svg className="spinner spinner--sm" viewBox="0 0 16 16" aria-hidden="true">
                <circle className="spinner__track" cx="8" cy="8" r="6.1" />
                <circle className="spinner__head" cx="8" cy="8" r="6.1" />
              </svg>
            </span>
            <span className="empty__title">Loading run</span>
            <span className="empty__text">Fetching this session's events.</span>
          </div>
        ) : (
          <div className="empty">
            <span className="empty__icon">
              <AgentsIcon />
            </span>
            <span className="empty__title">No active run</span>
            <span className="empty__text">Start a session to inspect its autonomy, context and execution timeline.</span>
          </div>
        )}
      </aside>
    </>
  );
}

// Renders its content only while open (or during the close transition), so a
// collapsed block costs nothing while opening and closing stay animated.
function Collapse({ open, children }: { open: boolean; children: ReactNode }) {
  const visible = useDelayedUnmount(open);
  if (!visible) return null;
  return (
    <div className={`timeline-collapse${open ? " is-open" : ""}`} inert={!open} aria-hidden={!open}>
      <div className="timeline-collapse__inner">{children}</div>
    </div>
  );
}

function ChangePreview({ file, onCopy }: { file: FileView; onCopy(file: FileView): void }) {
  return (
    <div className="changes__preview">
      {file.diff ? (
        <DiffBlock diff={file.diff} path={file.path} onCopy={() => onCopy(file)} maxLines={120} />
      ) : (
        <>
          <div className="changes__preview-head">
            <span className="changes__preview-path truncate">{file.path}</span>
            <button
              type="button"
              className="btn btn--ghost btn--icon btn--sm"
              onClick={() => onCopy(file)}
              aria-label="Copy patch"
              title="Copy patch"
            >
              <CopyIcon />
            </button>
          </div>
          <pre className="changes__raw">{file.content || "(empty file)"}</pre>
        </>
      )}
    </div>
  );
}

function ContextBlock({ context, workspaceMax }: { context?: ContextSnapshotView; workspaceMax?: number }) {
  if (!context) {
    return (
      <div className="run-context">
        <div className="run-context__head">
          <span className="inspector-row__label">Context</span>
          <span className="run-context__total">No snapshot yet</span>
        </div>
        <div className="ctx-meter" aria-hidden="true" />
        <div className="ctx-legend">Token usage appears after the first model step.</div>
      </div>
    );
  }
  const max = Math.max(1, context.maxTokens, workspaceMax ?? 0);
  const width = (value: number) => `${Math.min(100, (value / max) * 100)}%`;
  return (
    <div className="run-context">
      <div className="run-context__head">
        <span className="inspector-row__label">Context</span>
        <span className="run-context__total">
          {formatTokens(context.totalTokens)} <span>of {formatTokens(max)}</span>
        </span>
      </div>
      <div
        className="ctx-meter"
        role="meter"
        aria-label="Context usage"
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={context.totalTokens}
        aria-valuetext={`${context.totalTokens} of ${max} tokens`}
      >
        <span className="ctx-meter__seg ctx-meter__seg--system" style={{ width: width(context.systemTokens) }} />
        <span className="ctx-meter__seg ctx-meter__seg--tools" style={{ width: width(context.toolsTokens) }} />
        <span className="ctx-meter__seg ctx-meter__seg--messages" style={{ width: width(context.messagesTokens) }} />
      </div>
      <div className="ctx-legend">
        <span>
          <i className="ctx-dot ctx-dot--system" />
          System {formatTokens(context.systemTokens)}
        </span>
        <span>
          <i className="ctx-dot ctx-dot--tools" />
          Tools {formatTokens(context.toolsTokens)}
        </span>
        <span>
          <i className="ctx-dot ctx-dot--messages" />
          Messages {formatTokens(context.messagesTokens)}
        </span>
      </div>
    </div>
  );
}

function RunClock({ startedAt }: { startedAt: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return <time>{formatClock(Math.max(0, now - startedAt))}</time>;
}

function StepCheckIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d="m3.8 8.4 2.7 2.7 5.7-6" />
    </svg>
  );
}

function StepXIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d="m4.3 4.3 7.4 7.4M11.7 4.3l-7.4 7.4" />
    </svg>
  );
}

function StepsIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3 4.5h10M3 8h10M3 11.5h6" />
    </svg>
  );
}

function StopIcon() {
  return (
    <svg className="icon icon--md" viewBox="0 0 16 16" aria-hidden="true">
      <rect x="4.6" y="4.6" width="6.8" height="6.8" rx="1.4" fill="currentColor" stroke="none" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg className="icon icon--md" viewBox="0 0 16 16" aria-hidden="true">
      <path d="m4.3 4.3 7.4 7.4M11.7 4.3l-7.4 7.4" />
    </svg>
  );
}

function ChevronRightIcon() {
  return (
    <svg className="icon icon--sm" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M6.5 4.5 10 8l-3.5 3.5" />
    </svg>
  );
}

function FileIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M4.4 2.2h4.5l3.3 3.3v7.1c0 .66-.54 1.2-1.2 1.2H4.4c-.66 0-1.2-.54-1.2-1.2V3.4c0-.66.54-1.2 1.2-1.2Z" />
      <path d="M8.8 2.4v2.2c0 .55.45 1 1 1H12" />
    </svg>
  );
}

function DownloadIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M8 2.5v7.2M5.2 7l2.8 2.8L10.8 7M3 12.6h10" />
    </svg>
  );
}

function AgentsIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M8 1.9 13.3 4.95v6.1L8 14.1l-5.3-3.05v-6.1L8 1.9Z" />
      <path d="M2.9 5.1 8 8l5.1-2.9M8 8v5.9" />
    </svg>
  );
}

function ShieldIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M8 1.8 13 3.6v3.9c0 3.1-2 5.6-5 6.7-3-1.1-5-3.6-5-6.7V3.6L8 1.8Z" />
      <path d="M8 6v2.6M8 10.6v.4" />
    </svg>
  );
}

function CopyIcon() {
  return (
    <svg className="icon icon--sm" viewBox="0 0 16 16" aria-hidden="true">
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
      <path d="M10.5 5.5v-1a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v4a2 2 0 0 0 2 2h1" />
    </svg>
  );
}

function PrIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <circle cx="4.5" cy="3.5" r="1.6" />
      <circle cx="4.5" cy="12.5" r="1.6" />
      <circle cx="11.5" cy="6.5" r="1.6" />
      <path d="M4.5 5.1v5.8M11.5 8.1v1.4a3 3 0 0 1-3 3h-1.4" />
    </svg>
  );
}

function prWatchBadge(tone: "neutral" | "success" | "warning" | "danger"): string {
  if (tone === "success") return "badge--ok";
  if (tone === "warning") return "badge--live";
  if (tone === "danger") return "badge--danger";
  return "";
}

export default Inspector;
