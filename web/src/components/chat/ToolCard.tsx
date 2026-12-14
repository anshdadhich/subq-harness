import { useState } from "react";
import type { ReactNode } from "react";
import type { UiToolCall } from "@harness/core/projection";
import { DiffBlock } from "../DiffBlock";
import { useDelayedUnmount } from "../../lib/useDelayedUnmount";

const TOOL_TITLES: Record<string, string> = {
  read: "Read file",
  write: "Write file",
  edit: "Edit file",
  multi_edit: "Edit files",
  apply_patch: "Apply patch",
  glob: "Find files",
  grep: "Search code",
  shell: "Run command",
  background_run: "Start job",
  background_output: "Job output",
  task: "Delegate",
  task_output: "Subagent output",
  web_fetch: "Fetch page",
  web_search: "Web search",
  todo_write: "Update plan",
  submit_plan: "Submit plan",
  skill: "Load skill",
  tool_search: "Find tool",
};

const TARGET_KEYS = ["path", "file_path", "pattern", "query", "command", "url", "description", "prompt", "name", "task"] as const;

export function toolTitle(name: string): string {
  const known = TOOL_TITLES[name];
  if (known) return known;
  return name
    .replace(/[_-]+/g, " ")
    .replace(/(^|\s)\w/g, (char) => char.toUpperCase());
}

export function toolTarget(call: UiToolCall): string {
  const input = call.input;
  if (typeof input === "string") return firstLine(input);
  if (input && typeof input === "object") {
    const record = input as Record<string, unknown>;
    for (const key of TARGET_KEYS) {
      const value = record[key];
      if (typeof value === "string" && value.trim()) return firstLine(value);
    }
  }
  return "";
}

export function toolActivity(call: UiToolCall): string {
  const target = toolTarget(call);
  switch (call.name) {
    case "read":
      return target ? `Reading ${target}` : "Reading";
    case "glob":
    case "grep":
      return target ? `Searching ${target}` : "Searching";
    case "edit":
    case "write":
    case "multi_edit":
      return target ? `Editing ${target}` : "Editing";
    case "shell":
      return target ? `Running ${target}` : "Running a command";
    case "task":
      return "Delegating";
    case "web_fetch":
    case "web_search":
      return target ? `Fetching ${target}` : "Fetching";
    case "todo_write":
      return "Updating the plan";
    case "mcp_invoke":
      return `Calling ${target || "tool"}`;
    default:
      if (call.name.startsWith("mcp__")) return `Calling ${call.name.slice(5)}`;
      return target ? `${toolTitle(call.name)}: ${target}` : toolTitle(call.name);
  }
}

const TOOL_COUNT_LABELS: Record<string, [string, string]> = {
  read: ["read", "reads"],
  glob: ["read", "reads"],
  grep: ["read", "reads"],
  tool_search: ["read", "reads"],
  write: ["write", "writes"],
  edit: ["write", "writes"],
  multi_edit: ["write", "writes"],
  apply_patch: ["write", "writes"],
  shell: ["command", "commands"],
  background_run: ["command", "commands"],
  background_output: ["command", "commands"],
  run_code: ["command", "commands"],
  task: ["subagent", "subagents"],
  task_output: ["subagent", "subagents"],
  web_fetch: ["fetch", "fetches"],
  web_search: ["fetch", "fetches"],
};

export function describeToolCounts(calls: UiToolCall[]): string {
  const counts = new Map<string, { count: number; singular: string; plural: string }>();
  for (const call of calls) {
    const [singular, plural] = TOOL_COUNT_LABELS[call.name] ?? ["call", "calls"];
    const entry = counts.get(singular);
    if (entry) entry.count += 1;
    else counts.set(singular, { count: 1, singular, plural });
  }
  return [...counts.values()]
    .map(({ count, singular, plural }) => `${count} ${count === 1 ? singular : plural}`)
    .join(" · ");
}

export function formatDuration(ms: number | undefined): string {
  if (ms === undefined) return "";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 10_000) return `${(ms / 1000).toFixed(1)}s`;
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return `${minutes}m ${seconds}s`;
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function CopyButton({
  text,
  label = "Copy",
  className,
  iconOnly = false,
}: {
  text: string;
  label?: string;
  className?: string;
  iconOnly?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className={`copy-btn${copied ? " is-copied" : ""}${className ? ` ${className}` : ""}`}
      aria-label={copied ? "Copied" : label}
      onClick={() => {
        void copyText(text).then((ok) => {
          if (!ok) return;
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1400);
        });
      }}
    >
      {copied ? <CheckIcon /> : <CopyIcon />}
      {!iconOnly && <span>{copied ? "Copied" : label}</span>}
    </button>
  );
}

export function Spinner({ className }: { className?: string }) {
  return (
    <svg className={`spinner spinner--sm${className ? ` ${className}` : ""}`} viewBox="0 0 16 16" aria-hidden="true">
      <circle className="spinner__track" cx="8" cy="8" r="6.1" />
      <circle className="spinner__head" cx="8" cy="8" r="6.1" />
    </svg>
  );
}

export function ToolCard({ call }: { call: UiToolCall }) {
  const [open, setOpen] = useState(call.status === "error");
  const drawer = useDelayedUnmount(open, 220);
  const target = toolTarget(call);
  const additions = metaNumber(call.meta, "additions", "added", "linesAdded");
  const deletions = metaNumber(call.meta, "deletions", "removed", "linesRemoved");

  return (
    <div
      className={`tool-card${call.status === "error" ? " is-error" : ""}${call.status === "running" ? " is-running" : ""}`}
    >
      <button type="button" className="tool-card__head" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <ToolStatusMark status={call.status} />
        <span className="tool-card__name">{call.name}</span>
        <span className="tool-card__state">
          {call.status === "running" ? "running" : call.status === "error" ? "failed" : "finished"}
        </span>
        {target && <span className="tool-card__target truncate">{target}</span>}
        <span className="tool-card__meta">
          {call.durationMs !== undefined && <span className="num">{formatDuration(call.durationMs)}</span>}
          {additions !== undefined && (
            <span className="tool-card__delta">
              <span className="is-add">+{additions}</span> <span className="is-del">−{deletions ?? 0}</span>
            </span>
          )}
        </span>
        <ChevronIcon open={open} />
      </button>
      <div className={`tool-card__drawer${open ? " is-open" : ""}`}>
        {drawer && (
          <div className="tool-card__body">
            <ToolBody call={call} />
          </div>
        )}
      </div>
    </div>
  );
}

export function ToolStatusMark({ status }: { status: UiToolCall["status"] }) {
  if (status === "running") return <Spinner />;
  if (status === "error") {
    return (
      <span className="node node--error" aria-hidden="true">
        <svg className="icon" viewBox="0 0 16 16">
          <path d="m4.3 4.3 7.4 7.4M11.7 4.3l-7.4 7.4" />
        </svg>
      </span>
    );
  }
  return (
    <span className="node" aria-hidden="true">
      <svg className="icon" viewBox="0 0 16 16">
        <path d="m3.8 8.4 2.7 2.7 5.7-6" />
      </svg>
    </span>
  );
}

export function ToolBody({ call }: { call: UiToolCall }) {
  const output = call.output ?? "";
  const kind = toolKind(call.name);
  const showBar = kind !== "shell" && (call.status !== "done" || Boolean(output));
  const inlineCopy = kind === "edit" && hasDiff(call, output);
  return (
    <div className={`tool-body${call.status === "error" ? " is-error" : ""}`}>
      {showBar && (
        <div className="tool-body__bar">
          {call.status !== "done" && (
            <span className={`badge ${call.status === "error" ? "badge--danger" : "badge--live"}`}>{call.status}</span>
          )}
          <span className="grow" />
          {output && !inlineCopy && <CopyButton text={output} />}
        </div>
      )}
      {call.status === "running" && <RunningBody name={call.name} />}
      {output ? renderOutput(kind, call, output) : null}
      {!output && call.status === "done" && <div className="tool-empty">No output</div>}
      {!output && call.status === "error" && <div className="tool-empty is-error">Tool failed without output.</div>}
    </div>
  );
}

type ToolKind = "file" | "shell" | "edit" | "task" | "web" | "default";

function toolKind(name: string): ToolKind {
  switch (name) {
    case "read":
    case "glob":
    case "grep":
      return "file";
    case "shell":
    case "background_run":
    case "background_output":
      return "shell";
    case "edit":
    case "write":
    case "multi_edit":
    case "apply_patch":
      return "edit";
    case "task":
    case "task_output":
      return "task";
    case "web_fetch":
    case "web_search":
      return "web";
    default:
      return "default";
  }
}

function renderOutput(kind: ToolKind, call: UiToolCall, output: string): ReactNode {
  switch (kind) {
    case "file":
      return <FileOutput text={output} />;
    case "shell":
      return <ShellOutput call={call} text={output} />;
    case "edit":
      return call.name === "write" ? <WriteOutput call={call} text={output} /> : <EditOutput call={call} text={output} />;
    case "task":
      return <TaskOutput call={call} />;
    case "web":
      return <WebOutput text={output} />;
    default:
      return <PrettyOutput text={output} />;
  }
}

function Clamp({
  text,
  maxLines = 40,
  className,
  line,
}: {
  text: string;
  maxLines?: number;
  className?: string;
  line?: (value: string, index: number) => ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const lines = text.split("\n");
  const overflow = lines.length > maxLines;
  const shown = expanded || !overflow ? lines : lines.slice(0, maxLines);
  return (
    <div className={`tool-out${className ? ` ${className}` : ""}`}>
      {shown.map((value, index) => (
        <div className="tool-line" key={index}>
          {line ? line(value, index) : value || "\u00a0"}
        </div>
      ))}
      {overflow && (
        <button type="button" className="tool-more" onClick={() => setExpanded((value) => !value)}>
          {expanded ? "Show less" : `Show all ${lines.length} lines`}
        </button>
      )}
    </div>
  );
}

function FileOutput({ text }: { text: string }) {
  return (
    <Clamp
      text={text}
      className="tool-out--file"
      line={(value) => {
        const match = /^(\s*\d+)\| ?(.*)$/.exec(value);
        if (!match) return value;
        return (
          <>
            <span className="tool-line__num">{match[1] ?? ""}</span>
            <span>{match[2] ?? ""}</span>
          </>
        );
      }}
    />
  );
}

function ShellOutput({ call, text }: { call: UiToolCall; text: string }) {
  const lines = text.split("\n");
  const exitLine = lines.find((line) => /^\[exit code: -?\d+\]$/.test(line));
  const exitCode = exitLine ? Number(/\[exit code: (-?\d+)\]/.exec(exitLine)?.[1] ?? NaN) : undefined;
  const body = exitLine ? lines.filter((line) => line !== exitLine) : lines;
  const command = inputString(call.input, "command");
  return (
    <div className="tool-shell">
      <CopyButton text={body.join("\n")} label="Copy output" iconOnly className="tool-shell__copy" />
      {command && (
        <>
          <span className="tool-shell__label">{"// input"}</span>
          <div className="shell-line is-cmd">$ {command}</div>
        </>
      )}
      <span className="tool-shell__label">{"// output"}</span>
      <div className="tool-shell__meta">
        {exitCode !== undefined ? (
          <span className={`badge ${exitCode === 0 ? "badge--ok" : "badge--danger"}`}>exit {exitCode}</span>
        ) : (
          <span className="tool-shell__status">{call.status}</span>
        )}
      </div>
      <Clamp
        text={body.join("\n")}
        className="tool-out--shell"
        line={(value) => {
          if (value.startsWith("$ ")) return <span className="shell-line is-cmd">{value}</span>;
          if (value.startsWith("stderr: ")) return <span className="shell-line is-err">{value}</span>;
          if (/^\[(failed to start|aborted|timed out)/.test(value)) return <span className="shell-line is-warn">{value}</span>;
          return <span className="shell-line">{value || "\u00a0"}</span>;
        }}
      />
    </div>
  );
}

function inputString(input: UiToolCall["input"], key: string): string | undefined {
  if (!input || typeof input !== "object") return undefined;
  const value = (input as Record<string, unknown>)[key];
  return typeof value === "string" ? value : undefined;
}

function hasHeaderStats(call: UiToolCall): boolean {
  return metaNumber(call.meta, "additions", "added", "linesAdded") !== undefined;
}

function hasDiff(call: UiToolCall, output: string): boolean {
  if (call.name === "write") return Boolean(inputString(call.input, "content"));
  return splitDiff(output).diff.length > 0;
}

function EditOutput({ call, text }: { call: UiToolCall; text: string }) {
  const { summary, diff } = splitDiff(text);
  const path = inputString(call.input, "path");
  return (
    <div className="tool-edit">
      {summary && <div className="tool-summary">{summary}</div>}
      {diff.length > 0 ? (
        <DiffBlock
          diff={diff.join("\n")}
          path={path}
          hideStats={hasHeaderStats(call)}
          onCopy={() => void copyText(diff.join("\n"))}
          maxLines={60}
        />
      ) : (
        <Clamp text={text} maxLines={24} />
      )}
    </div>
  );
}

function WriteOutput({ call, text }: { call: UiToolCall; text: string }) {
  const path = inputString(call.input, "path");
  const content = inputString(call.input, "content");
  const rows = content ? content.replace(/\n$/, "").split("\n") : [];
  const stats = /\(([^)]+)\)\s*$/.exec(text)?.[1];
  return (
    <div className="tool-edit">
      {rows.length > 0 ? (
        <DiffBlock
          diff={rows.map((line) => `+${line}`).join("\n")}
          path={path}
          stats={stats}
          hideStats={hasHeaderStats(call)}
          onCopy={() => void copyText(rows.join("\n"))}
          maxLines={60}
        />
      ) : (
        <div className="tool-summary">{text}</div>
      )}
    </div>
  );
}

function splitDiff(text: string): { summary: string; diff: string[] } {
  const lines = text.split("\n");
  let start = lines.findIndex((line) => line.startsWith("@@"));
  if (start < 0) {
    start = lines.findIndex(
      (line, index) =>
        (line.startsWith("+") || line.startsWith("-")) &&
        !line.startsWith("+++") &&
        !line.startsWith("---") &&
        lines.slice(index, index + 4).some((next) => next.startsWith("+") || next.startsWith("-")),
    );
  }
  if (start < 0) return { summary: text.trim(), diff: [] };
  return { summary: lines.slice(0, start).join("\n").trim(), diff: lines.slice(start) };
}

function TaskOutput({ call }: { call: UiToolCall }) {
  const output = call.output ?? "";
  const sessionId =
    typeof call.meta?.sessionId === "string"
      ? call.meta.sessionId
      : /(?:session|subagent)[ ="]+([A-Za-z0-9_-]+)/.exec(output)?.[1];
  return (
    <div className="tool-agent">
      <div className="tool-agent__head">
        <span className="tile">
          <AgentIcon />
        </span>
        <span className="tool-agent__label">Subagent</span>
        {sessionId && <code className="code-chip truncate">{sessionId}</code>}
        <span className="grow" />
        {call.status === "running" && <Spinner />}
      </div>
      {output && <Clamp text={stripTaskWrapper(output)} maxLines={24} />}
    </div>
  );
}

function stripTaskWrapper(text: string): string {
  return text
    .replace(/^<task_result[^>]*>\n?/, "")
    .replace(/\n?<\/task_result>\s*$/, "")
    .trim();
}

function PrettyOutput({ text }: { text: string }) {
  const pretty = prettyJson(text);
  if (pretty === undefined) return <Clamp text={text} />;
  return (
    <div className="code tool-json">
      <pre className="code__body">{pretty}</pre>
    </div>
  );
}

function prettyJson(text: string): string | undefined {
  const trimmed = text.trim();
  if (!trimmed || (trimmed[0] !== "{" && trimmed[0] !== "[")) return undefined;
  try {
    return JSON.stringify(JSON.parse(trimmed), null, 2);
  } catch {
    return undefined;
  }
}

function RunningBody({ name }: { name: string }) {
  return (
    <div className="tool-running">
      <Spinner />
      <span>{toolTitle(name)}</span>
      <Dots />
    </div>
  );
}

export function Dots() {
  return (
    <span className="dots" aria-hidden="true">
      <i />
      <i />
      <i />
    </span>
  );
}

export function metaNumber(meta: Record<string, unknown> | undefined, ...keys: string[]): number | undefined {
  for (const key of keys) {
    const value = meta?.[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
  }
  return undefined;
}

function firstLine(value: string): string {
  const line = value.trim().split("\n")[0] ?? "";
  return line.length > 120 ? `${line.slice(0, 119)}…` : line;
}

function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg className={`icon icon--sm tool-card__chevron${open ? " is-open" : ""}`} viewBox="0 0 16 16" aria-hidden="true">
      <path d="M4.5 6.5 8 10l3.5-3.5" />
    </svg>
  );
}

function Glyph({ children, className = "icon" }: { children: ReactNode; className?: string }) {
  return (
    <svg className={className} viewBox="0 0 16 16" aria-hidden="true">
      {children}
    </svg>
  );
}

function AgentIcon() {
  return (
    <Glyph>
      <path d="M8 1.9 13.3 4.95v6.1L8 14.1l-5.3-3.05v-6.1L8 1.9Z" />
      <path d="M2.9 5.1 8 8l5.1-2.9M8 8v5.9" />
    </Glyph>
  );
}

function CheckIcon() {
  return (
    <svg className="icon icon--sm" viewBox="0 0 16 16" aria-hidden="true">
      <path d="m3.8 8.4 2.7 2.7 5.7-6" />
    </svg>
  );
}

function CopyIcon() {
  return (
    <svg className="icon icon--sm" viewBox="0 0 16 16" aria-hidden="true">
      <rect x="5.4" y="5.4" width="7.4" height="7.4" rx="1.4" />
      <path d="M3.2 10.6V4.4c0-.66.54-1.2 1.2-1.2h6.2" />
    </svg>
  );
}

function WebOutput({ text }: { text: string }) {
  const urls = Array.from(new Set(text.match(/https?:\/\/[^\s)>\]]+/g) ?? [])).slice(0, 8);
  return (
    <div className="tool-web">
      {urls.length > 0 ? (
        <div className="cite-row">
          {urls.map((url) => (
            <a key={url} className="cite-chip" href={url} target="_blank" rel="noreferrer">
              <span className="cite-dot" aria-hidden="true" />
              <span className="truncate">{hostOf(url)}</span>
            </a>
          ))}
        </div>
      ) : null}
      <Clamp text={text} maxLines={30} />
    </div>
  );
}

function hostOf(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return url;
  }
}
