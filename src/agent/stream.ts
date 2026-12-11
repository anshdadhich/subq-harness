import type { LlmStreamEvent, ToolCall, Usage } from "../llm/types.js";

export interface AssembledAssistant {
  text: string;
  reasoning: string;
  toolCalls: ToolCall[];
  usage?: Usage;
  stopReason: string;
  firstTokenMs?: number;
}

interface PendingToolCall {
  id: string;
  name: string;
  arguments: string;
}

export class StreamAssembler {
  private text = "";
  private reasoning = "";
  private usage: Usage | undefined;
  private stopReason = "stop";
  private readonly calls = new Map<number, PendingToolCall>();

  push(event: LlmStreamEvent): void {
    switch (event.type) {
      case "text-delta":
        this.text += event.text;
        break;
      case "reasoning-delta":
        this.reasoning += event.text;
        break;
      case "tool-call-delta": {
        const pending = this.calls.get(event.index) ?? { id: "", name: "", arguments: "" };
        if (event.id) pending.id = event.id;
        if (event.name) pending.name += event.name;
        if (event.argumentsDelta) pending.arguments += event.argumentsDelta;
        this.calls.set(event.index, pending);
        break;
      }
      case "usage":
        this.usage = event.usage;
        break;
      case "done":
        this.stopReason = event.stopReason;
        break;
      case "error":
        break;
    }
  }

  get hasContent(): boolean {
    return this.text.length > 0 || this.calls.size > 0;
  }

  assemble(): AssembledAssistant {
    const toolCalls: ToolCall[] = [];
    for (const [index, call] of [...this.calls.entries()].sort((a, b) => a[0] - b[0])) {
      toolCalls.push({
        id: call.id || `call_${index}`,
        name: call.name,
        arguments: call.arguments || "{}",
      });
    }
    return {
      text: this.text,
      reasoning: this.reasoning,
      toolCalls,
      stopReason: this.stopReason,
      ...(this.usage ? { usage: this.usage } : {}),
    };
  }
}
