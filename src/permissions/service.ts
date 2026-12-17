import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { PermissionDecision, PermissionRequest, PermissionService } from "../core/contracts.js";
import type { HarnessConfig, PermissionRules } from "../core/config.js";
import type { AgentMode } from "../core/events.js";
import type { Session } from "../core/session.js";
import { deferred, type Deferred } from "../shared/deferred.js";

const READ_ONLY_TOOLS = new Set([
  "read",
  "glob",
  "grep",
  "todo_write",
  "skill",
  "tool_search",
  "submit_plan",
  "question",
  "background_output",
  "background_list",
  "task_output",
  "git_status",
  "git_diff",
]);

const HARD_DANGER: RegExp[] = [
  /\brm\s+(-[a-z]*[rf][a-z]*\s+)+(\/|~|\$HOME|\*)(\s|$)/i,
  /\bmkfs(\.|\s|$)/i,
  /\bdd\s+if=/i,
  /:\(\)\s*\{\s*:\|:&\s*\};:/,
  /\b(shutdown|reboot|halt)\b/i,
  /\bformat\s+[a-z]:/i,
  /\bdel\s+\/f\s+\/s\s+\/q\s+[a-z]:\\/i,
  /\bRemove-Item\b[^\n]*-Recurse[^\n]*-Force[^\n]*[A-Za-z]:\\?(\s|$)/i,
  /\bgit\s+push\s+(--force|-f)\b/i,
  /\b(npm|pnpm|yarn)\s+publish\b/i,
  /\b(curl|wget)\b[^\n|]*\|\s*(sh|bash|zsh)\b/i,
  /\b(Invoke-Expression|iex)\b/i,
];

const SENSITIVE_PATH = /(^|[\\/])\.env(\.[\w-]+)?$|id_(rsa|ed25519)|\.ssh[\\/]|credentials|\.npmrc$|\.pypirc$|_token|secret/i;

export interface PermissionServiceOptions {
  config: HarnessConfig;
  approvalTimeoutMs?: number;
}

export class PermissionServiceImpl implements PermissionService {
  private readonly config: HarnessConfig;
  private readonly approvalTimeoutMs: number;
  private readonly grants = new Map<string, "session" | "always">();
  private readonly pending = new Map<string, Deferred<PermissionDecision>>();
  private readonly pendingRequests = new Map<string, PermissionRequest>();
  private readonly listeners = new Set<(request: PermissionRequest) => void>();
  private autonomyValue: number;
  private permissionValue: HarnessConfig["permission"];
  private approvalAvailable = false;

  constructor(options: PermissionServiceOptions) {
    this.config = options.config;
    this.approvalTimeoutMs = options.approvalTimeoutMs ?? 10 * 60_000;
    this.autonomyValue = options.config.autonomy;
    this.permissionValue = options.config.permission;
  }

  get autonomy(): number {
    return this.autonomyValue;
  }

  setAutonomy(value: number): void {
    this.autonomyValue = Math.max(0, Math.min(4, value));
    this.settlePending();
  }

  setPermission(mode: HarnessConfig["permission"]): void {
    this.permissionValue = mode;
    this.settlePending();
  }

  private settlePending(): void {
    for (const [approvalId, handle] of this.pending) {
      if (handle.settled) continue;
      const request = this.pendingRequests.get(approvalId);
      if (!request) continue;
      const verdict = this.authorize(request);
      if (verdict === "allow") handle.resolve({ outcome: "approved", scope: "once" });
      else if (verdict === "deny") handle.resolve({ outcome: "denied", reason: "Denied by permission rules." });
    }
  }

  setApprovalAvailable(available: boolean): void {
    this.approvalAvailable = available;
  }

  authorize(request: PermissionRequest): "allow" | "ask" | "deny" {
    const rules = this.effectiveRules();
    const content = ruleContent(request.toolName, request.input);
    const permission = sessionPermissionMode(request.session) ?? this.permissionValue;

    if (matchesAny(rules.deny ?? [], request.toolName, content)) return "deny";
    if (sessionMode(request.session) === "plan" && request.toolName === "shell" && shellRisk(content) !== "safe") {
      return "deny";
    }
    if (permission === "full") return "allow";
    if (this.isHardDanger(request, content)) return "ask";
    if (matchesAny(rules.ask ?? [], request.toolName, content)) return "ask";
    if (matchesAny(rules.allow ?? [], request.toolName, content)) return "allow";
    if (this.hasGrant(request.toolName, content)) return "allow";
    if (READ_ONLY_TOOLS.has(request.toolName)) return "allow";

    if (request.toolName === "shell") {
      const risk = shellRisk(content);
      if (risk === "safe") return "allow";
      if (risk === "test" && permission === "auto") return "allow";
      return "ask";
    }

    if (permission === "auto") {
      const category = categoryOf(request.toolName);
      if (category === "edit") return "allow";
      if (category === "network") return "allow";
      if (request.toolName === "task") return "allow";
    }
    return "ask";
  }

  requestApproval(request: PermissionRequest): Promise<PermissionDecision> {
    if (!this.approvalAvailable && this.listeners.size === 0) {
      return Promise.resolve({ outcome: "denied", reason: "No approval channel is available in this session." });
    }
    const handle = deferred<PermissionDecision>();
    this.pending.set(request.approvalId, handle);
    this.pendingRequests.set(request.approvalId, request);
    const timer = setTimeout(() => {
      handle.resolve({ outcome: "denied", reason: "Approval request expired." });
    }, this.approvalTimeoutMs);
    request.signal?.addEventListener(
      "abort",
      () => handle.resolve({ outcome: "denied", reason: "Approval cancelled." }),
      { once: true },
    );
    for (const listener of this.listeners) listener(request);
    return handle.promise.finally(() => {
      clearTimeout(timer);
      this.pending.delete(request.approvalId);
      this.pendingRequests.delete(request.approvalId);
    });
  }

  resolve(approvalId: string, decision: PermissionDecision, toolName?: string, content?: string): boolean {
    const handle = this.pending.get(approvalId);
    if (!handle || handle.settled) return false;
    handle.resolve(decision);
    if (decision.outcome === "approved" && decision.scope && decision.scope !== "once" && toolName) {
      const granted = (decision.pattern ?? content ?? "").trim();
      if (granted && granted !== "*") {
        const key = grantKey(toolName, granted);
        this.grants.set(key, decision.scope);
        if (decision.scope === "always") this.persistGrant(toolName, granted);
      }
    }
    return true;
  }

  onApprovalRequest(listener: (request: PermissionRequest) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  pendingApprovals(): PermissionRequest[] {
    return [];
  }

  private effectiveRules(): PermissionRules {
    const base = this.config.permissions;
    const allow = [...(base.allow ?? [])];
    for (const key of this.grants.keys()) {
      const [tool, ...rest] = key.split("\u0000");
      if (tool) allow.push(rest.length > 0 ? `${tool}:${rest.join("\u0000")}` : tool);
    }
    return { ...base, allow };
  }

  private hasGrant(tool: string, content: string): boolean {
    for (const key of this.grants.keys()) {
      const [grantTool, grantContent] = key.split("\u0000");
      if (grantTool === tool && (!grantContent || globMatch(grantContent, content))) return true;
    }
    return false;
  }

  private isHardDanger(request: PermissionRequest, content: string): boolean {
    if (request.toolName === "shell" || request.toolName === "run_code") {
      return HARD_DANGER.some((pattern) => pattern.test(content));
    }
    if (["read", "write", "edit", "multi_edit", "glob", "grep"].includes(request.toolName)) {
      return SENSITIVE_PATH.test(content);
    }
    return false;
  }

  private persistGrant(tool: string, content: string): void {
    const file = path.join(this.config.dataDir, "permissions.json");
    try {
      const current: PermissionRules = existsSync(file)
        ? (JSON.parse(readFileSync(file, "utf8")) as PermissionRules)
        : {};
      const allow = new Set(current.allow ?? []);
      allow.add(content ? `${tool}:${content}` : tool);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify({ ...current, allow: [...allow] }, null, 2));
    } catch {
      // A failed persistence write leaves the in-memory grant in place for this session.
    }
  }
}

function grantKey(tool: string, content: string): string {
  return `${tool}\u0000${content}`;
}

export function sessionPermissionMode(session: Session): HarnessConfig["permission"] | undefined {
  const events = session.all;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (!event) continue;
    if (event.type === "session/permission") return event.data.permission;
    if (event.type === "session/created") return event.data.permission;
  }
  return undefined;
}

export function sessionMode(session: Session): AgentMode | undefined {
  const events = session.all;
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (!event) continue;
    if (event.type === "session/mode") return event.data.mode;
    if (event.type === "session/created") return event.data.mode;
  }
  return undefined;
}

const SAFE_SHELL: RegExp[] = [
  /^(ls|dir|pwd|cd|cat|type|head|tail|wc|echo|where|which|whoami|hostname|date|tree)(\s|$)/i,
  /^git\s+(status|diff|log|show|branch|rev-parse|ls-files|grep|blame|remote|rev-list|describe|merge-base|shortlog|cat-file|name-rev|archive|worktree\s+list|bisect\s+(log|status|view|visualize|terms))(\s|$)/i,
  /^git\s+tag(\s+(-l|--list))?(\s+[^-]\S*)?\s*$/i,
  /^gh\s+(issue\s+(view|list|status)|pr\s+(view|list|diff|checks|status)|release\s+(view|list)|search\s+\S+|repo\s+view)(\s|$)/i,
  /^(rg|grep|find|findstr|fd)(\s|$)/i,
  /^(node|npm|pnpm|yarn|python|py|deno|bun)\s+(--version|-v|--help)$/i,
  /^(Get-ChildItem|Get-Content|Select-String|Test-Path|Get-Item|Measure-Object|Resolve-Path|Get-Location)(\s|$)/i,
];

const TEST_SHELL: RegExp[] = [
  /^(npm|pnpm|yarn|bun)\s+(run\s+)?(test|build|lint|typecheck|check|vitest|jest)(\s|$)/i,
  /^(npx|pnpm\s+exec|yarn\s+exec)\s+(tsc|vitest|jest|eslint|prettier)(\s|$)/i,
  /^(tsc|vitest|jest|pytest|cargo\s+(test|check)|go\s+test|dotnet\s+test)(\s|$)/i,
  /^git\s+(bisect\s+(start|good|bad|skip|reset)|worktree\s+(add|remove|prune|lock|unlock))(\s|$)/i,
];

export function shellRisk(command: string): "safe" | "test" | "risky" {
  const trimmed = command.trim();
  if (!trimmed) return "safe";
  if (/[>`]|\$\(|`/.test(trimmed)) return "risky";
  const segments = trimmed.split(/&&|\|\||;|\|/).map((segment) => segment.trim()).filter(Boolean);
  if (segments.length === 0) return "safe";
  const kinds = segments.map((segment) =>
    SAFE_SHELL.some((pattern) => pattern.test(segment)) ? "safe" : TEST_SHELL.some((pattern) => pattern.test(segment)) ? "test" : "risky",
  );
  if (kinds.every((kind) => kind === "safe")) return "safe";
  if (kinds.every((kind) => kind === "safe" || kind === "test")) return "test";
  return "risky";
}

export function ruleContent(toolName: string, input: unknown): string {
  const record = input !== null && typeof input === "object" ? (input as Record<string, unknown>) : {};
  const pick = (key: string): string | undefined => (typeof record[key] === "string" ? (record[key] as string) : undefined);
  if (toolName === "shell") return pick("command") ?? "";
  if (toolName === "git_commit") return `git commit ${pick("message") ?? ""}`.trim();
  if (toolName === "git_push") return `git push ${pick("remote") ?? "origin"} ${pick("branch") ?? ""}`.trim();
  if (toolName === "create_pr") return `gh pr create ${pick("title") ?? ""}`.trim();
  if (["read", "write", "edit", "multi_edit", "glob", "git_worktree"].includes(toolName)) return pick("path") ?? pick("pattern") ?? "";
  if (toolName === "grep") return pick("pattern") ?? "";
  if (toolName === "web_fetch") return pick("url") ?? "";
  if (toolName === "web_search") return pick("query") ?? "";
  if (toolName === "task") return pick("description") ?? pick("prompt") ?? "";
  if (toolName === "mcp_invoke") return pick("tool_name") ?? "";
  if (toolName.startsWith("mcp__")) return toolName;
  if (toolName === "skill") return pick("name") ?? "";
  try {
    return JSON.stringify(input).slice(0, 500);
  } catch {
    return "";
  }
}

function categoryOf(toolName: string): "edit" | "shell" | "network" | "other" {
  if (["write", "edit", "multi_edit"].includes(toolName)) return "edit";
  if (toolName === "git_commit" || toolName === "git_worktree") return "edit";
  if (toolName === "shell" || toolName === "background_run") return "shell";
  if (toolName === "git_push" || toolName === "create_pr") return "network";
  if (["web_fetch", "web_search", "mcp_invoke"].includes(toolName) || toolName.startsWith("mcp__")) return "network";
  return "other";
}

function matchesAny(rules: string[], tool: string, content: string): boolean {
  return rules.some((rule) => {
    const separator = rule.indexOf(":");
    const name = separator === -1 ? rule : rule.slice(0, separator);
    const pattern = separator === -1 ? "" : rule.slice(separator + 1);
    if (name !== "*" && name !== tool) return false;
    if (!pattern) return true;
    return globMatch(pattern, content);
  });
}

export function globMatch(pattern: string, text: string): boolean {
  if (pattern === "*") return true;
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  try {
    return new RegExp(`^${escaped}$`, "i").test(text);
  } catch {
    return pattern.toLowerCase() === text.toLowerCase();
  }
}
