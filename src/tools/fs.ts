import { z } from "zod";
import { readFile } from "node:fs/promises";
import { defineTool } from "./types.js";
import { extractDocument } from "../documents/extract.js";
import type { ToolContext, ToolDefinition } from "./types.js";
import {
  MAX_READ_CHARS,
  MAX_READ_LINES,
  adaptNewlines,
  displayPath,
  ensureWritablePath,
  errorResult,
  getReadRecord,
  hashContent,
  lineNumbersAt,
  markRead,
  matchNeedle,
  numberLines,
  readExistingFile,
  readTextFile,
  recordFileChange,
  replaceOnce,
  resolvePath,
  splitLines,
  writeTextFile,
} from "./fs-utils.js";

const readInput = z.object({
  path: z.string().min(1).describe("File to read, relative to the working directory or absolute."),
  offset: z.number().int().positive().optional().describe("1-based line number to start from."),
  limit: z.number().int().positive().optional().describe("Maximum lines to return; capped at 2000."),
});
type ReadInput = z.infer<typeof readInput>;

const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const IMAGE_MEDIA_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
};

export const readTool = defineTool({
  name: "read",
  description:
    "Read a file from disk. Text files return 1-based numbered lines; use offset and limit to page through large files (capped at 2000 lines and about 50k characters). PDF documents are extracted to plain text. PNG, JPEG and WebP images are returned to you as images (up to 4 MB each). Other binary files are refused.",
  concurrencySafe: true,
  schema: readInput,
  async execute(input: ReadInput, ctx: ToolContext) {
    const { abs } = resolvePath(ctx.cwd, input.path);
    const imageMatch = /\.(png|jpe?g|webp)$/i.exec(abs);
    if (imageMatch) {
      const display = displayPath(ctx.cwd, abs);
      try {
        const bytes = await readFile(abs);
        if (bytes.byteLength > MAX_IMAGE_BYTES) {
          return errorResult(`${display} is ${Math.round(bytes.byteLength / 1024)} KB; images are limited to 4 MB.`);
        }
        const mediaType = IMAGE_MEDIA_TYPES[(imageMatch[1] ?? "png").toLowerCase()] ?? "image/png";
        return {
          output: `[image · ${display} · ${mediaType} · ${Math.round(bytes.byteLength / 1024)} KB]\nThe image is attached below.`,
          parts: [{ type: "image_url", image_url: { url: `data:${mediaType};base64,${bytes.toString("base64")}` } }],
          meta: { path: display, mediaType, bytes: bytes.byteLength },
        };
      } catch (error) {
        return errorResult(`Could not read ${display}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (/\.pdf$/i.test(abs)) {
      const display = displayPath(ctx.cwd, abs);
      try {
        const document = await extractDocument(await readFile(abs));
        if (!document) return errorResult(`${display} is not a readable document.`);
        const numbered = numberLines(document.text, {
          offset: input.offset ?? 1,
          limit: input.limit ?? MAX_READ_LINES,
          maxLines: MAX_READ_LINES,
          maxChars: MAX_READ_CHARS,
        });
        return {
          output: `[${document.kind}${document.pages ? ` · ${document.pages} pages` : ""} · text lines]\n\n${numbered.text}`,
          meta: {
            path: display,
            pages: document.pages,
            totalLines: numbered.total,
            shownLines: numbered.shown,
            truncated: numbered.truncated,
          },
        };
      } catch (error) {
        return errorResult(`Could not read ${display}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    const file = await readTextFile(abs);
    if (!file.ok) return errorResult(file.message);
    markRead(ctx.session, abs, file.text);
    const numbered = numberLines(file.text, {
      offset: input.offset ?? 1,
      limit: input.limit ?? MAX_READ_LINES,
      maxLines: MAX_READ_LINES,
      maxChars: MAX_READ_CHARS,
    });
    return {
      output: numbered.text,
      meta: {
        path: displayPath(ctx.cwd, abs),
        totalLines: numbered.total,
        shownLines: numbered.shown,
        truncated: numbered.truncated,
        bytes: file.bytes,
      },
    };
  },
});

const writeInput = z.object({
  path: z.string().min(1).describe("File to create or overwrite."),
  content: z.string().describe("Full new contents of the file."),
});
type WriteInput = z.infer<typeof writeInput>;

export const writeTool = defineTool({
  name: "write",
  description:
    "Create or overwrite a text file. Parent directories are created automatically. The previous and new contents are recorded in the session along with a diff.",
  schema: writeInput,
  async execute(input: WriteInput, ctx: ToolContext) {
    const target = ensureWritablePath(ctx, input.path);
    if (!target.ok) return target.result;
    const existing = await readExistingFile(target.abs);
    if ("error" in existing) return errorResult(existing.error);
    const before = existing.exists ? existing.text : undefined;
    const written = await writeTextFile(target.abs, input.content);
    if (!written.ok) return errorResult(written.message);
    const change = recordFileChange(ctx, {
      absPath: target.abs,
      after: input.content,
      ...(before !== undefined ? { before } : {}),
    });
    const summary =
      change.kind === "add"
        ? `Created ${change.path} (+${change.additions} lines)`
        : `Wrote ${change.path} (+${change.additions} −${change.deletions})`;
    return { output: summary, files: [change] };
  },
});

const editInput = z.object({
  path: z.string().min(1).describe("File to edit."),
  old_string: z.string().min(1).describe("Exact text to replace, including whitespace."),
  new_string: z.string().describe("Replacement text; may be empty."),
  replace_all: z.boolean().optional().describe("Replace every occurrence instead of failing on multiple matches."),
});
type EditInput = z.infer<typeof editInput>;

export const editTool = defineTool({
  name: "edit",
  description:
    "Replace an exact string in a file. The file must be read in this session first. Fails when old_string is missing or matches more than once, unless replace_all is set.",
  schema: editInput,
  async execute(input: EditInput, ctx: ToolContext) {
    const target = ensureWritablePath(ctx, input.path);
    if (!target.ok) return target.result;
    const rel = displayPath(ctx.cwd, target.abs);
    const read = getReadRecord(ctx.session, target.abs);
    if (!read) return errorResult(`You must read ${rel} before editing it. Use the read tool first.`);
    if (input.old_string === input.new_string) {
      return errorResult("old_string and new_string are identical; nothing to change.");
    }
    const existing = await readExistingFile(target.abs);
    if ("error" in existing) return errorResult(existing.error);
    if (!existing.exists) return errorResult(`File not found: ${rel}`);
    const content = existing.text;
    if (content.includes("\u0000")) return errorResult(`Refusing to edit ${rel}: the file appears to be binary.`);
    if (hashContent(content) !== read.hash) {
      return errorResult(`${rel} changed on disk since it was read. Read it again, then retry the edit.`);
    }
    const match = matchNeedle(content, input.old_string);
    if (match.indices.length === 0) {
      return errorResult(
        `old_string was not found in ${rel}. Check the exact text (whitespace, indentation, line endings) or read the file again.`,
      );
    }
    if (match.indices.length > 1 && !input.replace_all) {
      const lines = lineNumbersAt(content, match.indices);
      const listed = lines.slice(0, 20).join(", ");
      const suffix = lines.length > 20 ? `, … (${lines.length} matches)` : "";
      return errorResult(
        `old_string matches ${match.indices.length} times in ${rel} at lines ${listed}${suffix}. Add surrounding context or set replace_all.`,
      );
    }
    const replacement =
      match.needle === input.old_string
        ? input.new_string
        : adaptNewlines(input.new_string, match.needle.includes("\r\n"));
    const updated = input.replace_all
      ? content.split(match.needle).join(replacement)
      : replaceOnce(content, match.indices[0] ?? 0, match.needle.length, replacement);
    const written = await writeTextFile(target.abs, updated);
    if (!written.ok) return errorResult(written.message);
    const change = recordFileChange(ctx, { absPath: target.abs, before: content, after: updated });
    const summary = `Edited ${change.path} (+${change.additions} −${change.deletions})`;
    const excerpt = diffExcerpt(change.diff ?? "");
    return { output: excerpt ? `${summary}\n\n${excerpt}` : summary, files: [change] };
  },
});

const editOperation = z.object({
  old_string: z.string().min(1).describe("Exact text to replace."),
  new_string: z.string().describe("Replacement text; may be empty."),
  replace_all: z.boolean().optional().describe("Replace every occurrence of old_string."),
});

const multiEditInput = z.object({
  path: z.string().min(1).describe("File to edit."),
  edits: z.array(editOperation).min(1).max(30).describe("Edits applied in order against the intermediate content."),
});
type MultiEditInput = z.infer<typeof multiEditInput>;

export const multiEditTool = defineTool({
  name: "multi_edit",
  description:
    "Apply up to 30 exact-string edits to one file in order. Each edit is validated against the content produced by the previous ones; if any edit fails, nothing is written.",
  schema: multiEditInput,
  async execute(input: MultiEditInput, ctx: ToolContext) {
    const target = ensureWritablePath(ctx, input.path);
    if (!target.ok) return target.result;
    const rel = displayPath(ctx.cwd, target.abs);
    const read = getReadRecord(ctx.session, target.abs);
    if (!read) return errorResult(`You must read ${rel} before editing it. Use the read tool first.`);
    const existing = await readExistingFile(target.abs);
    if ("error" in existing) return errorResult(existing.error);
    if (!existing.exists) return errorResult(`File not found: ${rel}`);
    const original = existing.text;
    if (original.includes("\u0000")) return errorResult(`Refusing to edit ${rel}: the file appears to be binary.`);
    if (hashContent(original) !== read.hash) {
      return errorResult(`${rel} changed on disk since it was read. Read it again, then retry.`);
    }
    let current = original;
    const deltas: string[] = [];
    for (const [index, edit] of input.edits.entries()) {
      const position = `edit ${index + 1} of ${input.edits.length}`;
      if (edit.old_string === edit.new_string) {
        return errorResult(`${position}: old_string and new_string are identical; nothing to change.`);
      }
      const match = matchNeedle(current, edit.old_string);
      if (match.indices.length === 0) {
        return errorResult(
          `${position}: old_string was not found in ${rel} after applying the earlier edits. Check whitespace and line endings or read the file again.`,
        );
      }
      if (match.indices.length > 1 && !edit.replace_all) {
        const lines = lineNumbersAt(current, match.indices);
        const listed = lines.slice(0, 20).join(", ");
        const suffix = lines.length > 20 ? `, … (${lines.length} matches)` : "";
        return errorResult(
          `${position}: old_string matches ${match.indices.length} times at lines ${listed}${suffix}. Add surrounding context or set replace_all.`,
        );
      }
      const replacement =
        match.needle === edit.old_string
          ? edit.new_string
          : adaptNewlines(edit.new_string, match.needle.includes("\r\n"));
      const occurrences = edit.replace_all ? match.indices.length : 1;
      const delta = (splitLines(replacement).length - splitLines(match.needle).length) * occurrences;
      deltas.push(`  ${index + 1}. ${formatDelta(delta)}`);
      current = edit.replace_all
        ? current.split(match.needle).join(replacement)
        : replaceOnce(current, match.indices[0] ?? 0, match.needle.length, replacement);
    }
    const written = await writeTextFile(target.abs, current);
    if (!written.ok) return errorResult(written.message);
    const change = recordFileChange(ctx, { absPath: target.abs, before: original, after: current });
    const header = `Edited ${change.path} (${input.edits.length} edits, +${change.additions} −${change.deletions})`;
    return { output: [header, ...deltas].join("\n"), files: [change] };
  },
});

export const fsTools: ToolDefinition[] = [readTool, writeTool, editTool, multiEditTool];

function formatDelta(delta: number): string {
  return delta >= 0 ? `+${delta}` : `−${Math.abs(delta)}`;
}

function diffExcerpt(diff: string, maxLines = 16): string {
  if (!diff) return "";
  const lines = diff.split("\n").filter((line) => !line.startsWith("--- ") && !line.startsWith("+++ "));
  const excerpt = lines.slice(0, maxLines);
  if (lines.length > maxLines) excerpt.push("…");
  return excerpt.join("\n");
}
