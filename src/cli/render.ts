const supportsColor =
  process.stdout.isTTY === true && process.env.NO_COLOR === undefined && process.env.TERM !== "dumb";

function paint(open: string, text: string): string {
  return supportsColor ? `\u001b[${open}m${text}\u001b[0m` : text;
}

export const style = {
  bold: (text: string) => paint("1", text),
  dim: (text: string) => paint("2", text),
  italic: (text: string) => paint("3", text),
  underline: (text: string) => paint("4", text),
  red: (text: string) => paint("31", text),
  green: (text: string) => paint("32", text),
  yellow: (text: string) => paint("33", text),
  blue: (text: string) => paint("34", text),
  magenta: (text: string) => paint("35", text),
  cyan: (text: string) => paint("36", text),
  gray: (text: string) => paint("90", text),
  amber: (text: string) => paint("38;5;214", text),
  white: (text: string) => paint("97", text),
  inverse: (text: string) => paint("7", text),
};

export const sym = {
  dot: "●",
  ring: "○",
  check: "✓",
  cross: "✗",
  arrow: "›",
  chevron: "❯",
  branch: "⎇",
  tool: "⚙",
  file: "▤",
  search: "⌕",
  shell: "❯_",
  spark: "✻",
  agent: "◆",
  clock: "◷",
};

const TOOL_GLYPH: Record<string, string> = {
  read: sym.file,
  glob: sym.search,
  grep: sym.search,
  shell: sym.shell,
  edit: "✎",
  write: "✎",
  multi_edit: "✎",
  task: sym.agent,
  web_fetch: "◍",
  web_search: "⌕",
  todo_write: "☰",
  skill: "✦",
  run_code: "⌘",
  tool_search: "⌕",
  mcp_invoke: "⛓",
};

export function toolGlyph(name: string): string {
  if (TOOL_GLYPH[name]) return TOOL_GLYPH[name];
  if (name.startsWith("mcp__")) return "⛓";
  return sym.tool;
}

export function oneLine(text: string, max = 160): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max)}…` : line;
}

export function renderCall(name: string, input: unknown): string {
  const record = input !== null && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const pick = (key: string): string | undefined => (typeof record[key] === "string" ? (record[key] as string) : undefined);
  const target =
    name === "shell"
      ? pick("command")
      : name === "grep"
        ? pick("pattern")
        : name === "task"
          ? pick("description")
          : name === "web_fetch"
            ? pick("url")
            : name === "web_search"
              ? pick("query")
              : name === "skill"
                ? pick("name")
                : pick("path") ?? pick("pattern") ?? pick("description") ?? "";
  return `${style.amber(toolGlyph(name))} ${style.bold(name)}${target ? ` ${style.dim(oneLine(target))}` : ""}`;
}

export function renderResult(output: string, isError: boolean, durationMs: number): string {
  const status = isError ? style.red(sym.cross) : style.green(sym.check);
  const first = oneLine(output.split("\n").find((line) => line.trim().length > 0) ?? "");
  const timing = style.gray(durationMs >= 1000 ? `${(durationMs / 1000).toFixed(1)}s` : `${Math.round(durationMs)}ms`);
  return `  ${status} ${style.gray(first)} ${timing}`;
}

export function renderDiff(diff: string, maxLines = 24): string[] {
  const lines = diff.split("\n");
  const out: string[] = [];
  let shown = 0;
  for (const line of lines) {
    if (line.startsWith("---") || line.startsWith("+++")) continue;
    if (shown >= maxLines) {
      out.push(style.gray(`  … ${lines.length - shown} more diff lines`));
      break;
    }
    if (line.startsWith("@@")) out.push(style.cyan(line));
    else if (line.startsWith("+")) out.push(style.green(line));
    else if (line.startsWith("-")) out.push(style.red(line));
    else out.push(style.gray(line));
    shown++;
  }
  return out;
}

export function heading(text: string): string {
  return `\n${style.bold(text)}`;
}

export function keyValue(rows: [string, string][]): string[] {
  const width = Math.max(...rows.map(([key]) => key.length), 0);
  return rows.map(([key, value]) => `${style.gray(key.padEnd(width))}  ${value}`);
}

export function table(headers: string[], rows: string[][]): string[] {
  const widths = headers.map((header, index) => Math.max(header.length, ...rows.map((row) => (row[index] ?? "").length)));
  const line = (cells: string[], pad = " ") =>
    cells.map((cell, index) => cell.padEnd(widths[index] ?? 0, pad)).join("  ").trimEnd();
  return [
    style.gray(line(headers)),
    style.gray(widths.map((width) => "─".repeat(width)).join("  ")),
    ...rows.map((row) => line(row)),
  ];
}

export function formatTokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(1)}k`;
  return `${(n / 1_000_000).toFixed(2)}M`;
}

export function formatClock(ms: number): string {
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

export class Spinner {
  private timer: ReturnType<typeof setInterval> | undefined;
  private frame = 0;
  private label = "";
  private readonly frames = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

  start(label: string): void {
    if (!supportsColor || this.timer) return;
    this.label = label;
    this.timer = setInterval(() => this.tick(), 90);
    this.tick();
  }

  update(label: string): void {
    this.label = label;
  }

  stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = undefined;
    process.stdout.write("\r\u001b[2K");
  }

  private tick(): void {
    const frame = this.frames[this.frame++ % this.frames.length] ?? "⠋";
    process.stdout.write(`\r\u001b[2K${style.amber(frame)} ${style.gray(this.label)}`);
  }
}
