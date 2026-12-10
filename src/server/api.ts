import type { Session } from "../core/session.js";
import type { HarnessConfig } from "../core/config.js";
import type { SessionEvent } from "../core/events.js";
import type {
  FileView,
  LiveFrame,
  McpServerStatus,
  MemoryEntry,
  QueuedMessage,
  SendMessageInput,
  SessionDetail,
  SessionSummary,
  SkillSummary,
  ToolInfo,
  UpdateSessionInput,
  WorkspaceState,
} from "../protocol.js";

export type * from "../protocol.js";

export interface RewindResult {
  session: Session;
  restored: string[];
  skipped: string[];
}

export interface HarnessApi {
  readonly cwd: string;
  readonly config: HarnessConfig;
  workspaceState(): Promise<WorkspaceState>;
  listSessions(): SessionSummary[];
  createSession(input?: { title?: string; model?: string }): Session;
  openSession(id: string): Session | undefined;
  sessionDetail(id: string): SessionDetail | undefined;
  sendMessage(id: string, input: SendMessageInput): Promise<{ queued: boolean; steered: boolean }>;
  interrupt(id: string): boolean;
  steerQueued(id: string, messageId: string): boolean;
  removeQueued(id: string, messageId: string): boolean;
  moveQueued(id: string, messageId: string, offset: number): boolean;
  deleteSession(id: string): boolean;
  deleteWorkspace(cwd: string): number;
  resolveApproval(
    sessionId: string,
    approvalId: string,
    decision: "approved" | "denied",
    scope: "once" | "session" | "always",
  ): boolean;
  updateSession(id: string, patch: UpdateSessionInput): void;
  forkSession(id: string, seq?: number): Session;
  rewindSession(id: string, seq: number): RewindResult;
  archiveSession(id: string): void;
  fileView(id: string, filePath: string): FileView | undefined;
  setToolEnabled(name: string, enabled: boolean): void;
  mcpStatus(): McpServerStatus[];
  reloadMcp(): Promise<void>;
  skillList(): SkillSummary[];
  memoryList(): MemoryEntry[];
  addMemory(text: string): MemoryEntry;
  removeMemory(id: string): boolean;
  listModels(): Promise<string[]>;
  addModel(input: { model: string; baseUrl: string; apiKey: string }): Promise<{ model: string; effortSupported: boolean }>;
  listTools(): ToolInfo[];
  subscribe(listener: (event: { sessionId: string; event: SessionEvent }) => void): () => void;
  subscribeLive(listener: (frame: LiveFrame) => void): () => void;
  subscribeQueue(listener: (sessionId: string, queue: QueuedMessage[]) => void): () => void;
}
