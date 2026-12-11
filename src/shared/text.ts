import { createHash } from "node:crypto";

const ANSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;

export function hashText(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function stripAnsi(text: string): string {
  return text.replace(ANSI, "");
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  const cjk = (text.match(/[\u3000-\u9fff\uf900-\ufaff]/g) ?? []).length;
  const rest = text.length - cjk;
  return Math.ceil(cjk / 1.6 + rest / 4);
}

export function truncateMiddle(text: string, maxChars: number, notice = "…"): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false };
  const half = Math.floor((maxChars - notice.length) / 2);
  if (half <= 0) return { text: text.slice(0, Math.max(0, maxChars)), truncated: true };
  return {
    text: `${text.slice(0, half)}${notice}${text.slice(text.length - half)}`,
    truncated: true,
  };
}

export function truncateTail(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false };
  const start = text.length - maxChars;
  const lineStart = text.indexOf("\n", start);
  const cut = lineStart === -1 ? start : lineStart + 1;
  return {
    text: `[… ${cut} characters omitted …]\n${text.slice(cut)}`,
    truncated: true,
  };
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return `${minutes}m ${seconds}s`;
}

export function formatCount(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}

export function pluralize(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

export function escapeXml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function safeJson(value: unknown, indent = 0): string {
  try {
    return JSON.stringify(value, (_key, inner: unknown) => {
      if (typeof inner === "bigint") return inner.toString();
      if (inner instanceof Error) return { name: inner.name, message: inner.message };
      return inner;
    }, indent) ?? String(value);
  } catch {
    return String(value);
  }
}

export function parseJsonObject(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

export function langFromPath(file: string): string {
  const ext = file.slice(file.lastIndexOf(".") + 1).toLowerCase();
  const map: Record<string, string> = {
    ts: "typescript", tsx: "tsx", js: "javascript", jsx: "jsx", mjs: "javascript", cjs: "javascript",
    py: "python", rb: "ruby", go: "go", rs: "rust", java: "java", kt: "kotlin", swift: "swift",
    c: "c", h: "c", cpp: "cpp", hpp: "cpp", cs: "csharp", php: "php", sh: "bash", bash: "bash",
    ps1: "powershell", json: "json", yml: "yaml", yaml: "yaml", toml: "toml", md: "markdown",
    html: "html", css: "css", scss: "scss", sql: "sql", xml: "xml", txt: "",
  };
  return map[ext] ?? ext;
}
