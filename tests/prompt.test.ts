import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSystemPrompt, type PromptInput } from "../src/agent/prompt.js";
import type { HarnessConfig } from "../src/core/config.js";
import type { MemoryService, SkillRegistry } from "../src/core/contracts.js";
import type { ToolSpec } from "../src/llm/types.js";

function prompt(tools: ToolSpec[], extra: Partial<PromptInput> = {}): string {
  const skills = {
    list: () => [],
    catalog: () => "<available_skills>\n</available_skills>",
    get: () => undefined,
  } as unknown as SkillRegistry;
  const memory = { promptBlock: () => "" } as unknown as MemoryService;
  return buildSystemPrompt({
    config: { apiKey: "k", skills: { enabled: true } } as HarnessConfig,
    cwd: "C:/work",
    model: "m",
    mode: "build",
    permission: "auto",
    autonomy: 2,
    skills,
    memory,
    tools,
    ...extra,
  });
}

function tool(name: string): ToolSpec {
  return { name, description: name, parameters: { type: "object" } };
}

test("the tool-use hints mention run_code only when it is available", () => {
  assert.ok(prompt([tool("run_code")]).includes("write one `run_code` program"));
  assert.ok(!prompt([tool("read")]).includes("run_code"));
});

test("the tool-use hints follow the tools that are actually available", () => {
  const full = prompt([tool("task"), tool("web_search"), tool("memory"), tool("question")]);
  for (const needle of ["parallel subagents", "`web_search`", "`memory`", "`question`"]) {
    assert.ok(full.includes(needle), needle);
  }
  const bare = prompt([tool("read")]);
  for (const needle of ["parallel subagents", "`web_search`", "`memory`", "`question`"]) {
    assert.ok(!bare.includes(needle), needle);
  }
});

test("the prompt tells the agent to follow the repository's contribution rules", () => {
  assert.ok(prompt([tool("read")]).includes("CONTRIBUTING"));
});

test("the prompt guards against silent removals and widened conditions", () => {
  const text = prompt([tool("read")]);
  assert.ok(text.includes("Never remove code you have not read"));
  assert.ok(text.includes("widen a condition"));
  assert.ok(text.includes("failing check"));
});

test("the prompt says a question is not consent to act", () => {
  const text = prompt([tool("read")]);
  assert.ok(text.includes("a question is not consent to act"));
});

test("a reviewer subagent gets review instructions and a no-approve mandate", () => {
  const text = prompt([tool("read")], { isSubagent: true, subagentType: "reviewer" });
  assert.ok(text.includes("## Review task"));
  assert.ok(text.includes("gh pr review --comment"));
  assert.ok(text.includes("never approve"));
  const plain = prompt([tool("read")], { isSubagent: true });
  assert.ok(!plain.includes("## Review task"));
});

test("orchestrator mode tells the agent to delegate, review reports and keep a digest", () => {
  const text = prompt([tool("task")], { mode: "orchestrator" });
  assert.ok(text.includes("## Orchestrator mode"));
  assert.ok(text.includes("DIGEST.md"));
  assert.ok(text.includes("Do not poll"));
  assert.ok(text.includes("orchestrator (supervise subagent workers"));
  assert.ok(!prompt([tool("task")]).includes("## Orchestrator mode"));
});

test("build mode offers orchestrator mode for splittable work only when it can delegate and ask", () => {
  const withBoth = prompt([tool("task"), tool("question")]);
  assert.ok(withBoth.includes("orchestrator mode"));
  const without = prompt([tool("task")]);
  assert.ok(!without.includes("orchestrator mode"));
});
