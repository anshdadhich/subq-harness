import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnShell } from "../src/jobs/manager.js";
import { shellTool } from "../src/tools/shell.js";
import type { ToolContext } from "../src/tools/types.js";

function run(command: string): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve) => {
    const child = spawnShell(command, process.cwd());
    let output = "";
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => (output += chunk));
    child.stderr?.on("data", (chunk: string) => (output += chunk));
    child.on("close", (code) => resolve({ code, output }));
  });
}

test("quoted arguments survive the platform shell", async () => {
  const result = await run('node -e "console.log(40 + 2)"');
  assert.equal(result.code, 0);
  assert.equal(result.output.trim(), "42");
});

test("pipes and quoted patterns reach the child command", { skip: process.platform !== "win32" }, async () => {
  const result = await run('echo "quoted value" | findstr "quoted"');
  assert.equal(result.code, 0);
  assert.ok(result.output.includes("quoted value"), result.output);
});

test("large shell output survives the tool so the pipeline can spill it", async () => {
  const ctx = { cwd: process.cwd(), signal: new AbortController().signal } as ToolContext;
  const result = await shellTool.execute({ command: 'node -e "process.stdout.write(\'x\'.repeat(50000))"' }, ctx);
  assert.equal(result.isError, false);
  assert.ok(result.output.length > 40_000, `got ${result.output.length} chars`);
});

test("a no-match exit code is labeled while earlier output stays valid", async () => {
  const ctx = { cwd: process.cwd(), signal: new AbortController().signal } as ToolContext;
  const result = await shellTool.execute({ command: 'echo hello && node -e "process.exit(1)"' }, ctx);
  assert.equal(result.isError, true);
  assert.ok(result.output.includes("hello"), result.output);
  assert.ok(result.output.includes("no match for the last filter"), result.output);
});
