import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { SkillRegistryImpl } from "../src/skills/registry.js";
import { buildSystemPrompt, renderAvailableSkills } from "../src/agent/prompt.js";
import { skillTool } from "../src/tools/skill.js";
import type { ToolContext } from "../src/tools/types.js";
import type { HarnessConfig } from "../src/core/config.js";
import type { MemoryService, SkillRegistry, SkillSummary } from "../src/core/contracts.js";

function setup(): { dir: string; home: string; write: (root: string, name: string, content: string) => void; cleanup: () => void } {
  const dir = mkdtempSync(path.join(tmpdir(), "subq-skills-"));
  const home = mkdtempSync(path.join(tmpdir(), "subq-home-"));
  const previousProfile = process.env.USERPROFILE;
  const previousHome = process.env.HOME;
  process.env.USERPROFILE = home;
  process.env.HOME = home;
  const write = (root: string, name: string, content: string): void => {
    const skillDir = path.join(dir, root, name);
    mkdirSync(skillDir, { recursive: true });
    writeFileSync(path.join(skillDir, "SKILL.md"), content);
  };
  return {
    dir,
    home,
    write,
    cleanup: () => {
      if (previousProfile === undefined) delete process.env.USERPROFILE;
      else process.env.USERPROFILE = previousProfile;
      if (previousHome === undefined) delete process.env.HOME;
      else process.env.HOME = previousHome;
      rmSync(dir, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    },
  };
}

function skillMd(name: string, description: string, body: string): string {
  return `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`;
}

test("discovers skills from .agents/skills and strips frontmatter from the body", () => {
  const { dir, home, write, cleanup } = setup();
  try {
    write(".agents/skills", "dig", skillMd("dig", "Trace a bug back to its assumption", "# Dig\n\nRead history first."));
    const registry = new SkillRegistryImpl({ cwd: dir, home });
    const summary = registry.list().find((entry) => entry.name === "dig");
    assert.ok(summary);
    assert.equal(summary.description, "Trace a bug back to its assumption");
    const loaded = registry.get("dig");
    assert.ok(loaded);
    assert.equal(loaded.content, "# Dig\n\nRead history first.");
  } finally {
    cleanup();
  }
});

test(".subq/skills wins over .agents/skills for the same name", () => {
  const { dir, home, write, cleanup } = setup();
  try {
    write(".agents/skills", "precedence-check", skillMd("precedence-check", "from agents", "agents body"));
    write(".subq/skills", "precedence-check", skillMd("precedence-check", "from subq", "subq body"));
    const registry = new SkillRegistryImpl({ cwd: dir, home });
    const loaded = registry.get("precedence-check");
    assert.ok(loaded);
    assert.equal(loaded.description, "from subq");
    assert.equal(loaded.content, "subq body");
    assert.ok(loaded.path.startsWith(path.join(dir, ".subq", "skills")));
  } finally {
    cleanup();
  }
});

test("get is case-insensitive", () => {
  const { dir, home, write, cleanup } = setup();
  try {
    write(".agents/skills", "dig", skillMd("dig", "Trace a bug", "body"));
    const registry = new SkillRegistryImpl({ cwd: dir, home });
    assert.ok(registry.get("DIG"));
    assert.equal(registry.get("missing"), undefined);
  } finally {
    cleanup();
  }
});

test("the catalog truncates long descriptions to fit the token budget", () => {
  const { dir, home, write, cleanup } = setup();
  try {
    write(".agents/skills", "dig", skillMd("dig", "x".repeat(500), "body"));
    const registry = new SkillRegistryImpl({ cwd: dir, home });
    const full = registry.catalog();
    assert.ok(full.includes("`dig`"));
    assert.ok(full.includes("x".repeat(400)));
    const tight = registry.catalog(40);
    assert.ok(tight.includes("`dig`"));
    assert.ok(!tight.includes("x".repeat(400)));
  } finally {
    cleanup();
  }
});

test("the repository's code-archaeology skill loads with its workflow intact", () => {
  const home = mkdtempSync(path.join(tmpdir(), "subq-home-"));
  try {
    const registry = new SkillRegistryImpl({ cwd: process.cwd(), home });
    const skill = registry.get("code-archaeology");
    assert.ok(skill, "code-archaeology must be discoverable from .agents/skills");
    assert.ok(skill.content.includes("git log -S"));
    assert.ok(skill.content.includes("State the assumption"));
    assert.ok(skill.content.includes("Keep probes scoped"));
    assert.ok(skill.content.includes("CONTRIBUTING.md"));
    assert.ok(skill.content.includes("acceptance criteria"));
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("the skills catalog is omitted from the prompt when skills are disabled", () => {
  const summary: SkillSummary = { name: "dig", description: "Trace a bug", path: "C:/skills/dig/SKILL.md", source: "C:/skills" };
  const skills = {
    list: () => [summary],
    catalog: () => "<available_skills>\n- `dig`: Trace a bug\n</available_skills>",
    get: () => undefined,
  } as unknown as SkillRegistry;
  const memory = { promptBlock: () => "" } as unknown as MemoryService;
  const base = {
    cwd: "C:/work",
    model: "m",
    mode: "build" as const,
    permission: "auto" as const,
    autonomy: 2,
    skills,
    memory,
    tools: [],
  };
  const enabled = buildSystemPrompt({ ...base, config: { apiKey: "k", skills: { enabled: true } } as HarnessConfig });
  assert.ok(enabled.includes("<available_skills>"));
  const disabled = buildSystemPrompt({ ...base, config: { apiKey: "k", skills: { enabled: false } } as HarnessConfig });
  assert.ok(!disabled.includes("<available_skills>"));
});

test("renderAvailableSkills does not double-wrap a catalog that already has tags", () => {
  const catalog = "<available_skills>\n- `a`: b\n</available_skills>";
  assert.equal(renderAvailableSkills(catalog), catalog);
  assert.equal(renderAvailableSkills("- `a`: b"), "<available_skills>\n- `a`: b\n</available_skills>");
  assert.equal(renderAvailableSkills("   "), "");
});

test("the skill tool refuses when skills are disabled", async () => {
  const result = await skillTool.execute(
    { name: "dig" },
    { config: { skills: { enabled: false } } } as unknown as ToolContext,
  );
  assert.equal(result.isError, true);
  assert.ok(result.output.includes("disabled"));
});
