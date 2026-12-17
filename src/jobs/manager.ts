import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import type { JobInfo, JobManager } from "../core/contracts.js";
import { newId } from "../core/ids.js";
import type { Session } from "../core/session.js";

const DEFAULT_TIMEOUT_MS = 20 * 60_000;
const OUTPUT_LIMIT = 200_000;
const FLUSH_INTERVAL_MS = 250;

interface Job {
  info: JobInfo;
  child: ChildProcess;
  session: Session;
  output: string;
  pending: { stdout: string; stderr: string };
  flushTimer: ReturnType<typeof setTimeout> | undefined;
  timeoutTimer: ReturnType<typeof setTimeout> | undefined;
  startedAt: number;
  finished: boolean;
}

export function spawnShell(command: string, cwd: string): ChildProcess {
  const options: SpawnOptions = { cwd, detached: false, windowsHide: true, stdio: "pipe" };
  if (process.platform === "win32") {
    // cmd.exe parses its own quotes: without verbatim arguments Node escapes the
    // command's inner quotes as \"...\", which cmd passes through literally and
    // breaks every quoted argument (git log -S "x", findstr "x", node -e "...").
    options.windowsVerbatimArguments = true;
    return spawn("cmd.exe", ["/d", "/s", "/c", command], options);
  }
  return spawn("/bin/sh", ["-c", command], options);
}

export function killProcessTree(child: ChildProcess): void {
  const pid = child.pid;
  if (pid === undefined) return;
  if (process.platform === "win32") {
    spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true }).on("error", () => undefined);
    return;
  }
  child.kill("SIGKILL");
}

export class JobManagerImpl implements JobManager {
  private readonly jobs = new Map<string, Job>();

  start(input: { command: string; cwd: string; session: Session; timeoutMs?: number }): JobInfo {
    const id = newId("job");
    const startedAt = Date.now();
    const child = spawnShell(input.command, input.cwd);
    const info: JobInfo = { id, command: input.command, cwd: input.cwd, running: true, startedAt };
    const job: Job = {
      info,
      child,
      session: input.session,
      output: "",
      pending: { stdout: "", stderr: "" },
      flushTimer: undefined,
      timeoutTimer: undefined,
      startedAt,
      finished: false,
    };
    this.jobs.set(id, job);
    input.session.append("job/start", { jobId: id, command: input.command, cwd: input.cwd });

    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => this.consume(job, "stdout", chunk));
    child.stderr?.on("data", (chunk: string) => this.consume(job, "stderr", chunk));
    child.on("error", () => {
      if (child.pid === undefined) this.finish(job, null, undefined);
    });
    child.on("close", (code, signal) => this.finish(job, code, signal ?? undefined));
    child.stdin?.end();

    const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (timeoutMs > 0) {
      job.timeoutTimer = setTimeout(() => killProcessTree(child), timeoutMs);
      job.timeoutTimer.unref();
    }
    return info;
  }

  output(id: string): string | undefined {
    return this.jobs.get(id)?.output;
  }

  stop(id: string): boolean {
    const job = this.jobs.get(id);
    if (!job || !job.info.running) return false;
    killProcessTree(job.child);
    return true;
  }

  list(): JobInfo[] {
    return [...this.jobs.values()].map((job) => job.info);
  }

  get(id: string): JobInfo | undefined {
    return this.jobs.get(id)?.info;
  }

  private consume(job: Job, stream: "stdout" | "stderr", chunk: string): void {
    job.output = tail(job.output + chunk, OUTPUT_LIMIT);
    job.pending[stream] += chunk;
    if (job.flushTimer === undefined) {
      job.flushTimer = setTimeout(() => this.flush(job), FLUSH_INTERVAL_MS);
      job.flushTimer.unref();
    }
  }

  private flush(job: Job): void {
    if (job.flushTimer !== undefined) {
      clearTimeout(job.flushTimer);
      job.flushTimer = undefined;
    }
    const { stdout, stderr } = job.pending;
    job.pending = { stdout: "", stderr: "" };
    if (stdout) job.session.append("job/output", { jobId: job.info.id, stream: "stdout", chunk: stdout });
    if (stderr) job.session.append("job/output", { jobId: job.info.id, stream: "stderr", chunk: stderr });
  }

  private finish(job: Job, exitCode: number | null, signal: string | undefined): void {
    if (job.finished) return;
    job.finished = true;
    if (job.timeoutTimer !== undefined) {
      clearTimeout(job.timeoutTimer);
      job.timeoutTimer = undefined;
    }
    this.flush(job);
    job.info.running = false;
    job.info.exitCode = exitCode;
    job.session.append("job/end", {
      jobId: job.info.id,
      exitCode,
      ...(signal !== undefined ? { signal } : {}),
      durationMs: Date.now() - job.startedAt,
    });
  }
}

function tail(text: string, limit: number): string {
  return text.length <= limit ? text : text.slice(text.length - limit);
}
