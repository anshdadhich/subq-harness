import type { ZodType } from "zod";
import type { ChatContentPart, JsonSchema } from "../llm/types.js";
import type { FileChangeRecord, TodoItem } from "../core/events.js";
import type { Session } from "../core/session.js";
import type { HarnessConfig } from "../core/config.js";
import type { ToolServices } from "../core/contracts.js";
import { zodToJsonSchema } from "./schema.js";

export interface ToolContext {
  cwd: string;
  session: Session;
  signal: AbortSignal;
  config: HarnessConfig;
  callId: string;
  services: ToolServices;
  toolStep: Map<string, ToolDefinition>;
}

export interface ToolExecutionResult {
  output: string;
  isError?: boolean;
  meta?: Record<string, unknown>;
  files?: FileChangeRecord[];
  todos?: TodoItem[];
  /** Multimodal parts (images) delivered to the model alongside the text output. */
  parts?: ChatContentPart[];
}

export interface ToolDefinition<Input = unknown> {
  name: string;
  description: string;
  schema: ZodType<Input>;
  parameters: JsonSchema;
  concurrencySafe?: boolean;
  hidden?: boolean;
  searchHint?: string;
  execute(input: Input, ctx: ToolContext): Promise<ToolExecutionResult>;
}

export function defineTool<Input>(tool: {
  name: string;
  description: string;
  schema: ZodType<Input>;
  concurrencySafe?: boolean;
  hidden?: boolean;
  searchHint?: string;
  execute(input: Input, ctx: ToolContext): Promise<ToolExecutionResult>;
}): ToolDefinition<Input> {
  return {
    name: tool.name,
    description: tool.description,
    schema: tool.schema,
    parameters: zodToJsonSchema(tool.schema),
    ...(tool.concurrencySafe !== undefined ? { concurrencySafe: tool.concurrencySafe } : {}),
    ...(tool.hidden !== undefined ? { hidden: tool.hidden } : {}),
    ...(tool.searchHint !== undefined ? { searchHint: tool.searchHint } : {}),
    execute: tool.execute,
  };
}

export class ToolRegistry {
  private readonly tools = new Map<string, ToolDefinition>();

  register(tool: ToolDefinition): () => void {
    this.tools.set(tool.name, tool);
    return () => {
      if (this.tools.get(tool.name) === tool) this.tools.delete(tool.name);
    };
  }

  get(name: string): ToolDefinition | undefined {
    return this.tools.get(name);
  }

  has(name: string): boolean {
    return this.tools.has(name);
  }

  list(): ToolDefinition[] {
    return [...this.tools.values()];
  }

  snapshot(): Map<string, ToolDefinition> {
    return new Map(this.tools);
  }
}
