export type DiffLineKind = "context" | "add" | "del";

export interface DiffLine {
  kind: DiffLineKind;
  oldLine?: number;
  newLine?: number;
  text: string;
}

export interface DiffHunk {
  header: string;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  lines: DiffLine[];
}

export interface FileDiff {
  path: string;
  additions: number;
  deletions: number;
  hunks: DiffHunk[];
  unified: string;
}

interface RawOp {
  kind: DiffLineKind;
  text: string;
}

const MAX_CELLS = 6_000_000;

export function diffLines(before: string, after: string): { ops: RawOp[]; additions: number; deletions: number } {
  const a = splitLines(before);
  const b = splitLines(after);

  let prefix = 0;
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < a.length - prefix &&
    suffix < b.length - prefix &&
    a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++;
  }

  const midA = a.slice(prefix, a.length - suffix);
  const midB = b.slice(prefix, b.length - suffix);
  const ops: RawOp[] = [];
  for (let i = 0; i < prefix; i++) ops.push({ kind: "context", text: a[i] ?? "" });

  const middle = lcsDiff(midA, midB);
  ops.push(...middle);

  for (let i = a.length - suffix; i < a.length; i++) ops.push({ kind: "context", text: a[i] ?? "" });

  let additions = 0;
  let deletions = 0;
  for (const op of ops) {
    if (op.kind === "add") additions++;
    if (op.kind === "del") deletions++;
  }
  return { ops, additions, deletions };
}

function lcsDiff(a: string[], b: string[]): RawOp[] {
  const n = a.length;
  const m = b.length;
  if (n === 0) return b.map((text) => ({ kind: "add" as const, text }));
  if (m === 0) return a.map((text) => ({ kind: "del" as const, text }));
  if (n * m > MAX_CELLS) {
    return [
      ...a.map((text) => ({ kind: "del" as const, text })),
      ...b.map((text) => ({ kind: "add" as const, text })),
    ];
  }

  const width = m + 1;
  const dp = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i * width + j] = a[i] === b[j]
        ? (dp[(i + 1) * width + j + 1] ?? 0) + 1
        : Math.max(dp[(i + 1) * width + j] ?? 0, dp[i * width + j + 1] ?? 0);
    }
  }

  const ops: RawOp[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      ops.push({ kind: "context", text: a[i] ?? "" });
      i++;
      j++;
    } else if ((dp[(i + 1) * width + j] ?? 0) >= (dp[i * width + j + 1] ?? 0)) {
      ops.push({ kind: "del", text: a[i] ?? "" });
      i++;
    } else {
      ops.push({ kind: "add", text: b[j] ?? "" });
      j++;
    }
  }
  while (i < n) ops.push({ kind: "del", text: a[i++] ?? "" });
  while (j < m) ops.push({ kind: "add", text: b[j++] ?? "" });
  return ops;
}

export function unifiedDiff(before: string, after: string, path: string, context = 3): FileDiff {
  const { ops, additions, deletions } = diffLines(before, after);
  const hunks: DiffHunk[] = [];

  const changed = ops.map((op, index) => (op.kind === "context" ? -1 : index)).filter((index) => index >= 0);
  let cursor = 0;
  let oldLine = 1;
  let newLine = 1;
  let opIndex = 0;

  while (cursor < changed.length) {
    const start = changed[cursor] ?? 0;
    const from = Math.max(opIndex, start - context);
    let to = start;
    while (cursor < changed.length && (changed[cursor] ?? 0) - to <= context * 2) {
      to = changed[cursor] ?? to;
      cursor++;
    }
    const end = Math.min(ops.length, to + context + 1);

    for (let k = opIndex; k < from; k++) {
      const op = ops[k];
      if (!op) continue;
      if (op.kind === "context") { oldLine++; newLine++; }
      else if (op.kind === "add") newLine++;
      else oldLine++;
    }

    const lines: DiffLine[] = [];
    let oldStart = oldLine;
    let newStart = newLine;
    let oldCount = 0;
    let newCount = 0;
    let started = false;
    for (let k = from; k < end; k++) {
      const op = ops[k];
      if (!op) continue;
      if (!started) {
        if (op.kind === "context") { oldStart = oldLine; newStart = newLine; }
        else if (op.kind === "add") { oldStart = Math.max(1, oldLine - 1); newStart = newLine; }
        else { oldStart = oldLine; newStart = Math.max(1, newLine - 1); }
        started = true;
      }
      if (op.kind === "context") {
        lines.push({ kind: "context", oldLine, newLine, text: op.text });
        oldLine++;
        newLine++;
        oldCount++;
        newCount++;
      } else if (op.kind === "add") {
        lines.push({ kind: "add", newLine, text: op.text });
        newLine++;
        newCount++;
      } else {
        lines.push({ kind: "del", oldLine, text: op.text });
        oldLine++;
        oldCount++;
      }
    }
    if (!started) continue;
    hunks.push({
      header: `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`,
      oldStart, oldCount, newStart, newCount, lines,
    });
    opIndex = end;
  }

  const unified = [
    `--- a/${path}`,
    `+++ b/${path}`,
    ...hunks.flatMap((hunk) => [
      hunk.header,
      ...hunk.lines.map((line) => `${line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "}${line.text}`),
    ]),
  ].join("\n");

  return { path, additions, deletions, hunks, unified };
}

function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split("\n");
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}
