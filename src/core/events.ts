import type { ChatContentPart } from "../llm/types.js";

export type PermissionMode = "ask" | "auto" | "full";
export type AgentMode = "build" | "plan" | "research" | "orchestrator";
export type AutonomyLevel = 0 | 1 | 2 | 3 | 4;

export const AUTONOMY_LABELS = ["Ask first", "Edit files", "Run tests", "Open PRs", "Deploy"] as const;

export interface TodoItem {
  id: string;
  content: string;
  status: "pending" | "in_progress" | "completed" | "cancelled";
  priority?: "low" | "medium" | "high";
}

export interface Usage {
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  reasoningTokens?: number;
  costUsd?: number;
}

export interface ToolCallPart {
  id: string;
  name: string;
  arguments: string;
}

export interface Attachment {
  name: string;
  path?: string;
  mime?: string;
  content?: string;
}

export type QueueStatus = "queued" | "running" | "completed" | "failed";

export interface QueueItem {
  id: string;
  text: string;
  attachments?: Attachment[];
  status: QueueStatus;
  createdAt: number;
  steer?: boolean;
  error?: string;
}

export interface FileChangeRecord {
  path: string;
  kind: "add" | "modify" | "delete";
  additions: number;
  deletions: number;
  beforeHash?: string;
  afterHash?: string;
  diff?: string;
}

export interface TurnReason {
  kind: "completed" | "aborted" | "error" | "max-steps" | "steered";
  message?: string;
}

interface EventEnvelope<T extends string, P> {
  id: string;
  seq: number;
  ts: number;
  type: T;
  data: P;
  hash?: string;
}

export type SessionEvent =
  | EventEnvelope<"session/created", {
      sessionId: string;
      title: string;
      cwd: string;
      model: string;
      permission: PermissionMode;
      mode: AgentMode;
      parentSessionId?: string;
      forkedFrom?: { sessionId: string; seq: number };
    }>
  | EventEnvelope<"session/title", { title: string }>
  | EventEnvelope<"session/model", { model: string; effort?: string }>
  | EventEnvelope<"session/mode", { mode: AgentMode }>
  | EventEnvelope<"session/permission", { permission: PermissionMode; autonomy?: AutonomyLevel }>
  | EventEnvelope<"session/rewind", { toSeq: number }>
  | EventEnvelope<"session/archived", { archived: boolean }>
  | EventEnvelope<"turn/start", { turnId: string }>
  | EventEnvelope<"turn/end", { turnId: string; reason: TurnReason; chainHash?: string }>
  | EventEnvelope<"user/message", { text: string; attachments?: Attachment[] }>
  | EventEnvelope<"assistant/message", {
      text: string;
      reasoning?: string;
      toolCalls: ToolCallPart[];
      model: string;
      stopReason?: string;
      usage?: Usage;
      durationMs?: number;
      firstTokenMs?: number;
    }>
  | EventEnvelope<"assistant/attempt", {
      attempt: number;
      error: string;
      durationMs: number;
      retryable: boolean;
    }>
  | EventEnvelope<"system/notice", { text: string; level?: "info" | "warn" | "error" }>
  | EventEnvelope<"step/start", { stepId: string }>
  | EventEnvelope<"step/end", { stepId: string; reason: "continued" | "completed" | "aborted" | "error" }>
  | EventEnvelope<"context/snapshot", {
      systemTokens: number;
      toolsTokens: number;
      messagesTokens: number;
      totalTokens: number;
      maxTokens: number;
      toolCount: number;
      omitted?: { tools?: number; messages?: number };
    }>
  | EventEnvelope<"tool/call", { callId: string; name: string; input: unknown; parentCallId?: string }>
  | EventEnvelope<"tool/result", {
      callId: string;
      name: string;
      output: string;
      isError: boolean;
      durationMs: number;
      truncated?: boolean;
      spillPath?: string;
      meta?: Record<string, unknown>;
      parentCallId?: string;
      parts?: ChatContentPart[];
    }>
  | EventEnvelope<"approval/request", {
      approvalId: string;
      callId: string;
      toolName: string;
      summary: string;
      displayReason?: string;
      expiresAt?: number;
    }>
  | EventEnvelope<"permission/decision", {
      callId: string;
      toolName: string;
      decision: "allow" | "ask" | "deny";
      argumentHash: string;
      approvalId?: string;
    }>
  | EventEnvelope<"approval/decision", {
      approvalId: string;
      callId: string;
      decision: "approved" | "denied";
      scope: "once" | "session" | "always";
    }>
  | EventEnvelope<"question/request", {
      questionId: string;
      callId: string;
      question: string;
      header?: string;
      options: string[];
      multiple: boolean;
    }>
  | EventEnvelope<"question/answer", { questionId: string; answers: string[] }>
  | EventEnvelope<"steer/receipt", { text: string; atSeq: number; lastToolCalls: string[] }>
  | EventEnvelope<"file/change", FileChangeRecord>
  | EventEnvelope<"todo/update", { todos: TodoItem[] }>
  | EventEnvelope<"queue/update", { items: QueueItem[] }>
  | EventEnvelope<"compaction", {
      summary: string;
      replacedThroughSeq: number;
      beforeTokens: number;
      afterTokens: number;
      model?: string;
      replacedMessages?: number;
    }>
  | EventEnvelope<"subagent/start", {
      childSessionId: string;
      description: string;
      agentType: string;
      background: boolean;
    }>
  | EventEnvelope<"subagent/end", {
      childSessionId: string;
      status: "completed" | "failed" | "cancelled";
      summary?: string;
    }>
  | EventEnvelope<"job/start", { jobId: string; command: string; cwd: string }>
  | EventEnvelope<"job/output", { jobId: string; stream: "stdout" | "stderr"; chunk: string }>
  | EventEnvelope<"job/end", { jobId: string; exitCode: number | null; signal?: string; durationMs: number }>
  | EventEnvelope<"skill/loaded", { name: string; path: string }>
  | EventEnvelope<"memory/update", { action: "add" | "remove"; entry: string }>
  | EventEnvelope<"pr-watch/state", {
      prKey: string;
      label: string;
      tone: "neutral" | "success" | "warning" | "danger";
      status?: string;
      reason?: string;
      needsUser?: boolean;
      turns: number;
      automaticTurns: number;
      updatedAt: number;
    }>
  | EventEnvelope<"hook/result", { hook: string; status: "ok" | "blocked" | "error"; output?: string }>
  | EventEnvelope<"error", { message: string; code?: string; details?: unknown }>;

export type SessionEventType = SessionEvent["type"];

export type EventData<T extends SessionEventType> = Extract<SessionEvent, { type: T }>["data"];

export type EventOf<T extends SessionEventType> = Extract<SessionEvent, { type: T }>;

export function isEvent<T extends SessionEventType>(event: SessionEvent, type: T): event is EventOf<T> {
  return event.type === type;
}
