import { z } from "zod";
import { defineTool } from "./types.js";

export const submitPlanTool = defineTool({
  name: "submit_plan",
  description:
    "Submit an implementation plan for the user to review. Use this at the end of plan mode. After it is submitted the turn ends and the user decides whether to start implementation.",
  schema: z.object({
    summary: z.string().min(1).describe("One paragraph describing the approach"),
    steps: z
      .array(
        z.object({
          title: z.string().min(1),
          details: z.string().optional(),
          files: z.array(z.string()).optional(),
        }),
      )
      .min(1)
      .max(30),
    risks: z.array(z.string()).optional(),
  }),
  concurrencySafe: false,
  async execute(input, ctx) {
    const todos = input.steps.map((step, index) => ({
      id: `plan-${index + 1}`,
      content: step.title,
      status: "pending" as const,
    }));
    ctx.services.todos.set(ctx.session, todos);

    const lines = ["# Plan", "", input.summary, ""];
    input.steps.forEach((step, index) => {
      lines.push(`${index + 1}. ${step.title}`);
      if (step.details) lines.push(`   ${step.details}`);
      if (step.files?.length) lines.push(`   Files: ${step.files.join(", ")}`);
    });
    if (input.risks?.length) {
      lines.push("", "## Risks");
      for (const risk of input.risks) lines.push(`- ${risk}`);
    }
    return { output: lines.join("\n"), meta: { plan: true } };
  },
});
