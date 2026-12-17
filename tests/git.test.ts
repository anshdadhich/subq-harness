import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createPrTool, gitCommitTool, gitDiffTool, gitPushTool, gitStatusTool, gitWorktreeTool, gitTools } from "../src/tools/git.js";
import type { ToolContext, ToolDefinition } from "../src/tools/types.js";
import { executeToolBatch } from "../src/tools/execute.js";
import { SessionStore } from "../src/core/store.js";
import { PermissionServiceImpl } from "../src/permissions/service.js";
import type { HarnessConfig } from "../src/core/config.js";
import type { ToolServices } from "../src/core/contracts.js";

function repo(): { dir: string; ctx: ToolContext; cleanup: () => void } {
  const dir = mkdtempSync(path.join(tmpdir(), "subq-git-"));
  execFileSync("git", ["init"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
  const ctx = { cwd: dir, signal: new AbortController().signal } as ToolContext;
  return { dir, ctx, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("git_status reports the branch and untracked files", async () => {
  const { dir, ctx, cleanup } = repo();
  try {
    writeFileSync(path.join(dir, "a.txt"), "one\n");
    const result = await gitStatusTool.execute({}, ctx);
    assert.equal(result.isError, undefined);
    assert.match(result.output, /a\.txt/);
    assert.match(result.output, /##/);
  } finally {
    cleanup();
  }
});

test("git_commit stages everything and returns the commit hash", async () => {
  const { dir, ctx, cleanup } = repo();
  try {
    writeFileSync(path.join(dir, "a.txt"), "one\n");
    const commit = await gitCommitTool.execute({ message: "add a" }, ctx);
    assert.equal(commit.isError, undefined);
    assert.match(String(commit.meta?.commit ?? ""), /^[0-9a-f]+$/);
    const status = await gitStatusTool.execute({}, ctx);
    assert.doesNotMatch(status.output, /a\.txt/);
    const again = await gitCommitTool.execute({ message: "empty" }, ctx);
    assert.equal(again.isError, true);
    assert.match(again.output, /nothing to commit/i);
  } finally {
    cleanup();
  }
});

test("git_commit with paths stages only those paths", async () => {
  const { dir, ctx, cleanup } = repo();
  try {
    writeFileSync(path.join(dir, "a.txt"), "one\n");
    writeFileSync(path.join(dir, "b.txt"), "two\n");
    const commit = await gitCommitTool.execute({ message: "add a", paths: ["a.txt"] }, ctx);
    assert.equal(commit.isError, undefined);
    const status = await gitStatusTool.execute({}, ctx);
    assert.doesNotMatch(status.output, /a\.txt/);
    assert.match(status.output, /b\.txt/);
  } finally {
    cleanup();
  }
});

test("git_diff shows unstaged changes, staged changes and a diffstat", async () => {
  const { dir, ctx, cleanup } = repo();
  try {
    writeFileSync(path.join(dir, "a.txt"), "one\n");
    await gitCommitTool.execute({ message: "add a" }, ctx);
    writeFileSync(path.join(dir, "a.txt"), "two\n");
    const unstaged = await gitDiffTool.execute({}, ctx);
    assert.equal(unstaged.isError, undefined);
    assert.match(unstaged.output, /-one/);
    assert.match(unstaged.output, /\+two/);
    const stat = await gitDiffTool.execute({ stat: true }, ctx);
    assert.match(stat.output, /a\.txt/);
    execFileSync("git", ["add", "a.txt"], { cwd: dir });
    const staged = await gitDiffTool.execute({ staged: true }, ctx);
    assert.match(staged.output, /\+two/);
    const unstagedAfterStage = await gitDiffTool.execute({}, ctx);
    assert.doesNotMatch(unstagedAfterStage.output, /\+two/);
  } finally {
    cleanup();
  }
});

test("git_push fails cleanly when there is no remote", async () => {
  const { dir, ctx, cleanup } = repo();
  try {
    writeFileSync(path.join(dir, "a.txt"), "one\n");
    await gitCommitTool.execute({ message: "add a" }, ctx);
    const result = await gitPushTool.execute({}, ctx);
    assert.equal(result.isError, true);
    assert.match(result.output, /origin|remote/i);
  } finally {
    cleanup();
  }
});

test("create_pr requires a non-empty title", () => {
  assert.equal(createPrTool.schema.safeParse({ title: "" }).success, false);
  assert.equal(createPrTool.schema.safeParse({}).success, false);
  assert.equal(createPrTool.schema.safeParse({ title: "Fix the bug" }).success, true);
});

test("git_worktree adds, lists and removes a worktree", async () => {
  const { dir, ctx, cleanup } = repo();
  try {
    writeFileSync(path.join(dir, "a.txt"), "one\n");
    await gitCommitTool.execute({ message: "init" }, ctx);
    const add = await gitWorktreeTool.execute({ action: "add", path: "wt", ref: "HEAD", detach: true }, ctx);
    assert.equal(add.isError, undefined, add.output);
    assert.ok(existsSync(path.join(dir, "wt", "a.txt")));
    const list = await gitWorktreeTool.execute({ action: "list" }, ctx);
    assert.match(list.output, /wt/);
    const remove = await gitWorktreeTool.execute({ action: "remove", path: "wt", force: true }, ctx);
    assert.equal(remove.isError, undefined, remove.output);
    assert.equal(existsSync(path.join(dir, "wt")), false);
  } finally {
    cleanup();
  }
});

test("git_worktree validates its inputs", async () => {
  const { ctx, cleanup } = repo();
  try {
    const missingPath = await gitWorktreeTool.execute({ action: "add" }, ctx);
    assert.equal(missingPath.isError, true);
    assert.match(missingPath.output, /requires a path/);
  } finally {
    cleanup();
  }
});

test("git tools run through the real execution pipeline: validation, permission and exactly one logged result", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "subq-git-pipeline-"));
  try {
    execFileSync("git", ["init"], { cwd: dir, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
    writeFileSync(path.join(dir, "a.txt"), "one\n");

    const dataDir = path.join(dir, ".subq");
    const store = new SessionStore(dataDir);
    const session = store.createSession({ cwd: dir, model: "m" });
    const config = {
      permission: "full",
      autonomy: 4,
      dataDir,
      permissions: {},
      tools: {},
    } as unknown as HarnessConfig;
    const permissions = new PermissionServiceImpl({ config });
    const services = {
      store,
      permissions,
      hooks: { run: async () => ({}) },
      todos: { set: () => {} },
    } as unknown as ToolServices;
    const tools = new Map<string, ToolDefinition>(gitTools.map((tool) => [tool.name, tool]));

    const results = await executeToolBatch({
      calls: [
        { id: "call_status", name: "git_status", arguments: "{}" },
        { id: "call_bad", name: "git_commit", arguments: "{}" },
        { id: "call_unknown", name: "git_nope", arguments: "{}" },
      ],
      tools,
      cwd: dir,
      session,
      signal: new AbortController().signal,
      config,
      services,
    });

    assert.equal(results.length, 3);
    assert.equal(results[0]?.result.isError, undefined);
    assert.match(results[0]?.result.output ?? "", /a\.txt/);
    assert.equal(results[1]?.result.isError, true);
    assert.match(results[1]?.result.output ?? "", /Invalid arguments for git_commit/);
    assert.equal(results[2]?.result.isError, true);
    assert.match(results[2]?.result.output ?? "", /Unknown tool "git_nope"/);

    for (const id of ["call_status", "call_bad", "call_unknown"]) {
      const calls = session.all.filter((event) => event.type === "tool/call" && event.data.callId === id);
      const outcomes = session.all.filter((event) => event.type === "tool/result" && event.data.callId === id);
      assert.equal(calls.length, 1, `${id} logged one call`);
      assert.equal(outcomes.length, 1, `${id} logged one result`);
    }
    assert.ok(session.all.some((event) => event.type === "permission/decision" && event.data.callId === "call_status"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
