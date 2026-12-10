import { z } from "zod";
import type { McpManager, McpToolInfo } from "../core/contracts.js";
import { truncateMiddle } from "../shared/text.js";
import { defineTool, type ToolDefinition, type ToolExecutionResult } from "./types.js";

export const toolSearchTool = defineTool({
  name: "tool_search",
  description:
    "Search deferred MCP tools by name or description. Returns matching qualified tool names, one-line descriptions, and their input parameter names.",
  schema: z.object({
    query: z.string().describe("What the tool should do, e.g. 'create a github issue'."),
    limit: z.number().int().min(1).max(20).optional().describe("Maximum number of matches (1-20, default 5)."),
  }),
  concurrencySafe: true,
  async execute(input, ctx) {
    const matches = ctx.services.mcp.search(input.query, input.limit ?? 5);
    if (matches.length === 0) return { output: `No MCP tools matched "${input.query}".` };
    const lines = matches.map((tool) => {
      const description = oneLine(tool.description);
      const params = parameterNames(tool.inputSchema);
      const paramText = params.length > 0 ? ` (params: ${params.join(", ")})` : "";
      return `- ${tool.qualifiedName}${description ? `: ${description}` : ""}${paramText}`;
    });
    return { output: lines.join("\n") };
  },
});

export const mcpInvokeTool = defineTool({
  name: "mcp_invoke",
  description:
    "Invoke a deferred MCP tool by its qualified name (mcp__server__tool). Use tool_search first to find the right tool and its parameters.",
  schema: z.object({
    tool_name: z.string().describe("Qualified MCP tool name, e.g. mcp__github__create_issue."),
    arguments: z.record(z.unknown()).optional().describe("Arguments object matching the tool's input schema."),
  }),
  concurrencySafe: false,
  async execute(input, ctx) {
    try {
      const result = await ctx.services.mcp.invoke(input.tool_name, input.arguments ?? {}, ctx.signal);
      return result.isError ? { output: result.output, isError: true } : { output: result.output };
    } catch (error) {
      return { output: `MCP invoke failed: ${errorMessage(error)}`, isError: true };
    }
  },
});

export const mcpTools: ToolDefinition[] = [toolSearchTool, mcpInvokeTool];

export function mcpToolDefinitions(manager: McpManager, info: McpToolInfo[]): ToolDefinition[] {
  return info.map((tool) => ({
    name: tool.qualifiedName,
    description: tool.description || `MCP tool "${tool.name}" from server "${tool.server}".`,
    schema: z.unknown(),
    parameters: tool.inputSchema,
    execute: async (input: unknown, ctx): Promise<ToolExecutionResult> => {
      try {
        const result = await manager.invoke(tool.qualifiedName, input ?? {}, ctx.signal);
        return result.isError ? { output: result.output, isError: true } : { output: result.output };
      } catch (error) {
        return { output: `MCP tool ${tool.qualifiedName} failed: ${errorMessage(error)}`, isError: true };
      }
    },
  }));
}

function parameterNames(schema: Record<string, unknown>): string[] {
  const properties = schema.properties;
  if (properties && typeof properties === "object" && !Array.isArray(properties)) return Object.keys(properties);
  return [];
}

function oneLine(text: string, max = 160): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  return collapsed.length > max ? truncateMiddle(collapsed, max).text : collapsed;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
