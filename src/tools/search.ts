import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { pluralize } from "../shared/text.js";
import { defineTool, type ToolContext, type ToolExecutionResult } from "./types.js";

const DEFAULT_IGNORES = new Set(["node_modules", ".git", "dist", "build", ".next", "coverage"]);
const RESULT_LIMIT = 100;
const MAX_GREP_LIMIT = 1000;
const MAX_GREP_FILE_BYTES = 2 * 1024 * 1024;
const MAX_LINE_CHARS = 240;

interface WalkEntry {
  absolute: string;
  relative: string;
}

type Target = { kind: "directory"; root: string } | { kind: "file"; root: string; file: WalkEntry };

function toPosix(value: string): string {
  return value.split(path.sep).join("/");
}

function normalizePattern(pattern: string): string {
  let normalized = pattern.replaceAll("\\", "/");
  while (normalized.startsWith("./")) normalized = normalized.slice(2);
  while (normalized.length > 1 && normalized.endsWith("/")) normalized = normalized.slice(0, -1);
  return normalized;
}

function splitTopLevel(body: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of body) {
    if (ch === "{") depth++;
    else if (ch === "}") depth--;
    if (ch === "," && depth === 0) {
      parts.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  parts.push(current);
  return parts;
}

function expandBraces(pattern: string): string[] {
  const start = pattern.indexOf("{");
  if (start === -1) return [pattern];
  let depth = 0;
  let end = -1;
  for (let i = start; i < pattern.length; i++) {
    const ch = pattern.charAt(i);
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) {
        end = i;
        break;
      }
    }
  }
  if (end === -1) return [pattern];
  const group = pattern.slice(start, end + 1);
  const options = splitTopLevel(pattern.slice(start + 1, end));
  const prefix = pattern.slice(0, start);
  const suffix = pattern.slice(end + 1);
  if (options.length < 2) {
    return expandBraces(suffix).map((rest) => prefix + group + rest);
  }
  return options.flatMap((option) => expandBraces(prefix + option + suffix));
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function globToRegExpSource(glob: string): string {
  let source = "";
  let i = 0;
  while (i < glob.length) {
    const ch = glob.charAt(i);
    if (ch === "*") {
      let stars = 0;
      while (glob.charAt(i + stars) === "*") stars++;
      i += stars;
      if (stars >= 2) {
        if (glob.charAt(i) === "/") {
          // `**/` also matches zero directories, so `a/**/b` matches `a/b`.
          source += "(?:.*/)?";
          i++;
        } else {
          source += ".*";
        }
      } else {
        source += "[^/]*";
      }
    } else if (ch === "?") {
      source += "[^/]";
      i++;
    } else if (ch === "[") {
      let j = i + 1;
      let negate = false;
      if (glob.charAt(j) === "!" || glob.charAt(j) === "^") {
        negate = true;
        j++;
      }
      if (glob.charAt(j) === "]") j++;
      while (j < glob.length && glob.charAt(j) !== "]") j++;
      if (j >= glob.length) {
        source += "\\[";
        i++;
      } else {
        const inner = glob.slice(i + 1 + (negate ? 1 : 0), j).replace(/[\\\]]/g, "\\$&");
        source += `[${negate ? "^" : ""}${inner}]`;
        i = j + 1;
      }
    } else {
      source += escapeRegExp(ch);
      i++;
    }
  }
  return source;
}

function basename(relativePath: string): string {
  const index = relativePath.lastIndexOf("/");
  return index === -1 ? relativePath : relativePath.slice(index + 1);
}

function createMatcher(pattern: string): (relativePath: string) => boolean {
  const tests = expandBraces(normalizePattern(pattern)).map((expanded) => ({
    regex: new RegExp(`^${globToRegExpSource(expanded)}$`),
    anchored: expanded.includes("/"),
  }));
  return (relativePath) =>
    tests.some(({ regex, anchored }) => regex.test(anchored ? relativePath : basename(relativePath)));
}

function patternTargets(pattern: string, name: string): boolean {
  return expandBraces(normalizePattern(pattern)).some((expanded) => expanded.split("/").includes(name));
}

function displayRoot(root: string, cwd: string): string {
  const relative = toPosix(path.relative(cwd, root));
  if (relative === "") return ".";
  return relative.endsWith("/") ? relative : `${relative}/`;
}

async function* walkDirectory(
  dir: string,
  root: string,
  signal: AbortSignal,
  keepIgnoredDirectory: (name: string) => boolean,
): AsyncGenerator<WalkEntry> {
  if (signal.aborted) throw new Error("Search cancelled");
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    if (signal.aborted) throw new Error("Search cancelled");
    const absolute = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (DEFAULT_IGNORES.has(entry.name) && !keepIgnoredDirectory(entry.name)) continue;
      yield* walkDirectory(absolute, root, signal, keepIgnoredDirectory);
    } else if (entry.isFile()) {
      yield { absolute, relative: toPosix(path.relative(root, absolute)) };
    }
  }
}

async function resolveTarget(inputPath: string | undefined, cwd: string): Promise<Target> {
  const resolved = path.resolve(cwd, inputPath ?? ".");
  const info = await stat(resolved);
  if (info.isDirectory()) return { kind: "directory", root: resolved };
  if (info.isFile()) {
    const root = path.dirname(resolved);
    return { kind: "file", root, file: { absolute: resolved, relative: path.basename(resolved) } };
  }
  throw new Error(`Unsupported path type: ${resolved}`);
}

async function* targetEntries(
  target: Target,
  signal: AbortSignal,
  keepIgnoredDirectory: (name: string) => boolean,
): AsyncGenerator<WalkEntry> {
  if (target.kind === "file") {
    yield target.file;
    return;
  }
  yield* walkDirectory(target.root, target.root, signal, keepIgnoredDirectory);
}

export async function findFiles(root: string, query: string, limit = Number.POSITIVE_INFINITY): Promise<string[]> {
  const terms = query
    .trim()
    .toLowerCase()
    .split(/[\\/]+/)
    .filter(Boolean);
  const results: Array<{ relative: string; score: number }> = [];
  let visited = 0;
  const walk = async (dir: string): Promise<void> => {
    if (visited > 20000) return;
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      if (visited > 20000) return;
      const absolute = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (DEFAULT_IGNORES.has(entry.name)) continue;
        visited += 1;
        const relative = `${toPosix(path.relative(root, absolute))}/`;
        const score = scorePath(relative, terms);
        if (score !== undefined) results.push({ relative, score });
        await walk(absolute);
      } else if (entry.isFile()) {
        visited += 1;
        const relative = toPosix(path.relative(root, absolute));
        const score = scorePath(relative, terms);
        if (score !== undefined) results.push({ relative, score });
      }
    }
  };
  await walk(root);
  return results
    .sort((a, b) => a.score - b.score || a.relative.localeCompare(b.relative))
    .slice(0, limit)
    .map((match) => match.relative);
}

function scorePath(relative: string, terms: string[]): number | undefined {
  if (terms.length === 0) return 0;
  const lower = relative.toLowerCase();
  let cursor = 0;
  for (const term of terms) {
    const index = lower.indexOf(term, cursor);
    if (index === -1) return undefined;
    cursor = index + term.length;
  }
  const baseStart = lower.lastIndexOf("/", lower.endsWith("/") ? lower.length - 2 : lower.length) + 1;
  const lastTerm = terms[terms.length - 1] ?? "";
  const inBase = lower.indexOf(lastTerm, baseStart);
  return inBase === -1 ? 1000 + cursor : inBase - baseStart;
}

function errnoCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("code" in error)) return undefined;
  return String((error as { code: unknown }).code);
}

function failure(error: unknown, ctx: ToolContext): ToolExecutionResult {
  if (ctx.signal.aborted) return { output: "Search cancelled.", isError: true };
  const message = error instanceof Error ? error.message : String(error);
  return { output: `Search failed: ${message}`, isError: true };
}

function buildLineMatcher(
  pattern: string,
  literal: boolean,
  caseSensitive: boolean,
): ((line: string) => boolean) | { error: string } {
  if (literal) {
    const needle = caseSensitive ? pattern : pattern.toLowerCase();
    return (line) => (caseSensitive ? line : line.toLowerCase()).includes(needle);
  }
  try {
    const regex = new RegExp(pattern, caseSensitive ? "" : "i");
    return (line) => regex.test(line);
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

const globInput = z.object({
  pattern: z
    .string()
    .min(1)
    .describe('Glob pattern matched against file paths, e.g. "**/*.ts" or "src/{a,b}/*.{js,jsx}". Supports **, *, ?, [abc] and {a,b}.'),
  path: z.string().optional().describe("Directory or file to search under; defaults to the working directory."),
});

type GlobInput = z.infer<typeof globInput>;

export const globTool = defineTool({
  name: "glob",
  description:
    "Find files by path using a glob pattern (supports **, *, ?, [abc], {a,b}). Skips node_modules, .git, dist, build, .next and coverage unless the pattern targets them. Returns relative paths sorted by most recently modified, capped at 100 with the total count.",
  schema: globInput,
  concurrencySafe: true,
  searchHint: "find files by name or path pattern",
  execute: async (input: GlobInput, ctx: ToolContext): Promise<ToolExecutionResult> => {
    try {
      const target = await resolveTarget(input.path, ctx.cwd);
      const matches: Array<{ relative: string; mtimeMs: number }> = [];
      const matcher = createMatcher(input.pattern);
      const keepIgnored = (name: string) => patternTargets(input.pattern, name);
      for await (const entry of targetEntries(target, ctx.signal, keepIgnored)) {
        if (!matcher(entry.relative)) continue;
        try {
          const info = await stat(entry.absolute);
          matches.push({ relative: entry.relative, mtimeMs: info.mtimeMs });
        } catch {
          continue;
        }
      }
      matches.sort((a, b) => b.mtimeMs - a.mtimeMs || a.relative.localeCompare(b.relative));
      const shown = matches.slice(0, RESULT_LIMIT);
      const where = displayRoot(target.root, ctx.cwd);
      const summary = `${pluralize(matches.length, "file")}${matches.length > shown.length ? ` · ${shown.length} shown` : ""} in ${where}`;
      return {
        output: [...shown.map((match) => match.relative), summary].join("\n"),
        meta: { total: matches.length, shown: shown.length, root: where },
      };
    } catch (error) {
      if (errnoCode(error) === "ENOENT") {
        return { output: `Path not found: ${input.path ?? "."}`, isError: true };
      }
      return failure(error, ctx);
    }
  },
});

const grepInput = z.object({
  pattern: z.string().min(1).describe("Regular expression to search for, or literal text when literal is true."),
  path: z.string().optional().describe("File or directory to search; defaults to the working directory."),
  include: z.string().optional().describe('Glob filter for file names, e.g. "*.ts" or "src/**/*.{js,jsx}".'),
  literal: z.boolean().optional().describe("Treat pattern as plain text instead of a regular expression."),
  case_sensitive: z.boolean().optional().describe("Match case exactly; defaults to true."),
  limit: z.number().int().positive().optional().describe("Maximum number of matches to return; defaults to 100."),
});

type GrepInput = z.infer<typeof grepInput>;

let bgrepBinary: string | null | undefined;

function findBgrep(): string | undefined {
  if (bgrepBinary !== undefined) return bgrepBinary ?? undefined;
  const name = process.platform === "win32" ? "bgrep.exe" : "bgrep";
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, name);
    if (existsSync(candidate)) {
      bgrepBinary = candidate;
      return candidate;
    }
  }
  bgrepBinary = null;
  return undefined;
}

interface ProcessResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

function runProcess(bin: string, args: string[], cwd: string, signal: AbortSignal): Promise<ProcessResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { cwd, windowsHide: true });
    let stdout = "";
    let stderr = "";
    const onAbort = () => child.kill();
    signal.addEventListener("abort", onAbort, { once: true });
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      signal.removeEventListener("abort", onAbort);
      reject(error);
    });
    child.on("close", (code) => {
      signal.removeEventListener("abort", onAbort);
      resolve({ code, stdout, stderr });
    });
  });
}

interface BgrepEvent {
  type?: string;
  data?: {
    path?: { text?: string };
    line_number?: number;
    lines?: { text?: string };
  };
}

function grepSummary(fileCount: number, matchCount: number, capped: boolean, where: string): string {
  return `${pluralize(fileCount, "file")} · ${matchCount} ${matchCount === 1 ? "match" : "matches"}${capped ? " (limit reached)" : ""} in ${where}`;
}

async function searchWithBgrep(
  bin: string,
  input: GrepInput,
  ctx: ToolContext,
  target: Target,
  limit: number,
  include: string | undefined,
  keepIgnored: (name: string) => boolean,
): Promise<ToolExecutionResult | undefined> {
  const args = ["--json", "--no-config", "--no-ignore", "--hidden", "--max-filesize", "2M", "-m", String(limit)];
  if (input.literal) args.push("-F");
  args.push(input.case_sensitive === false ? "-i" : "-s");
  if (include) args.push("-g", include);
  for (const name of DEFAULT_IGNORES) {
    if (!keepIgnored(name)) args.push("-g", `!${name}`);
  }
  const searchPath = target.kind === "file" ? target.file.relative : ".";
  args.push("--", input.pattern, searchPath);

  let result: ProcessResult;
  try {
    result = await runProcess(bin, args, target.root, ctx.signal);
  } catch {
    return undefined;
  }
  if (ctx.signal.aborted) return { output: "Search cancelled.", isError: true };
  if (result.code !== 0 && result.code !== 1) return undefined;

  const files = new Set<string>();
  const lines: string[] = [];
  let matchCount = 0;
  let capped = false;
  for (const raw of result.stdout.split("\n")) {
    if (!raw) continue;
    let event: BgrepEvent;
    try {
      event = JSON.parse(raw) as BgrepEvent;
    } catch {
      continue;
    }
    if (event.type !== "match") continue;
    const file = event.data?.path?.text;
    const lineNumber = event.data?.line_number;
    if (!file || typeof lineNumber !== "number") continue;
    const relative = toPosix(path.relative(target.root, path.resolve(target.root, file)));
    files.add(relative);
    matchCount++;
    const line = (event.data?.lines?.text ?? "").replace(/\r?\n$/, "");
    lines.push(`${relative}:${lineNumber}: ${line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS)}…` : line}`);
    if (matchCount >= limit) {
      capped = true;
      break;
    }
  }

  const where = displayRoot(target.root, ctx.cwd);
  return {
    output: lines.length > 0 ? `${lines.join("\n")}\n\n${grepSummary(files.size, matchCount, capped, where)}` : grepSummary(files.size, matchCount, capped, where),
    meta: { files: files.size, matches: matchCount, limit, capped, engine: "bgrep" },
  };
}

export const grepTool = defineTool({
  name: "grep",
  description:
    "Search file contents line by line with a regular expression (or literal text). Skips node_modules, .git, dist, build, .next and coverage, binary files and files over 2 MB. Returns matches as path:line: text, capped at the limit with a files/matches summary. Runs on bgrep when it is installed, so bgrep does not need to be invoked through the shell.",
  schema: grepInput,
  concurrencySafe: true,
  searchHint: "search file contents for text or a pattern",
  execute: async (input: GrepInput, ctx: ToolContext): Promise<ToolExecutionResult> => {
    const matcher = buildLineMatcher(input.pattern, input.literal ?? false, input.case_sensitive ?? true);
    if (typeof matcher !== "function") {
      return { output: `Invalid regular expression "${input.pattern}": ${matcher.error}`, isError: true };
    }
    const limit = Math.min(Math.max(input.limit ?? RESULT_LIMIT, 1), MAX_GREP_LIMIT);
    const include = input.include?.trim() ? input.include : undefined;
    const includeMatcher = include ? createMatcher(include) : undefined;
    const keepIgnored = (name: string) => (include ? patternTargets(include, name) : false);

    try {
      const target = await resolveTarget(input.path, ctx.cwd);
      const bgrep = findBgrep();
      if (bgrep) {
        const viaBgrep = await searchWithBgrep(bgrep, input, ctx, target, limit, include, keepIgnored);
        if (viaBgrep) return viaBgrep;
      }
      const lines: string[] = [];
      let matchCount = 0;
      let fileCount = 0;
      let capped = false;

      for await (const entry of targetEntries(target, ctx.signal, keepIgnored)) {
        if (includeMatcher && !includeMatcher(entry.relative)) continue;
        let size: number;
        try {
          size = (await stat(entry.absolute)).size;
        } catch {
          continue;
        }
        if (size > MAX_GREP_FILE_BYTES) continue;
        let buffer: Buffer;
        try {
          buffer = await readFile(entry.absolute);
        } catch {
          continue;
        }
        if (buffer.includes(0)) continue;
        const text = buffer.toString("utf8").replace(/^\uFEFF/, "");
        let fileMatches = 0;
        for (const [index, rawLine] of text.split("\n").entries()) {
          const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
          if (!matcher(line)) continue;
          fileMatches++;
          matchCount++;
          lines.push(`${entry.relative}:${index + 1}: ${line.length > MAX_LINE_CHARS ? `${line.slice(0, MAX_LINE_CHARS)}…` : line}`);
          if (matchCount >= limit) {
            capped = true;
            break;
          }
        }
        if (fileMatches > 0) fileCount++;
        if (capped) break;
      }

      const where = displayRoot(target.root, ctx.cwd);
      const summary = grepSummary(fileCount, matchCount, capped, where);
      return {
        output: lines.length > 0 ? `${lines.join("\n")}\n\n${summary}` : summary,
        meta: { files: fileCount, matches: matchCount, limit, capped },
      };
    } catch (error) {
      if (errnoCode(error) === "ENOENT") {
        return { output: `Path not found: ${input.path ?? "."}`, isError: true };
      }
      return failure(error, ctx);
    }
  },
});
