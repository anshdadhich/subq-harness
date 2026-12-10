import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { killProcessTree, spawnShell } from "../jobs/manager.js";
import { formatDuration, truncateTail } from "../shared/text.js";
import { defineTool, type ToolExecutionResult } from "./types.js";

const DEFAULT_TIMEOUT_MS = 120_000;
const MAX_TIMEOUT_MS = 600_000;
const OUTPUT_LIMIT = 30_000;
const CAPTURE_LIMIT = 1_000_000;

const shellSchema = z.object({
  command: z.string().min(1).describe("Shell command to execute."),
  timeout: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Timeout in milliseconds. Defaults to 120000 and is capped at 600000."),
  workdir: z.string().optional().describe("Working directory, resolved against the session cwd."),
  description: z.string().optional().describe("Short description of what the command does."),
  background: z.boolean().optional().describe("Start the command as a background job and return its job id."),
});

export const shellTool = defineTool({
  name: "shell",
  description: [
    "Run a shell command through the platform shell (cmd.exe on Windows, /bin/sh elsewhere).",
    "Use it for builds, tests, package managers, git and other terminal work.",
    "Set background to true for long-running processes: it returns a job id instead of waiting for output.",
  ].join(" "),
  schema: shellSchema,
  concurrencySafe: false,
  searchHint: "run shell command terminal execute build test git npm",
  async execute(input, ctx): Promise<ToolExecutionResult> {
    const cwd = input.workdir ? path.resolve(ctx.cwd, input.workdir) : ctx.cwd;
    if (!existsSync(cwd) || !statSync(cwd).isDirectory()) {
      return { output: `Workdir does not exist: ${cwd}`, isError: true };
    }
    if (input.background) {
      const timeoutMs = input.timeout === undefined ? undefined : Math.min(input.timeout, MAX_TIMEOUT_MS);
      const info = ctx.services.jobs.start({
        command: input.command,
        cwd,
        session: ctx.session,
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      });
      return { output: `Started background job ${info.id}: ${input.command}`, meta: { jobId: info.id } };
    }
    const timeoutMs = Math.min(input.timeout ?? DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS);
    return runForeground(input.command, cwd, timeoutMs, ctx.signal);
  },
});

interface ForegroundResult {
  command: string;
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  aborted: boolean;
  spawnError?: string;
  timeoutMs: number;
}

function runForeground(command: string, cwd: string, timeoutMs: number, signal: AbortSignal): Promise<ToolExecutionResult> {
  if (signal.aborted) {
    return Promise.resolve({ output: `$ ${command}\n[aborted]`, isError: true });
  }
  return new Promise((resolve) => {
    const child = spawnShell(command, cwd);
    child.stdin?.end();
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let aborted = false;
    let spawnError: string | undefined;
    let settled = false;

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child);
    }, timeoutMs);
    timer.unref();

    const onAbort = (): void => {
      aborted = true;
      killProcessTree(child);
    };
    signal.addEventListener("abort", onAbort, { once: true });

    const finish = (exitCode: number | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
      resolve(
        formatResult({
          command,
          stdout,
          stderr,
          exitCode,
          timedOut,
          aborted,
          ...(spawnError !== undefined ? { spawnError } : {}),
          timeoutMs,
        }),
      );
    };

    child.stdout?.on("data", (chunk: string) => {
      stdout = appendTail(stdout, chunk);
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr = appendTail(stderr, chunk);
    });
    child.on("error", (error: Error) => {
      if (child.pid === undefined) {
        spawnError = error.message;
        finish(null);
      }
    });
    child.on("close", (code) => finish(code));
  });
}

function formatResult(result: ForegroundResult): ToolExecutionResult {
  const lines = [`$ ${result.command}`];
  const stdout = truncateTail(result.stdout.trimEnd(), OUTPUT_LIMIT).text;
  const stderr = truncateTail(result.stderr.trimEnd(), OUTPUT_LIMIT).text;
  if (stdout) lines.push(stdout);
  if (stderr) lines.push(...stderr.split("\n").map((line) => (line ? `stderr: ${line}` : line)));
  if (result.spawnError !== undefined) lines.push(`[failed to start: ${result.spawnError}]`);
  if (result.aborted) lines.push("[aborted]");
  if (result.timedOut) lines.push(`[timed out after ${formatDuration(result.timeoutMs)}]`);
  if (result.exitCode !== null && result.exitCode !== 0) lines.push(`[exit code: ${result.exitCode}]`);
  const isError = result.spawnError !== undefined || result.aborted || result.timedOut || result.exitCode !== 0;
  return { output: lines.join("\n"), isError };
}

function appendTail(current: string, chunk: string): string {
  const next = current + chunk;
  return next.length <= CAPTURE_LIMIT ? next : next.slice(next.length - CAPTURE_LIMIT);
}
