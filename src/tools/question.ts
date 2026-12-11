import { z } from "zod";
import { newId } from "../core/ids.js";
import { defineTool, type ToolExecutionResult } from "./types.js";

const questionInput = z.object({
  question: z.string().min(1).describe("The question to ask the user."),
  header: z.string().optional().describe("Short label shown above the question."),
  options: z.array(z.string().min(1)).min(2).max(6).describe("Concrete answer choices."),
  multiple: z.boolean().optional().describe("Allow selecting more than one option."),
});

type QuestionInput = z.infer<typeof questionInput>;

export const questionTool = defineTool({
  name: "question",
  description:
    "Ask the user a question when you need a decision you cannot make from the code: conflicting requirements, a preference, or missing information. Provide 2-6 concrete options; the user can also type their own answer. Do not use it for anything you can find out with tools.",
  schema: questionInput,
  searchHint: "ask the user a question clarification decision",
  execute: async (input: QuestionInput, ctx): Promise<ToolExecutionResult> => {
    const created = ctx.session.first("session/created");
    if (created?.data.parentSessionId) {
      return { output: "You are a subagent; no user is available to answer. Proceed with your best judgment." };
    }
    const questionId = newId("q");
    const multiple = input.multiple ?? false;
    ctx.session.append("question/request", {
      questionId,
      callId: ctx.callId,
      question: input.question,
      ...(input.header ? { header: input.header } : {}),
      options: input.options,
      multiple,
    });
    const answers = await ctx.services.questions.request({
      questionId,
      callId: ctx.callId,
      question: input.question,
      ...(input.header ? { header: input.header } : {}),
      options: input.options,
      multiple,
      session: ctx.session,
      signal: ctx.signal,
    });
    if (!answers || answers.length === 0) {
      ctx.session.append("question/answer", { questionId, answers: [] });
      return {
        output: "The user did not answer. Proceed with your best judgment and state the assumption you made.",
      };
    }
    return { output: `The user answered: ${answers.join(", ")}`, meta: { answers } };
  },
});
