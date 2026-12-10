import type { Session } from "./session.js";
import type { PermissionMode, AgentMode } from "./events.js";

export interface BootstrapSessionInput {
  title: string;
  cwd: string;
  model: string;
  permission: PermissionMode;
  mode: AgentMode;
  parentSessionId?: string;
  forkedFrom?: { sessionId: string; seq: number };
}

export function bootstrapSession(session: Session, input: BootstrapSessionInput): void {
  if (session.all.length > 0) return;
  session.append("session/created", {
    sessionId: session.id,
    title: input.title,
    cwd: input.cwd,
    model: input.model,
    permission: input.permission,
    mode: input.mode,
    ...(input.parentSessionId ? { parentSessionId: input.parentSessionId } : {}),
    ...(input.forkedFrom ? { forkedFrom: input.forkedFrom } : {}),
  });
}
