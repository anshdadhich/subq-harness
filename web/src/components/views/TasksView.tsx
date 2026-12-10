import { useId, useState } from "react";
import type { FormEvent } from "react";
import type { ViewProps } from "../../lib/contracts";
import type { TodoItem } from "@harness/protocol";
import "../../styles/views.css";

const TODO_STATUS = {
  pending: { label: "Queued", badge: "" },
  in_progress: { label: "Running", badge: "badge--live" },
  completed: { label: "Done", badge: "badge--ok" },
  cancelled: { label: "Cancelled", badge: "" },
} as const;

const SUBAGENT_STATUS: Record<"running" | "completed" | "failed" | "cancelled", { dot: string; badge: string }> = {
  running: { dot: "status--running", badge: "badge--live" },
  completed: { dot: "status--ok", badge: "badge--ok" },
  failed: { dot: "status--danger", badge: "badge--danger" },
  cancelled: { dot: "status--idle", badge: "badge--warn" },
};

function jobBadge(job: { status: "running" | "done"; exitCode?: number | null }): { label: string; badge: string } {
  if (job.status === "running") return { label: "Running", badge: "badge--live" };
  if (job.exitCode === 0) return { label: "Succeeded", badge: "badge--ok" };
  if (job.exitCode !== null && job.exitCode !== undefined) return { label: `Exit ${job.exitCode}`, badge: "badge--danger" };
  return { label: "Done", badge: "" };
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${Math.round(seconds % 60)}s`;
}

function PlusIcon() {
  return (
    <svg className="icon icon--sm" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M8 3.5v9M3.5 8h9" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg className="icon icon--sm" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M3.5 8.5 6.5 11.5 12.5 5" />
    </svg>
  );
}

function RunningSpinner() {
  return (
    <svg className="spinner spinner--sm" viewBox="0 0 16 16" aria-hidden="true">
      <circle className="spinner__track" cx="8" cy="8" r="6" />
      <circle className="spinner__head" cx="8" cy="8" r="6" />
    </svg>
  );
}

export function TasksView({ view, actions }: ViewProps) {
  const [draft, setDraft] = useState("");
  const inputId = useId();
  const projection = view.projection;
  const steps = projection?.steps ?? [];
  const todos = projection?.todos?.length
    ? projection.todos
    : steps.map((step): TodoItem => ({
        id: step.id,
        content: step.items.length > 0 ? `${step.title}: ${step.items.join(", ")}` : step.title,
        status:
          step.status === "running"
            ? ("in_progress" as const)
            : step.status === "error"
              ? ("cancelled" as const)
              : ("completed" as const),
      }));
  const subagents = projection?.subagents ?? [];
  const jobs = projection?.jobs ?? [];
  const done = todos.filter((todo) => todo.status === "completed").length;
  const progress = todos.length === 0 ? 0 : Math.round((done / todos.length) * 100);
  const canAdd = projection !== undefined;
  const backgroundCount = subagents.length + jobs.length;

  function addTask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = draft.trim();
    if (!text || !canAdd) return;
    actions.send({ text: `Add a task: ${text}` });
    setDraft("");
  }

  return (
    <div className="view">
      <header className="view__head">
        <div className="view__title-group">
          <h2 className="view__title">Run tasks</h2>
          <p className="view__sub">Execution checklist derived from the current plan.</p>
        </div>
        <span className="badge badge--solid num">
          {done}/{todos.length}
        </span>
      </header>

      <section className="view__section" aria-label="Run checklist">
        <form className="task-add" onSubmit={addTask}>
          <label className="sr-only" htmlFor={inputId}>
            Add a task to this run
          </label>
          <input
            id={inputId}
            className="input input--well"
            placeholder="Add a task for this run…"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            disabled={!canAdd}
          />
          <button className="btn btn--primary" type="submit" disabled={!canAdd || draft.trim().length === 0}>
            <PlusIcon />
            Add a task
          </button>
        </form>

        {todos.length > 0 ? (
          <>
            <div className="task-progress">
              <div className="task-progress__row">
                <span className="task-progress__label">
                  {done} of {todos.length} complete
                </span>
                <span className="task-progress__pct num">{progress}%</span>
              </div>
              <div
                className={`meter ${progress === 100 ? "meter--ok" : "meter--running"}`}
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={todos.length}
                aria-valuenow={done}
                aria-label="Task completion"
              >
                <span className="meter__fill" style={{ width: `${progress}%` }} />
              </div>
            </div>
            <ul className="card-list">
              {todos.map((todo) => {
                const status = TODO_STATUS[todo.status];
                return (
                  <li className="card task" key={todo.id}>
                    <span
                      className={`check-control ${todo.status === "completed" ? "is-done" : todo.status === "in_progress" ? "is-running" : ""}`}
                      aria-hidden="true"
                    >
                      {todo.status === "completed" ? <CheckIcon /> : todo.status === "in_progress" ? <RunningSpinner /> : null}
                    </span>
                    <div className="task__body">
                      <span className={`task__title ${todo.status === "cancelled" ? "task__title--cancelled" : ""}`}>
                        {todo.content}
                      </span>
                      <div className="task__meta">
                        <span className={`badge ${status.badge}`}>{status.label}</span>
                        {todo.priority ? <span className="badge">Priority: {todo.priority}</span> : null}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          </>
        ) : (
          <div className="empty">
            <span className="empty__icon" aria-hidden="true">
              <svg className="icon" viewBox="0 0 16 16">
                <rect x="3" y="2.5" width="10" height="11" rx="1.5" />
                <path d="M5.5 6h5M5.5 8.5h5M5.5 11h3" />
              </svg>
            </span>
            <span className="empty__title">No tasks yet</span>
            <p className="empty__text">
              The checklist appears here once the agent writes a plan. You can also add a task yourself.
            </p>
          </div>
        )}
      </section>

      <section className="view__section" aria-label="Background work">
        <div className="section-head">
          <h2>Background work</h2>
          <span className="section-sub">
            {subagents.length} {subagents.length === 1 ? "subagent" : "subagents"} · {jobs.length}{" "}
            {jobs.length === 1 ? "job" : "jobs"}
          </span>
        </div>
        {backgroundCount === 0 ? (
          <p className="view__hint">No subagents or background jobs in this run.</p>
        ) : (
          <ul className="card-list">
            {subagents.map((subagent) => {
              const status = SUBAGENT_STATUS[subagent.status];
              return (
                <li className="card work-item" key={`subagent-${subagent.childSessionId}`}>
                  <span className={`status ${status.dot}`} aria-hidden="true">
                    <span className="status-dot" />
                  </span>
                  <div className="work-item__body">
                    <div className="work-item__title">{subagent.description}</div>
                    <div className="work-item__meta">
                      <span className="badge">{subagent.agentType}</span>
                      <span className={`badge ${status.badge}`}>{subagent.status}</span>
                      {subagent.background ? <span className="badge">background</span> : null}
                    </div>
                    {subagent.summary ? <p className="work-item__summary">{subagent.summary}</p> : null}
                  </div>
                </li>
              );
            })}
            {jobs.map((job) => {
              const status = jobBadge(job);
              return (
                <li className="card work-item" key={`job-${job.jobId}`}>
                  <div className="work-item__body">
                    <div className="work-item__title mono" title={job.command}>
                      {job.command}
                    </div>
                    <div className="work-item__meta">
                      <span className={`badge ${status.badge}`}>{status.label}</span>
                      {job.durationMs !== undefined ? <span>{formatDuration(job.durationMs)}</span> : null}
                      <span className="mono" title={job.cwd}>
                        {job.cwd}
                      </span>
                    </div>
                    {job.output ? (
                      <details className="work-item__details">
                        <summary>Output</summary>
                        <pre className="work-item__output">{job.output}</pre>
                      </details>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
