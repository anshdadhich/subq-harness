import { createHash } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { FileChangeRecord } from "../core/events.js";
import type { Session } from "../core/session.js";
import { unifiedDiff } from "../shared/diff.js";
import { formatBytes, truncateMiddle } from "../shared/text.js";
import type { ToolContext, ToolExecutionResult } from "./types.js";

export const MAX_READ_LINES = 2000;
export const MAX_READ_CHARS = 50_000;
export const MAX_DIFF_CHARS = 60_000;
const MAX_READ_BYTES = 10 * 1024 * 1024;
const BINARY_SNIFF_BYTES = 8192;

export interface ReadRecord {
  at: number;
  hash: string;
}

const sessionReads = new WeakMap<Session, Map<string, ReadRecord>>();

function readsFor(session: Session): Map<string, ReadRecord> {
  let reads = sessionReads.get(session);
  if (!reads) {
    reads = new Map();
    sessionReads.set(session, reads);
  }
  return reads;
}

export function hashContent(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

export function markRead(session: Session, absPath: string, content: string): void {
  readsFor(session).set(absPath, { at: Date.now(), hash: hashContent(content) });
}

export function getReadRecord(session: Session, absPath: string): ReadRecord | undefined {
  return readsFor(session).get(absPath);
}

export function errorResult(message: string): ToolExecutionResult {
  return { output: message, isError: true };
}

export interface ResolvedPath {
  abs: string;
  explicitAbsolute: boolean;
}

export function resolvePath(cwd: string, input: string): ResolvedPath {
  const explicitAbsolute = path.isAbsolute(input);
  return {
    abs: explicitAbsolute ? path.resolve(input) : path.resolve(cwd, input),
    explicitAbsolute,
  };
}

export function isInside(cwd: string, abs: string): boolean {
  const rel = path.relative(path.resolve(cwd), abs);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

export function displayPath(cwd: string, abs: string): string {
  const rel = path.relative(path.resolve(cwd), abs);
  const inside = rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
  return (inside ? rel || "." : abs).split(path.sep).join("/");
}

export type WritablePath = { ok: true; abs: string } | { ok: false; result: ToolExecutionResult };

export function ensureWritablePath(ctx: ToolContext, input: string): WritablePath {
  const resolved = resolvePath(ctx.cwd, input);
  if (!resolved.explicitAbsolute && !isInside(ctx.cwd, resolved.abs)) {
    return {
      ok: false,
      result: errorResult(
        `Refusing to write outside the working directory: ${displayPath(ctx.cwd, resolved.abs)}. Pass an absolute path if writing there is intentional.`,
      ),
    };
  }
  return { ok: true, abs: resolved.abs };
}

export type ReadTextResult = { ok: true; text: string; bytes: number } | { ok: false; message: string };

export async function readTextFile(absPath: string): Promise<ReadTextResult> {
  let size: number;
  try {
    const info = await stat(absPath);
    if (info.isDirectory()) return { ok: false, message: `${absPath} is a directory, not a file.` };
    if (!info.isFile()) return { ok: false, message: `${absPath} is not a regular file.` };
    size = info.size;
  } catch (error) {
    return { ok: false, message: describeFsError(absPath, error) };
  }
  if (size > MAX_READ_BYTES) {
    return {
      ok: false,
      message: `${absPath} is ${formatBytes(size)}, above the ${formatBytes(MAX_READ_BYTES)} read limit. Inspect a portion of it with a shell command instead.`,
    };
  }
  try {
    const buffer = await readFile(absPath);
    if (buffer.subarray(0, BINARY_SNIFF_BYTES).includes(0)) {
      return { ok: false, message: `${absPath} looks like a binary file (it contains NUL bytes); only text files can be read.` };
    }
    return { ok: true, text: buffer.toString("utf8"), bytes: buffer.byteLength };
  } catch (error) {
    return { ok: false, message: describeFsError(absPath, error) };
  }
}

export type ExistingFile = { exists: true; text: string } | { exists: false } | { error: string };

export async function readExistingFile(absPath: string): Promise<ExistingFile> {
  try {
    const info = await stat(absPath);
    if (info.isDirectory()) return { error: `${absPath} is a directory, not a file.` };
    if (!info.isFile()) return { error: `${absPath} is not a regular file.` };
    return { exists: true, text: await readFile(absPath, "utf8") };
  } catch (error) {
    if (errorCode(error) === "ENOENT") return { exists: false };
    return { error: describeFsError(absPath, error) };
  }
}

export type WriteTextResult = { ok: true } | { ok: false; message: string };

export async function writeTextFile(absPath: string, content: string): Promise<WriteTextResult> {
  try {
    await mkdir(path.dirname(absPath), { recursive: true });
    await writeFile(absPath, content, "utf8");
    return { ok: true };
  } catch (error) {
    return { ok: false, message: describeFsError(absPath, error) };
  }
}

export function errorCode(error: unknown): string | undefined {
  if (error === null || typeof error !== "object" || !("code" in error)) return undefined;
  const code = (error as { code: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

function describeFsError(target: string, error: unknown): string {
  const code = errorCode(error);
  if (code === "ENOENT") return `File not found: ${target}. Check the path and try again.`;
  if (code === "EACCES" || code === "EPERM") return `Permission denied: ${target}.`;
  if (code === "EISDIR") return `${target} is a directory, not a file.`;
  if (code === "ENOTDIR") return `Invalid path ${target}: a parent component is not a directory.`;
  if (code === "ENOSPC") return `No space left on disk while accessing ${target}.`;
  const detail = error instanceof Error && error.message ? `: ${error.message}` : "";
  return `Could not access ${target}${code ? ` (${code})` : ""}${detail}.`;
}

export function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

export interface NumberedLinesOptions {
  offset: number;
  limit: number;
  maxLines: number;
  maxChars: number;
}

export interface NumberedLines {
  text: string;
  shown: number;
  total: number;
  truncated: boolean;
}

export function numberLines(text: string, options: NumberedLinesOptions): NumberedLines {
  const lines = splitLines(text);
  const total = lines.length;
  if (total === 0) return { text: "(file is empty)", shown: 0, total, truncated: false };
  const start = options.offset - 1;
  if (start >= total) {
    return { text: `[offset ${options.offset} is beyond the end of the file (${total} lines)]`, shown: 0, total, truncated: false };
  }
  const end = Math.min(total, start + Math.min(options.limit, options.maxLines));
  const width = Math.max(4, String(end).length);
  const rendered: string[] = [];
  let chars = 0;
  let cutByChars = false;
  for (let i = start; i < end; i++) {
    const line = `${String(i + 1).padStart(width)}| ${(lines[i] ?? "").replace(/\r$/, "")}`;
    if (chars + line.length + 1 > options.maxChars) {
      cutByChars = true;
      break;
    }
    rendered.push(line);
    chars += line.length + 1;
  }
  const shown = rendered.length;
  const truncated = cutByChars || start + shown < total;
  if (truncated) {
    const lastShown = start + shown;
    rendered.push(
      shown === 0
        ? `[truncated: the next line exceeds the ${options.maxChars} character output limit]`
        : `[truncated: showing lines ${start + 1}-${lastShown} of ${total}${cutByChars ? ` (output capped at ${options.maxChars} characters)` : ""}; use offset=${lastShown + 1} to continue]`,
    );
  }
  return { text: rendered.join("\n"), shown, total, truncated };
}

export interface NeedleMatch {
  needle: string;
  indices: number[];
}

export function findOccurrences(content: string, needle: string): number[] {
  const indices: number[] = [];
  if (needle === "") return indices;
  let from = 0;
  for (;;) {
    const index = content.indexOf(needle, from);
    if (index === -1) return indices;
    indices.push(index);
    from = index + needle.length;
  }
}

export function matchNeedle(content: string, needle: string): NeedleMatch {
  const exact = findOccurrences(content, needle);
  if (exact.length > 0 || !needle.includes("\n")) return { needle, indices: exact };
  if (content.includes("\r\n") && !needle.includes("\r\n")) {
    const crlf = needle.replaceAll("\n", "\r\n");
    const indices = findOccurrences(content, crlf);
    if (indices.length > 0) return { needle: crlf, indices };
  }
  if (!content.includes("\r\n") && needle.includes("\r\n")) {
    const lf = needle.replaceAll("\r\n", "\n");
    const indices = findOccurrences(content, lf);
    if (indices.length > 0) return { needle: lf, indices };
  }
  return { needle, indices: exact };
}

export function adaptNewlines(text: string, crlf: boolean): string {
  return crlf ? text.replace(/\r?\n/g, "\r\n") : text.replace(/\r\n/g, "\n");
}

export function lineNumbersAt(content: string, indices: readonly number[]): number[] {
  const lines: number[] = [];
  let scanned = 0;
  let line = 1;
  for (const index of indices) {
    for (let i = scanned; i < index; i++) {
      if (content.charCodeAt(i) === 10) line++;
    }
    scanned = index;
    lines.push(line);
  }
  return lines;
}

export function replaceOnce(content: string, index: number, length: number, replacement: string): string {
  return content.slice(0, index) + replacement + content.slice(index + length);
}

export interface FileChangeInput {
  absPath: string;
  before?: string;
  after: string;
}

export function recordFileChange(ctx: ToolContext, input: FileChangeInput): FileChangeRecord {
  const relPath = displayPath(ctx.cwd, input.absPath);
  const diff = unifiedDiff(input.before ?? "", input.after, relPath);
  const record: FileChangeRecord = {
    path: relPath,
    kind: input.before === undefined ? "add" : "modify",
    additions: diff.additions,
    deletions: diff.deletions,
    afterHash: ctx.services.store.writeBlob(input.after),
    diff: truncateMiddle(diff.unified, MAX_DIFF_CHARS, "\n… diff truncated …\n").text,
    ...(input.before !== undefined ? { beforeHash: ctx.services.store.writeBlob(input.before) } : {}),
  };
  ctx.session.append("file/change", record);
  markRead(ctx.session, input.absPath, input.after);
  return record;
}
