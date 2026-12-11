import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync, type Stats } from "node:fs";
import { randomBytes } from "node:crypto";
import path from "node:path";
import type { MemoryEntry, MemoryService } from "../core/contracts.js";
import { shortHash } from "../core/ids.js";
import { truncateMiddle } from "../shared/text.js";

const MEMORY_FILE = "MEMORY.md";
const INSTRUCTION_FILES = ["SUBQ.md", "AGENTS.md", "CLAUDE.md"];
const MAX_PROMPT_CHARS = 20_000;

export interface MemoryServiceOptions {
  cwd: string;
  dataDir: string;
}

export class MemoryServiceImpl implements MemoryService {
  private readonly cwd: string;
  private readonly dataDir: string;
  private readonly memoryDir: string;
  private readonly memoryFile: string;

  constructor({ cwd, dataDir }: MemoryServiceOptions) {
    this.cwd = cwd;
    this.dataDir = dataDir;
    this.memoryDir = path.join(cwd, ".subq", "memory");
    this.memoryFile = path.join(this.memoryDir, MEMORY_FILE);
  }

  entries(): MemoryEntry[] {
    const entries = this.readMemoryEntries();
    for (const file of this.instructionFiles()) {
      const content = readText(file);
      if (content === undefined) continue;
      const stat = statSafe(file);
      entries.push({
        id: `file_${shortHash(file).slice(0, 8)}`,
        text: content.trim(),
        source: file,
        pinned: true,
        createdAt: stat?.mtimeMs ?? 0,
      });
    }
    return entries;
  }

  add(text: string): MemoryEntry {
    const cleaned = text.replace(/\s+/g, " ").trim();
    if (!cleaned) throw new Error("Memory text must not be empty");
    const id = `m${randomBytes(3).toString("hex")}`;
    mkdirSync(this.memoryDir, { recursive: true });
    const existing = readText(this.memoryFile) ?? "";
    const separator = existing.length > 0 && !existing.endsWith("\n") ? "\n" : "";
    appendFileSync(this.memoryFile, `${separator}- [${id}] ${cleaned}\n`, "utf8");
    return { id, text: cleaned, source: this.memoryFile, createdAt: Date.now() };
  }

  remove(id: string): boolean {
    const content = readText(this.memoryFile);
    if (content === undefined) return false;
    const target = id.trim();
    if (!target) return false;
    let removed = false;
    const kept = content.split(/\r?\n/).filter((line) => {
      const match = /^-\s*\[([^\]]+)\]/.exec(line.trim());
      if (match && match[1] === target) {
        removed = true;
        return false;
      }
      return true;
    });
    if (!removed) return false;
    try {
      writeFileSync(this.memoryFile, kept.join("\n"), "utf8");
    } catch {
      return false;
    }
    return true;
  }

  promptBlock(): string {
    const instructions: string[] = [];
    for (const file of this.instructionFiles()) {
      const content = readText(file)?.trim();
      if (content) instructions.push(content);
    }
    const memory = this.readMemoryEntries().map((entry) => `- ${entry.text}`);
    if (instructions.length === 0 && memory.length === 0) return "";
    const block = [
      "# Project instructions",
      instructions.length > 0 ? instructions.join("\n\n") : "(none)",
      "# Project memory",
      memory.length > 0 ? memory.join("\n") : "(none)",
    ].join("\n");
    const excess = Math.max(0, block.length - MAX_PROMPT_CHARS);
    return truncateMiddle(
      block,
      MAX_PROMPT_CHARS,
      `\n\n[… project instructions and memory truncated (${excess} characters omitted) …]\n\n`,
    ).text;
  }

  private instructionFiles(): string[] {
    const files: string[] = [];
    const project = INSTRUCTION_FILES.map((name) => path.join(this.cwd, name)).find((file) => existsSync(file));
    if (project) files.push(project);
    files.push(...this.memoryDocs());
    const global = path.join(this.dataDir, "AGENTS.md");
    if (existsSync(global)) files.push(global);
    return [...new Set(files)];
  }

  private memoryDocs(): string[] {
    let names: string[];
    try {
      names = readdirSync(this.memoryDir);
    } catch {
      return [];
    }
    return names
      .filter((name) => name.toLowerCase().endsWith(".md") && name.toLowerCase() !== MEMORY_FILE.toLowerCase())
      .map((name) => path.join(this.memoryDir, name))
      .filter((file) => statSafe(file)?.isFile() ?? false)
      .sort();
  }

  private readMemoryEntries(): MemoryEntry[] {
    const content = readText(this.memoryFile);
    if (content === undefined) return [];
    const createdAt = statSafe(this.memoryFile)?.mtimeMs ?? 0;
    const entries: MemoryEntry[] = [];
    for (const line of content.split(/\r?\n/)) {
      const match = /^-\s*\[([^\]]+)\]\s*(.+)$/.exec(line.trim());
      if (!match) continue;
      const id = (match[1] ?? "").trim();
      const text = (match[2] ?? "").trim();
      if (!id || !text) continue;
      entries.push({ id, text, source: this.memoryFile, createdAt });
    }
    return entries;
  }
}

function readText(file: string): string | undefined {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
}

function statSafe(file: string): Stats | undefined {
  try {
    return statSync(file);
  } catch {
    return undefined;
  }
}
