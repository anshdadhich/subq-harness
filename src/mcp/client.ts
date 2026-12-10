import { spawn, type ChildProcess } from "node:child_process";
import type { JsonSchema } from "../llm/types.js";
import { safeJson } from "../shared/text.js";

const PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const CALL_TIMEOUT_MS = 120_000;
const INIT_TIMEOUT_MS = 30_000;
const MAX_BUFFER_CHARS = 16 * 1024 * 1024;
const MAX_STDERR_CHARS = 4_000;

export interface McpClientOptions {
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  name?: string;
}

export interface McpToolDescriptor {
  name: string;
  description: string;
  inputSchema: JsonSchema;
}

export interface McpCallResult {
  output: string;
  isError: boolean;
}

type JsonRpcId = string | number;

interface PendingRequest {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: NodeJS.Timeout;
  detach?: () => void;
}

class McpRpcError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "McpRpcError";
  }
}

class McpTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "McpTimeoutError";
  }
}

export class McpClient {
  readonly name: string;
  private readonly child: ChildProcess;
  private readonly pending = new Map<number, PendingRequest>();
  private nextId = 1;
  private buffer = "";
  private stderrTail = "";
  private closed = false;
  private initialized = false;
  private closedReason: Error | undefined;
  private negotiatedVersion = "";

  constructor(options: McpClientOptions) {
    this.name = options.name ?? options.command;
    this.child = spawn(options.command, options.args ?? [], {
      cwd: options.cwd,
      env: { ...process.env, ...(options.env ?? {}) },
      stdio: ["pipe", "pipe", "pipe"],
      shell: false,
      windowsHide: true,
    });
    this.child.stdout?.setEncoding("utf8");
    this.child.stdout?.on("data", (chunk: string) => this.onData(chunk));
    this.child.stderr?.on("data", (chunk: Buffer | string) => this.appendStderr(chunk));
    this.child.stdin?.on("error", () => undefined);
    this.child.on("error", (error: Error) => this.fail(new Error(`MCP server "${this.name}" failed to start: ${error.message}`)));
    this.child.on("exit", (code, signal) => {
      const detail = code !== null ? ` with code ${code}` : signal ? ` with signal ${signal}` : "";
      const stderr = this.stderrTail.trim();
      this.fail(new Error(`MCP server "${this.name}" exited${detail}${stderr ? `\n${stderr}` : ""}`));
    });
  }

  get protocolVersion(): string {
    return this.negotiatedVersion;
  }

  async initialize(): Promise<void> {
    if (this.initialized) return;
    let lastError: Error | undefined;
    for (const protocolVersion of PROTOCOL_VERSIONS) {
      if (this.closed) break;
      try {
        const result = await this.request(
          "initialize",
          {
            protocolVersion,
            capabilities: {},
            clientInfo: { name: "subq-harness", version: "0.1.0" },
          },
          INIT_TIMEOUT_MS,
        );
        const record = isRecord(result) ? result : {};
        this.negotiatedVersion =
          typeof record.protocolVersion === "string" ? record.protocolVersion : protocolVersion;
        this.send({ jsonrpc: "2.0", method: "notifications/initialized" });
        this.initialized = true;
        return;
      } catch (error) {
        const failure = toError(error);
        if (failure instanceof McpRpcError) {
          lastError = failure;
          continue;
        }
        throw failure;
      }
    }
    throw lastError ?? this.closedError();
  }

  async listTools(): Promise<McpToolDescriptor[]> {
    const tools: McpToolDescriptor[] = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    for (;;) {
      const params: Record<string, unknown> = {};
      if (cursor !== undefined) params.cursor = cursor;
      const result = await this.request("tools/list", params, CALL_TIMEOUT_MS);
      const record = isRecord(result) ? result : {};
      const entries = Array.isArray(record.tools) ? record.tools : [];
      for (const entry of entries) {
        if (!isRecord(entry)) continue;
        const name = entry.name;
        if (typeof name !== "string" || name.length === 0) continue;
        tools.push({
          name,
          description: typeof entry.description === "string" ? entry.description : "",
          inputSchema: isRecord(entry.inputSchema) ? entry.inputSchema : { type: "object", properties: {} },
        });
      }
      const next = record.nextCursor;
      if (typeof next !== "string" || next.length === 0 || seen.has(next)) break;
      seen.add(next);
      cursor = next;
    }
    return tools;
  }

  async callTool(name: string, args: unknown, signal?: AbortSignal): Promise<McpCallResult> {
    const result = await this.request("tools/call", { name, arguments: args ?? {} }, CALL_TIMEOUT_MS, signal);
    const record = isRecord(result) ? result : {};
    const parts: string[] = [];
    const content = record.content;
    if (Array.isArray(content)) {
      for (const item of content) parts.push(renderContent(item));
    } else if (typeof content === "string") {
      parts.push(content);
    } else if (content !== undefined) {
      parts.push(safeJson(content));
    }
    if (parts.length === 0 && record.structuredContent !== undefined) {
      parts.push(safeJson(record.structuredContent));
    }
    return { output: parts.join("\n"), isError: record.isError === true };
  }

  async close(): Promise<void> {
    if (!this.closed) {
      this.closed = true;
      this.rejectPending(new Error(`MCP client "${this.name}" closed`));
    }
    const stdin = this.child.stdin;
    if (stdin && !stdin.destroyed) {
      try {
        stdin.end();
      } catch {
        // stdin may already be torn down by the child exit.
      }
    }
    if (this.child.exitCode === null && this.child.signalCode === null) {
      this.child.kill();
      const killer = setTimeout(() => {
        if (this.child.exitCode === null && this.child.signalCode === null) this.child.kill("SIGKILL");
      }, 2_000);
      killer.unref();
      await new Promise<void>((resolve) => {
        if (this.child.exitCode !== null || this.child.signalCode !== null) {
          resolve();
          return;
        }
        const timer = setTimeout(resolve, 2_000);
        timer.unref();
        this.child.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }

  private request(method: string, params: Record<string, unknown>, timeoutMs: number, signal?: AbortSignal): Promise<unknown> {
    if (this.closed) return Promise.reject(this.closedError());
    if (signal?.aborted) return Promise.reject(new Error(`MCP request "${method}" aborted`));
    const id = this.nextId++;
    return new Promise<unknown>((resolve, reject) => {
      const onAbort = (): void => {
        this.takePending(id)?.reject(new Error(`MCP request "${method}" aborted`));
      };
      const detach = signal ? () => signal.removeEventListener("abort", onAbort) : undefined;
      const timer = setTimeout(() => {
        this.takePending(id)?.reject(new McpTimeoutError(`MCP request "${method}" timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, detach });
      signal?.addEventListener("abort", onAbort, { once: true });
      if (!this.send({ jsonrpc: "2.0", id, method, params })) {
        this.takePending(id)?.reject(new Error(`MCP client "${this.name}" could not send request "${method}"`));
      }
    });
  }

  private takePending(id: number): PendingRequest | undefined {
    const pending = this.pending.get(id);
    if (!pending) return undefined;
    this.pending.delete(id);
    clearTimeout(pending.timer);
    pending.detach?.();
    return pending;
  }

  private send(message: Record<string, unknown>): boolean {
    const stdin = this.child.stdin;
    if (this.closed || !stdin || stdin.destroyed || !stdin.writable) return false;
    try {
      stdin.write(`${JSON.stringify(message)}\n`);
      return true;
    } catch {
      return false;
    }
  }

  private onData(chunk: string): void {
    this.buffer += chunk;
    let index: number;
    while ((index = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, index).trim();
      this.buffer = this.buffer.slice(index + 1);
      if (line.length > 0) this.handleLine(line);
    }
    if (this.buffer.length > MAX_BUFFER_CHARS) this.buffer = "";
  }

  private handleLine(line: string): void {
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (!isRecord(message)) return;
    const method = message.method;
    if (typeof method === "string") {
      const id = message.id;
      if (typeof id === "string" || typeof id === "number") this.handleServerRequest(id, method);
      return;
    }
    const id = message.id;
    if (typeof id !== "number") return;
    const pending = this.takePending(id);
    if (!pending) return;
    const error = message.error;
    if (isRecord(error)) {
      const text = typeof error.message === "string" ? error.message : "MCP request failed";
      const code = typeof error.code === "number" ? ` (code ${error.code})` : "";
      pending.reject(new McpRpcError(`${text}${code}`));
      return;
    }
    pending.resolve(message.result);
  }

  private handleServerRequest(id: JsonRpcId, method: string): void {
    if (method === "ping") {
      this.send({ jsonrpc: "2.0", id, result: {} });
      return;
    }
    this.send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not supported: ${method}` } });
  }

  private appendStderr(chunk: Buffer | string): void {
    this.stderrTail = (this.stderrTail + chunk.toString()).slice(-MAX_STDERR_CHARS);
  }

  private fail(error: Error): void {
    if (this.closed) return;
    this.closed = true;
    this.closedReason = error;
    this.rejectPending(error);
  }

  private rejectPending(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.detach?.();
      pending.reject(error);
    }
    this.pending.clear();
  }

  private closedError(): Error {
    return this.closedReason ?? new Error(`MCP client "${this.name}" is closed`);
  }
}

function renderContent(item: unknown): string {
  if (!isRecord(item)) return safeJson(item);
  if (item.type === "text" && typeof item.text === "string") return item.text;
  const type = typeof item.type === "string" ? item.type : "content";
  return `[${type}] ${safeJson(item)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toError(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value));
}
