import type { HarnessConfig } from "../core/config.js";
import type { Session } from "../core/session.js";
import type { ChatMessage, LlmProvider } from "../llm/types.js";
import { deriveModelEntries } from "../core/projection.js";
import { estimateMessageTokens } from "../llm/tokens.js";
import { StreamAssembler } from "./stream.js";

export interface CompactionDeps {
  config: HarnessConfig;
  llm: LlmProvider;
}

export interface ContextBudget {
  window: number;
  reserveTokens: number;
  inputLimit: number;
  triggerTokens: number;
  keepRecentTokens: number;
}

export function computeContextBudget(config: HarnessConfig): ContextBudget {
  const window = config.contextWindow;
  const reserveTokens = Math.min(config.maxOutputTokens, Math.floor(window / 4));
  const inputLimit = Math.max(
    8_000,
    Math.min(Math.floor(window * 0.95), window - 16_384, window - reserveTokens - 2_048),
  );
  const triggerTokens = Math.max(
    4_000,
    Math.min(inputLimit, Math.floor((window - reserveTokens) * config.compactionTrigger)),
  );
  const keepRecentTokens = Math.min(20_000, Math.max(2_000, Math.floor(window * 0.1)));
  return { window, reserveTokens, inputLimit, triggerTokens, keepRecentTokens };
}

export function shouldCompact(config: HarnessConfig, totalTokens: number): boolean {
  return totalTokens >= computeContextBudget(config).triggerTokens;
}

const SUMMARY_SECTIONS = [
  "Goal",
  "Constraints & Preferences",
  "Completed Work",
  "Current State",
  "Blockers",
  "Key Decisions",
  "Pending User Asks",
  "Critical Context & Relevant Files",
];

const SUMMARY_SYSTEM = `You compact an agent conversation so work can continue in a smaller context. You are not answering the conversation; you are writing a handoff.

Write exactly these Markdown sections, in this order, omitting a section only if it is truly empty:
${SUMMARY_SECTIONS.map((section) => `## ${section}`).join("\n")}

Rules:
- Summarize only what the user and the assistant said and did. Do not restate project instructions, AGENTS.md, environment details, or the tool catalog: the next agent receives current versions of those separately.
- Preserve exact file paths, symbols, commands, error strings, URLs, versions and numbers.
- Record approaches that failed and why, so they are not retried.
- Carry forward only unanswered user questions, using their exact wording.
- Preserve workflow state: uncommitted, committed, pushed, merged.
- Never mention the summary process or that context was compacted.
- Do not invent facts. If something is unknown, say so.
- Be dense: no pleasantries, no repetition. Aim for under 1500 words.`;

export async function compactNow(
  deps: CompactionDeps,
  session: Session,
  signal: AbortSignal,
  options: { manual?: boolean } = {},
): Promise<boolean> {
  const { entries, summary: previousSummary } = deriveModelEntries(session.all);
  if (entries.length < 4) return false;

  const budget = computeContextBudget(deps.config);
  let cut = entries.length;
  let tailTokens = 0;
  while (cut > 0) {
    const entry = entries[cut - 1];
    if (!entry) break;
    tailTokens += estimateMessageTokens(entry.message);
    if (tailTokens >= budget.keepRecentTokens) break;
    cut--;
  }
  while (cut > 0 && entries[cut]?.message.role !== "user") cut--;
  if (cut <= 0 || cut >= entries.length) return false;

  const toSummarize = entries.slice(0, cut).map((entry) => entry.message);
  const replacedThroughSeq = entries[cut - 1]?.seq ?? 0;
  const beforeTokens = entries.reduce((total, entry) => total + estimateMessageTokens(entry.message), 0);

  const model = deps.config.compactionModel ?? deps.config.model;
  const summary = await summarizeInChunks(deps, model, toSummarize, previousSummary, budget, signal);
  if (!summary || summary.trim().length < 40) return false;

  const afterTokens =
    estimateMessageTokens({ role: "system", content: summary }) +
    entries.slice(cut).reduce((total, entry) => total + estimateMessageTokens(entry.message), 0);

  if (!options.manual && afterTokens >= beforeTokens) return false;

  session.append("compaction", {
    summary,
    replacedThroughSeq,
    beforeTokens,
    afterTokens,
    model,
    replacedMessages: cut,
  });
  return true;
}

async function summarizeInChunks(
  deps: CompactionDeps,
  model: string,
  messages: ChatMessage[],
  previousSummary: string | undefined,
  budget: ContextBudget,
  signal: AbortSignal,
): Promise<string | undefined> {
  const chunkBudget = Math.max(8_000, Math.min(Math.floor(budget.window * 0.45), 200_000));
  const chunks: ChatMessage[][] = [];
  let current: ChatMessage[] = [];
  let currentTokens = 0;
  for (const message of messages) {
    const tokens = estimateMessageTokens(message);
    if (current.length > 0 && currentTokens + tokens > chunkBudget) {
      chunks.push(current);
      current = [];
      currentTokens = 0;
    }
    current.push(message);
    currentTokens += tokens;
  }
  if (current.length > 0) chunks.push(current);

  let running = previousSummary ? `Summary of even earlier conversation:\n${previousSummary}` : "";
  for (const chunk of chunks) {
    if (signal.aborted) return undefined;
    const assembler = new StreamAssembler();
    const request: ChatMessage[] = [
      { role: "system", content: SUMMARY_SYSTEM },
      {
        role: "user",
        content: [
          ...(running ? [`<previous_summary>\n${running}\n</previous_summary>`, ""] : []),
          "<conversation>",
          renderConversation(chunk),
          "</conversation>",
          "",
          "Merge the previous summary (if any) with this conversation segment and write the complete handoff summary now.",
        ].join("\n"),
      },
    ];
    try {
      for await (const event of deps.llm.stream(
        { model, messages: request, maxTokens: Math.min(8_000, budget.reserveTokens) },
        signal,
      )) {
        assembler.push(event);
      }
    } catch {
      return running || undefined;
    }
    const assembled = assembler.assemble();
    if (assembled.text.trim()) running = assembled.text.trim();
  }
  return running;
}

function renderConversation(messages: ChatMessage[]): string {
  const parts: string[] = [];
  for (const message of messages) {
    if (message.role === "user") {
      parts.push(`### User\n${message.content}`);
    } else if (message.role === "assistant") {
      const calls = (message.toolCalls ?? [])
        .map((call) => `  - ${call.name}(${clip(call.arguments, 600)})`)
        .join("\n");
      parts.push(`### Assistant\n${message.content || "(no text)"}${calls ? `\nTool calls:\n${calls}` : ""}`);
    } else if (message.role === "tool") {
      parts.push(`### Tool result · ${message.name ?? "tool"}\n${clip(message.content, 4_000)}`);
    } else {
      parts.push(`### System\n${clip(message.content, 2_000)}`);
    }
  }
  return parts.join("\n\n");
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n[… ${text.length - max} chars omitted]`;
}
