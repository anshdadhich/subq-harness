import { memo, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import { SUBAGENT_REPORT_MARKER } from "@harness/protocol";
import type { UiMessage, UiToolCall } from "@harness/core/projection";
import { StepList, type SubagentAccess } from "./StepList";
import { MermaidBlock } from "./MermaidBlock";
import { CopyButton, Spinner, ToolCard, formatDuration, toolTarget } from "./ToolCard";
import { prefillComposer } from "./Composer";

export const UserMessage = memo(function UserMessage({ message }: { message: UiMessage }) {
  if (message.text.startsWith(SUBAGENT_REPORT_MARKER)) {
    return (
      <div className="chat-note">
        <span className="chat-note__title">Subagent report</span>
        <span className="chat-note__body">{message.text.slice(SUBAGENT_REPORT_MARKER.length).trim()}</span>
      </div>
    );
  }
  return (
    <div className="message message--user" data-mid={message.id}>
      <div className="message__bubble">{message.text}</div>
      {message.attachments && message.attachments.length > 0 ? (
        <div className="message__attachments">
          {message.attachments.map((attachment, index) => (
            <span className="message__attachment" key={`${attachment.name}-${index}`}>
              <svg className="icon" aria-hidden="true">
                <use href="#i-file" />
              </svg>
              <span className="truncate">{attachment.name}</span>
            </span>
          ))}
        </div>
      ) : null}
      <div className="message__user-actions">
        <button
          type="button"
          className="message__user-action"
          aria-label="Copy prompt"
          title="Copy prompt"
          onClick={() => {
            void navigator.clipboard?.writeText(message.text);
          }}
        >
          <svg className="icon" aria-hidden="true">
            <use href="#i-copy" />
          </svg>
        </button>
        <button
          type="button"
          className="message__user-action"
          aria-label="Edit prompt"
          title="Edit prompt in the composer"
          onClick={() => prefillComposer(message.text)}
        >
          <svg className="icon" aria-hidden="true">
            <use href="#i-pencil" />
          </svg>
        </button>
      </div>
    </div>
  );
});

export const AgentTurn = memo(function AgentTurn({
  messages,
  working = false,
  subagents,
}: {
  messages: UiMessage[];
  working?: boolean;
  subagents?: SubagentAccess;
}) {
  const reasoning = messages
    .map((message) => message.reasoning)
    .filter((text): text is string => Boolean(text))
    .join("\n\n");
  const text = messages
    .map((message) => message.text)
    .filter(Boolean)
    .join("\n\n");
  const model = [...messages].reverse().find((message) => message.model)?.model;
  const durationMs = messages.reduce((sum, message) => sum + (message.durationMs ?? 0), 0);
  const measured = messages.filter(
    (message) => message.durationMs !== undefined && (message.usage?.outputTokens ?? 0) > 0,
  );
  const outputTokens = measured.reduce((sum, message) => sum + (message.usage?.outputTokens ?? 0), 0);
  const decodeMs = measured.reduce((sum, message) => {
    const duration = message.durationMs ?? 0;
    const decode = duration - (message.firstTokenMs ?? 0);
    return sum + Math.max(1, decode > duration * 0.25 ? decode : duration);
  }, 0);
  const speed = outputTokens > 0 && decodeMs > 0 ? outputTokens / (decodeMs / 1000) : undefined;
  return (
    <article className="message message--agent">
      <AgentAvatar working={working} />
      <div className="message__body">
        {reasoning && <ReasoningBlock text={reasoning} />}
        {messages.map((message) => (
          <AgentMessage key={message.id} message={message} subagents={subagents} />
        ))}
        {(model || durationMs > 0) && (
          <footer className="message__meta">
            {model && <span>{model}</span>}
            {durationMs > 0 && <span>{formatDuration(durationMs)}</span>}
          </footer>
        )}
        {(text || speed !== undefined) && (
          <div className="message__actions">
            {text && <ResponseCopy text={text} />}
            {speed !== undefined && <span className="message__speed">{formatSpeed(speed)} tok/s</span>}
          </div>
        )}
      </div>
    </article>
  );
});

function AgentMessage({ message, subagents }: { message: UiMessage; subagents?: SubagentAccess }) {
  const tools = message.toolCalls;
  const single = tools[0];
  return (
    <div className="message__segment" data-step-id={message.id}>
      {message.text && <Markdown text={message.text} />}
      {tools.length > 1 ? (
        <StepList calls={tools} subagents={subagents} />
      ) : single ? (
        <>
          <ToolCard call={single} />
          {single.name === "task" ? <SubagentLink call={single} subagents={subagents} /> : null}
        </>
      ) : null}
    </div>
  );
}

function SubagentLink({ call, subagents }: { call: UiToolCall; subagents?: SubagentAccess }) {
  const title = toolTarget(call);
  const childId = title ? subagents?.ids.get(title) : undefined;
  if (!childId) return null;
  return (
    <div className="step__agent-link">
      <button type="button" className="step__agent-open" onClick={() => subagents?.inspect(childId, title)}>
        Inspect subagent
      </button>
    </div>
  );
}

function ResponseCopy({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const copy = () => {
    void navigator.clipboard.writeText(text).then(
      () => {
        window.clearTimeout(timer.current);
        setCopied(true);
        timer.current = window.setTimeout(() => setCopied(false), 1600);
      },
      () => undefined,
    );
  };

  return (
    <span className="tip message__copy">
      <button
        type="button"
        className={`copy-btn message__copy-btn${copied ? " is-copied" : ""}`}
        aria-label={copied ? "Copied" : "Copy response"}
        onClick={copy}
      >
        <svg className="icon" aria-hidden="true">
          <use href={copied ? "#i-check" : "#i-copy"} />
        </svg>
      </button>
      <span className="tip__content" role="tooltip">
        {copied ? "Copied" : "Copy response"}
      </span>
    </span>
  );
}

function formatSpeed(value: number): string {
  if (value >= 10) return String(Math.round(value));
  if (value >= 1) return value.toFixed(1);
  return value.toFixed(2);
}

export function ReasoningBlock({ text, live = false }: { text: string; live?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <div className={`reasoning${open ? " is-open" : ""}`}>
      <button type="button" className="reasoning__head" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <span>Thought process</span>
        {live && <Spinner />}
        <svg className="icon icon--sm reasoning__chev" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M4.5 6.5 8 10l3.5-3.5" />
        </svg>
      </button>
      {open && <div className="reasoning__body thought-stream">{text}</div>}
    </div>
  );
}

const SYMBOL_CORNERS = [
  { x: 84.81, y: 85.57 },
  { x: 84.81, y: 371.84 },
  { x: 371.07, y: 371.84 },
  { x: 371.07, y: 85.57 },
] as const;

const SYMBOL_FILLS = ["#fee235", "#ea5324", "#3f7d3c", "#2f499e"];
const SYMBOL_SWAP_MS = 140;

export function AgentAvatar({ working = false }: { working?: boolean }) {
  return (
    <span className="tile tile--lg message__avatar" aria-hidden="true">
      {working ? (
        <AnimatedSymbol />
      ) : (
        <img className="brand-logo" src="/brand/subq-symbol.svg" alt="" width={16} height={16} />
      )}
    </span>
  );
}

function AnimatedSymbol() {
  const [fills, setFills] = useState<string[]>(SYMBOL_FILLS);
  useEffect(() => {
    const timer = window.setInterval(() => {
      setFills((prev) => {
        const next = [...prev];
        const first = Math.floor(Math.random() * next.length);
        const second = (first + 1 + Math.floor(Math.random() * (next.length - 1))) % next.length;
        const swap = next[first] ?? "";
        next[first] = next[second] ?? "";
        next[second] = swap;
        return next;
      });
    }, SYMBOL_SWAP_MS);
    return () => window.clearInterval(timer);
  }, []);
  return (
    <svg className="brand-hero" viewBox="84.81 85.57 429.39 429.4" width={16} height={16} aria-hidden="true">
      <defs>
        <filter id="subq-hero-grain" x="-10%" y="-10%" width="120%" height="120%">
          <feTurbulence type="fractalNoise" baseFrequency="0.14" numOctaves="2" stitchTiles="stitch" result="noise" />
          <feColorMatrix in="noise" type="saturate" values="0" result="mono" />
          <feComponentTransfer in="mono" result="grain">
            <feFuncA type="linear" slope="0.28" />
          </feComponentTransfer>
          <feMerge>
            <feMergeNode in="SourceGraphic" />
            <feMergeNode in="grain" />
          </feMerge>
        </filter>
      </defs>
      <g filter="url(#subq-hero-grain)">
        <rect x="227.94" y="228.7" width="143.13" height="143.13" fill="#888" />
        {SYMBOL_CORNERS.map((corner, index) => (
          <rect key={`${corner.x}-${corner.y}`} x={corner.x} y={corner.y} width="143.13" height="143.13" fill={fills[index]} />
        ))}
      </g>
    </svg>
  );
}

type Block =
  | { kind: "code"; lang: string; code: string }
  | { kind: "heading"; level: number; text: string }
  | { kind: "paragraph"; text: string }
  | { kind: "list"; ordered: boolean; items: string[] }
  | { kind: "quote"; text: string }
  | { kind: "table"; head: string[]; rows: string[][] }
  | { kind: "mermaid"; code: string }
  | { kind: "rule" };

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const cacheRef = useRef<{ prefix: string; nodes: ReactNode[] }>({ prefix: "", nodes: [] });
  const nodes = useMemo(() => {
    // During streaming only the last block changes: everything before the last
    // blank line outside a code fence is settled, so its rendered nodes are
    // reused as-is and only the tail is parsed again.
    if (!text.startsWith(cacheRef.current.prefix)) cacheRef.current = { prefix: "", nodes: [] };
    const cache = cacheRef.current;
    const boundary = stableBoundary(text);
    if (boundary > cache.prefix.length) {
      const added = parseBlocks(text.slice(cache.prefix.length, boundary));
      cacheRef.current = {
        prefix: text.slice(0, boundary),
        nodes: [...cache.nodes, ...added.map((block, index) => renderBlock(block, cache.nodes.length + index))],
      };
    }
    const settled = cacheRef.current;
    const tail = parseBlocks(text.slice(settled.prefix.length));
    return [...settled.nodes, ...tail.map((block, index) => renderBlock(block, settled.nodes.length + index))];
  }, [text]);
  return <div className="md">{nodes}</div>;
});

function stableBoundary(text: string): number {
  const lines = text.split("\n");
  let inFence = false;
  let boundary = 0;
  let offset = 0;
  for (const line of lines) {
    offset += line.length + 1;
    if (inFence) {
      if (line.startsWith("```")) inFence = false;
    } else if (/^```([\w-]*)\s*$/.test(line)) {
      inFence = true;
    } else if (line.trim() === "") {
      boundary = Math.min(offset, text.length);
    }
  }
  return boundary;
}

function parseBlocks(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  const bullet = /^\s*[-*+]\s+/;
  const numbered = /^\s*\d+[.)]\s+/;
  let index = 0;

  while (index < lines.length) {
    const line = lines[index] ?? "";
    const fence = /^```([\w-]*)\s*$/.exec(line);
    if (fence) {
      const lang = fence[1] ?? "";
      const code: string[] = [];
      index++;
      while (index < lines.length && !(lines[index] ?? "").startsWith("```")) {
        code.push(lines[index] ?? "");
        index++;
      }
      index++;
      blocks.push(lang === "mermaid" ? { kind: "mermaid", code: code.join("\n") } : { kind: "code", lang, code: code.join("\n") });
      continue;
    }
    if (!line.trim()) {
      index++;
      continue;
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line);
    if (heading) {
      blocks.push({ kind: "heading", level: (heading[1] ?? "#").length, text: heading[2] ?? "" });
      index++;
      continue;
    }
    if (line.includes("|") && isTableSeparator(lines[index + 1] ?? "")) {
      const head = splitRow(line);
      index += 2;
      const rows: string[][] = [];
      while (index < lines.length && (lines[index] ?? "").trim().includes("|")) {
        rows.push(splitRow(lines[index] ?? ""));
        index++;
      }
      blocks.push({ kind: "table", head, rows });
      continue;
    }
    if (/^\s*(---|\*\*\*|___)\s*$/.test(line)) {
      blocks.push({ kind: "rule" });
      index++;
      continue;
    }
    if (/^\s*>/.test(line)) {
      const quote: string[] = [];
      while (index < lines.length && /^\s*>/.test(lines[index] ?? "")) {
        quote.push((lines[index] ?? "").replace(/^\s*>\s?/, ""));
        index++;
      }
      blocks.push({ kind: "quote", text: quote.join("\n") });
      continue;
    }
    if (bullet.test(line) || numbered.test(line)) {
      const ordered = numbered.test(line);
      const marker = ordered ? numbered : bullet;
      const items: string[] = [];
      while (index < lines.length && marker.test(lines[index] ?? "")) {
        items.push((lines[index] ?? "").replace(marker, ""));
        index++;
      }
      blocks.push({ kind: "list", ordered, items });
      continue;
    }
    const paragraph: string[] = [];
    while (index < lines.length) {
      const current = lines[index] ?? "";
      if (
        !current.trim() ||
        /^```/.test(current) ||
        /^(#{1,4})\s+/.test(current) ||
        /^\s*>/.test(current) ||
        bullet.test(current) ||
        numbered.test(current)
      ) {
        break;
      }
      paragraph.push(current);
      index++;
    }
    if (paragraph.length > 0) blocks.push({ kind: "paragraph", text: paragraph.join("\n") });
    else index++;
  }
  return blocks;
}

function isTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("-") || !trimmed.includes("|")) return false;
  return /^\|?[\s:|-]+\|?$/.test(trimmed);
}

function splitRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|")) trimmed = trimmed.slice(0, -1);
  return trimmed.split("|").map((cell) => cell.trim());
}

function renderBlock(block: Block, index: number): ReactNode {
  switch (block.kind) {
    case "code":
      return <CodeBlock key={index} lang={block.lang} code={block.code} />;
    case "heading": {
      const Tag = `h${Math.min(block.level, 4)}` as "h1" | "h2" | "h3" | "h4";
      return <Tag key={index}>{renderInline(block.text)}</Tag>;
    }
    case "paragraph":
      return <p key={index}>{renderLines(block.text)}</p>;
    case "list":
      return block.ordered ? (
        <ol key={index}>
          {block.items.map((item, itemIndex) => (
            <li key={itemIndex}>{renderInline(item)}</li>
          ))}
        </ol>
      ) : (
        <ul key={index}>
          {block.items.map((item, itemIndex) => (
            <li key={itemIndex}>{renderInline(item)}</li>
          ))}
        </ul>
      );
    case "quote":
      return <blockquote key={index}>{renderLines(block.text)}</blockquote>;
    case "table":
      return (
        <div className="md-table-wrap" key={index}>
          <table className="md-table">
            <thead>
              <tr>
                {block.head.map((cell, cellIndex) => (
                  <th key={cellIndex}>{renderInline(cell)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {block.rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.map((cell, cellIndex) => (
                    <td key={cellIndex}>{renderInline(cell)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "mermaid":
      return <MermaidBlock key={index} code={block.code} />;
    case "rule":
      return <hr key={index} className="md-rule" />;
    default:
      return null;
  }
}

function renderLines(text: string): ReactNode[] {
  const lines = text.split("\n");
  const nodes: ReactNode[] = [];
  lines.forEach((line, index) => {
    if (index > 0) nodes.push(<br key={`br-${index}`} />);
    nodes.push(...renderInline(line));
  });
  return nodes;
}

const INLINE =
  /(`[^`\n]+`|\*\*[^*\n]+\*\*|(?<![\w])__[^_\n]+__(?![\w])|\*[^*\n]+\*|(?<![\w])_[^_\n]+_(?![\w])|\[[^\]\n]+\]\([^)\s]+\))/g;

function renderInline(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let last = 0;
  for (const match of text.matchAll(INLINE)) {
    const token = match[0];
    const start = match.index ?? 0;
    if (start > last) nodes.push(text.slice(last, start));
    const key = `${start}-${token.length}`;
    if (token.startsWith("`")) {
      nodes.push(
        <code className="code-chip" key={key}>
          {token.slice(1, -1)}
        </code>,
      );
    } else if (token.startsWith("**") || token.startsWith("__")) {
      nodes.push(<strong key={key}>{renderInline(token.slice(2, -2))}</strong>);
    } else if (token.startsWith("[")) {
      const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      nodes.push(
        <a key={key} href={link?.[2] ?? "#"} target="_blank" rel="noreferrer noopener">
          {link?.[1] ?? token}
        </a>,
      );
    } else {
      nodes.push(<em key={key}>{renderInline(token.slice(1, -1))}</em>);
    }
    last = start + token.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  return (
    <div className="code md-codeblock">
      <div className="code__head">
        <span>{lang || "code"}</span>
        <span className="grow" />
        <CopyButton text={code} />
      </div>
      <pre className="code__body">
        <code>{code}</code>
      </pre>
    </div>
  );
}
