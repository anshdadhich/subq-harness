import { useEffect, useRef, useState } from "react";
import type { ContextSnapshotView } from "@harness/core/projection";
import type { ViewProps } from "../../lib/contracts";
import AutonomySlider from "./AutonomySlider";
import Timeline from "./Timeline";
import "../../styles/inspector.css";

export interface InspectorProps extends ViewProps {
  open?: boolean;
  onClose?: () => void;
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

export function Inspector({ view, actions, open = false, onClose }: InspectorProps) {
  const projection = view.projection;
  const status = projection?.status ?? "idle";
  const running = status === "running";

  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running]);

  const [modelMenu, setModelMenu] = useState(false);
  const modelRowRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!modelMenu) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!modelRowRef.current?.contains(event.target as Node)) setModelMenu(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setModelMenu(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [modelMenu]);

  const sessionId = view.activeSessionId ?? projection?.id ?? "";
  const shortId = sessionId ? sessionId.slice(0, 8) : "new";
  const startedAt = projection?.startedAt;
  const stoppedAt = projection?.endedAt ?? now;
  const elapsedMs = startedAt !== undefined ? Math.max(0, (running ? now : stoppedAt) - startedAt) : 0;

  const models = Array.from(
    new Set([view.workspace?.config.model, projection?.model].filter((model): model is string => Boolean(model))),
  );
  const currentModel = projection?.model || view.workspace?.config.model || "";

  const files = projection?.files ?? [];
  const messages = projection?.messages ?? [];
  const approvals = projection?.approvals ?? [];
  const subagents = projection?.subagents ?? [];
  const jobs = projection?.jobs ?? [];

  const selectModel = (model: string) => {
    setModelMenu(false);
    actions.updateSession({ model });
    actions.toast(`Model set to ${model}`);
  };

  const openFile = (path: string) => {
    void actions.loadFile(path).then(
      (file) => actions.toast(file ? `Opened ${path}` : `Could not open ${path}`),
      () => actions.toast(`Could not open ${path}`),
    );
  };

  const copyTranscript = () => {
    const text = messages
      .map((message) => {
        const role = message.role === "user" ? "User" : "Assistant";
        return `${role}${message.model ? ` (${message.model})` : ""}: ${message.text}`;
      })
      .join("\n\n");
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

  return (
    <>
      <div className={`drawer-backdrop${open ? " is-open" : ""}`} onClick={onClose} aria-hidden="true" />
      <aside className={`inspector${open ? " is-open" : ""}`} aria-label="Run inspector">
        <header className="inspector__head">
          <h2 className="inspector__title">
            Run <span className="run-id">{shortId}</span>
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
            <time>{formatClock(elapsedMs)}</time>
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
            <button className="btn btn--ghost btn--icon btn--sm inspector__close" onClick={onClose} aria-label="Close inspector">
              <CloseIcon />
            </button>
          )}
        </header>

        {projection ? (
          <div className="inspector__content">
            <div className="run-rows">
              <div className="row-anchor" ref={modelRowRef}>
                <button
                  className="inspector-row"
                  onClick={() => setModelMenu((value) => !value)}
                  aria-haspopup="menu"
                  aria-expanded={modelMenu}
                >
                  <span className="inspector-row__label">Model</span>
                  <span className="inspector-row__value">
                    {currentModel || "Default"}
                    <ChevronIcon />
                  </span>
                </button>
                {modelMenu && (
                  <div className="menu row-menu" role="menu" aria-label="Model">
                    <div className="menu__label">Model</div>
                    {models.length === 0 && <div className="menu__item">No models configured</div>}
                    {models.map((model) => (
                      <button
                        key={model}
                        role="menuitemradio"
                        aria-checked={model === currentModel}
                        className={`menu__item${model === currentModel ? " is-selected" : ""}`}
                        onClick={() => selectModel(model)}
                      >
                        <span className="truncate">{model}</span>
                        <span className="menu__sub">{model === view.workspace?.config.model ? "workspace" : "session"}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <AutonomySlider value={projection.autonomy} onChange={(level) => actions.updateSession({ autonomy: level })} />
            </div>

            <ContextBlock context={projection.context} />

            <div className="run-stats">
              <div className="run-stat">
                <b>{projection.turnCount}</b>
                <span>Turns</span>
              </div>
              <div className="run-stat">
                <b>{files.length}</b>
                <span>Files</span>
              </div>
              <div className={`run-stat${approvals.length > 0 ? " run-stat--warn" : ""}`}>
                <b>{approvals.length}</b>
                <span>Approvals</span>
              </div>
            </div>

            <div className="inspector-label">
              Outputs <span>{files.length + 2}</span>
            </div>
            <div className="run-rows">
              {files.map((file) => (
                <button key={file.path} className="inspector-row" onClick={() => openFile(file.path)} title={file.path}>
                  <FileIcon />
                  <span className="grow truncate">{file.path}</span>
                  <span className="inspector-row__value run-file-meta">
                    <span className="add">+{file.additions}</span>
                    <span className="del">−{file.deletions}</span>
                  </span>
                </button>
              ))}
              <button className="inspector-row" onClick={copyTranscript}>
                <DownloadIcon />
                <span>Transcript</span>
                <span className="inspector-row__value">
                  <span>{messages.length} messages</span>
                </span>
              </button>
              <div className="inspector-row">
                <AgentsIcon />
                <span>Tasks</span>
                <span className="inspector-row__value">
                  <span>
                    {subagents.length} subagents · {jobs.length} jobs
                  </span>
                </span>
              </div>
            </div>

            <Timeline view={view} actions={actions} onOpenFile={openFile} />
          </div>
        ) : (
          <div className="empty">
            <span className="empty__icon">
              <AgentsIcon />
            </span>
            <span className="empty__title">No active run</span>
            <span className="empty__text">Start a session to inspect its model, autonomy and execution timeline.</span>
          </div>
        )}
      </aside>
    </>
  );
}

function ContextBlock({ context }: { context?: ContextSnapshotView }) {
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
  const max = Math.max(1, context.maxTokens);
  const width = (value: number) => `${Math.min(100, (value / max) * 100)}%`;
  return (
    <div className="run-context">
      <div className="run-context__head">
        <span className="inspector-row__label">Context</span>
        <span className="run-context__total">
          {formatTokens(context.totalTokens)} <span>of {formatTokens(context.maxTokens)}</span>
        </span>
      </div>
      <div
        className="ctx-meter"
        role="meter"
        aria-label="Context usage"
        aria-valuemin={0}
        aria-valuemax={context.maxTokens}
        aria-valuenow={context.totalTokens}
        aria-valuetext={`${context.totalTokens} of ${context.maxTokens} tokens`}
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

function ChevronIcon() {
  return (
    <svg className="icon icon--sm" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M4.5 6.5 8 10l3.5-3.5" />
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

export default Inspector;
