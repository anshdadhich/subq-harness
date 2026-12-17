import type { HarnessConfig } from "../core/config.js";
import type { Session } from "../core/session.js";
import type { Attachment, SessionEvent } from "../core/events.js";
import type { ChatMessage, LlmProvider, ToolCall, ToolSpec, Usage } from "../llm/types.js";
import type { LiveFrame } from "../protocol.js";
import type { ToolServices } from "../core/contracts.js";
import type { ToolDefinition, ToolRegistry } from "../tools/types.js";
import { executeToolBatch } from "../tools/execute.js";
import { deriveModelContext } from "../core/projection.js";
import { buildSystemPrompt } from "./prompt.js";
import { compactNow, computeContextBudget, shouldCompact } from "./compaction.js";
import { estimateRequestTokens } from "../llm/tokens.js";
import { estimateTokens } from "../shared/text.js";
import { StreamAssembler, type AssembledAssistant } from "./stream.js";
import { collectPrContext, formatPrContext } from "./pr-context.js";
import { runWorkspaceSetup } from "./workspace-setup.js";
import { newId } from "../core/ids.js";
import { anySignal, sleep } from "../shared/deferred.js";
import { AbortedError, LlmCallError } from "../shared/errors.js";

export interface AgentLoopOptions {
  config: HarnessConfig;
  llm: LlmProvider;
  tools: ToolRegistry;
  services: ToolServices;
  cwd: string;
  onLive?: (frame: LiveFrame) => void;
  pendingSteers?: () => string[];
  isSubagent?: boolean;
  subagentType?: string;
  availableSubagents?: string[];
}

export interface RunOptions {
  signal?: AbortSignal;
  attachments?: Attachment[];
  mode?: "build" | "plan" | "research";
}

export interface RunResult {
  turnId: string;
  text: string;
  toolCalls: number;
  usage: Usage;
  stopReason: string;
}

const PLAN_TOOLS = new Set([
  "read",
  "glob",
  "grep",
  "shell",
  "todo_write",
  "skill",
  "tool_search",
  "submit_plan",
  "web_fetch",
  "web_search",
]);

const MAX_REPEATED_CALLS = 5;

const EDIT_TOOLS = new Set(["edit", "write", "multi_edit", "apply_patch"]);
const MAX_EMPTY_RETRIES = 3;

export class AgentLoop {
  private readonly options: AgentLoopOptions;
  private controller: AbortController | undefined;
  private running = false;
  private recentCalls: string[] = [];

  constructor(options: AgentLoopOptions) {
    this.options = options;
  }

  get isRunning(): boolean {
    return this.running;
  }

  interrupt(reason = "Interrupted by user"): void {
    this.controller?.abort(new Error(reason));
  }

  async run(session: Session, prompt: string, options: RunOptions = {}): Promise<RunResult> {
    if (this.running) throw new Error("This agent loop is already running a turn.");
    this.running = true;
    const { config, services, cwd } = this.options;
    this.controller = new AbortController();
    const signal = anySignal([options.signal, this.controller.signal]);
    const turnId = newId("turn");
    const turnStartSeq = session.lastSeq;
    let editedThisTurn = false;
    let finishNudges = 0;
    const mode = options.mode ?? sessionMode(session);
    const model = sessionModel(session, config);
    const effort = sessionEffort(session, config);
    const permission = sessionPermission(session, config);
    services.permissions.setAutonomy(permission.autonomy);
    services.permissions.setPermission(permission.permission);

    let toolCallCount = 0;
    let usage: Usage = { inputTokens: 0, cachedTokens: 0, outputTokens: 0 };
    let finalText = "";
    let stopReason = "stop";
    let steps = 0;
    let continuations = 0;
    let overflowRetries = 0;

    session.append("turn/start", { turnId });
    if (prompt.trim() || (options.attachments && options.attachments.length > 0)) {
      session.append("user/message", {
        text: prompt,
        ...(options.attachments && options.attachments.length > 0 ? { attachments: options.attachments } : {}),
      });
    }

    await this.maybeRunSetup(session, signal);
    const prContextText = await this.loadPrContext(session, cwd, signal);

    try {
      await services.hooks.run("UserPromptSubmit", {
        session_id: session.id,
        cwd,
        prompt,
        permission_mode: permission.permission,
      }, signal);

      while (true) {
        if (signal.aborted) throw new AbortedError();
        for (const text of this.options.pendingSteers?.() ?? []) {
          session.append("user/message", { text });
        }
        if (steps >= config.maxSteps) {
          stopReason = "max-steps";
          session.append("user/message", {
            text: "You reached the step limit for this turn. Do not call any more tools. Summarize what you did, what is verified, and what remains.",
          });
          try {
            const request = await this.assembleRequest(session, { mode, model, signal, ...(prContextText ? { prContext: prContextText } : {}) });
            const assistant = await this.callModel(request.messages, request.tools, model, effort, session, signal, "none");
            if (assistant.text) {
              finalText = assistant.text;
              session.append("assistant/message", {
                text: assistant.text,
                toolCalls: [],
                model,
                stopReason: assistant.stopReason,
                ...(assistant.usage ? { usage: assistant.usage } : {}),
              });
              if (assistant.usage) usage = addUsage(usage, assistant.usage);
            }
          } catch {
            session.append("system/notice", { text: "Stopped at the step limit.", level: "warn" });
          }
          break;
        }

        const request = await this.assembleRequest(session, { mode, model, signal, ...(prContextText ? { prContext: prContextText } : {}) });
        this.emitContextSnapshot(session, request);
        const started = Date.now();
        let assistant: AssembledAssistant;
        try {
          assistant = await this.callModel(request.messages, request.tools, model, effort, session, signal);
        } catch (error) {
          if (overflowRetries < 2 && isContextOverflow(error)) {
            overflowRetries++;
            const limit = parseContextLimit(error instanceof Error ? error.message : String(error));
            if (limit) this.options.config.contextWindow = limit;
            session.append("system/notice", {
              text: `Context limit reached${limit ? ` (${limit} tokens)` : ""}; compacting and retrying.`,
              level: "warn",
            });
            await compactNow({ config: this.options.config, llm: this.options.llm }, session, signal, { manual: true });
            continue;
          }
          throw error;
        }
        const durationMs = Date.now() - started;

        if (assistant.usage) usage = addUsage(usage, assistant.usage);
        if (assistant.text) finalText = assistant.text;
        stopReason = assistant.stopReason;

        const empty = !assistant.text && assistant.toolCalls.length === 0 && !assistant.reasoning;
        if (empty) {
          session.append("assistant/attempt", {
            attempt: steps + 1,
            error: "The model returned an empty response.",
            durationMs,
            retryable: true,
          });
          steps++;
          continue;
        }

        const toolCalls = assistant.stopReason === "max-tokens" ? [] : assistant.toolCalls;
        session.append("assistant/message", {
          text: assistant.text,
          ...(assistant.reasoning ? { reasoning: assistant.reasoning } : {}),
          toolCalls: toolCalls.map((call) => ({ id: call.id, name: call.name, arguments: call.arguments })),
          model,
          stopReason: assistant.stopReason,
          ...(assistant.usage ? { usage: assistant.usage } : {}),
          durationMs,
          ...(assistant.firstTokenMs !== undefined ? { firstTokenMs: assistant.firstTokenMs } : {}),
        });
        steps++;

        if (assistant.stopReason === "max-tokens" && continuations < 3) {
          continuations++;
          session.append("user/message", {
            text: "Your previous response hit the output limit. Continue from where you stopped, more concisely.",
          });
          continue;
        }

        if (toolCalls.length > 0) {
          const loopVerdict = this.trackLoop(toolCalls, session);
          if (loopVerdict === "stop") {
            stopReason = "loop-detected";
            break;
          }
          const snapshot = this.snapshotTools(mode, config);
          const backgroundCompaction =
            shouldCompact(config, estimateRequestTokens(request.system, request.messages, request.tools))
              ? compactNow({ config, llm: this.options.llm }, session, signal).catch(() => false)
              : undefined;
          const executed = await executeToolBatch({
            calls: toolCalls,
            tools: snapshot,
            cwd,
            session,
            signal,
            config,
            services,
          });
          if (backgroundCompaction) await backgroundCompaction;
          toolCallCount += executed.length;
          if (executed.some((entry) => EDIT_TOOLS.has(entry.name))) editedThisTurn = true;
          if (mode === "plan" && toolCalls.some((call) => call.name === "submit_plan")) {
            stopReason = "plan-submitted";
            break;
          }
        }

        if (toolCalls.length === 0) {
          const changed = session.all.some((entry) => entry.type === "file/change" && entry.seq > turnStartSeq);
          if (editedThisTurn && !changed && finishNudges < 1) {
            finishNudges += 1;
            session.append("user/message", {
              text: "You made edit calls this turn but no file in the project actually changed. Check the errors, write the change to the real project files, then finish. If it cannot be done, say what is still wrong.",
            });
            continue;
          }
          break;
        }
      }

      session.append("turn/end", {
        turnId,
        reason: signal.aborted
          ? { kind: "aborted", message: "Interrupted" }
          : stopReason === "max-steps" || stopReason === "loop-detected"
            ? { kind: "max-steps" }
            : { kind: "completed" },
        chainHash: session.chainHead,
      });
      return { turnId, text: finalText, toolCalls: toolCallCount, usage, stopReason };
    } catch (error) {
      const aborted = signal.aborted || error instanceof AbortedError;
      const message = error instanceof Error ? error.message : String(error);
      session.append("turn/end", {
        turnId,
        reason: aborted ? { kind: "aborted", message } : { kind: "error", message },
        chainHash: session.chainHead,
      });
      if (aborted) return { turnId, text: finalText, toolCalls: toolCallCount, usage, stopReason: "aborted" };
      throw error;
    } finally {
      this.running = false;
      this.controller = undefined;
      this.recentCalls = [];
      try {
        await services.hooks.run("Stop", { session_id: session.id, cwd, stop_hook_active: false });
      } catch {
        // Hooks must never mask the turn outcome.
      }
    }
  }

  private async assembleRequest(
    session: Session,
    state: { mode: "build" | "plan" | "research"; model: string; signal: AbortSignal; prContext?: string },
  ): Promise<{ messages: ChatMessage[]; tools: ToolSpec[]; system: string }> {
    const { config, services, cwd } = this.options;
    let context = deriveModelContext(session.all);
    const toolMap = this.snapshotTools(state.mode, config);
    const specs = [...toolMap.values()].filter((tool) => !tool.hidden).map(toToolSpec);
    const basePrompt = buildSystemPrompt({
      config,
      cwd,
      model: state.model,
      mode: state.mode,
      permission: sessionPermission(session, config).permission,
      autonomy: sessionPermission(session, config).autonomy,
      skills: services.skills,
      memory: services.memory,
      tools: specs,
      ...(this.options.isSubagent ? { isSubagent: true, subagentType: this.options.subagentType } : {}),
      ...(this.options.availableSubagents ? { availableSubagents: this.options.availableSubagents } : {}),
    });

    let system = withPrContext(withSummary(basePrompt, context.summary), state.prContext);
    let tokens = estimateRequestTokens(system, context.messages, specs);
    if (shouldCompact(config, tokens)) {
      const compacted = await compactNow({ config, llm: this.options.llm }, session, state.signal);
      if (compacted) {
        context = deriveModelContext(session.all);
        system = withPrContext(withSummary(basePrompt, context.summary), state.prContext);
        tokens = estimateRequestTokens(system, context.messages, specs);
      }
    }
    void tokens;
    return { messages: [{ role: "system", content: system }, ...context.messages], tools: specs, system };
  }

  private async maybeRunSetup(session: Session, signal: AbortSignal): Promise<void> {
    if (this.options.isSubagent) return;
    try {
      const result = await runWorkspaceSetup({
        cwd: this.options.cwd,
        dataDir: this.options.config.dataDir,
        signal,
      });
      if (result.status === "ready" && !result.cached) {
        session.append("system/notice", { text: "Workspace setup finished (.subq/setup.sh or platform equivalent)." });
      } else if (result.status === "failed") {
        const tail = result.tail?.trim();
        session.append("system/notice", {
          text: `Workspace setup failed (exit ${result.exitCode ?? "?"}${result.timedOut ? ", timed out" : ""}). Continuing without it.${tail ? `\n${tail}` : ""}${result.logPath ? `\nLog: ${result.logPath}` : ""}`,
          level: "warn",
        });
      }
    } catch {
      // Setup is best effort and must never fail a turn.
    }
  }

  private async loadPrContext(session: Session, cwd: string, signal: AbortSignal): Promise<string | undefined> {
    const config = this.options.config;
    if (!config.prContext.enabled || signal.aborted) return undefined;
    try {
      const context = await collectPrContext({ cwd, signal });
      if (!context) return undefined;
      session.append("system/notice", {
        text: `Pull request #${context.number} context loaded (${context.checks.failed} failing check${context.checks.failed === 1 ? "" : "s"}).`,
      });
      return formatPrContext(context, config.prContext.maxChars);
    } catch {
      return undefined;
    }
  }

  private async callModel(
    messages: ChatMessage[],
    tools: ToolSpec[],
    model: string,
    effort: string | undefined,
    session: Session,
    signal: AbortSignal,
    toolChoice: "auto" | "none" = "auto",
  ): Promise<AssembledAssistant> {
    const { config } = this.options;
    let attempts = 0;
    let emptyRetries = 0;

    while (true) {
      if (signal.aborted) throw new AbortedError();
      const assembler = new StreamAssembler();
      let failure: { message: string; retryable: boolean; retryAfterMs?: number } | undefined;
      const started = Date.now();
      let firstTokenAt: number | undefined;

      for await (const event of this.options.llm.stream(
        {
          model,
          messages,
          tools,
          toolChoice,
          ...(config.temperature !== undefined ? { temperature: config.temperature } : {}),
          ...(effort ? { reasoningEffort: effort } : {}),
          maxTokens: config.maxOutputTokens,
        },
        signal,
      )) {
        assembler.push(event);
        if (
          firstTokenAt === undefined &&
          (event.type === "text-delta" || event.type === "reasoning-delta" || event.type === "tool-call-delta")
        ) {
          firstTokenAt = Date.now() - started;
        }
        if (event.type === "text-delta") {
          this.options.onLive?.({ sessionId: session.id, type: "text", text: event.text });
        } else if (event.type === "reasoning-delta") {
          this.options.onLive?.({ sessionId: session.id, type: "reasoning", text: event.text });
        } else if (event.type === "error") {
          failure = event;
        }
      }

      const assembled = assembler.assemble();
      const durationMs = Date.now() - started;

      if (!failure) {
        const empty = !assembled.text && assembled.toolCalls.length === 0 && !assembled.reasoning;
        if (empty && emptyRetries < MAX_EMPTY_RETRIES && !signal.aborted) {
          emptyRetries++;
          session.append("assistant/attempt", {
            attempt: attempts + emptyRetries,
            error: "The model returned an empty response.",
            durationMs,
            retryable: true,
          });
          continue;
        }
        return firstTokenAt !== undefined ? { ...assembled, firstTokenMs: firstTokenAt } : assembled;
      }

      if (signal.aborted && assembled.text) {
        return { ...assembled, toolCalls: [], stopReason: "aborted" };
      }

      if (!failure.retryable || signal.aborted || attempts >= config.maxRetries) {
        throw new LlmCallError(failure.message);
      }
      attempts++;
      this.options.onLive?.({ sessionId: session.id, type: "attempt", attempt: attempts, error: failure.message });
      session.append("assistant/attempt", {
        attempt: attempts,
        error: failure.message,
        durationMs,
        retryable: true,
      });
      const backoff = Math.min(10_000, 500 * 2 ** (attempts - 1)) * (1 + Math.random() * 0.1);
      await sleep(failure.retryAfterMs ?? backoff, signal);
    }
  }

  private snapshotTools(mode: "build" | "plan" | "research", config: HarnessConfig): Map<string, ToolDefinition> {
    const all = this.options.tools.snapshot();
    const enabled = config.tools.enabled;
    const disabled = new Set(config.tools.disabled ?? []);
    const filtered = new Map<string, ToolDefinition>();
    for (const [name, tool] of all) {
      if (disabled.has(name)) continue;
      if (enabled && enabled.length > 0 && !enabled.includes(name)) continue;
      if (mode === "plan" && !PLAN_TOOLS.has(name)) continue;
      filtered.set(name, tool);
    }
    return filtered;
  }

  private emitContextSnapshot(session: Session, request: { messages: ChatMessage[]; tools: ToolSpec[]; system: string }): void {
    const budget = computeContextBudget(this.options.config);
    const omittedTools = Math.max(0, this.options.tools.list().length - request.tools.length);
    const systemTokens = estimateTokens(request.system);
    const toolsTokens = request.tools.reduce((total, tool) => total + estimateTokens(JSON.stringify(tool)), 0);
    const messagesTokens = request.messages
      .filter((message) => message.role !== "system")
      .reduce((total, message) => total + estimateTokens(message.content) + 4, 0);
    session.append("context/snapshot", {
      systemTokens,
      toolsTokens,
      messagesTokens,
      totalTokens: systemTokens + toolsTokens + messagesTokens,
      maxTokens: budget.window,
      toolCount: request.tools.length,
      ...(omittedTools > 0 ? { omitted: { tools: omittedTools } } : {}),
    });
  }

  private trackLoop(calls: ToolCall[], session: Session): "continue" | "stop" {
    for (const call of calls) this.recentCalls.push(`${call.name}:${call.arguments}`);
    this.recentCalls = this.recentCalls.slice(-MAX_REPEATED_CALLS);
    const last = this.recentCalls[this.recentCalls.length - 1];
    let consecutive = 0;
    for (let i = this.recentCalls.length - 1; i >= 0 && this.recentCalls[i] === last; i--) consecutive++;
    if (consecutive === 3) {
      session.append("system/notice", {
        text: "The same tool call has repeated three times. Change approach or explain what is blocking progress.",
        level: "warn",
      });
    }
    if (consecutive >= MAX_REPEATED_CALLS) {
      session.append("error", { message: "Stopped: the agent repeated the same tool call five times.", code: "LOOP_DETECTED" });
      return "stop";
    }
    return "continue";
  }
}

function withSummary(base: string, summary: string | undefined): string {
  if (!summary) return base;
  return `${base}\n\n# Context summary of earlier work\n${summary}`;
}

function withPrContext(base: string, prContext: string | undefined): string {
  if (!prContext) return base;
  return `${base}\n\n${prContext}`;
}

function toToolSpec(tool: ToolDefinition): ToolSpec {
  return { name: tool.name, description: tool.description, parameters: tool.parameters };
}

function sessionModel(session: Session, config: HarnessConfig): string {
  const event = lastEvent(session, "session/model");
  return event?.data.model ?? config.model;
}

function sessionEffort(session: Session, config: HarnessConfig): string | undefined {
  const event = lastEvent(session, "session/model");
  return event?.data.effort ?? config.reasoningEffort;
}

function isContextOverflow(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /context[_ ](length|window)|context_length_exceeded|too many tokens|maximum context/i.test(message);
}

function parseContextLimit(message: string): number | undefined {
  const match = /context window of (\d+) tokens/i.exec(message);
  return match?.[1] ? Number(match[1]) : undefined;
}

function sessionMode(session: Session): "build" | "plan" | "research" {
  const event = lastEvent(session, "session/mode");
  if (event) return event.data.mode;
  const created = lastEvent(session, "session/created");
  return created?.data.mode ?? "build";
}

function sessionPermission(session: Session, config: HarnessConfig): { permission: HarnessConfig["permission"]; autonomy: number } {
  const event = lastEvent(session, "session/permission");
  const created = lastEvent(session, "session/created");
  return {
    permission: event?.data.permission ?? created?.data.permission ?? config.permission,
    autonomy: event?.data.autonomy ?? config.autonomy,
  };
}

function lastEvent<T extends SessionEvent["type"]>(session: Session, type: T): Extract<SessionEvent, { type: T }> | undefined {
  const events = session.all;
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (event && event.type === type) return event as Extract<SessionEvent, { type: T }>;
  }
  return undefined;
}

function addUsage(a: Usage, b: Usage): Usage {
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    cachedTokens: a.cachedTokens + b.cachedTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    reasoningTokens: (a.reasoningTokens ?? 0) + (b.reasoningTokens ?? 0),
  };
}
