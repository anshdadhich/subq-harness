import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { ToolCall } from "../llm/types.js";
import type { ToolDefinition, ToolContext, ToolExecutionResult } from "./types.js";
import type { HarnessConfig } from "../core/config.js";
import type { Session } from "../core/session.js";
import type { PermissionRequest, ToolServices } from "../core/contracts.js";
import { newId } from "../core/ids.js";
import { formatBytes, hashText, truncateMiddle } from "../shared/text.js";
import { ruleContent } from "../permissions/service.js";

const MAX_INLINE_CHARS = 40_000;
const DEFAULT_MAX_PARALLEL = 10;

export interface ExecuteToolOptions {
  calls: ToolCall[];
  tools: Map<string, ToolDefinition>;
  cwd: string;
  session: Session;
  signal: AbortSignal;
  config: HarnessConfig;
  services: ToolServices;
  maxParallel?: number;
  parentCallId?: string;
}

export interface ExecutedToolCall {
  callId: string;
  name: string;
  result: ToolExecutionResult;
  durationMs: number;
}

export async function executeToolBatch(options: ExecuteToolOptions): Promise<ExecutedToolCall[]> {
  const results: ExecutedToolCall[] = [];
  const maxParallel = options.maxParallel ?? DEFAULT_MAX_PARALLEL;
  let index = 0;

  while (index < options.calls.length) {
    const call = options.calls[index];
    if (!call) break;
    const tool = options.tools.get(call.name);

    if (tool?.concurrencySafe) {
      const group: { call: ToolCall; tool: ToolDefinition }[] = [];
      while (index < options.calls.length && group.length < maxParallel) {
        const next = options.calls[index];
        if (!next) break;
        const nextTool = options.tools.get(next.name);
        if (!nextTool?.concurrencySafe) break;
        group.push({ call: next, tool: nextTool });
        index++;
      }
      const settled = await Promise.all(group.map((entry) => executeOne(entry.call, entry.tool, options)));
      results.push(...settled);
    } else {
      results.push(await executeOne(call, tool, options));
      index++;
    }
  }
  return results;
}

async function executeOne(
  call: ToolCall,
  tool: ToolDefinition | undefined,
  options: ExecuteToolOptions,
): Promise<ExecutedToolCall> {
  const { session, config, services, signal, cwd } = options;
  const started = Date.now();
  const ctx: ToolContext = { cwd, session, signal, config, callId: call.id, services, toolStep: options.tools };

  let parsedInput: unknown;
  try {
    parsedInput = call.arguments.trim() ? JSON.parse(call.arguments) : {};
  } catch {
    parsedInput = undefined;
  }

  session.append("tool/call", {
    callId: call.id,
    name: call.name,
    input: parsedInput ?? call.arguments,
    ...(options.parentCallId ? { parentCallId: options.parentCallId } : {}),
  });

  if (!tool) {
    return finish({
      output: `Unknown tool "${call.name}". Available tools: ${[...options.tools.keys()].join(", ")}`,
      isError: true,
    }, started, call, session, options.parentCallId);
  }
  if (parsedInput === undefined) {
    return finish({
      output: `Arguments for ${call.name} were not valid JSON. Send a single JSON object matching the tool schema.`,
      isError: true,
    }, started, call, session, options.parentCallId);
  }

  const parsed = tool.schema.safeParse(parsedInput);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .slice(0, 8)
      .map((issue) => `${issue.path.length ? issue.path.join(".") : "(root)"}: ${issue.message}`)
      .join("; ");
    return finish({ output: `Invalid arguments for ${call.name}: ${issues}`, isError: true }, started, call, session, options.parentCallId);
  }

  if (signal.aborted) {
    return finish({ output: "Aborted before dispatch.", isError: true }, started, call, session, options.parentCallId);
  }

  let input = parsed.data as unknown;
  const summary = summarizeCall(tool.name, input);

  const pre = await services.hooks.run("PreToolUse", hookPayload(tool.name, input, call.id, session, cwd, config));
  if (pre.blocked) {
    return finish({ output: `Blocked by hook: ${pre.reason ?? "no reason given"}`, isError: true }, started, call, session, options.parentCallId);
  }
  if (pre.updatedInput !== undefined) {
    const revalidated = tool.schema.safeParse(pre.updatedInput);
    if (!revalidated.success) {
      return finish({ output: `Hook produced invalid arguments for ${call.name}.`, isError: true }, started, call, session, options.parentCallId);
    }
    input = revalidated.data;
  }

  const approvalId = newId("apr");
  const request: PermissionRequest = {
    approvalId,
    toolName: tool.name,
    input,
    summary,
    callId: call.id,
    session,
    cwd,
    signal,
  };
  const decision = services.permissions.authorize(request);
  session.append("permission/decision", {
    callId: call.id,
    toolName: tool.name,
    decision,
    argumentHash: hashText(JSON.stringify(input)),
    ...(decision === "ask" ? { approvalId } : {}),
  });

  let result: ToolExecutionResult;
  if (decision === "deny") {
    result = { output: `Permission denied for ${summary}.`, isError: true };
  } else if (decision === "ask") {
    session.append("approval/request", {
      approvalId,
      callId: call.id,
      toolName: tool.name,
      summary,
    });
    const answer = await services.permissions.requestApproval(request);
    session.append("approval/decision", {
      approvalId,
      callId: call.id,
      decision: answer.outcome === "approved" ? "approved" : "denied",
      scope: answer.scope ?? "once",
    });
    result = answer.outcome === "approved"
      ? await runBody(tool, input, ctx, signal)
      : { output: `The user denied this ${tool.name} call${answer.reason ? `: ${answer.reason}` : "."}`, isError: true };
  } else {
    result = await runBody(tool, input, ctx, signal);
  }

  const post = await services.hooks.run("PostToolUse", {
    ...hookPayload(tool.name, input, call.id, session, cwd, config),
    tool_response: result.output,
    tool_is_error: result.isError === true,
  });
  if (post.blocked) {
    result = { ...result, isError: true, output: `${result.output}\n\n[Post-tool feedback] ${post.reason ?? "Blocked by hook."}` };
  } else if (post.updatedResult !== undefined) {
    result = { ...result, output: post.updatedResult };
  }
  if (post.additionalContext) {
    session.append("system/notice", { text: post.additionalContext });
  }

  if (result.todos) services.todos.set(session, result.todos);

  return finish(result, started, call, session, options.parentCallId);
}

async function runBody(
  tool: ToolDefinition,
  input: unknown,
  ctx: ToolContext,
  signal: AbortSignal,
): Promise<ToolExecutionResult> {
  try {
    return await raceAbort(tool.execute(input, ctx), signal);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { output: `${tool.name} failed: ${message}`, isError: true };
  }
}

function finish(
  result: ToolExecutionResult,
  started: number,
  call: ToolCall,
  session: Session,
  parentCallId?: string,
): ExecutedToolCall {
  const durationMs = Date.now() - started;
  const fileMeta =
    result.files && result.files.length > 0
      ? {
          files: result.files.length,
          additions: result.files.reduce((sum, file) => sum + file.additions, 0),
          deletions: result.files.reduce((sum, file) => sum + file.deletions, 0),
        }
      : undefined;
  const meta = fileMeta || result.meta ? { ...fileMeta, ...result.meta } : undefined;
  const truncated = result.output.length > MAX_INLINE_CHARS;
  let output = result.output;
  let spillPath: string | undefined;
  if (truncated) {
    const dir = path.join(process.env.SUBQ_HOME ?? path.join(process.cwd(), ".subq"), "spills", session.id);
    try {
      mkdirSync(dir, { recursive: true });
      spillPath = path.join(dir, `${call.id}.txt`);
      writeFileSync(spillPath, result.output);
    } catch {
      spillPath = undefined;
    }
    const clipped = truncateMiddle(result.output, MAX_INLINE_CHARS, "\n… output truncated …\n");
    output = `${clipped.text}\n[output truncated at ${MAX_INLINE_CHARS} chars${spillPath ? `; full output: ${spillPath}` : `, ${formatBytes(result.output.length)} total`}]`;
  }

  session.append("tool/result", {
    callId: call.id,
    name: call.name,
    output,
    isError: result.isError === true,
    durationMs,
    ...(truncated ? { truncated: true } : {}),
    ...(spillPath ? { spillPath } : {}),
    ...(meta ? { meta } : {}),
    ...(result.parts && result.parts.length > 0 ? { parts: result.parts } : {}),
    ...(parentCallId ? { parentCallId } : {}),
  });

  return {
    callId: call.id,
    name: call.name,
    durationMs,
    result: { ...result, output },
  };
}

function hookPayload(
  toolName: string,
  input: unknown,
  callId: string,
  session: Session,
  cwd: string,
  config: HarnessConfig,
): Record<string, unknown> {
  return {
    session_id: session.id,
    cwd,
    tool_name: toolName,
    tool_input: input,
    tool_use_id: callId,
    permission_mode: config.permission,
    model: config.model,
    transcript_path: "",
  };
}

export function summarizeCall(toolName: string, input: unknown): string {
  const content = ruleContent(toolName, input);
  if (!content) return toolName;
  const clipped = content.length > 120 ? `${content.slice(0, 120)}…` : content;
  return `${toolName} ${clipped}`;
}

export function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Error("Aborted"));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error("Aborted"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}
