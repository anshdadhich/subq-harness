import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { createPrTool, gitCommitTool, gitPushTool, gitStatusTool } from "../src/tools/git.js";
import type { ToolContext } from "../src/tools/types.js";

const cwd = process.cwd();
const ctx = { cwd, signal: new AbortController().signal } as ToolContext;
const branch = `autopilot-smoke-${Date.now()}`;

function report(name: string, result: { output: string; isError?: boolean; meta?: Record<string, unknown> }): void {
  console.log(`\n=== ${name} (${result.isError ? "error" : "ok"}) ===\n${result.output}`);
  if (result.meta) console.log(`meta: ${JSON.stringify(result.meta)}`);
}

const original = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd, encoding: "utf8" }).trim();
execFileSync("git", ["checkout", "-b", branch], { cwd, stdio: "ignore" });
writeFileSync(`${cwd}/autopilot-smoke.txt`, `smoke ${branch}\n`);

report("git_status", await gitStatusTool.execute({}, ctx));
report("git_commit", await gitCommitTool.execute({ message: `smoke: ${branch}` }, ctx));
report("git_push", await gitPushTool.execute({ set_upstream: true, branch }, ctx));
const pr = await createPrTool.execute(
  { title: `Smoke test ${branch}`, body: "Automated smoke test of the git/PR tools. Safe to close.", draft: true },
  ctx,
);
report("create_pr", pr);

execFileSync("git", ["checkout", original], { cwd, stdio: "ignore" });
console.log(`\nORIGINAL_BRANCH=${original}`);
console.log(`SMOKE_BRANCH=${branch}`);
console.log(`PR_URL=${String(pr.meta?.url ?? "")}`);
