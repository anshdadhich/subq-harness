import type { AgentMode, Attachment, PermissionMode, QueueItem, SessionEvent, TodoItem, Usage } from "./core/events.js";
import type { SessionProjection } from "./core/projection.js";
import type { JsonSchema } from "./llm/types.js";

export const SUBAGENT_REPORT_MARKER = "[subagent report]";

export interface McpToolInfo {
  server: string;
  name: string;
  qualifiedName: string;
  description: string;
  inputSchema: JsonSchema;
}

export interface McpServerStatus {
  name: string;
  status: "connected" | "error" | "disabled";
  toolCount: number;
  error?: string;
}

export interface SkillSummary {
  name: string;
  description: string;
  path: string;
  source: string;
}

export interface MemoryEntry {
  id: string;
  text: string;
  source: string;
  pinned?: boolean;
  createdAt: number;
}

export type QueuedMessage = QueueItem;

export interface LiveFrame {
  sessionId: string;
  type: "text" | "reasoning" | "attempt" | "tool";
  text?: string;
  attempt?: number;
  error?: string;
  toolName?: string;
}

export interface SessionSummary {
  id: string;
  title: string;
  model: string;
  cwd: string;
  createdAt: number;
  status: "idle" | "running" | "waiting" | "error";
  turnCount: number;
  lastSeq: number;
  parentSessionId?: string;
  archived?: boolean;
  tokens?: number;
}

export interface ToolInfo {
  name: string;
  description: string;
  source: "builtin" | "mcp" | "plugin";
  enabled: boolean;
  parameters: JsonSchema;
  server?: string;
}

export interface PublicConfig {
  model: string;
  baseUrl: string;
  hasApiKey: boolean;
  contextWindow: number;
  maxOutputTokens: number;
  permission: PermissionMode;
  autonomy: number;
  mode: AgentMode;
  compactionTrigger: number;
  theme: "light" | "dark";
  maxSteps: number;
  reasoningEffort?: string;
}

export interface WorkspaceState {
  workspace: { name: string; path: string };
  config: PublicConfig;
  sessions: SessionSummary[];
  tools: ToolInfo[];
  mcp: McpServerStatus[];
  skills: SkillSummary[];
  memory: MemoryEntry[];
  primarySessionId?: string;
  version: string;
}

export interface SessionDetail {
  summary: SessionSummary;
  projection: SessionProjection;
  queue: QueuedMessage[];
}

export interface SendMessageInput {
  text: string;
  mode?: "queue" | "steer";
  attachments?: Attachment[];
}

export interface UpdateSessionInput {
  title?: string;
  model?: string;
  effort?: string;
  mode?: AgentMode;
  permission?: PermissionMode;
  autonomy?: number;
}

export interface CreateSessionInput {
  title?: string;
  model?: string;
  cwd?: string;
}

export interface DirEntry {
  name: string;
  path: string;
}

export interface DirListing {
  path: string;
  parent?: string;
  home?: string;
  dirs: DirEntry[];
}

export interface ProviderModelInfo {
  id: string;
  name?: string;
  baseUrl: string;
  hasApiKey: boolean;
}

export interface ModelInfo {
  id: string;
  name?: string;
  ownedBy?: string;
  contextWindow?: number;
  baseUrl?: string;
  hasApiKey?: boolean;
}

export interface UpdateModelInput {
  name?: string;
  baseUrl?: string;
  apiKey?: string;
}

export interface AddModelInput {
  model: string;
  baseUrl: string;
  apiKey: string;
  name?: string;
}

export interface FileView {
  path: string;
  content: string;
  original?: string;
  diff?: string;
}

export type StreamFrame =
  | { kind: "event"; event: SessionEvent }
  | { kind: "live"; frame: LiveFrame }
  | { kind: "queue"; queue: QueuedMessage[] };

export interface ReadyFrame {
  sessionId: string;
  lastSeq: number;
  queue: QueuedMessage[];
}

export interface SessionStreamHandlers {
  onReady(frame: ReadyFrame): void;
  onEvent(event: SessionEvent): void;
  onLive(frame: LiveFrame): void;
  onQueue(queue: QueuedMessage[]): void;
  onError(error: Error): void;
}

export interface ApiResult<T> {
  ok: boolean;
  status: number;
  data?: T;
  error?: string;
}

export type { AgentMode, Attachment, PermissionMode, SessionEvent, TodoItem, Usage, SessionProjection, QueueItem };
