import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { findSetupScript, runWorkspaceSetup } from "../src/agent/workspace-setup.js";

const SCRIPT_NAME = process.platform === "win32" ? "setup.cmd" : "setup.sh";

function workspace(script: string): { dir: string; dataDir: string; cleanup: () => void } {
  const dir = mkdtempSync(path.join(tmpdir(), "subq-setup-"));
  mkdirSync(path.join(dir, ".subq"), { recursive: true });
  writeFileSync(path.join(dir, ".subq", SCRIPT_NAME), script);
  return { dir, dataDir: path.join(dir, ".state"), cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

function okScript(): string {
  return process.platform === "win32" ? "@echo off\r\necho ran >> counter.txt\r\nexit /b 0\r\n" : "echo ran >> counter.txt\nexit 0\n";
}

function counterLines(dir: string): number {
  return readFileSync(path.join(dir, "counter.txt"), "utf8").trim().split("\n").length;
}

test("no setup script means nothing to do", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "subq-setup-none-"));
  try {
    assert.equal(findSetupScript(dir), undefined);
    const result = await runWorkspaceSetup({ cwd: dir, dataDir: path.join(dir, ".state") });
    assert.equal(result.status, "none");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the setup script runs once per content hash and re-runs when the hash changes", async () => {
  const { dir, dataDir, cleanup } = workspace(okScript());
  try {
    const first = await runWorkspaceSetup({ cwd: dir, dataDir });
    assert.equal(first.status, "ready");
    assert.equal(first.cached, undefined);
    const second = await runWorkspaceSetup({ cwd: dir, dataDir });
    assert.equal(second.status, "ready");
    assert.equal(second.cached, true);
    assert.equal(counterLines(dir), 1);

    writeFileSync(
      path.join(dir, ".subq", SCRIPT_NAME),
      okScript() + (process.platform === "win32" ? "rem changed\r\n" : "# changed\n"),
    );
    const third = await runWorkspaceSetup({ cwd: dir, dataDir });
    assert.equal(third.status, "ready");
    assert.equal(third.cached, undefined);
    assert.equal(counterLines(dir), 2);
  } finally {
    cleanup();
  }
});

test("a failing setup script reports its exit code and log tail", async () => {
  const script = process.platform === "win32" ? "@echo off\r\necho boom\r\nexit /b 3\r\n" : "echo boom\nexit 3\n";
  const { dir, dataDir, cleanup } = workspace(script);
  try {
    const result = await runWorkspaceSetup({ cwd: dir, dataDir });
    assert.equal(result.status, "failed");
    assert.equal(result.exitCode, 3);
    assert.match(result.tail ?? "", /boom/);
    assert.ok(existsSync(result.logPath ?? ""));
  } finally {
    cleanup();
  }
});

test("a hung setup script is killed at the timeout", async () => {
  const script = process.platform === "win32" ? "@echo off\r\nping -n 30 127.0.0.1 > nul\r\n" : "sleep 30\n";
  const { dir, dataDir, cleanup } = workspace(script);
  try {
    const result = await runWorkspaceSetup({ cwd: dir, dataDir, timeoutMs: 700 });
    assert.equal(result.status, "failed");
    assert.equal(result.timedOut, true);
  } finally {
    cleanup();
  }
});
