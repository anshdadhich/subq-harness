import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { SkillDefinition, SkillRegistry, SkillSummary } from "../core/contracts.js";
import { estimateTokens } from "../shared/text.js";

const MAX_DESCRIPTION_CHARS = 500;

export interface SkillRegistryOptions {
  cwd: string;
  home: string;
  extraDirs?: string[];
}

interface LoadedSkill {
  summary: SkillSummary;
  body?: string;
}

export class SkillRegistryImpl implements SkillRegistry {
  private readonly roots: string[];
  private skills = new Map<string, LoadedSkill>();
  private ordered: LoadedSkill[] = [];

  constructor({ cwd, home, extraDirs = [] }: SkillRegistryOptions) {
    this.roots = unique([
      path.join(cwd, ".subq", "skills"),
      path.join(cwd, ".agents", "skills"),
      path.join(home, "skills"),
      path.join(homedir(), ".agents", "skills"),
      path.join(homedir(), ".claude", "skills"),
      ...extraDirs.map((dir) => resolveDir(dir, cwd)),
    ]);
    this.reload();
  }

  reload(): void {
    const discovered = new Map<string, LoadedSkill>();
    for (const root of this.roots) {
      for (const skill of loadRoot(root)) {
        if (!discovered.has(skill.summary.name)) discovered.set(skill.summary.name, skill);
      }
    }
    this.skills = discovered;
    this.ordered = [...discovered.values()].sort((a, b) => a.summary.name.localeCompare(b.summary.name));
  }

  list(): SkillSummary[] {
    return this.ordered.map((skill) => ({ ...skill.summary }));
  }

  get(name: string): SkillDefinition | undefined {
    const key = name.trim();
    const skill = this.skills.get(key) ?? this.findCaseInsensitive(key);
    return skill ? { ...skill.summary, content: readBody(skill) } : undefined;
  }

  catalog(maxTokens = 5000): string {
    const entries = this.ordered.map((skill) => ({
      name: skill.summary.name,
      description: capChars(skill.summary.description, MAX_DESCRIPTION_CHARS),
    }));
    const render = (descriptions: readonly string[]): string => {
      if (entries.length === 0) return "<available_skills>\n</available_skills>";
      const lines = entries.map((entry, index) => `- \`${entry.name}\`: ${descriptions[index] ?? ""}`);
      return `<available_skills>\n${lines.join("\n")}\n</available_skills>`;
    };
    if (entries.length === 0) return render([]);
    const fixed = estimateTokens(render(entries.map(() => "")));
    const budget = Math.max(0, maxTokens - fixed);
    let cap = Math.floor(budget / entries.length);
    let descriptions = entries.map((entry) => truncateToTokens(entry.description, cap));
    for (let guard = 0; guard < 100; guard++) {
      const total = estimateTokens(render(descriptions));
      if (total <= maxTokens) break;
      const next = cap - Math.max(1, Math.ceil((total - maxTokens) / entries.length));
      if (next <= 0) {
        descriptions = entries.map(() => "");
        break;
      }
      if (next === cap) break;
      cap = next;
      descriptions = entries.map((entry) => truncateToTokens(entry.description, cap));
    }
    return render(descriptions);
  }

  private findCaseInsensitive(name: string): LoadedSkill | undefined {
    const wanted = name.toLowerCase();
    for (const [key, skill] of this.skills) {
      if (key.toLowerCase() === wanted) return skill;
    }
    return undefined;
  }
}

function loadRoot(root: string): LoadedSkill[] {
  const out: LoadedSkill[] = [];
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    let isDir = entry.isDirectory();
    if (!isDir && entry.isSymbolicLink()) {
      try {
        isDir = statSync(path.join(root, entry.name)).isDirectory();
      } catch {
        isDir = false;
      }
    }
    if (!isDir) continue;
    const dir = path.join(root, entry.name);
    const file = findSkillFile(dir);
    if (!file) continue;
    const skill = parseSkill(file, entry.name, root);
    if (skill) out.push(skill);
  }
  return out;
}

function findSkillFile(dir: string): string | undefined {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return undefined;
  }
  for (const entry of entries) {
    if (entry.name.toLowerCase() !== "skill.md") continue;
    if (entry.isFile() || entry.isSymbolicLink()) return path.join(dir, entry.name);
  }
  return undefined;
}

function parseSkill(file: string, dirName: string, source: string): LoadedSkill | undefined {
  let raw: string;
  try {
    raw = readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
  const text = raw.replace(/^\uFEFF/, "");
  let meta: Record<string, string> = {};
  let body = text;
  const frontmatter = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (frontmatter) {
    meta = parseFrontmatter(frontmatter[1] ?? "");
    body = text.slice(frontmatter[0].length);
  }
  const name = (meta.name ?? dirName).trim() || dirName;
  const description = (meta.description ?? firstHeading(body) ?? firstParagraph(body) ?? "").trim();
  return {
    summary: { name, description, path: file, source },
  };
}

function readBody(skill: LoadedSkill): string {
  if (skill.body !== undefined) return skill.body;
  try {
    const raw = readFileSync(skill.summary.path, "utf8").replace(/^\uFEFF/, "");
    const frontmatter = /^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(raw);
    skill.body = (frontmatter ? raw.slice(frontmatter[0].length) : raw).trim();
  } catch {
    skill.body = "";
  }
  return skill.body;
}

function parseFrontmatter(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  const lines = text.split(/\r?\n/);
  let index = 0;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    const match = /^([A-Za-z0-9_-]+)[ \t]*:[ \t]*(.*)$/.exec(line);
    if (!match) {
      index++;
      continue;
    }
    const key = (match[1] ?? "").toLowerCase();
    let value = (match[2] ?? "").trim();
    index++;
    if (value === "|" || value === ">") {
      const block: string[] = [];
      while (index < lines.length) {
        const next = lines[index] ?? "";
        if (next.trim() === "") {
          block.push("");
          index++;
          continue;
        }
        if (!/^[ \t]/.test(next)) break;
        block.push(next);
        index++;
      }
      const dedented = dedent(block);
      value = value === "|" ? dedented.join("\n") : dedented.join(" ").replace(/\s+/g, " ");
      value = value.trim();
    } else {
      while (index < lines.length) {
        const next = lines[index] ?? "";
        if (!/^[ \t]+\S/.test(next)) break;
        if (/^[ \t]*[A-Za-z0-9_-]+[ \t]*:/.test(next)) break;
        value = `${value} ${next.trim()}`;
        index++;
      }
      value = unquote(value).trim();
    }
    if (key) out[key] = value;
  }
  return out;
}

function dedent(lines: string[]): string[] {
  const indents = lines
    .filter((line) => line.trim() !== "")
    .map((line) => /^[ \t]*/.exec(line)?.[0].length ?? 0);
  const min = indents.length > 0 ? Math.min(...indents) : 0;
  return lines.map((line) => line.slice(min));
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2) {
    const first = trimmed[0];
    const last = trimmed[trimmed.length - 1];
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) return trimmed.slice(1, -1);
  }
  return trimmed;
}

function firstHeading(markdown: string): string | undefined {
  const match = /^#{1,6}[ \t]+(.+)$/m.exec(markdown);
  return match?.[1]?.trim();
}

function firstParagraph(markdown: string): string | undefined {
  const collected: string[] = [];
  for (const line of markdown.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) {
      if (collected.length > 0) break;
      continue;
    }
    if (trimmed.startsWith("#") || trimmed.startsWith("```")) {
      if (collected.length > 0) break;
      continue;
    }
    collected.push(trimmed);
  }
  const paragraph = collected.join(" ").trim();
  return paragraph || undefined;
}

function capChars(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1).trimEnd()}…`;
}

function truncateToTokens(text: string, maxTokens: number): string {
  if (!text || maxTokens <= 0) return "";
  if (estimateTokens(text) <= maxTokens) return text;
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const candidate = `${text.slice(0, mid).trimEnd()}…`;
    if (estimateTokens(candidate) <= maxTokens) low = mid;
    else high = mid - 1;
  }
  const head = text.slice(0, low).trimEnd();
  return head ? `${head}…` : "…";
}

function resolveDir(dir: string, cwd: string): string {
  const trimmed = dir.trim();
  if (trimmed === "~") return homedir();
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) return path.join(homedir(), trimmed.slice(2));
  return path.resolve(cwd, trimmed);
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}
