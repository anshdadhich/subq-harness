import { spawn } from "node:child_process";
import { stripAnsi, truncateMiddle } from "../shared/text.js";

const OUTPUT_CAPTURE_LIMIT = 1_000_000;
const DEFAULT_TIMEOUT_MS = 30_000;
const LOG_TIMEOUT_MS = 20_000;
const MAX_LOG_RUNS = 2;
const MAX_LOG_TAIL_CHARS = 3_000;
const MAX_FAILED_CHECK_NAMES = 20;

export interface GhResult {
  ok: boolean;
  stdout: string;
  stderr: string;
}

export type GhRunner = (
  args: string[],
  options: { cwd: string; signal?: AbortSignal; timeoutMs?: number },
) => Promise<GhResult>;

export const runGh: GhRunner = (args, options) => {
  const { cwd, signal, timeoutMs = DEFAULT_TIMEOUT_MS } = options;
  if (signal?.aborted) return Promise.resolve({ ok: false, stdout: "", stderr: "aborted" });
  return new Promise((resolve) => {
    const child = spawn("gh", args, { cwd, windowsHide: true, stdio: "pipe" });
    child.stdin?.end();
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");

    let stdout = "";
    let stderr = "";
    let settled = false;

    const timer = setTimeout(() => child.kill(), timeoutMs);
    timer.unref();
    const onAbort = (): void => {
      child.kill();
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    const finish = (ok: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve({ ok, stdout, stderr });
    };

    child.stdout?.on("data", (chunk: string) => {
      stdout = appendCapped(stdout, chunk);
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr = appendCapped(stderr, chunk);
    });
    child.on("error", (error: Error) => {
      stderr = `${stderr}${error.message}`;
      finish(false);
    });
    child.on("close", (code) => finish(code === 0));
  });
};

function appendCapped(current: string, chunk: string): string {
  const next = current + chunk;
  return next.length <= OUTPUT_CAPTURE_LIMIT ? next : next.slice(next.length - OUTPUT_CAPTURE_LIMIT);
}

export interface PrCheckFailure {
  name: string;
  description?: string;
  url?: string;
  logTail?: string;
}

export interface PrContext {
  number: number;
  title: string;
  url: string;
  state: string;
  draft: boolean;
  headRef: string;
  baseRef: string;
  headSha: string;
  mergeConflicts?: boolean;
  checks: { total: number; passed: number; failed: number; pending: number };
  failures: PrCheckFailure[];
}

interface PrViewJson {
  number?: unknown;
  title?: unknown;
  url?: unknown;
  state?: unknown;
  isDraft?: unknown;
  headRefName?: unknown;
  baseRefName?: unknown;
  headRefOid?: unknown;
  mergeable?: unknown;
}

interface CheckJson {
  name?: unknown;
  bucket?: unknown;
  description?: unknown;
  link?: unknown;
}

interface RunJson {
  databaseId?: unknown;
  conclusion?: unknown;
  headSha?: unknown;
}

export interface CollectPrContextOptions {
  cwd: string;
  pr?: string;
  signal?: AbortSignal;
  run?: GhRunner;
  timeoutMs?: number;
}

export async function collectPrContext(options: CollectPrContextOptions): Promise<PrContext | undefined> {
  const run = options.run ?? runGh;
  const base = {
    cwd: options.cwd,
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
  };

  let view: PrViewJson;
  try {
    const result = await run(
      ["pr", "view", ...(options.pr ? [options.pr] : []), "--json", "number,title,url,state,isDraft,headRefName,baseRefName,headRefOid,mergeable"],
      base,
    );
    if (!result.ok) return undefined;
    const parsed: unknown = JSON.parse(result.stdout);
    if (parsed === null || typeof parsed !== "object") return undefined;
    view = parsed as PrViewJson;
  } catch {
    return undefined;
  }

  const number = typeof view.number === "number" ? view.number : undefined;
  const headRef = typeof view.headRefName === "string" ? view.headRefName : undefined;
  if (number === undefined || headRef === undefined) return undefined;

  const context: PrContext = {
    number,
    title: typeof view.title === "string" ? view.title : "",
    url: typeof view.url === "string" ? view.url : "",
    state: typeof view.state === "string" ? view.state.toLowerCase() : "open",
    draft: view.isDraft === true,
    headRef,
    baseRef: typeof view.baseRefName === "string" ? view.baseRefName : "",
    headSha: typeof view.headRefOid === "string" ? view.headRefOid : "",
    ...(view.mergeable === "CONFLICTING" ? { mergeConflicts: true } : {}),
    checks: { total: 0, passed: 0, failed: 0, pending: 0 },
    failures: [],
  };

  let checks: CheckJson[] = [];
  try {
    const result = await run(["pr", "checks", ...(options.pr ? [options.pr] : []), "--json", "name,bucket,description,link"], base);
    if (result.ok) {
      const parsed: unknown = JSON.parse(result.stdout);
      if (Array.isArray(parsed)) checks = parsed as CheckJson[];
    }
  } catch {
    checks = [];
  }

  let passed = 0;
  let failed = 0;
  let pending = 0;
  const failedChecks: PrCheckFailure[] = [];
  for (const check of checks) {
    const bucket = typeof check.bucket === "string" ? check.bucket : "";
    if (bucket === "pass") passed++;
    else if (bucket === "fail") {
      failed++;
      if (failedChecks.length < MAX_FAILED_CHECK_NAMES) {
        failedChecks.push({
          name: typeof check.name === "string" ? check.name : "check",
          ...(typeof check.description === "string" && check.description ? { description: check.description } : {}),
          ...(typeof check.link === "string" && check.link ? { url: check.link } : {}),
        });
      }
    } else if (bucket === "pending") pending++;
  }
  context.checks = { total: checks.length, passed, failed, pending };

  if (failed > 0) {
    context.failures = await attachLogTails(failedChecks, context.headSha, headRef, { ...base, run });
  }
  return context;
}

async function attachLogTails(
  failures: PrCheckFailure[],
  headSha: string,
  branch: string,
  options: { cwd: string; run: GhRunner; signal?: AbortSignal; timeoutMs?: number },
): Promise<PrCheckFailure[]> {
  const { run } = options;
  let runs: RunJson[] = [];
  try {
    const result = await run(["run", "list", "--branch", branch, "--limit", "10", "--json", "databaseId,conclusion,headSha"], {
      cwd: options.cwd,
      ...(options.signal ? { signal: options.signal } : {}),
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    });
    if (result.ok) {
      const parsed: unknown = JSON.parse(result.stdout);
      if (Array.isArray(parsed)) runs = parsed as RunJson[];
    }
  } catch {
    runs = [];
  }

  const failedRuns = runs
    .filter((entry) => entry.conclusion === "failure")
    .filter((entry) => typeof entry.headSha !== "string" || !headSha || entry.headSha === headSha)
    .slice(0, MAX_LOG_RUNS);

  const tails: string[] = [];
  for (const entry of failedRuns) {
    const id = typeof entry.databaseId === "number" ? entry.databaseId : undefined;
    if (id === undefined) continue;
    try {
      const result = await run(["run", "view", String(id), "--log-failed"], {
        cwd: options.cwd,
        ...(options.signal ? { signal: options.signal } : {}),
        timeoutMs: LOG_TIMEOUT_MS,
      });
      if (!result.ok) continue;
      const tail = cleanLogTail(result.stdout, MAX_LOG_TAIL_CHARS);
      if (tail) tails.push(tail);
    } catch {
      continue;
    }
  }

  if (tails.length === 0) return failures;
  return failures.map((failure, index) => {
    const tail = tails[index];
    return tail ? { ...failure, logTail: tail } : failure;
  });
}

const GITHUB_LOG_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\s?/;

export function cleanLogTail(raw: string, maxChars = MAX_LOG_TAIL_CHARS): string | undefined {
  const lines = raw
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => stripAnsi(line).replace(GITHUB_LOG_TIMESTAMP, "").trimEnd());
  while (lines.length > 0 && lines.at(-1) === "") lines.pop();
  if (lines.length === 0) return undefined;

  const selected: string[] = [];
  let length = 0;
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = lines[index] ?? "";
    const cost = line.length + (selected.length > 0 ? 1 : 0);
    if (length + cost > maxChars) {
      if (selected.length === 0) selected.push(line.slice(-maxChars));
      break;
    }
    selected.push(line);
    length += cost;
  }
  selected.reverse();
  const tail = selected.join("\n").trim();
  return tail || undefined;
}

export function formatPrContext(context: PrContext, maxChars = 16_000): string {
  const state = context.draft && context.state === "open" ? "draft" : context.state;
  const counts: string[] = [];
  if (context.checks.passed > 0) counts.push(`${context.checks.passed} passed`);
  if (context.checks.failed > 0) counts.push(`${context.checks.failed} failed`);
  if (context.checks.pending > 0) counts.push(`${context.checks.pending} pending`);

  const lines: string[] = [
    "# Pull request context",
    `PR #${context.number} (${state}) - ${context.title || "(no title)"}`,
    `URL: ${context.url}`,
    `Branch: ${context.headRef} -> ${context.baseRef} (head SHA: ${context.headSha.slice(0, 12)})`,
  ];
  if (context.mergeConflicts) lines.push(`Merge status: conflicts with ${context.baseRef}`);
  if (context.checks.total > 0) lines.push(`CI checks: ${counts.join(", ") || `${context.checks.total} reported`}`);

  if (context.failures.length > 0) {
    lines.push("", "Failing checks:");
    for (const failure of context.failures) {
      lines.push(`- ${failure.name}${failure.description ? ` (${failure.description})` : ""}${failure.url ? ` - ${failure.url}` : ""}`);
      if (failure.logTail) {
        lines.push("  Log tail:");
        for (const line of failure.logTail.split("\n")) lines.push(`    ${line}`);
      }
    }
    if (context.checks.failed > context.failures.length) {
      lines.push(`- ...and ${context.checks.failed - context.failures.length} more failing checks.`);
    }
  }

  const formatted = lines.join("\n");
  if (formatted.length <= maxChars) return formatted;
  return truncateMiddle(formatted, maxChars, "\n[PR context truncated]\n").text;
}

export function buildFixCiPrompt(pullRequestNumber: number, checkNames: readonly string[]): string {
  const names = [...new Set(checkNames.map((name) => name.trim()).filter(Boolean))];
  if (names.length === 0) return `Investigate and fix the failing CI checks on PR #${pullRequestNumber}.`;
  if (names.length === 1) return `Investigate and fix the failing CI check "${names[0]}" on PR #${pullRequestNumber}.`;
  return `Investigate and fix the failing CI checks on PR #${pullRequestNumber}: ${names.join(", ")}.`;
}
