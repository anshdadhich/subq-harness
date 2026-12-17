import { spawn } from "node:child_process";
import path from "node:path";
import { z } from "zod";
import { killProcessTree } from "../jobs/manager.js";
import { formatDuration, truncateTail } from "../shared/text.js";
import { defineTool, type ToolExecutionResult } from "./types.js";

const DEFAULT_TIMEOUT_MS = 120_000;
const PUSH_TIMEOUT_MS = 300_000;
const CAPTURE_LIMIT = 1_000_000;

interface CommandOutcome {
  command: string;
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  aborted: boolean;
  spawnError?: string;
  timeoutMs: number;
}

function run(
  command: string,
  args: string[],
  cwd: string,
  signal: AbortSignal,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<CommandOutcome> {
  const display = [command, ...args].join(" ");
  if (signal.aborted) {
    return Promise.resolve({
      command: display,
      stdout: "",
      stderr: "",
      exitCode: null,
      timedOut: false,
      aborted: true,
      timeoutMs,
    });
  }
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd, windowsHide: true, stdio: "pipe" });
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
      resolve({
        command: display,
        stdout,
        stderr,
        exitCode,
        timedOut,
        aborted,
        ...(spawnError !== undefined ? { spawnError } : {}),
        timeoutMs,
      });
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

function format(outcome: CommandOutcome, options: { hint?: string; meta?: Record<string, unknown> } = {}): ToolExecutionResult {
  const lines = [`$ ${outcome.command}`];
  const stdout = truncateTail(outcome.stdout.trimEnd(), CAPTURE_LIMIT).text;
  const stderr = truncateTail(outcome.stderr.trimEnd(), CAPTURE_LIMIT).text;
  if (stdout) lines.push(stdout);
  if (stderr) lines.push(...stderr.split("\n").map((line) => (line ? `stderr: ${line}` : line)));
  if (outcome.spawnError !== undefined) lines.push(`[failed to start: ${outcome.spawnError}]`);
  if (outcome.aborted) lines.push("[aborted]");
  if (outcome.timedOut) lines.push(`[timed out after ${formatDuration(outcome.timeoutMs)}]`);
  if (outcome.exitCode !== null && outcome.exitCode !== 0) lines.push(`[exit code: ${outcome.exitCode}]`);
  if (options.hint && (outcome.spawnError !== undefined || outcome.timedOut || outcome.aborted || outcome.exitCode !== 0)) {
    lines.push(options.hint);
  }
  const isError = outcome.spawnError !== undefined || outcome.aborted || outcome.timedOut || outcome.exitCode !== 0;
  return {
    output: lines.join("\n"),
    ...(isError ? { isError: true } : {}),
    ...(options.meta ? { meta: options.meta } : {}),
  };
}

function appendTail(current: string, chunk: string): string {
  const next = current + chunk;
  return next.length <= CAPTURE_LIMIT ? next : next.slice(next.length - CAPTURE_LIMIT);
}

export const gitStatusTool = defineTool({
  name: "git_status",
  description: "Show the current git branch and working tree status in short format.",
  schema: z.object({}),
  concurrencySafe: true,
  searchHint: "git status branch changes staged untracked",
  async execute(_input, ctx) {
    return format(await run("git", ["status", "--short", "--branch"], ctx.cwd, ctx.signal));
  },
});

export const gitDiffTool = defineTool({
  name: "git_diff",
  description: "Show a git diff. Defaults to unstaged changes; can show staged changes, a revision range, or a diffstat, optionally limited to a path.",
  schema: z.object({
    path: z.string().optional().describe("Limit the diff to this file or directory."),
    staged: z.boolean().optional().describe("Show staged changes (git diff --cached) instead of unstaged ones."),
    range: z.string().optional().describe("Revision range, e.g. origin/main...HEAD or HEAD~3..HEAD."),
    stat: z.boolean().optional().describe("Show a diffstat instead of the full patch."),
  }),
  concurrencySafe: true,
  searchHint: "git diff changes patch staged range stat",
  async execute(input, ctx) {
    const args = ["diff"];
    if (input.staged) args.push("--cached");
    if (input.stat) args.push("--stat");
    if (input.range) args.push(input.range);
    if (input.path) args.push("--", input.path);
    return format(await run("git", args, ctx.cwd, ctx.signal));
  },
});

export const gitCommitTool = defineTool({
  name: "git_commit",
  description: "Stage changes and commit them. Stages only the given paths when provided, otherwise stages every change (git add -A). Returns the short commit hash.",
  schema: z.object({
    message: z.string().min(1).describe("Commit message."),
    paths: z.array(z.string().min(1)).optional().describe("Stage only these paths instead of everything."),
  }),
  concurrencySafe: false,
  searchHint: "git commit stage save changes checkpoint",
  async execute(input, ctx) {
    const addArgs = input.paths && input.paths.length > 0 ? ["add", "--", ...input.paths] : ["add", "-A"];
    const added = await run("git", addArgs, ctx.cwd, ctx.signal);
    if (added.spawnError !== undefined || added.timedOut || added.aborted || added.exitCode !== 0) {
      return format(added);
    }
    const committed = await run("git", ["commit", "-m", input.message], ctx.cwd, ctx.signal);
    if (committed.spawnError !== undefined || committed.timedOut || committed.aborted || committed.exitCode !== 0) {
      const nothing = /nothing to commit|no changes added/i.test(`${committed.stdout}\n${committed.stderr}`);
      return format(committed, {
        ...(nothing ? { hint: "Nothing to commit: the working tree already matches the last commit." } : {}),
      });
    }
    const sha = await run("git", ["rev-parse", "--short", "HEAD"], ctx.cwd, ctx.signal);
    const short = sha.stdout.trim();
    return format(committed, {
      ...(short ? { meta: { commit: short } } : {}),
    });
  },
});

export const gitPushTool = defineTool({
  name: "git_push",
  description: "Push the current branch to a remote (origin by default). Never force-pushes.",
  schema: z.object({
    remote: z.string().optional().describe("Remote name. Defaults to origin."),
    branch: z.string().optional().describe("Branch to push. Defaults to the current branch."),
    set_upstream: z.boolean().optional().describe("Set the upstream tracking branch (-u)."),
  }),
  concurrencySafe: false,
  searchHint: "git push remote branch upstream publish",
  async execute(input, ctx) {
    const args = ["push"];
    if (input.set_upstream) args.push("--set-upstream");
    args.push(input.remote ?? "origin");
    if (input.branch) args.push(input.branch);
    return format(await run("git", args, ctx.cwd, ctx.signal, PUSH_TIMEOUT_MS), {
      hint: "Check that a remote exists, that you are authenticated, and that the branch has commits to push.",
    });
  },
});

const PR_URL = /https:\/\/github\.com\/[^\s]+\/pull\/\d+/;

export const gitWorktreeTool = defineTool({
  name: "git_worktree",
  description:
    "List, add or remove git worktrees so work can happen on another branch in a separate directory without disturbing the current checkout.",
  schema: z.object({
    action: z.enum(["list", "add", "remove"]).describe("What to do."),
    path: z.string().optional().describe("Worktree directory (add/remove), resolved against the session cwd."),
    ref: z.string().optional().describe("Commit-ish to check out (add). Defaults to HEAD."),
    branch: z.string().optional().describe("Create and check out this new branch (add)."),
    detach: z.boolean().optional().describe("Check out the ref in detached HEAD state (add)."),
    force: z.boolean().optional().describe("Remove even when the worktree has changes or untracked files (remove)."),
  }),
  concurrencySafe: false,
  searchHint: "git worktree isolate branch checkout directory parallel",
  async execute(input, ctx) {
    if (input.action === "list") {
      return format(await run("git", ["worktree", "list", "--porcelain"], ctx.cwd, ctx.signal));
    }
    if (!input.path) {
      return { output: `git_worktree ${input.action} requires a path.`, isError: true };
    }
    const target = path.resolve(ctx.cwd, input.path);
    if (input.action === "remove") {
      const args = ["worktree", "remove", ...(input.force ? ["--force"] : []), target];
      return format(await run("git", args, ctx.cwd, ctx.signal), {
        hint: "Commit or discard the worktree's changes first, or pass force to discard them.",
      });
    }
    const args = ["worktree", "add"];
    if (input.detach) args.push("--detach");
    if (input.branch) args.push("-b", input.branch);
    args.push(target);
    if (input.ref) args.push(input.ref);
    return format(await run("git", args, ctx.cwd, ctx.signal), {
      hint: "The target directory must not exist yet; create a branch or pass a ref to check out.",
    });
  },
});

export const createPrTool = defineTool({
  name: "create_pr",
  description: "Create a GitHub pull request for the current branch with the GitHub CLI (gh). Requires gh to be installed and authenticated.",
  schema: z.object({
    title: z.string().min(1).describe("Pull request title."),
    body: z.string().optional().describe("Pull request body (Markdown)."),
    base: z.string().optional().describe("Base branch. Defaults to the repository's default branch."),
    head: z.string().optional().describe("Head branch. Defaults to the current branch."),
    draft: z.boolean().optional().describe("Open the pull request as a draft."),
  }),
  concurrencySafe: false,
  searchHint: "github pull request pr create open gh",
  async execute(input, ctx) {
    const args = ["pr", "create", "--title", input.title, "--body", input.body ?? ""];
    if (input.base) args.push("--base", input.base);
    if (input.head) args.push("--head", input.head);
    if (input.draft) args.push("--draft");
    const outcome = await run("gh", args, ctx.cwd, ctx.signal);
    const url = PR_URL.exec(outcome.stdout)?.[0];
    return format(outcome, {
      hint: "Install and authenticate the GitHub CLI (gh auth login) and make sure the branch is pushed.",
      ...(url ? { meta: { url } } : {}),
    });
  },
});

export const gitTools = [gitStatusTool, gitDiffTool, gitCommitTool, gitPushTool, gitWorktreeTool, createPrTool];
