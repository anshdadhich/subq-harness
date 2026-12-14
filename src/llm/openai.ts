import type { ChatMessage, ChatRequest, LlmProvider, LlmStreamEvent, ModelListing, ToolSpec, Usage } from "./types.js";

export interface OpenAiProviderOptions {
  baseUrl: string;
  apiKey: string;
  headers?: Record<string, string>;
  fetchImpl?: typeof fetch;
  idleTimeoutMs?: number;
  userAgent?: string;
}

interface WireToolCall {
  index: number;
  id?: string;
  type?: string;
  function?: { name?: string; arguments?: string };
}

interface WireModel {
  id?: string;
  name?: string;
  owned_by?: string;
  context_length?: number;
  context_window?: number;
  max_context_length?: number;
  max_model_len?: number;
  max_input_tokens?: number;
  top_provider?: { context_length?: number };
}

export class OpenAiCompatibleProvider implements LlmProvider {
  readonly name = "subq";
  private readonly options: OpenAiProviderOptions;

  constructor(options: OpenAiProviderOptions) {
    this.options = { idleTimeoutMs: 300_000, ...options };
  }

  async listModels(): Promise<ModelListing[]> {
    const fetchImpl = this.options.fetchImpl ?? fetch;
    const response = await fetchImpl(`${this.options.baseUrl}/models`, {
      headers: this.headers(),
    });
    if (!response.ok) throw new Error(`Model listing failed: HTTP ${response.status}`);
    const body = (await response.json()) as { data?: WireModel[] };
    const listings: ModelListing[] = [];
    for (const entry of body.data ?? []) {
      if (!entry.id) continue;
      const contextWindow = modelContextWindow(entry);
      listings.push({
        id: entry.id,
        ...(entry.name ? { name: entry.name } : {}),
        ...(entry.owned_by ? { ownedBy: entry.owned_by } : {}),
        ...(contextWindow !== undefined ? { contextWindow } : {}),
      });
    }
    return listings;
  }

  async *stream(request: ChatRequest, signal?: AbortSignal): AsyncGenerator<LlmStreamEvent, void, void> {
    const fetchImpl = this.options.fetchImpl ?? fetch;
    const controller = new AbortController();
    const onAbort = () => controller.abort(signal?.reason);
    signal?.addEventListener("abort", onAbort, { once: true });
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    const idleTimeout = this.options.idleTimeoutMs ?? 300_000;
    const armIdle = () => {
      if (idleTimer !== undefined) clearTimeout(idleTimer);
      idleTimer = setTimeout(() => controller.abort(new Error("stream-idle-timeout")), idleTimeout);
    };

    try {
      armIdle();
      const response = await fetchImpl(`${this.options.baseUrl}/chat/completions`, {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify(this.wireBody(request)),
        signal: controller.signal,
      });

      if (!response.ok) {
        const body = await response.text().catch(() => "");
        const retryAfterMs = parseRetryAfter(response.headers.get("retry-after"));
        yield {
          type: "error",
          message: `HTTP ${response.status}: ${extractError(body)}`,
          retryable: response.status === 429 || response.status >= 500,
          status: response.status,
          ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
        };
        return;
      }
      const body = response.body;
      if (!body) {
        yield { type: "error", message: "Response had no body", retryable: true };
        return;
      }

      reader = body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      let finishReason: string | undefined;
      let usage: Usage | undefined;
      const toolIndexes = new Map<number, { id?: string; name?: string }>();

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        armIdle();
        buffer += decoder.decode(value, { stream: true });
        while (true) {
          const boundary = findBoundary(buffer);
          if (boundary === -1) break;
          const block = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + (buffer[boundary] === "\r" ? 4 : 2));
          const payload = parseSseBlock(block);
          if (payload === undefined) continue;
          if (payload === "[DONE]") {
            if (usage) yield { type: "usage", usage };
            yield { type: "done", stopReason: mapFinishReason(finishReason) };
            return;
          }
          let chunk: Record<string, any>;
          try {
            chunk = JSON.parse(payload) as Record<string, any>;
          } catch {
            continue;
          }
          if (chunk.error) {
            yield {
              type: "error",
              message: String(chunk.error.message ?? "Provider error"),
              retryable: true,
            };
            return;
          }
          if (chunk.usage) usage = mapUsage(chunk.usage);
          const choice = chunk.choices?.[0];
          if (!choice) continue;
          const delta = choice.delta ?? {};
          if (typeof delta.content === "string" && delta.content.length > 0) {
            yield { type: "text-delta", text: delta.content };
          }
          const reasoning = delta.reasoning_content ?? delta.reasoning;
          if (typeof reasoning === "string" && reasoning.length > 0) {
            yield { type: "reasoning-delta", text: reasoning };
          }
          const toolCalls = (delta.tool_calls ?? []) as WireToolCall[];
          for (const call of toolCalls) {
            const known = toolIndexes.get(call.index) ?? {};
            if (call.id) known.id = call.id;
            if (call.function?.name) known.name = call.function.name;
            toolIndexes.set(call.index, known);
            yield {
              type: "tool-call-delta",
              index: call.index,
              ...(call.id ? { id: call.id } : {}),
              ...(call.function?.name ? { name: call.function.name } : {}),
              ...(call.function?.arguments ? { argumentsDelta: call.function.arguments } : {}),
            };
          }
          if (choice.finish_reason) finishReason = String(choice.finish_reason);
        }
      }

      if (usage) yield { type: "usage", usage };
      yield { type: "done", stopReason: mapFinishReason(finishReason) };
    } catch (error) {
      if (signal?.aborted) {
        yield { type: "error", message: "Request aborted", retryable: false };
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      const idle = message === "stream-idle-timeout";
      yield {
        type: "error",
        message: idle ? `Stream idle for ${Math.round(idleTimeout / 1000)}s` : message,
        retryable: true,
      };
    } finally {
      if (idleTimer !== undefined) clearTimeout(idleTimer);
      signal?.removeEventListener("abort", onAbort);
      await reader?.cancel().catch(() => undefined);
    }
  }

  private headers(): Record<string, string> {
    return {
      "content-type": "application/json",
      authorization: `Bearer ${this.options.apiKey}`,
      "user-agent": this.options.userAgent ?? "subq-harness/0.1",
      ...this.options.headers,
    };
  }

  private wireBody(request: ChatRequest): Record<string, unknown> {
    return {
      model: request.model,
      messages: request.messages.map(toWireMessage),
      stream: true,
      stream_options: { include_usage: true },
      ...(request.tools && request.tools.length > 0
        ? {
            tools: request.tools.map((tool: ToolSpec) => ({
              type: "function",
              function: { name: tool.name, description: tool.description, parameters: tool.parameters },
            })),
            tool_choice: request.toolChoice ?? "auto",
            parallel_tool_calls: request.parallelToolCalls ?? true,
          }
        : {}),
      ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
      ...(request.maxTokens !== undefined ? { max_tokens: request.maxTokens } : {}),
      ...(request.reasoningEffort ? { reasoning_effort: request.reasoningEffort } : {}),
    };
  }
}

function toWireMessage(message: ChatMessage): Record<string, unknown> {
  if (message.role === "assistant") {
    return {
      role: "assistant",
      content: message.content || null,
      ...(message.toolCalls && message.toolCalls.length > 0
        ? {
            tool_calls: message.toolCalls.map((call) => ({
              id: call.id,
              type: "function",
              function: { name: call.name, arguments: call.arguments },
            })),
          }
        : {}),
    };
  }
  if (message.role === "tool") {
    return {
      role: "tool",
      tool_call_id: message.toolCallId,
      content: message.content,
    };
  }
  return {
    role: message.role,
    content:
      message.parts && message.parts.length > 0
        ? [
            ...(message.content ? [{ type: "text", text: message.content }] : []),
            ...message.parts,
          ]
        : message.content,
  };
}

function mapUsage(raw: Record<string, any>): Usage {
  const prompt = Number(raw.prompt_tokens ?? 0);
  const cached = Number(raw.prompt_tokens_details?.cached_tokens ?? 0);
  return {
    inputTokens: Math.max(0, prompt - cached),
    cachedTokens: cached,
    outputTokens: Number(raw.completion_tokens ?? 0),
    ...(raw.completion_tokens_details?.reasoning_tokens !== undefined
      ? { reasoningTokens: Number(raw.completion_tokens_details.reasoning_tokens) }
      : {}),
  };
}

function mapFinishReason(reason: string | undefined): string {
  switch (reason) {
    case "tool_calls":
    case "function_call":
      return "tool-calls";
    case "length":
      return "max-tokens";
    case "content_filter":
      return "content-filter";
    case undefined:
      return "stop";
    default:
      return reason;
  }
}

function modelContextWindow(entry: WireModel): number | undefined {
  const candidates = [
    entry.context_length,
    entry.context_window,
    entry.max_context_length,
    entry.max_model_len,
    entry.max_input_tokens,
    entry.top_provider?.context_length,
  ];
  for (const value of candidates) {
    if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
  }
  return undefined;
}

function extractError(body: string): string {
  try {
    const parsed = JSON.parse(body) as { error?: { message?: string } | string; message?: string };
    if (typeof parsed.error === "string") return parsed.error;
    if (parsed.error?.message) return parsed.error.message;
    if (parsed.message) return parsed.message;
  } catch {
    // Body is not JSON; fall through to its text.
  }
  return body.slice(0, 400) || "Unknown error";
}

function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : undefined;
}

function findBoundary(buffer: string): number {
  const lf = buffer.indexOf("\n\n");
  const crlf = buffer.indexOf("\r\n\r\n");
  if (lf === -1) return crlf;
  if (crlf === -1) return lf;
  return Math.min(lf, crlf);
}

function parseSseBlock(block: string): string | undefined {
  const data = block
    .split(/\r?\n/)
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5).trimStart())
    .join("\n");
  return data.length > 0 ? data : undefined;
}
