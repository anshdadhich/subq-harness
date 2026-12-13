import type { LlmProvider } from "../llm/types.js";
import type { Session } from "./session.js";
import type { SessionStore } from "./store.js";
import type { TodoItem } from "./events.js";
import type { McpServerStatus, McpToolInfo, MemoryEntry, SkillSummary } from "../protocol.js";

export type { McpServerStatus, McpToolInfo, MemoryEntry, SkillSummary };

export interface PermissionRequest {
  approvalId: string;
  toolName: string;
  input: unknown;
  summary: string;
  callId: string;
  session: Session;
  cwd: string;
  signal?: AbortSignal;
}

export interface PermissionDecision {
  outcome: "approved" | "denied";
  scope?: "once" | "session" | "always";
  pattern?: string;
  reason?: string;
}

export interface PermissionService {
  authorize(request: PermissionRequest): "allow" | "ask" | "deny";
  requestApproval(request: PermissionRequest): Promise<PermissionDecision>;
  setAutonomy(value: number): void;
  setPermission(mode: "ask" | "auto" | "full"): void;
  setApprovalAvailable(available: boolean): void;
}

export interface QuestionRequest {
  questionId: string;
  callId: string;
  question: string;
  header?: string;
  options: string[];
  multiple: boolean;
  session: Session;
  signal?: AbortSignal;
}

export interface QuestionService {
  request(request: QuestionRequest): Promise<string[] | undefined>;
  answer(questionId: string, answers: string[]): boolean;
  setAnswerAvailable(available: boolean): void;
}

export interface JobInfo {
  id: string;
  command: string;
  cwd: string;
  running: boolean;
  exitCode?: number | null;
  startedAt: number;
}

export interface JobManager {
  start(input: { command: string; cwd: string; session: Session; timeoutMs?: number }): JobInfo;
  output(id: string): string | undefined;
  stop(id: string): boolean;
  list(): JobInfo[];
  get(id: string): JobInfo | undefined;
}

export interface SubagentRequest {
  description: string;
  prompt: string;
  type?: string;
  parentSession: Session;
  cwd: string;
  signal?: AbortSignal;
  background?: boolean;
}

export interface SubagentResult {
  sessionId: string;
  output: string;
  status: "completed" | "failed" | "cancelled";
}

export interface SubagentInfo {
  sessionId: string;
  description: string;
  type: string;
  status: "running" | "completed" | "failed" | "cancelled";
}

export interface SubagentManager {
  spawn(request: SubagentRequest): Promise<SubagentResult>;
  spawnBackground(request: SubagentRequest): { sessionId: string };
  wait(sessionId: string): Promise<SubagentResult>;
  output(sessionId: string): string | undefined;
  send(sessionId: string, text: string): boolean;
  cancel(sessionId: string): boolean;
  list(): SubagentInfo[];
}

export interface McpManager {
  listTools(): McpToolInfo[];
  search(query: string, limit?: number): McpToolInfo[];
  invoke(qualifiedName: string, args: unknown, signal?: AbortSignal): Promise<{ output: string; isError?: boolean }>;
  servers(): McpServerStatus[];
  reload(): Promise<void>;
  close(): Promise<void>;
}

export interface SkillDefinition extends SkillSummary {
  content: string;
}

export interface SkillRegistry {
  list(): SkillSummary[];
  get(name: string): SkillDefinition | undefined;
  catalog(maxTokens?: number): string;
  reload(): void;
}

export interface MemoryService {
  entries(): MemoryEntry[];
  add(text: string): MemoryEntry;
  remove(id: string): boolean;
  promptBlock(): string;
}

export interface TodoStore {
  get(session: Session): TodoItem[];
  set(session: Session, todos: TodoItem[]): TodoItem[];
}

export type HookEventName =
  | "SessionStart"
  | "SessionEnd"
  | "UserPromptSubmit"
  | "PreToolUse"
  | "PostToolUse"
  | "PermissionRequest"
  | "SubagentStart"
  | "SubagentStop"
  | "Stop"
  | "PreCompact"
  | "PostCompact";

export interface HookOutcome {
  blocked?: boolean;
  reason?: string;
  additionalContext?: string;
  updatedInput?: unknown;
  updatedResult?: string;
}

export interface HookRunner {
  run(event: HookEventName, payload: Record<string, unknown>, signal?: AbortSignal): Promise<HookOutcome>;
}

export interface ToolServices {
  permissions: PermissionService;
  questions: QuestionService;
  store: SessionStore;
  jobs: JobManager;
  subagents: SubagentManager;
  mcp: McpManager;
  skills: SkillRegistry;
  memory: MemoryService;
  todos: TodoStore;
  hooks: HookRunner;
  llm: LlmProvider;
}
