import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, openSync, closeSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { killProcessTree } from "../jobs/manager.js";
import { truncateTail } from "../shared/text.js";

const DEFAULT_TIMEOUT_MS = 15 * 60_000;
const TAIL_CHARS = 4_000;
const LOG_READ_LIMIT = 200_000;

export interface WorkspaceSetupResult {
  status: "none" | "ready" | "failed";
  script?: string;
  hash?: string;
  cached?: boolean;
  exitCode?: number;
  timedOut?: boolean;
  logPath?: string;
  tail?: string;
}

export interface WorkspaceSetupOptions {
  cwd: string;
  dataDir: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}

interface SetupCommand {
  file: string;
  command: string;
  args: string[];
}

const running = new Map<string, Promise<WorkspaceSetupResult>>();

export function findSetupScript(cwd: string): SetupCommand | undefined {
  const dir = path.join(cwd, ".subq");
  const candidates: { name: string; command: string; args: string[] }[] =
    process.platform === "win32"
      ? [
          { name: "setup.ps1", command: "powershell.exe", args: ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File"] },
          { name: "setup.cmd", command: "cmd.exe", args: ["/d", "/s", "/c"] },
          { name: "setup.bat", command: "cmd.exe", args: ["/d", "/s", "/c"] },
          { name: "setup.sh", command: "bash", args: [] },
        ]
      : [{ name: "setup.sh", command: "sh", args: [] }];
  for (const candidate of candidates) {
    const file = path.join(dir, candidate.name);
    if (existsSync(file)) return { file, command: candidate.command, args: [...candidate.args, file] };
  }
  return undefined;
}

export function runWorkspaceSetup(options: WorkspaceSetupOptions): Promise<WorkspaceSetupResult> {
  const script = findSetupScript(options.cwd);
  if (!script) return Promise.resolve({ status: "none" });

  let content: Buffer;
  try {
    content = readFileSync(script.file);
  } catch {
    return Promise.resolve({ status: "none" });
  }
  const hash = createHash("sha256").update(content).digest("hex").slice(0, 16);
  const projectKey = createHash("sha256").update(path.resolve(options.cwd).toLowerCase()).digest("hex").slice(0, 12);
  const stateDir = path.join(options.dataDir, "setup", projectKey);
  const marker = path.join(stateDir, `setup-${hash}.done`);
  const logPath = path.join(stateDir, "setup.log");
  const base = { script: script.file, hash, logPath };

  if (existsSync(marker)) return Promise.resolve({ status: "ready", ...base, cached: true });

  const key = `${stateDir}:${hash}`;
  const existing = running.get(key);
  if (existing) return existing;
  const promise = execute({ options, script, hash, stateDir, marker, logPath })
    .catch(() => ({ status: "failed" as const, ...base, exitCode: -1, tail: "Workspace setup crashed unexpectedly." }))
    .finally(() => running.delete(key));
  running.set(key, promise);
  return promise;
}

async function execute(state: {
  options: WorkspaceSetupOptions;
  script: SetupCommand;
  hash: string;
  stateDir: string;
  marker: string;
  logPath: string;
}): Promise<WorkspaceSetupResult> {
  const { options, script, hash, stateDir, marker, logPath } = state;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const base = { script: script.file, hash, logPath };
  mkdirSync(stateDir, { recursive: true });

  const lockPath = path.join(stateDir, "setup.lock");
  const deadline = Date.now() + timeoutMs;
  while (!acquireLock(lockPath, timeoutMs)) {
    if (existsSync(marker)) return { status: "ready", ...base, cached: true };
    if (Date.now() > deadline) {
      return { status: "failed", ...base, exitCode: -1, tail: "Timed out waiting for another setup run to finish." };
    }
    await sleep(500, options.signal);
    if (options.signal?.aborted) return { status: "failed", ...base, exitCode: -1, tail: "Aborted while waiting for the setup lock." };
  }

  try {
    if (existsSync(marker)) return { status: "ready", ...base, cached: true };
    try {
      writeFileSync(logPath, `$ ${[script.command, ...script.args].join(" ")}\n`);
    } catch {
      // Logging is best-effort; the run itself still matters.
    }
    const outcome = await runScript(script, options.cwd, timeoutMs, options.signal, logPath);
    if (outcome.exitCode === 0 && !outcome.timedOut && !outcome.aborted) {
      try {
        writeFileSync(marker, new Date().toISOString());
      } catch {
        // Without a marker the script simply runs again next time.
      }
      return { status: "ready", ...base, exitCode: 0 };
    }
    return {
      status: "failed",
      ...base,
      exitCode: outcome.exitCode ?? -1,
      ...(outcome.timedOut ? { timedOut: true } : {}),
      tail: readLogTail(logPath),
    };
  } finally {
    releaseLock(lockPath);
  }
}

function acquireLock(lockPath: string, staleMs: number): boolean {
  try {
    closeSync(openSync(lockPath, "wx"));
    return true;
  } catch {
    try {
      if (Date.now() - statSync(lockPath).mtimeMs > staleMs) {
        rmSync(lockPath, { force: true });
        closeSync(openSync(lockPath, "wx"));
        return true;
      }
    } catch {
      // Someone else moved the lock; retry on the next pass.
    }
    return false;
  }
}

function releaseLock(lockPath: string): void {
  try {
    rmSync(lockPath, { force: true });
  } catch {
    // A stale lock expires on its own.
  }
}

function runScript(
  script: SetupCommand,
  cwd: string,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  logPath: string,
): Promise<{ exitCode: number | null; timedOut: boolean; aborted: boolean }> {
  return new Promise((resolve) => {
    const child = spawn(script.command, script.args, { cwd, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let settled = false;
    let timedOut = false;
    let aborted = false;

    const log = (chunk: Buffer): void => {
      try {
        appendFileSync(logPath, chunk);
      } catch {
        // Logging must never break the run.
      }
    };
    child.stdout?.on("data", log);
    child.stderr?.on("data", log);

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child);
    }, timeoutMs);
    timer.unref();
    const onAbort = (): void => {
      aborted = true;
      killProcessTree(child);
    };
    signal?.addEventListener("abort", onAbort, { once: true });

    const finish = (exitCode: number | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      resolve({ exitCode, timedOut, aborted });
    };
    child.on("error", (error: Error) => {
      log(Buffer.from(`\n[failed to start: ${error.message}]\n`));
      finish(null);
    });
    child.on("close", (code) => finish(code));
  });
}

function readLogTail(logPath: string): string {
  try {
    const text = readFileSync(logPath, "utf8");
    const bounded = text.length > LOG_READ_LIMIT ? text.slice(text.length - LOG_READ_LIMIT) : text;
    return truncateTail(bounded, TAIL_CHARS).text;
  } catch {
    return "";
  }
}

function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    timer.unref?.();
    signal?.addEventListener("abort", done, { once: true });
  });
}
