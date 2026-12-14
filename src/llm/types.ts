export type JsonSchema = Record<string, unknown>;

export type ChatRole = "system" | "user" | "assistant" | "tool";

export interface ToolCall {
  id: string;
  name: string;
  arguments: string;
}

export type ChatContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } };

export interface ChatMessage {
  role: ChatRole;
  content: string;
  /** Extra multimodal parts (images) sent alongside the text content. */
  parts?: ChatContentPart[];
  toolCalls?: ToolCall[];
  toolCallId?: string;
  name?: string;
  reasoning?: string;
}

export interface ToolSpec {
  name: string;
  description: string;
  parameters: JsonSchema;
}

export interface Usage {
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  reasoningTokens?: number;
  costUsd?: number;
}

export interface ChatRequest {
  model: string;
  messages: ChatMessage[];
  tools?: ToolSpec[];
  toolChoice?: "auto" | "none";
  temperature?: number;
  maxTokens?: number;
  reasoningEffort?: string;
  parallelToolCalls?: boolean;
  metadata?: Record<string, unknown>;
}

export type LlmStreamEvent =
  | { type: "text-delta"; text: string }
  | { type: "reasoning-delta"; text: string }
  | { type: "tool-call-delta"; index: number; id?: string; name?: string; argumentsDelta?: string }
  | { type: "usage"; usage: Usage }
  | { type: "done"; stopReason: string }
  | { type: "error"; message: string; retryable: boolean; status?: number; retryAfterMs?: number };

export interface ModelListing {
  id: string;
  name?: string;
  ownedBy?: string;
  contextWindow?: number;
}

export interface LlmProvider {
  readonly name: string;
  stream(request: ChatRequest, signal?: AbortSignal): AsyncGenerator<LlmStreamEvent, void, void>;
  listModels?(): Promise<ModelListing[]>;
}

export interface AssistantTurn {
  text: string;
  reasoning?: string;
  toolCalls: ToolCall[];
  usage?: Usage;
  stopReason: string;
}

export function emptyUsage(): Usage {
  return { inputTokens: 0, cachedTokens: 0, outputTokens: 0 };
}

export function addUsage(a: Usage, b: Usage): Usage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    cachedTokens: a.cachedTokens + b.cachedTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    reasoningTokens: (a.reasoningTokens ?? 0) + (b.reasoningTokens ?? 0),
    costUsd: (a.costUsd ?? 0) + (b.costUsd ?? 0),
  };
}
