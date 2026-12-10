import { z } from "zod";
import { defineTool } from "./types.js";

const taskTypes = ["explore", "worker", "verifier", "general"] as const;

export const taskTool = defineTool({
  name: "task",
  description:
    "Delegate a bounded task to a subagent that starts with a fresh context. Use it for broad exploration (explore), isolated implementation (worker), or independent verification (verifier). The subagent returns only its final report. Write a self-contained prompt: the child cannot see this conversation.",
  schema: z.object({
    description: z.string().min(1).max(200).describe("Short task label shown in the UI"),
    prompt: z.string().min(1).describe("Complete, self-contained instructions for the subagent"),
    type: z.enum(taskTypes).optional().describe("Subagent type; defaults to general"),
    background: z.boolean().optional().describe("Return immediately and continue the task in the background"),
  }),
  concurrencySafe: false,
  async execute(input, ctx) {
    const type = input.type ?? "general";
    const request = {
      description: input.description,
      prompt: input.prompt,
      type,
      parentSession: ctx.session,
      cwd: ctx.cwd,
      signal: ctx.signal,
    };

    if (input.background) {
      const { sessionId } = ctx.services.subagents.spawnBackground(request);
      return {
        output: `Started ${type} subagent ${sessionId} in the background.\nUse task_output with this session id to read its report when it finishes.`,
        meta: { sessionId },
      };
    }

    const result = await ctx.services.subagents.spawn(request);
    return {
      output: `<task_result type="${type}" status="${result.status}" session="${result.sessionId}">\n${result.output}\n</task_result>`,
      isError: result.status !== "completed",
      meta: { sessionId: result.sessionId },
    };
  },
});

export const taskOutputTool = defineTool({
  name: "task_output",
  description: "Wait for a background subagent to finish and return its report, or read the current report of a finished one.",
  schema: z.object({
    session_id: z.string().min(1).describe("The subagent session id returned by task"),
  }),
  concurrencySafe: true,
  async execute(input, ctx) {
    const result = await ctx.services.subagents.wait(input.session_id);
    return {
      output: `<task_result status="${result.status}">\n${result.output}\n</task_result>`,
      isError: result.status === "failed",
    };
  },
});

export const taskCancelTool = defineTool({
  name: "task_cancel",
  description: "Cancel a running subagent.",
  schema: z.object({ session_id: z.string().min(1) }),
  concurrencySafe: false,
  async execute(input, ctx) {
    const cancelled = ctx.services.subagents.cancel(input.session_id);
    return { output: cancelled ? `Cancelled subagent ${input.session_id}.` : `Subagent ${input.session_id} was not running.` };
  },
});

export const taskListTool = defineTool({
  name: "task_list",
  description: "List subagents started in this process and their status.",
  schema: z.object({}),
  concurrencySafe: true,
  async execute(_input, ctx) {
    const entries = ctx.services.subagents.list();
    if (entries.length === 0) return { output: "No subagents have been started." };
    return {
      output: entries
        .map((entry) => `${entry.status === "running" ? "▶" : entry.status === "completed" ? "✓" : "✗"} ${entry.sessionId} · ${entry.type} · ${entry.description}`)
        .join("\n"),
    };
  },
});

export const taskTools = [taskTool, taskOutputTool, taskCancelTool, taskListTool];
