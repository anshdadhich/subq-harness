import type { HarnessConfig } from "../core/config.js";
import type { Session } from "../core/session.js";
import type { SessionStore } from "../core/store.js";
import type { SessionHub } from "../core/hub.js";
import type { LlmProvider } from "../llm/types.js";
import type { SubagentInfo, SubagentManager, SubagentRequest, SubagentResult, ToolServices } from "../core/contracts.js";
import type { ToolRegistry } from "../tools/types.js";
import { ToolRegistry as Registry } from "../tools/types.js";
import { AgentLoop } from "./loop.js";
import type { LiveFrame } from "../protocol.js";
import { bootstrapSession } from "../core/lifecycle.js";
import { sessionPermissionMode } from "../permissions/service.js";

export interface SubagentManagerDeps {
  config: HarnessConfig;
  cwd: string;
  llm: LlmProvider;
  tools: ToolRegistry;
  store: SessionStore;
  hub: SessionHub;
  onLive?: (frame: LiveFrame) => void;
  onSettled?: (report: SubagentSettlement) => void;
}

export interface SubagentSettlement {
  parentSession: Session;
  childSessionId: string;
  description: string;
  status: "completed" | "failed";
  output: string;
}

interface ChildRecord {
  session: Session;
  loop: AgentLoop;
  description: string;
  type: string;
  status: "running" | "completed" | "failed" | "cancelled";
  cancelled?: boolean;
  output?: string;
  promise: Promise<SubagentResult>;
}

const MAX_DEPTH = 2;
const MAX_CONCURRENT = 12;

const EXPLORE_TOOLS = new Set(["read", "glob", "grep", "web_fetch", "web_search", "skill", "tool_search", "background_output", "background_list"]);
const VERIFIER_TOOLS = new Set([...EXPLORE_TOOLS, "shell", "todo_write"]);

export class SubagentManagerImpl implements SubagentManager {
  private readonly deps: SubagentManagerDeps;
  private services: ToolServices | undefined;
  private readonly children = new Map<string, ChildRecord>();
  private readonly depths = new Map<string, number>();

  constructor(deps: SubagentManagerDeps) {
    this.deps = deps;
  }

  bind(services: ToolServices): void {
    this.services = services;
  }

  async spawn(request: SubagentRequest): Promise<SubagentResult> {
    const { sessionId } = this.spawnBackground(request);
    return this.wait(sessionId);
  }

  spawnBackground(request: SubagentRequest): { sessionId: string } {
    if (!this.services) throw new Error("Subagent manager is not attached to the runtime yet.");
    const active = [...this.children.values()].filter((child) => child.status === "running").length;
    if (active >= MAX_CONCURRENT) {
      throw new Error(`Subagent concurrency limit reached (${MAX_CONCURRENT} running). Wait for one to finish or cancel it.`);
    }

    const parentDepth = this.depths.get(request.parentSession.id) ?? 0;
    const depth = parentDepth + 1;
    if (depth > MAX_DEPTH) {
      throw new Error(`Subagent depth limit reached (${MAX_DEPTH}). Finish this task directly instead of delegating further.`);
    }

    const { config, cwd, llm, store, hub } = this.deps;
    const type = request.type ?? "general";
    const model = config.subagentModel ?? config.model;
    const session = store.createSession({
      cwd: request.cwd || cwd,
      model,
      title: `Subagent: ${request.description}`,
      parentSessionId: request.parentSession.id,
    });
    session.subscribe((event) => hub.publish(session.id, event));
    bootstrapSession(session, {
      title: `Subagent: ${request.description}`,
      cwd: request.cwd || cwd,
      model,
      permission: sessionPermissionMode(request.parentSession) ?? config.permission,
      mode: "build",
      parentSessionId: request.parentSession.id,
    });
    this.depths.set(session.id, depth);

    const childTools = this.childTools(type, depth);
    const loop = new AgentLoop({
      config,
      llm,
      tools: childTools,
      services: this.services,
      cwd: request.cwd || cwd,
      isSubagent: true,
      subagentType: type,
      ...(depth < MAX_DEPTH ? { availableSubagents: ["explore", "worker", "verifier", "reviewer", "general"] } : {}),
      ...(this.deps.onLive ? { onLive: this.deps.onLive } : {}),
    });

    request.parentSession.append("subagent/start", {
      childSessionId: session.id,
      description: request.description,
      agentType: type,
      background: request.background === true,
    });

    const record: ChildRecord = {
      session,
      loop,
      description: request.description,
      type,
      status: "running",
      promise: Promise.resolve({ sessionId: session.id, output: "", status: "cancelled" }),
    };

    const onAbort = () => loop.interrupt("Parent cancelled the delegated task");
    if (!request.background) request.signal?.addEventListener("abort", onAbort, { once: true });

    record.promise = (async (): Promise<SubagentResult> => {
      try {
        const result = await loop.run(session, request.prompt);
        const cancelled = record.cancelled === true || request.signal?.aborted === true;
        record.status = cancelled ? "cancelled" : "completed";
        record.output = result.text;
        request.parentSession.append("subagent/end", {
          childSessionId: session.id,
          status: cancelled ? "cancelled" : "completed",
          summary: clip(result.text, 1_500),
        });
        if (!cancelled) {
          this.deps.onSettled?.({
            parentSession: request.parentSession,
            childSessionId: session.id,
            description: request.description,
            status: "completed",
            output: result.text,
          });
        }
        return { sessionId: session.id, output: result.text, status: cancelled ? "cancelled" : "completed" };
      } catch (error) {
        const cancelled = record.cancelled === true || request.signal?.aborted === true;
        record.status = cancelled ? "cancelled" : "failed";
        const message = error instanceof Error ? error.message : String(error);
        record.output = message;
        request.parentSession.append("subagent/end", {
          childSessionId: session.id,
          status: cancelled ? "cancelled" : "failed",
          summary: clip(message, 500),
        });
        if (!cancelled) {
          this.deps.onSettled?.({
            parentSession: request.parentSession,
            childSessionId: session.id,
            description: request.description,
            status: "failed",
            output: message,
          });
        }
        return { sessionId: session.id, output: message, status: cancelled ? "cancelled" : "failed" };
      } finally {
        request.signal?.removeEventListener("abort", onAbort);
      }
    })();

    this.children.set(session.id, record);
    return { sessionId: session.id };
  }

  wait(sessionId: string): Promise<SubagentResult> {
    const record = this.children.get(sessionId);
    if (!record) return Promise.resolve({ sessionId, output: "Unknown subagent.", status: "failed" });
    return record.promise;
  }

  output(sessionId: string): string | undefined {
    return this.children.get(sessionId)?.output;
  }

  send(sessionId: string, text: string): boolean {
    const record = this.children.get(sessionId);
    if (!record || record.status !== "running") return false;
    record.session.append("user/message", { text });
    return true;
  }

  cancel(sessionId: string): boolean {
    const record = this.children.get(sessionId);
    if (!record || record.status !== "running") return false;
    record.cancelled = true;
    record.loop.interrupt("Subagent cancelled");
    return true;
  }

  cancelForParent(parentSessionId: string): void {
    for (const record of this.children.values()) {
      if (record.status !== "running") continue;
      const created = record.session.first("session/created");
      if (created?.data.parentSessionId !== parentSessionId) continue;
      record.cancelled = true;
      record.loop.interrupt("The parent session was stopped");
    }
  }

  list(): SubagentInfo[] {
    return [...this.children.values()].map((child) => ({
      sessionId: child.session.id,
      description: child.description,
      type: child.type,
      status: child.status,
    }));
  }

  private childTools(type: string, depth: number): ToolRegistry {
    const registry = new Registry();
    for (const tool of this.deps.tools.list()) {
      if (tool.name === "task" && depth >= MAX_DEPTH) continue;
      if (type === "explore" && !EXPLORE_TOOLS.has(tool.name)) continue;
      if (type === "reviewer" && !EXPLORE_TOOLS.has(tool.name)) continue;
      if (type === "verifier" && !VERIFIER_TOOLS.has(tool.name)) continue;
      registry.register(tool);
    }
    return registry;
  }
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}…`;
}
