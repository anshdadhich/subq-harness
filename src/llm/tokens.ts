import type { ChatMessage, ToolSpec } from "./types.js";
import { estimateTokens } from "../shared/text.js";

const MESSAGE_OVERHEAD = 4;
const TOOL_OVERHEAD = 8;

export function estimateMessageTokens(message: ChatMessage): number {
  let tokens = MESSAGE_OVERHEAD + estimateTokens(message.content);
  if (message.reasoning) tokens += estimateTokens(message.reasoning);
  for (const call of message.toolCalls ?? []) {
    tokens += estimateTokens(call.name) + estimateTokens(call.arguments) + 8;
  }
  return tokens;
}

export function estimateMessagesTokens(messages: readonly ChatMessage[]): number {
  let total = 0;
  for (const message of messages) total += estimateMessageTokens(message);
  return total;
}

export function estimateToolTokens(tools: readonly ToolSpec[]): number {
  let total = 0;
  for (const tool of tools) {
    total += TOOL_OVERHEAD + estimateTokens(tool.name) + estimateTokens(tool.description) + estimateTokens(JSON.stringify(tool.parameters));
  }
  return total;
}

export function estimateRequestTokens(system: string, messages: readonly ChatMessage[], tools: readonly ToolSpec[]): number {
  return estimateTokens(system) + estimateMessagesTokens(messages) + estimateToolTokens(tools);
}
