import type { AgentMode, Attachment, FileChangeRecord, TodoItem, Usage } from "./events.js";
import type { SessionEvent } from "./events.js";
import type { ChatMessage, ToolCall } from "../llm/types.js";
import { addUsage, emptyUsage } from "../llm/types.js";

export interface UiToolCall {
  callId: string;
  name: string;
  input: unknown;
  output?: string;
  isError?: boolean;
  durationMs?: number;
  meta?: Record<string, unknown>;
  status: "running" | "done" | "error";
  startedAt: number;
}

export interface UiMessage {
  id: string;
  seq: number;
  ts: number;
  role: "user" | "assistant";
  text: string;
  attachments?: { name: string; mime?: string }[];
  reasoning?: string;
  model?: string;
  durationMs?: number;
  firstTokenMs?: number;
  usage?: Usage;
  stopReason?: string;
  toolCalls: UiToolCall[];
}

export type TraceLane = "model" | "tools" | "files" | "human";

export interface TraceEntry {
  seq: number;
  ts: number;
  lane: TraceLane;
  name: string;
  detail?: string;
  durationMs?: number;
  status?: "ok" | "error" | "running";
}

export type StepKind = "plan" | "edit" | "shell" | "search" | "delegate" | "verify" | "reason";

export interface StepSummary {
  id: string;
  seq: number;
  index: number;
  title: string;
  kind: StepKind;
  status: "running" | "done" | "error";
  startedAt: number;
  endedAt?: number;
  items: string[];
}

export interface FileSummary extends FileChangeRecord {
  touches: number;
}

export interface ApprovalView {
  approvalId: string;
  callId: string;
  toolName: string;
  summary: string;
  detail?: string;
  displayReason?: string;
  expiresAt?: number;
}

export interface QuestionView {
  questionId: string;
  callId: string;
  question: string;
  header?: string;
  options: string[];
  multiple: boolean;
}

export interface SubagentView {
  childSessionId: string;
  description: string;
  agentType: string;
  background: boolean;
  status: "running" | "completed" | "failed" | "cancelled";
  summary?: string;
}

export interface JobView {
  jobId: string;
  command: string;
  cwd: string;
  output: string;
  status: "running" | "done";
  exitCode?: number | null;
  durationMs?: number;
}

export interface ContextSnapshotView {
  systemTokens: number;
  toolsTokens: number;
  messagesTokens: number;
  totalTokens: number;
  maxTokens: number;
  toolCount: number;
}

export interface SessionProjection {
  id: string;
  title: string;
  model: string;
  effort?: string;
  mode: AgentMode;
  permission: "ask" | "auto" | "full";
  autonomy: number;
  cwd: string;
  status: "idle" | "running" | "waiting" | "error";
  messages: UiMessage[];
  traces: TraceEntry[];
  steps: StepSummary[];
  files: FileSummary[];
  latestTurnId?: string;
  latestTurnFiles?: FileChangeRecord[];
  todos: TodoItem[];
  usage: Usage;
  approvals: ApprovalView[];
  questions: QuestionView[];
  subagents: SubagentView[];
  jobs: JobView[];
  prWatch?: {
    prKey: string;
    label: string;
    tone: "neutral" | "success" | "warning" | "danger";
    needsUser?: boolean;
    turns: number;
    automaticTurns: number;
    updatedAt: number;
  };
  context?: ContextSnapshotView;
  turnCount: number;
  stepCount: number;
  lastSeq: number;
  startedAt?: number;
  endedAt?: number;
  error?: string;
  notices: { seq: number; ts: number; text: string; level: string }[];
}

export class ProjectionAccumulator {
  readonly projection: SessionProjection;

  private readonly calls = new Map<string, UiToolCall>();
  private readonly messageByCall = new Map<string, UiMessage>();
  private readonly stepByMessage = new Map<string, StepSummary>();
  private readonly fileMap = new Map<string, FileSummary>();
  private readonly jobMap = new Map<string, JobView>();
  private readonly subagentMap = new Map<string, SubagentView>();
  private openTurn = false;
  private stepIndex = 0;

  constructor() {
    this.projection = {
      id: "",
      title: "New session",
      model: "",
      mode: "build",
      permission: "ask",
      autonomy: 2,
      cwd: "",
      status: "idle",
      messages: [],
      traces: [],
      steps: [],
      files: [],
      todos: [],
      usage: emptyUsage(),
      approvals: [],
      questions: [],
      subagents: [],
      jobs: [],
      turnCount: 0,
      stepCount: 0,
      lastSeq: 0,
      notices: [],
    };
  }

  push(event: SessionEvent): void {
    const projection = this.projection;
    const calls = this.calls;
    const messageByCall = this.messageByCall;
    const stepByMessage = this.stepByMessage;
    const fileMap = this.fileMap;
    const jobMap = this.jobMap;
    const subagentMap = this.subagentMap;
    let openTurn = this.openTurn;
    let stepIndex = this.stepIndex;

    projection.lastSeq = Math.max(projection.lastSeq, event.seq);
    switch (event.type) {
      case "session/created":
        projection.id = event.data.sessionId;
        projection.title = event.data.title;
        projection.cwd = event.data.cwd;
        projection.model = event.data.model;
        projection.permission = event.data.permission;
        projection.mode = event.data.mode;
        projection.startedAt = event.ts;
        break;
      case "session/title":
        projection.title = event.data.title;
        break;
      case "session/model":
        projection.model = event.data.model;
        if (event.data.effort !== undefined) projection.effort = event.data.effort;
        break;
      case "session/mode":
        projection.mode = event.data.mode;
        break;
      case "session/permission":
        projection.permission = event.data.permission;
        if (event.data.autonomy !== undefined) projection.autonomy = event.data.autonomy;
        break;
      case "turn/start":
        openTurn = true;
        projection.turnCount++;
        projection.error = undefined;
        projection.latestTurnId = event.data.turnId;
        projection.latestTurnFiles = [];
        break;
      case "turn/end":
        openTurn = false;
        projection.endedAt = event.ts;
        projection.approvals = [];
        break;
      case "user/message": {
        projection.messages.push({
          id: event.id,
          seq: event.seq,
          ts: event.ts,
          role: "user",
          text: event.data.text,
          ...(event.data.attachments && event.data.attachments.length > 0
            ? {
                attachments: event.data.attachments.map((attachment) => ({
                  name: attachment.name,
                  ...(attachment.mime ? { mime: attachment.mime } : {}),
                })),
              }
            : {}),
          toolCalls: [],
        });
        projection.traces.push({ seq: event.seq, ts: event.ts, lane: "human", name: "You", detail: firstLine(event.data.text) });
        break;
      }
      case "assistant/message": {
        const message: UiMessage = {
          id: event.id,
          seq: event.seq,
          ts: event.ts,
          role: "assistant",
          text: event.data.text,
          ...(event.data.reasoning !== undefined ? { reasoning: event.data.reasoning } : {}),
          model: event.data.model,
          ...(event.data.durationMs !== undefined ? { durationMs: event.data.durationMs } : {}),
          ...(event.data.firstTokenMs !== undefined ? { firstTokenMs: event.data.firstTokenMs } : {}),
          ...(event.data.usage ? { usage: event.data.usage } : {}),
          ...(event.data.stopReason ? { stopReason: event.data.stopReason } : {}),
          toolCalls: [],
        };
        for (const call of event.data.toolCalls) {
          const view: UiToolCall = { callId: call.id, name: call.name, input: parseArgs(call.arguments), status: "running", startedAt: event.ts };
          calls.set(call.id, view);
          messageByCall.set(call.id, message);
          message.toolCalls.push(view);
        }
        if (event.data.text || message.toolCalls.length > 0 || event.data.reasoning) projection.messages.push(message);
        if (event.data.usage) projection.usage = addUsage(projection.usage, event.data.usage);
        projection.traces.push({
          seq: event.seq,
          ts: event.ts,
          lane: "model",
          name: "Model step",
          detail: `${event.data.model}${event.data.usage ? ` · ${event.data.usage.inputTokens + event.data.usage.outputTokens} tokens` : ""}`,
          ...(event.data.durationMs !== undefined ? { durationMs: event.data.durationMs } : {}),
          status: "ok",
        });
        projection.steps.push(buildStep(event, stepIndex++));
        const lastStep = projection.steps[projection.steps.length - 1];
        if (lastStep) stepByMessage.set(message.id, lastStep);
        projection.stepCount++;
        break;
      }
      case "assistant/attempt":
        projection.traces.push({
          seq: event.seq,
          ts: event.ts,
          lane: "model",
          name: `Retry ${event.data.attempt}`,
          detail: event.data.error,
          durationMs: event.data.durationMs,
          status: "error",
        });
        break;
      case "tool/result": {
        const call = calls.get(event.data.callId);
        if (call) {
          call.output = event.data.output;
          call.isError = event.data.isError;
          call.durationMs = event.data.durationMs;
          call.status = event.data.isError ? "error" : "done";
          if (event.data.meta) call.meta = event.data.meta;
        }
        const owningMessage = messageByCall.get(event.data.callId);
        const owningStep = owningMessage ? stepByMessage.get(owningMessage.id) : undefined;
        if (owningMessage && owningStep && owningMessage.toolCalls.every((entry) => entry.status !== "running")) {
          owningStep.status = owningMessage.toolCalls.some((entry) => entry.status === "error") ? "error" : "done";
          owningStep.endedAt = event.ts;
        }
        projection.traces.push({
          seq: event.seq,
          ts: event.ts,
          lane: "tools",
          name: event.data.name,
          detail: `${event.data.isError ? "failed" : "ok"} · ${event.data.output.length} chars`,
          durationMs: event.data.durationMs,
          status: event.data.isError ? "error" : "ok",
        });
        break;
      }
      case "approval/request": {
        const detail = approvalDetail(calls.get(event.data.callId));
        projection.approvals.push({
          approvalId: event.data.approvalId,
          callId: event.data.callId,
          toolName: event.data.toolName,
          summary: event.data.summary,
          ...(detail !== undefined ? { detail } : {}),
          ...(event.data.displayReason !== undefined ? { displayReason: event.data.displayReason } : {}),
          ...(event.data.expiresAt !== undefined ? { expiresAt: event.data.expiresAt } : {}),
        });
        projection.traces.push({ seq: event.seq, ts: event.ts, lane: "human", name: `Approve ${event.data.toolName}`, detail: event.data.summary, status: "running" });
        break;
      }
      case "approval/decision": {
        projection.approvals = projection.approvals.filter((approval) => approval.approvalId !== event.data.approvalId);
        projection.traces.push({
          seq: event.seq,
          ts: event.ts,
          lane: "human",
          name: event.data.decision === "approved" ? "Approved" : "Denied",
          detail: event.data.scope,
          status: event.data.decision === "approved" ? "ok" : "error",
        });
        break;
      }
      case "question/request":
        projection.questions.push({
          questionId: event.data.questionId,
          callId: event.data.callId,
          question: event.data.question,
          ...(event.data.header !== undefined ? { header: event.data.header } : {}),
          options: event.data.options,
          multiple: event.data.multiple,
        });
        break;
      case "question/answer":
        projection.questions = projection.questions.filter((entry) => entry.questionId !== event.data.questionId);
        break;
      case "steer/receipt":
        projection.traces.push({
          seq: event.seq,
          ts: event.ts,
          lane: "human",
          name: "Steer",
          detail: firstLine(event.data.text),
          status: "ok",
        });
        break;
      case "file/change": {
        const existing = fileMap.get(event.data.path);
        fileMap.set(event.data.path, {
          ...event.data,
          additions: (existing?.additions ?? 0) + event.data.additions,
          deletions: (existing?.deletions ?? 0) + event.data.deletions,
          touches: (existing?.touches ?? 0) + 1,
        });
        (projection.latestTurnFiles ??= []).push(event.data);
        projection.traces.push({
          seq: event.seq,
          ts: event.ts,
          lane: "files",
          name: `${event.data.kind === "add" ? "Create" : event.data.kind === "delete" ? "Delete" : "Edit"} ${event.data.path}`,
          detail: `+${event.data.additions} −${event.data.deletions}`,
          status: "ok",
        });
        break;
      }
      case "todo/update":
        projection.todos = event.data.todos;
        break;
      case "context/snapshot":
        projection.context = event.data;
        break;
      case "pr-watch/state":
        projection.prWatch = {
          prKey: event.data.prKey,
          label: event.data.label,
          tone: event.data.tone,
          ...(event.data.needsUser ? { needsUser: true } : {}),
          turns: event.data.turns,
          automaticTurns: event.data.automaticTurns,
          updatedAt: event.data.updatedAt,
        };
        break;
      case "compaction":
        projection.traces.push({
          seq: event.seq,
          ts: event.ts,
          lane: "model",
          name: "Compacted context",
          detail: `${event.data.beforeTokens} → ${event.data.afterTokens} tokens`,
          status: "ok",
        });
        break;
      case "subagent/start": {
        const view: SubagentView = {
          childSessionId: event.data.childSessionId,
          description: event.data.description,
          agentType: event.data.agentType,
          background: event.data.background,
          status: "running",
        };
        subagentMap.set(view.childSessionId, view);
        projection.subagents.push(view);
        projection.traces.push({ seq: event.seq, ts: event.ts, lane: "tools", name: `Subagent · ${event.data.agentType}`, detail: event.data.description, status: "running" });
        break;
      }
      case "subagent/end": {
        const view = subagentMap.get(event.data.childSessionId);
        if (view) {
          view.status = event.data.status;
          if (event.data.summary !== undefined) view.summary = event.data.summary;
        }
        projection.traces.push({
          seq: event.seq,
          ts: event.ts,
          lane: "tools",
          name: `Subagent ${event.data.status}`,
          detail: event.data.summary ?? "",
          status: event.data.status === "completed" ? "ok" : "error",
        });
        break;
      }
      case "job/start": {
        const view: JobView = { jobId: event.data.jobId, command: event.data.command, cwd: event.data.cwd, output: "", status: "running" };
        jobMap.set(view.jobId, view);
        projection.jobs.push(view);
        break;
      }
      case "job/output": {
        const view = jobMap.get(event.data.jobId);
        if (view) view.output = tail(view.output + event.data.chunk, 20_000);
        break;
      }
      case "job/end": {
        const view = jobMap.get(event.data.jobId);
        if (view) {
          view.status = "done";
          view.exitCode = event.data.exitCode;
          view.durationMs = event.data.durationMs;
        }
        break;
      }
      case "system/notice":
        projection.notices.push({ seq: event.seq, ts: event.ts, text: event.data.text, level: event.data.level ?? "info" });
        break;
      case "error":
        projection.error = event.data.message;
        break;
      default:
        break;
    }

    this.openTurn = openTurn;
    this.stepIndex = stepIndex;
  }

  snapshot(): SessionProjection {
    const projection = this.projection;
    projection.files = [...this.fileMap.values()];
    projection.jobs = [...this.jobMap.values()];
    projection.subagents = [...this.subagentMap.values()];
    projection.status = projection.approvals.length > 0 || projection.questions.length > 0
      ? "waiting"
      : this.openTurn
        ? "running"
        : projection.error
          ? "error"
          : "idle";
    if (this.openTurn) {
      const lastStep = projection.steps[projection.steps.length - 1];
      if (lastStep && lastStep.status === "running") lastStep.status = "running";
    } else {
      for (const step of projection.steps) if (step.status === "running") step.status = "done";
    }
    return projection;
  }
}

export function projectSession(events: readonly SessionEvent[]): SessionProjection {
  const accumulator = new ProjectionAccumulator();
  for (const event of events) accumulator.push(event);
  return accumulator.snapshot();
}

export interface ModelEntry {
  seq: number;
  message: ChatMessage;
}

export function deriveModelEntries(events: readonly SessionEvent[]): {
  entries: ModelEntry[];
  summary?: string;
  replacedThrough: number;
} {
  let summary: string | undefined;
  let replacedThrough = 0;
  let compactionSeq = -1;
  for (const event of events) {
    if (event.type === "compaction" && event.seq > compactionSeq) {
      compactionSeq = event.seq;
      summary = event.data.summary;
      replacedThrough = event.data.replacedThroughSeq;
    }
  }

  const entries: ModelEntry[] = [];
  for (const event of events) {
    if (event.seq <= replacedThrough) continue;
    switch (event.type) {
      case "user/message": {
        const attachments = event.data.attachments ?? [];
        const textAttachments = attachments
          .filter((attachment) => attachment.content && !isImageAttachment(attachment))
          .map((attachment) => `<attachment name="${attachment.name}">\n${attachment.content}\n</attachment>`)
          .join("\n");
        const imageParts = attachments
          .filter((attachment) => attachment.content && isImageAttachment(attachment))
          .map((attachment) => ({ type: "image_url" as const, image_url: { url: imageDataUrl(attachment) } }));
        const content = textAttachments ? `${event.data.text}\n\n${textAttachments}` : event.data.text;
        entries.push({
          seq: event.seq,
          message: { role: "user", content, ...(imageParts.length > 0 ? { parts: imageParts } : {}) },
        });
        break;
      }
      case "assistant/message": {
        if (!event.data.text && event.data.toolCalls.length === 0) break;
        const toolCalls: ToolCall[] = event.data.toolCalls.map((call) => ({
          id: call.id,
          name: call.name,
          arguments: call.arguments,
        }));
        entries.push({
          seq: event.seq,
          message: {
            role: "assistant",
            content: event.data.text,
            ...(toolCalls.length > 0 ? { toolCalls } : {}),
          },
        });
        break;
      }
      case "tool/result":
        if (event.data.parentCallId) break;
        entries.push({
          seq: event.seq,
          message: {
            role: "tool",
            toolCallId: event.data.callId,
            name: event.data.name,
            content: event.data.output,
          },
        });
        if (event.data.parts && event.data.parts.length > 0) {
          // OpenAI-compatible tool messages are text only, so image output
          // from a tool is delivered in a following user turn.
          const target = typeof event.data.meta?.path === "string" ? `: ${event.data.meta.path}` : "";
          entries.push({
            seq: event.seq,
            message: {
              role: "user",
              content: `[image returned by the ${event.data.name} tool${target}]`,
              parts: event.data.parts,
            },
          });
        }
        break;
      default:
        break;
    }
  }
  return { entries: orderToolResults(entries), replacedThrough, ...(summary !== undefined ? { summary } : {}) };
}

function orderToolResults(entries: ModelEntry[]): ModelEntry[] {
  const out: ModelEntry[] = [];
  let index = 0;
  while (index < entries.length) {
    const entry = entries[index];
    if (!entry) break;
    out.push(entry);
    index++;
    if (entry.message.role === "assistant" && entry.message.toolCalls && entry.message.toolCalls.length > 0) {
      const ids = entry.message.toolCalls.map((call) => call.id);
      const toolEntries: ModelEntry[] = [];
      while (index < entries.length && entries[index]?.message.role === "tool") {
        const toolEntry = entries[index];
        if (toolEntry) toolEntries.push(toolEntry);
        index++;
      }
      toolEntries.sort(
        (a, b) => ids.indexOf(a.message.toolCallId ?? "") - ids.indexOf(b.message.toolCallId ?? ""),
      );
      out.push(...toolEntries);
    }
  }
  return out;
}

export function deriveModelContext(events: readonly SessionEvent[]): { messages: ChatMessage[]; summary?: string } {
  const { entries, summary, replacedThrough } = deriveModelEntries(events);
  const messages = entries.map((entry) => entry.message);
  const balanced = replacedThrough > 0 ? dropUnpairedTailHead(messages) : messages;
  const merged = mergeConsecutiveUser(balanced);
  const note = backgroundJobNote(events);
  if (note) merged.push({ role: "user", content: note });
  return { messages: merged, ...(summary !== undefined ? { summary } : {}) };
}

function backgroundJobNote(events: readonly SessionEvent[]): string | undefined {
  let lastUserSeq = 0;
  for (const event of events) {
    if (event.type === "user/message") lastUserSeq = event.seq;
  }
  const backgroundChildren = new Set<string>();
  const descriptions = new Map<string, string>();
  for (const event of events) {
    if (event.type !== "subagent/start") continue;
    descriptions.set(event.data.childSessionId, event.data.description);
    if (event.data.background) backgroundChildren.add(event.data.childSessionId);
  }
  const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}…` : text);
  const lines: string[] = [];
  for (const event of events) {
    if (event.seq <= lastUserSeq) continue;
    if (event.type === "job/end") {
      lines.push(`- background job ${event.data.jobId} finished with exit code ${event.data.exitCode ?? "unknown"}`);
    } else if (event.type === "subagent/end" && backgroundChildren.has(event.data.childSessionId)) {
      const description = descriptions.get(event.data.childSessionId) ?? event.data.childSessionId;
      lines.push(
        `- subagent "${clip(description, 80)}" (${event.data.childSessionId}) finished (${event.data.status}): ${clip(event.data.summary ?? "", 1200)}`,
      );
    }
  }
  if (lines.length === 0) return undefined;
  return `[background work]\n${lines.join("\n")}\nInspect and verify this work with task_output before relaying it. Read job output with background_output.`;
}

function dropUnpairedTailHead(messages: ChatMessage[]): ChatMessage[] {
  let start = 0;
  while (start < messages.length && messages[start]?.role !== "user") start++;
  return messages.slice(start);
}

function mergeConsecutiveUser(messages: ChatMessage[]): ChatMessage[] {
  const merged: ChatMessage[] = [];
  for (const message of messages) {
    const previous = merged[merged.length - 1];
    if (previous && previous.role === "user" && message.role === "user") {
      const parts = [...(previous.parts ?? []), ...(message.parts ?? [])];
      merged[merged.length - 1] = {
        role: "user",
        content: `${previous.content}\n\n${message.content}`,
        ...(parts.length > 0 ? { parts } : {}),
      };
    } else {
      merged.push(message);
    }
  }
  return merged;
}

function isImageAttachment(attachment: Attachment): boolean {
  return (attachment.mime ?? "").startsWith("image/");
}

function imageDataUrl(attachment: Attachment): string {
  const content = attachment.content ?? "";
  if (content.startsWith("data:")) return content;
  return `data:${attachment.mime ?? "image/png"};base64,${content}`;
}

function buildStep(event: Extract<SessionEvent, { type: "assistant/message" }>, index: number): StepSummary {
  const names = event.data.toolCalls.map((call) => call.name);
  const kind = classify(names);
  const title = {
    plan: "Plan",
    edit: "Edit code",
    shell: "Run command",
    search: "Explore",
    delegate: "Delegate",
    verify: "Verify",
    reason: "Reason",
  }[kind];
  return {
    id: event.id,
    seq: event.seq,
    index,
    title,
    kind,
    status: event.data.toolCalls.length > 0 ? "running" : "done",
    startedAt: event.ts,
    endedAt: event.data.durationMs !== undefined ? event.ts + event.data.durationMs : undefined,
    items: event.data.toolCalls.map((call) => summarizeCall(call.name, call.arguments)),
  };
}

function classify(names: string[]): StepKind {
  if (names.some((name) => ["edit", "write", "multi_edit", "apply_patch"].includes(name))) return "edit";
  if (names.includes("task")) return "delegate";
  if (names.some((name) => ["shell", "background_run", "background_output"].includes(name))) return "shell";
  if (names.some((name) => ["todo_write", "submit_plan"].includes(name))) return "plan";
  if (names.some((name) => ["read", "glob", "grep", "web_fetch", "web_search", "tool_search", "skill"].includes(name))) return "search";
  return "reason";
}

function approvalDetail(call: UiToolCall | undefined): string | undefined {
  if (!call) return undefined;
  const input = call.input;
  if (typeof input === "string") return input || undefined;
  if (input === null || typeof input !== "object") return undefined;
  const record = input as Record<string, unknown>;
  const pick = (...keys: string[]): string | undefined => {
    for (const key of keys) {
      const value = record[key];
      if (typeof value === "string" && value.trim()) return value;
    }
    return undefined;
  };
  if (call.name === "shell") return pick("command");
  if (["read", "write", "edit", "multi_edit"].includes(call.name)) return pick("path", "file_path");
  if (["grep", "glob"].includes(call.name)) return pick("pattern");
  if (call.name === "web_fetch") return pick("url");
  if (call.name === "web_search") return pick("query");
  if (call.name === "task") return pick("description", "prompt");
  return pick("path", "command", "query", "url", "description");
}

function summarizeCall(name: string, rawArgs: string): string {
  const args = parseArgs(rawArgs) as Record<string, unknown>;
  const target = args.path ?? args.pattern ?? args.query ?? args.url ?? args.command ?? args.description ?? args.prompt;
  const text = typeof target === "string" ? target : "";
  return text ? `${name} ${text}` : name;
}

function parseArgs(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

function firstLine(text: string): string {
  const line = text.split("\n")[0] ?? "";
  return line.length > 140 ? `${line.slice(0, 140)}…` : line;
}

function tail(text: string, max: number): string {
  return text.length <= max ? text : `…${text.slice(text.length - max)}`;
}
