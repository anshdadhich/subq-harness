import { z } from "zod";
import { truncateMiddle } from "../shared/text.js";
import { defineTool } from "./types.js";

const ENTRY_PREVIEW_CHARS = 400;

export const memoryTool = defineTool({
  name: "memory",
  description:
    "Manage persistent project memory stored in .subq/memory/MEMORY.md. Use add to remember durable facts, conventions or preferences, remove to forget an entry by id, and list to review what is stored.",
  schema: z.object({
    action: z.enum(["add", "remove", "list"]).describe("Operation to perform"),
    text: z.string().min(1).optional().describe("Memory text to store (required for add)"),
    id: z.string().min(1).optional().describe("Memory entry id (required for remove)"),
  }),
  execute: async (input, ctx) => {
    const memory = ctx.services.memory;
    if (input.action === "add") {
      const text = input.text?.trim();
      if (!text) return { output: "The add action requires text.", isError: true };
      try {
        const entry = memory.add(text);
        ctx.session.append("memory/update", { action: "add", entry: `[${entry.id}] ${entry.text}` });
        return { output: `Remembered [${entry.id}]: ${entry.text}` };
      } catch (error) {
        return { output: `Could not save memory: ${errorMessage(error)}`, isError: true };
      }
    }
    if (input.action === "remove") {
      const id = input.id?.trim();
      if (!id) return { output: "The remove action requires id.", isError: true };
      try {
        if (!memory.remove(id)) return { output: `No memory entry with id "${id}".`, isError: true };
        ctx.session.append("memory/update", { action: "remove", entry: id });
        return { output: `Removed memory entry [${id}].` };
      } catch (error) {
        return { output: `Could not remove memory: ${errorMessage(error)}`, isError: true };
      }
    }
    try {
      const entries = memory.entries();
      if (entries.length === 0) return { output: "No memory entries." };
      const lines = entries.map((entry) => {
        const text = truncateMiddle(entry.text.replace(/\s+/g, " "), ENTRY_PREVIEW_CHARS).text;
        return entry.pinned ? `- [${entry.id}] ${text} (from ${entry.source})` : `- [${entry.id}] ${text}`;
      });
      return { output: lines.join("\n") };
    } catch (error) {
      return { output: `Could not read memory: ${errorMessage(error)}`, isError: true };
    }
  },
});

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
