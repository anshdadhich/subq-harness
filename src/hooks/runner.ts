import { spawn } from "node:child_process";
import path from "node:path";
import type { HookEventName, HookOutcome, HookRunner } from "../core/contracts.js";
import type { HarnessConfig, HookMatcherConfig } from "../core/config.js";

const MAX_OUTPUT = 64_000;

interface HookHandlerResult {
  blocked: boolean;
  reason?: string;
  context?: string;
  updatedInput?: unknown;
  updatedResult?: string;
}

export class HookRunnerImpl implements HookRunner {
  constructor(private readonly config: HarnessConfig) {}

  async run(event: HookEventName, payload: Record<string, unknown>, signal?: AbortSignal): Promise<HookOutcome> {
    const matchers = this.config.hooks[event];
    if (!matchers || matchers.length === 0) return {};

    const toolName = typeof payload.tool_name === "string" ? payload.tool_name : "";
    const handlers = matchers
      .filter((matcher) => matchesMatcher(matcher, toolName))
      .flatMap((matcher) => matcher.hooks);

    if (handlers.length === 0) return {};

    const results = await Promise.all(
      handlers.slice(0, 64).map((handler) =>
        runHandler(handler.command, handler.timeout ?? 5, { hook_event_name: event, ...payload }, signal),
      ),
    );

    const outcome: HookOutcome = {};
    const contexts: string[] = [];
    for (const result of results) {
      if (result.blocked) {
        outcome.blocked = true;
        if (result.reason) outcome.reason = [outcome.reason, result.reason].filter(Boolean).join("\n");
      }
      if (result.context) contexts.push(result.context);
      if (result.updatedInput !== undefined) outcome.updatedInput = result.updatedInput;
      if (result.updatedResult !== undefined) outcome.updatedResult = result.updatedResult;
    }
    if (contexts.length > 0) outcome.additionalContext = contexts.join("\n");
    return outcome;
  }
}

function matchesMatcher(matcher: HookMatcherConfig, toolName: string): boolean {
  if (!matcher.matcher || matcher.matcher === "*") return true;
  const alternatives = matcher.matcher.split("|").map((part) => part.trim()).filter(Boolean);
  return alternatives.some((alternative) => {
    if (alternative.endsWith("*")) return toolName.startsWith(alternative.slice(0, -1));
    return toolName === alternative;
  });
}

function runHandler(
  command: string,
  timeoutSeconds: number,
  payload: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<HookHandlerResult> {
  return new Promise((resolve) => {
    const timeoutMs = Math.min(10, Math.max(1, timeoutSeconds)) * 1000;
    const isWindows = process.platform === "win32";
    const child = spawn(isWindows ? "cmd.exe" : "/bin/sh", isWindows ? ["/d", "/s", "/c", command] : ["-c", command], {
      cwd: typeof payload.cwd === "string" ? payload.cwd : process.cwd(),
      env: {
        ...pickEnv(process.env),
        SUBQ_PROJECT_DIR: typeof payload.cwd === "string" ? payload.cwd : process.cwd(),
        SUBQ_HOOK_EVENT: String(payload.hook_event_name ?? ""),
      },
      stdio: ["pipe", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (result: HookHandlerResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve(result);
    };
    const timer = setTimeout(() => {
      child.kill();
      finish({ blocked: false, context: `${path.basename(command)} timed out after ${timeoutMs / 1000}s` });
    }, timeoutMs);
    const onAbort = () => {
      child.kill();
      finish({ blocked: false });
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    child.stdout.on("data", (chunk: Buffer) => {
      if (stdout.length < MAX_OUTPUT) stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderr.length < MAX_OUTPUT) stderr += chunk.toString("utf8");
    });
    child.on("error", (error) => finish({ blocked: false, context: `hook failed: ${error.message}` }));
    child.on("close", (code) => {
      const parsed = parseHookOutput(stdout);
      if (code === 2) {
        finish({ ...parsed, blocked: true, reason: (stderr || stdout).trim().slice(0, 4_000) || "Blocked by hook" });
        return;
      }
      if (code !== 0 && code !== null) {
        finish({ blocked: false, context: `hook exited ${code}: ${stderr.trim().slice(0, 500)}` });
        return;
      }
      finish(parsed);
    });

    try {
      child.stdin.write(JSON.stringify(payload));
      child.stdin.end();
    } catch {
      // The child may have exited before reading stdin; its close handler settles the promise.
    }
  });
}

function parseHookOutput(stdout: string): HookHandlerResult {
  const trimmed = stdout.trim();
  if (!trimmed) return { blocked: false };
  try {
    const parsed = JSON.parse(trimmed) as Record<string, any>;
    const specific = parsed.hookSpecificOutput ?? {};
    const blocked = parsed.decision === "block" || parsed.permissionDecision === "deny";
    const context = [specific.additionalContext, parsed.systemMessage].filter((value): value is string => typeof value === "string" && value.length > 0).join("\n");
    return {
      blocked,
      ...(typeof parsed.reason === "string" ? { reason: parsed.reason } : {}),
      ...(context ? { context } : {}),
      ...(specific.updatedInput !== undefined ? { updatedInput: specific.updatedInput } : {}),
      ...(specific.updatedResult !== undefined ? { updatedResult: String(specific.updatedResult) } : {}),
    };
  } catch {
    return { blocked: false, context: trimmed.slice(0, 4_000) };
  }
}

function pickEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const keep = ["PATH", "Path", "HOME", "USERPROFILE", "TEMP", "TMP", "SystemRoot", "ComSpec", "PATHEXT", "SHELL", "LANG", "LC_ALL"];
  const out: Record<string, string> = {};
  for (const key of keep) {
    const value = env[key];
    if (value !== undefined) out[key] = value;
  }
  return out;
}
