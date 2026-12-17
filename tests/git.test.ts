import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createPrTool, gitCommitTool, gitDiffTool, gitPushTool, gitStatusTool } from "../src/tools/git.js";
import type { ToolContext } from "../src/tools/types.js";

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
