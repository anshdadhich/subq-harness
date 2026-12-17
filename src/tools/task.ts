import { z } from "zod";
import { defineTool } from "./types.js";

const taskTypes = ["explore", "worker", "verifier", "reviewer", "general"] as const;

export const taskTool = defineTool({
  name: "task",
  description:
    "Delegate a bounded task to a subagent that starts with a fresh context. Use it for broad exploration (explore), isolated implementation (worker), independent verification (verifier), or an independent code review (reviewer). The subagent returns only its final report. Write a self-contained prompt: the child cannot see this conversation.",
  schema: z.object({
    description: z.string().min(1).max(200).describe("Short task label shown in the UI"),
    prompt: z.string().min(1).describe("Complete, self-contained instructions for the subagent"),
    type: z.enum(taskTypes).optional().describe("Subagent type; defaults to general"),
    background: z
      .boolean()
      .optional()
      .describe("Deprecated and ignored: subagents always run in the background and report back when they finish"),
  }),
  concurrencySafe: false,
  async execute(input, ctx) {
    const type = input.type ?? "general";
    const { sessionId } = ctx.services.subagents.spawnBackground({
      description: input.description,
      prompt: input.prompt,
      type,
      parentSession: ctx.session,
      cwd: ctx.cwd,
      signal: ctx.signal,
      background: true,
    });
    return {
      output: `Started ${type} subagent ${sessionId} in the background.\nYou will be notified when it finishes. Use task_output with this session id to read its report.`,
      meta: { sessionId },
    };
  },
});

export const taskOutputTool = defineTool({
  name: "task_output",
  description:
    "Read a subagent's report. While it is still running this returns its status; set wait to block until it finishes. Finished subagents are reported to you automatically, so waiting is rarely needed.",
  schema: z.object({
    session_id: z.string().min(1).describe("The subagent session id returned by task"),
    wait: z.boolean().optional().describe("Block until the subagent finishes instead of returning its current status"),
  }),
  concurrencySafe: true,
  async execute(input, ctx) {
    if (input.wait) {
      const result = await ctx.services.subagents.wait(input.session_id);
      return {
        output: `<task_result status="${result.status}">\n${result.output}\n</task_result>`,
        isError: result.status === "failed",
      };
    }
    const output = ctx.services.subagents.output(input.session_id);
    if (output === undefined) {
      return { output: `Subagent ${input.session_id} is still running. Its report will arrive automatically when it finishes.` };
    }
    return { output: `<task_result>\n${output}\n</task_result>` };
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

export const taskMessageTool = defineTool({
  name: "task_message",
  description: "Send another message to a subagent that is still running. It sees the message on its next step, like a user follow-up.",
  schema: z.object({
    session_id: z.string().min(1).describe("The subagent session id returned by task"),
    text: z.string().min(1).describe("The message to deliver"),
  }),
  concurrencySafe: true,
  async execute(input, ctx) {
    const sent = ctx.services.subagents.send(input.session_id, input.text);
    return sent
      ? { output: `Message delivered to subagent ${input.session_id}.` }
      : { output: `Subagent ${input.session_id} is not running; spawn a new one instead.`, isError: true };
  },
});

export const taskTools = [taskTool, taskOutputTool, taskMessageTool, taskCancelTool, taskListTool];
