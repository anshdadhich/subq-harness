import { z } from "zod";
import { defineTool, type ToolContext, type ToolDefinition, type ToolExecutionResult } from "./types.js";
import { extractDocument, sniffDocument } from "../documents/extract.js";

const USER_AGENT = "subq-harness/0.1";
const FETCH_TIMEOUT_MS = 30_000;
const SEARCH_TIMEOUT_MS = 20_000;
const MAX_BODY_BYTES = 5 * 1024 * 1024;
const DEFAULT_MAX_CHARS = 60_000;
const DEFAULT_RESULT_LIMIT = 5;

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  mdash: "—",
  ndash: "–",
  hellip: "…",
  lsquo: "‘",
  rsquo: "’",
  ldquo: "“",
  rdquo: "”",
  laquo: "«",
  raquo: "»",
  middot: "·",
  bull: "•",
  copy: "©",
  reg: "®",
  trade: "™",
  times: "×",
  divide: "÷",
  deg: "°",
  euro: "€",
  pound: "£",
  yen: "¥",
  cent: "¢",
  sect: "§",
  para: "¶",
  dagger: "†",
  Dagger: "‡",
  permil: "‰",
  lsaquo: "‹",
  rsaquo: "›",
  ensp: " ",
  emsp: " ",
  thinsp: " ",
  zwnj: "",
  zwj: "",
  shy: "",
};

interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

function combinedSignal(ctx: ToolContext, timeoutMs: number): AbortSignal {
  return AbortSignal.any([ctx.signal, AbortSignal.timeout(timeoutMs)]);
}

function reasonName(reason: unknown): string | undefined {
  if (typeof reason !== "object" || reason === null || !("name" in reason)) return undefined;
  const name = (reason as { name?: unknown }).name;
  return typeof name === "string" ? name : undefined;
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    const cause = error.cause;
    if (cause instanceof Error && cause.message && cause.message !== error.message) {
      return `${error.message}: ${cause.message}`;
    }
    return error.message;
  }
  return String(error);
}

function failureResult(
  ctx: ToolContext,
  signal: AbortSignal,
  timeoutMs: number,
  error: unknown,
  action: string,
): ToolExecutionResult {
  if (ctx.signal.aborted) return { output: `${action} cancelled.`, isError: true };
  if (reasonName(signal.reason) === "TimeoutError" || reasonName(error) === "TimeoutError") {
    return { output: `${action} timed out after ${Math.round(timeoutMs / 1000)}s.`, isError: true };
  }
  return { output: `${action} failed: ${errorMessage(error)}`, isError: true };
}

function createDecoder(contentType: string) {
  const charset = /charset\s*=\s*"?([^";\s]+)/i.exec(contentType)?.[1];
  if (charset) {
    try {
      return new TextDecoder(charset);
    } catch {
      return new TextDecoder();
    }
  }
  return new TextDecoder();
}

async function readBody(response: Response): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  const body = response.body;
  if (!body) return { bytes: new Uint8Array(), truncated: false };
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let truncated = false;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      const remaining = MAX_BODY_BYTES - total;
      if (value.byteLength > remaining) {
        if (remaining > 0) chunks.push(value.subarray(0, remaining));
        truncated = true;
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return { bytes: Buffer.concat(chunks), truncated };
}

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]*);/g, (match, body: string) => {
    if (body.startsWith("#")) {
      const hex = body.charAt(1).toLowerCase() === "x";
      const code = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
    }
    return NAMED_ENTITIES[body] ?? NAMED_ENTITIES[body.toLowerCase()] ?? match;
  });
}

function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function stripMarkup(html: string): string {
  return collapseWhitespace(html.replace(/<[^>]*>/g, " "));
}

function plainText(html: string): string {
  return collapseWhitespace(decodeEntities(html.replace(/<[^>]*>/g, " ")));
}

function collapseLines(text: string): string {
  const lines = text.split("\n").map((line) => line.replace(/\s+/g, " ").trim());
  const out: string[] = [];
  for (const line of lines) {
    if (line === "") {
      if (out.length > 0 && out[out.length - 1] !== "") out.push("");
    } else {
      out.push(line);
    }
  }
  while (out.length > 0 && out[out.length - 1] === "") out.pop();
  return out.join("\n");
}

function attributeValue(attrs: string, name: string): string | undefined {
  const match = attrs.match(new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, "i"));
  if (!match) return undefined;
  return match[1] ?? match[2] ?? match[3];
}

function resolveLink(href: string, baseUrl: string): string | undefined {
  const trimmed = href.trim();
  if (!trimmed || trimmed.startsWith("#") || /^javascript:/i.test(trimmed)) return undefined;
  try {
    return new URL(trimmed, baseUrl).toString();
  } catch {
    return trimmed;
  }
}

function replaceLinks(html: string, baseUrl: string): string {
  return html.replace(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi, (_match, attrs: string, inner: string) => {
    const label = stripMarkup(inner);
    const href = attributeValue(attrs, "href");
    const url = href ? resolveLink(href, baseUrl) : undefined;
    if (!url) return label;
    if (!label) return "";
    if (label === url || label.includes(url)) return label;
    return `${label} (${url})`;
  });
}

function pickContent(html: string): string {
  const blocks = [...html.matchAll(/<(main|article)\b[^>]*>([\s\S]*?)<\/\1\s*>/gi)];
  if (blocks.length === 0) return html;
  const mains = blocks.filter((block) => (block[1] ?? "").toLowerCase() === "main");
  const pool = mains.length > 0 ? mains : blocks;
  let best = "";
  for (const block of pool) {
    const inner = block[2] ?? "";
    if (inner.length > best.length) best = inner;
  }
  return best.trim().length > 0 ? best : html;
}

function htmlToText(html: string, baseUrl: string): string {
  const source = html.replace(/<!--[\s\S]*?-->/g, " ");
  const title = plainText(/<title\b[^>]*>([\s\S]*?)<\/title\s*>/i.exec(source)?.[1] ?? "");
  let content = pickContent(source);
  content = content
    .replace(/<head\b[^>]*>[\s\S]*?<\/head\s*>/gi, " ")
    .replace(/<(script|style|noscript|svg|iframe|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, " ")
    .replace(/<\/?(?:script|style|noscript|svg|iframe|template|head)\b[^>]*>/gi, " ");
  content = replaceLinks(content, baseUrl);
  content = content
    .replace(/<br\b[^>]*\/?>/gi, "\n")
    .replace(/<\/?h[1-6]\b[^>]*>/gi, "\n")
    .replace(
      /<\/?(?:p|div|section|article|header|footer|nav|aside|blockquote|pre|table|thead|tbody|tfoot|tr|ul|ol|dl|dt|dd|figure|figcaption|form|fieldset|address)\b[^>]*>/gi,
      "\n",
    )
    .replace(/<li\b[^>]*>/gi, "\n")
    .replace(/<\/li\s*>/gi, "")
    .replace(/<hr\b[^>]*\/?>/gi, "\n")
    .replace(/<\/?(?:td|th)\b[^>]*>/gi, " ");
  content = content.replace(/<[!/]?[a-zA-Z][^>]*>/g, " ");
  const text = collapseLines(decodeEntities(content));
  if (!title || text.toLowerCase().startsWith(title.toLowerCase())) return text;
  return text ? `${title}\n\n${text}` : title;
}

function isTextualMime(mime: string): boolean {
  if (mime === "" || mime.startsWith("text/")) return true;
  return (
    mime === "application/json" ||
    mime === "application/xml" ||
    mime === "application/javascript" ||
    mime === "application/x-javascript" ||
    mime === "application/ecmascript" ||
    mime.endsWith("+json") ||
    mime.endsWith("+xml")
  );
}

function clampText(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false };
  return {
    text: `${text.slice(0, maxChars)}\n\n[… ${text.length - maxChars} characters truncated …]`,
    truncated: true,
  };
}

function unwrapDdgUrl(href: string): string {
  const fixed = href.startsWith("//") ? `https:${href}` : href;
  try {
    const url = new URL(fixed, "https://duckduckgo.com/");
    const target = url.searchParams.get("uddg");
    return target ? target : url.toString();
  } catch {
    return href;
  }
}

function parseHtmlResults(html: string): SearchResult[] {
  const results: SearchResult[] = [];
  for (const anchor of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi)) {
    const attrs = anchor[1] ?? "";
    const className = attributeValue(attrs, "class") ?? "";
    if (/\bresult__snippet\b/.test(className)) {
      const last = results[results.length - 1];
      if (last && !last.snippet) last.snippet = plainText(anchor[2] ?? "");
      continue;
    }
    if (!/\bresult__a\b/.test(className)) continue;
    const href = attributeValue(attrs, "href");
    const url = href ? unwrapDdgUrl(href) : "";
    if (!url) continue;
    results.push({ title: plainText(anchor[2] ?? ""), url, snippet: "" });
  }
  return results;
}

function parseLiteResults(html: string): SearchResult[] {
  const results: SearchResult[] = [];
  for (const row of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi)) {
    const cell = row[1] ?? "";
    if (/class\s*=\s*"[^"]*result-link[^"]*"/i.test(cell)) {
      const link = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/i.exec(cell);
      if (!link) continue;
      const url = unwrapDdgUrl(attributeValue(link[1] ?? "", "href") ?? "");
      if (!url) continue;
      results.push({ title: plainText(link[2] ?? ""), url, snippet: "" });
    } else if (/class\s*=\s*"[^"]*result-snippet[^"]*"/i.test(cell)) {
      const last = results[results.length - 1];
      if (last && !last.snippet) last.snippet = plainText(cell);
    }
  }
  return results;
}

function finalizeResults(results: SearchResult[], limit: number): SearchResult[] {
  const seen = new Set<string>();
  const out: SearchResult[] = [];
  for (const result of results) {
    if (!/^https?:\/\//i.test(result.url)) continue;
    if (/^https?:\/\/duckduckgo\.com\/y\.js/i.test(result.url)) continue;
    if (seen.has(result.url)) continue;
    seen.add(result.url);
    out.push({ ...result, title: result.title || result.url });
    if (out.length >= limit) break;
  }
  return out;
}

function formatResults(results: SearchResult[]): string {
  return results
    .map((result, index) => {
      const lines = [`${index + 1}. ${result.title}`, `   ${result.url}`];
      if (result.snippet) lines.push(`   ${result.snippet}`);
      return lines.join("\n");
    })
    .join("\n\n");
}

const webFetchInput = z.object({
  url: z.string().url().describe("Absolute http(s) URL to fetch."),
  max_chars: z
    .number()
    .int()
    .min(1000)
    .max(200000)
    .optional()
    .describe("Maximum characters of extracted text to return (1000-200000); defaults to 60000."),
});

type WebFetchInput = z.infer<typeof webFetchInput>;

export const webFetchTool = defineTool({
  name: "web_fetch",
  description:
    "Fetch a URL over HTTP(S) and return its content. HTML is converted to readable text (scripts, styles and boilerplate removed, main/article content preferred, links kept as text (url)); JSON, Markdown and plain text are returned as-is; PDF responses are extracted to text. Follows redirects, has a 30s timeout, reads at most 5 MB and truncates output to max_chars.",
  schema: webFetchInput,
  concurrencySafe: true,
  searchHint: "fetch a web page or URL and read its content",
  execute: async (input: WebFetchInput, ctx: ToolContext): Promise<ToolExecutionResult> => {
    const maxChars = input.max_chars ?? DEFAULT_MAX_CHARS;
    let target: URL;
    try {
      target = new URL(input.url);
    } catch {
      return { output: `Invalid URL: ${input.url}`, isError: true };
    }
    if (target.protocol !== "http:" && target.protocol !== "https:") {
      return { output: `Unsupported URL scheme "${target.protocol}"; only http and https are supported.`, isError: true };
    }

    const signal = combinedSignal(ctx, FETCH_TIMEOUT_MS);
    try {
      const response = await fetch(target.toString(), {
        signal,
        redirect: "follow",
        headers: {
          "user-agent": USER_AGENT,
          accept: "text/html,application/xhtml+xml,application/json;q=0.9,text/plain;q=0.9,text/markdown;q=0.9,application/pdf;q=0.8,*/*;q=0.8",
        },
      });
      const { bytes, truncated: bodyTruncated } = await readBody(response);
      const contentType = response.headers.get("content-type") ?? "";
      const mime = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
      const statusLine = `HTTP ${response.status}${response.statusText ? ` ${response.statusText}` : ""} · ${contentType || "unknown content type"}`;
      const raw = createDecoder(contentType).decode(bytes);
      const isHtml =
        mime === "text/html" || mime === "application/xhtml+xml" || (mime === "" && /^\s*(?:<!doctype html|<html)/i.test(raw));

      let content: string;
      if (mime === "application/pdf" || sniffDocument(bytes) === "pdf") {
        const document = await extractDocument(bytes);
        if (!document) {
          return {
            output: `${statusLine}\n\nCould not extract text from this PDF.`,
            isError: true,
          };
        }
        content = `[${document.kind}${document.pages ? ` · ${document.pages} pages` : ""}]\n\n${document.text}`;
      } else if (isHtml) {
        content = htmlToText(raw, response.url || target.toString());
      } else if (isTextualMime(mime)) {
        content = raw;
      } else {
        return {
          output: `${statusLine}\n\nUnsupported content type; web_fetch only reads HTML, JSON, XML, Markdown, plain text and PDF responses.`,
          isError: true,
        };
      }

      const { text: shown, truncated } = clampText(content.trim(), maxChars);
      const notes: string[] = [];
      if (bodyTruncated) notes.push("body capped at 5 MB");
      if (truncated) notes.push(`output capped at ${maxChars} characters`);
      const prefix = notes.length > 0 ? `${statusLine} · ${notes.join(" · ")}` : statusLine;
      return {
        output: `${prefix}\n\n${shown || "(empty response body)"}`,
        isError: !response.ok,
        meta: { status: response.status, contentType, url: response.url, truncated: truncated || bodyTruncated },
      };
    } catch (error) {
      return failureResult(ctx, signal, FETCH_TIMEOUT_MS, error, "Fetch");
    }
  },
});

const webSearchInput = z.object({
  query: z.string().min(1).describe("Search query."),
  limit: z.number().int().min(1).max(10).optional().describe("Maximum number of results to return (1-10); defaults to 5."),
});

type WebSearchInput = z.infer<typeof webSearchInput>;

export const webSearchTool = defineTool({
  name: "web_search",
  description:
    "Search the web with DuckDuckGo and return numbered results with title, URL and snippet. Tries the HTML endpoint first, then the lite endpoint. Use web_fetch to read a result page in full.",
  schema: webSearchInput,
  concurrencySafe: true,
  searchHint: "search the web for pages matching a query",
  execute: async (input: WebSearchInput, ctx: ToolContext): Promise<ToolExecutionResult> => {
    const query = input.query.trim();
    const limit = input.limit ?? DEFAULT_RESULT_LIMIT;
    const encoded = encodeURIComponent(query);
    const targets: Array<{ host: string; url: string; parse: (html: string) => SearchResult[] }> = [
      { host: "html.duckduckgo.com", url: `https://html.duckduckgo.com/html/?q=${encoded}`, parse: parseHtmlResults },
      { host: "lite.duckduckgo.com", url: `https://lite.duckduckgo.com/lite/?q=${encoded}`, parse: parseLiteResults },
    ];
    const problems: string[] = [];

    for (const target of targets) {
      const signal = combinedSignal(ctx, SEARCH_TIMEOUT_MS);
      try {
        const response = await fetch(target.url, {
          signal,
          redirect: "follow",
          headers: {
            "user-agent": USER_AGENT,
            accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          },
        });
        const { bytes } = await readBody(response);
        if (!response.ok) {
          problems.push(`${target.host} returned HTTP ${response.status}`);
          continue;
        }
        const text = createDecoder("text/html").decode(bytes);
        const results = finalizeResults(target.parse(text), limit);
        if (results.length === 0) {
          problems.push(`${target.host} returned no parseable results`);
          continue;
        }
        return { output: formatResults(results), meta: { count: results.length, source: target.host } };
      } catch (error) {
        if (ctx.signal.aborted) return { output: "Web search cancelled.", isError: true };
        if (reasonName(signal.reason) === "TimeoutError" || reasonName(error) === "TimeoutError") {
          problems.push(`${target.host} timed out after ${Math.round(SEARCH_TIMEOUT_MS / 1000)}s`);
        } else {
          problems.push(`${target.host}: ${errorMessage(error)}`);
        }
      }
    }

    return {
      output: `Web search failed: ${problems.join("; ")}. Try web_fetch on a known URL, for example https://duckduckgo.com/?q=${encoded}.`,
      isError: true,
    };
  },
});

export const webTools: ToolDefinition[] = [webFetchTool, webSearchTool];
