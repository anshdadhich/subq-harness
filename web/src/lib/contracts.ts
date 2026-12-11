import type {
  FileView,
  LiveFrame,
  PublicConfig,
  QueuedMessage,
  SendMessageInput,
  SessionDetail,
  SessionEvent,
  SessionSummary,
  ToolInfo,
  UpdateSessionInput,
  WorkspaceState,
} from "@harness/protocol";
import type { ApprovalView, SessionProjection } from "@harness/core/projection";

export interface StreamingState {
  active: boolean;
  text: string;
  reasoning: string;
}

export interface AppView {
  workspace?: WorkspaceState;
  sessions: SessionSummary[];
  activeSessionId?: string;
  detail?: SessionDetail;
  projection?: SessionProjection;
  queue: QueuedMessage[];
  connected: boolean;
  streaming: StreamingState;
  pendingApproval?: ApprovalView;
  loading: boolean;
  error?: string;
}

export interface AppActions {
  send(input: SendMessageInput): void;
  interrupt(): void;
  resolveApproval(
    approvalId: string,
    decision: "approved" | "denied",
    scope: "once" | "session" | "always",
    pattern?: string,
  ): Promise<boolean>;
  answerQuestion(questionId: string, answers: string[]): Promise<boolean>;
  newSession(cwd?: string): void;
  selectSession(id: string): void;
  updateSession(patch: UpdateSessionInput): void;
  setToolEnabled(name: string, enabled: boolean): void;
  addMemory(text: string): void;
  removeMemory(id: string): void;
  reloadMcp(): Promise<void>;
  forkSession(seq?: number): void;
  archiveSession(): void;
  rewindSession(seq: number): void;
  refresh(): Promise<void>;
  loadFile(path: string): Promise<FileView | undefined>;
  toast(text: string): void;
}

export interface ViewProps {
  view: AppView;
  actions: AppActions;
}

export interface NavProps extends ViewProps {
  section: SheetSection;
  onSection(section: SheetSection): void;
  onWorkspacePage(page: WorkspacePage): void;
  workspacePage?: WorkspacePage;
}

export type SheetSection = "chat" | "tasks" | "artifacts" | "traces";
export type WorkspacePage = "agents" | "runs" | "tools" | "memory";

export type { FileView, LiveFrame, PublicConfig, QueuedMessage, SessionDetail, SessionEvent, SessionSummary, ToolInfo, WorkspaceState };
