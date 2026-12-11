import { Worker, type ResourceLimits } from "node:worker_threads";
import { z } from "zod";
import { anySignal } from "../shared/deferred.js";
import { formatBytes, formatDuration, truncateMiddle } from "../shared/text.js";
import { executeToolBatch, summarizeCall } from "./execute.js";
import { defineTool, type ToolContext, type ToolExecutionResult } from "./types.js";

const DEFAULT_TIMEOUT_MS = 120_000;
const SYNC_TIMEOUT_MS = 5_000;
const MAX_CHILD_CALLS = 100;
const MAX_CHILD_IN_FLIGHT = 4;
const MAX_CHILD_MESSAGE_BYTES = 8 * 1024 * 1024;
const MAX_RETURN_BYTES = 64 * 1024;
const MAX_CONSOLE_BYTES = 64 * 1024;

const RESOURCE_LIMITS: ResourceLimits & { maxUnusedMemoryMb: number } = {
  maxOldGenerationSizeMb: 128,
  maxUnusedMemoryMb: 64,
};

const WORKER_SOURCE = String.raw`
"use strict";
const vm = require("node:vm");
const { parentPort, workerData } = require("node:worker_threads");

process.on("unhandledRejection", function () {});

const LOG_LIMIT = 32768;
const data = workerData || {};
const code = typeof data.code === "string" ? data.code : "";
const syncTimeoutMs = typeof data.syncTimeoutMs === "number" ? data.syncTimeoutMs : 5000;
const toolNames = Array.isArray(data.toolNames)
  ? data.toolNames.filter(function (name) { return typeof name === "string"; })
  : [];
const codeLineCount = code.split("\n").length;

let logBytes = 0;
let logTruncated = false;
const pending = new Map();
let callSeq = 0;

function appendLog(level, text) {
  if (logTruncated) return;
  let value = typeof text === "string" ? text : "";
  if (value.length > 2000) value = value.slice(0, 2000) + "...";
  const line = "[" + level + "] " + value;
  logBytes += line.length + 1;
  if (logBytes > LOG_LIMIT) {
    parentPort.postMessage({ type: "log", line: "[console output truncated]" });
    logTruncated = true;
    return;
  }
  parentPort.postMessage({ type: "log", line: line });
}

function bridge(kind, a, b) {
  try {
    if (kind === "log") {
      appendLog(String(a), String(b));
      return Promise.resolve();
    }
    return new Promise(function (resolve) {
      const id = "call_" + (++callSeq);
      pending.set(id, function (result) {
        const output = result && typeof result.output === "string" ? result.output : String(result);
        const isError = !!(result && result.isError);
        let text;
        try {
          text = JSON.stringify({ output: output, isError: isError });
        } catch {
          text = JSON.stringify({ output: "tools." + a + " returned an unserializable result.", isError: true });
        }
        resolve(text);
      });
      let parsed;
      try {
        parsed = JSON.parse(b);
      } catch {
        parsed = undefined;
      }
      try {
        parentPort.postMessage({ type: "call", id: id, name: a, args: parsed });
      } catch (error) {
        pending.delete(id);
        const message = error && error.message ? String(error.message) : String(error);
        resolve(JSON.stringify({ output: "Arguments for tools." + a + " could not be sent: " + message + ". Pass JSON-serializable values only.", isError: true }));
      }
    });
  } catch {
    return Promise.resolve();
  }
}

parentPort.on("message", function (message) {
  if (!message || message.type !== "result") return;
  const resolve = pending.get(message.id);
  if (!resolve) return;
  pending.delete(message.id);
  resolve(message.result);
});

function installApi(bridgeFn, names) {
  const tools = Object.create(null);
  for (let index = 0; index < names.length; index++) {
    const name = names[index];
    tools[name] = (function (toolName) {
      return function (args) {
        let payload;
        try {
          payload = args === undefined ? "{}" : JSON.stringify(args);
        } catch (error) {
          return Promise.resolve({
            output: "Arguments for tools." + toolName + " could not be serialized: " + String((error && error.message) || error) + ". Pass plain JSON values (no cycles, no BigInt).",
            isError: true
          });
        }
        if (payload === undefined) payload = "{}";
        return new Promise(function (resolve) {
          bridgeFn("call", toolName, payload).then(function (text) {
            let parsed;
            try {
              parsed = JSON.parse(text);
            } catch {
              parsed = { output: "tools." + toolName + " returned an unreadable result.", isError: true };
            }
            resolve(parsed);
          });
        });
      };
    })(name);
  }
  function formatArgs(args) {
    const parts = [];
    for (let index = 0; index < args.length; index++) {
      const value = args[index];
      if (typeof value === "string") {
        parts.push(value);
        continue;
      }
      try {
        const text = JSON.stringify(value);
        parts.push(text === undefined ? String(value) : text);
      } catch {
        try {
          parts.push(String(value));
        } catch {
          parts.push("[unprintable]");
        }
      }
    }
    return parts.join(" ");
  }
  const consoleApi = {};
  const levels = ["log", "info", "warn", "error"];
  for (const level of levels) {
    consoleApi[level] = (function (kind) {
      return function () {
        bridgeFn("log", kind, formatArgs(arguments));
      };
    })(level);
  }
  globalThis.tools = tools;
  globalThis.console = consoleApi;
}

const context = vm.createContext({}, { codeGeneration: { strings: false, wasm: false } });
const installer = vm.runInContext("(" + installApi.toString() + ")", context);
installer(bridge, toolNames);

function describeError(error) {
  let text = "Unknown error";
  try {
    if (error && typeof error === "object") {
      const name = error.name === undefined ? "Error" : String(error.name);
      const message = error.message === undefined ? String(error) : String(error.message);
      text = name + ": " + message;
    } else {
      text = "Thrown value: " + String(error);
    }
  } catch {
    return "The guest code threw a value that could not be described.";
  }
  try {
    const stack = error && typeof error.stack === "string" ? error.stack : "";
    const frames = [];
    const lines = stack.split("\n");
    for (const line of lines) {
      const at = line.match(/evalmachine\.<anonymous>:(\d+):(\d+)/);
      const header = line.match(/^evalmachine\.<anonymous>:(\d+)$/);
      let frame = null;
      if (at) {
        const guestLine = Number(at[1]) - 1;
        if (guestLine >= 1 && guestLine <= codeLineCount) frame = "    at guest code line " + guestLine + ":" + at[2];
      } else if (header) {
        const guestLine = Math.min(Math.max(1, Number(header[1]) - 1), codeLineCount);
        frame = "    at guest code line " + guestLine;
      }
      if (frame && frames.indexOf(frame) === -1) frames.push(frame);
    }
    if (frames.length > 0) text += "\n" + frames.slice(0, 4).join("\n");
  } catch {
    return text;
  }
  return text;
}

function serialize(value) {
  const ancestors = [];
  return JSON.stringify(value, function (key, inner) {
    if (typeof inner === "bigint") {
      throw new Error("BigInt at " + (key ? '"' + key + '"' : "the root") + " cannot be converted to JSON; call .toString() first");
    }
    if (inner === null || typeof inner !== "object") return inner;
    while (ancestors.length > 0 && ancestors[ancestors.length - 1] !== this) ancestors.pop();
    if (ancestors.indexOf(inner) !== -1) {
      throw new Error("circular reference at " + (key ? '"' + key + '"' : "the root") + "; remove the cycle before returning");
    }
    ancestors.push(inner);
    return inner;
  });
}

(async function () {
  let value;
  try {
    const wrapped = "(async () => {\n" + code + "\n})()";
    const promise = vm.runInContext(wrapped, context, { timeout: syncTimeoutMs });
    value = await promise;
  } catch (error) {
    parentPort.postMessage({ type: "done", ok: false, error: describeError(error) });
    return;
  }
  if (value === undefined) {
    parentPort.postMessage({ type: "done", ok: true, hasValue: false });
    return;
  }
  let text;
  try {
    text = serialize(value);
  } catch (error) {
    parentPort.postMessage({ type: "done", ok: false, error: "The return value could not be serialized: " + describeError(error) + ". Return plain JSON data (objects, arrays, strings, numbers, booleans, null)." });
    return;
  }
  if (text === undefined) {
    parentPort.postMessage({ type: "done", ok: true, hasValue: false });
    return;
  }
  parentPort.postMessage({ type: "done", ok: true, hasValue: true, value: text });
})();
`;

interface ChildCall {
  workerId: string;
  id: string;
  name: string;
  args: unknown;
}

interface CompletedRecord {
  id: string;
  ok: boolean;
  summary: string;
  detail?: string;
}

type StopReason =
  | { kind: "done"; ok: true; hasValue: boolean; value?: string }
  | { kind: "done"; ok: false; error: string }
  | { kind: "timeout" }
  | { kind: "aborted" }
  | { kind: "crashed"; message: string };

interface WorkerOutcome {
  reason: StopReason;
  logs: string;
  completed: CompletedRecord[];
  pending: string[];
}

const runCodeSchema = z.object({
  code: z.string().min(1).describe("JavaScript program to run. It is the body of an async function: call tools with await tools.<tool_name>(args), log with console.log, and return a JSON value."),
  description: z.string().min(1).max(1024).describe("Short description of what the program does."),
  timeout_ms: z.number().int().min(1000).max(600000).optional().describe("Wall-clock timeout in milliseconds. Defaults to 120000."),
});

type RunCodeInput = z.infer<typeof runCodeSchema>;

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
}

function firstLine(text: string, max = 140): string {
  const line = text.split("\n").map((entry) => entry.trim()).find((entry) => entry.length > 0) ?? "";
  return line.length > max ? `${line.slice(0, max)}…` : line;
}

function safeSummary(name: string, args: unknown): string {
  try {
    return summarizeCall(name, args);
  } catch {
    return name;
  }
}

function formatRecord(record: CompletedRecord): string {
  const detail = record.detail ? ` → ${record.detail}` : "";
  return `- ${record.id} [${record.ok ? "ok" : "error"}] ${record.summary}${detail}`;
}

function formatCompleted(records: CompletedRecord[]): string {
  if (records.length === 0) return "No child calls had completed when the worker stopped.";
  const lines: string[] = [];
  const overflow = records.length > 50;
  for (const record of overflow ? records.slice(0, 25) : records) lines.push(formatRecord(record));
  if (overflow) {
    lines.push(`… ${records.length - 50} more …`);
    for (const record of records.slice(-25)) lines.push(formatRecord(record));
  }
  return `Completed child calls (already logged; do not repeat them):\n${lines.join("\n")}`;
}

function capReturnValue(value: string, ctx: ToolContext): string {
  const bytes = Buffer.byteLength(value, "utf8");
  if (bytes <= MAX_RETURN_BYTES) return value;
  const preview = truncateMiddle(value, MAX_RETURN_BYTES - 320, "\n… truncated …\n").text;
  let notice: string;
  try {
    const hash = ctx.services.store.writeBlob(value);
    notice = `[return value truncated: ${formatBytes(bytes)} total; full JSON saved to ${ctx.services.store.blobPath(hash)} (sha256 ${hash})]`;
  } catch (error) {
    notice = `[return value truncated: ${formatBytes(bytes)} total; storing the full value failed: ${errorMessage(error)}]`;
  }
  return `${preview}\n${notice}`;
}

function formatOutcome(outcome: WorkerOutcome, timeoutMs: number, ctx: ToolContext): ToolExecutionResult {
  const { reason } = outcome;
  const sections: string[] = [];
  let isError = false;

  if (reason.kind === "done") {
    if (reason.ok) {
      sections.push(reason.hasValue && reason.value !== undefined ? capReturnValue(reason.value, ctx) : "(no return value)");
    } else {
      isError = true;
      sections.push(`run_code failed: ${reason.error}`);
      if (outcome.completed.length > 0) sections.push(formatCompleted(outcome.completed));
    }
  } else if (reason.kind === "timeout") {
    isError = true;
    sections.push(`run_code timed out after ${formatDuration(timeoutMs)} and its worker was terminated.`);
    sections.push(formatCompleted(outcome.completed));
    if (outcome.pending.length > 0) sections.push(`Still running when terminated: ${outcome.pending.join(", ")}`);
    sections.push("Raise timeout_ms (max 600000) if the program needs more time, or split it into smaller steps so partial progress is returned.");
  } else if (reason.kind === "aborted") {
    isError = true;
    sections.push("run_code was aborted and its worker was terminated.");
    sections.push(formatCompleted(outcome.completed));
    if (outcome.pending.length > 0) sections.push(`Still running when terminated: ${outcome.pending.join(", ")}`);
  } else {
    isError = true;
    sections.push(`run_code worker crashed: ${reason.message}`);
    sections.push(formatCompleted(outcome.completed));
  }

  if (outcome.logs) sections.push(`[console]\n${outcome.logs}`);
  if (reason.kind === "done" && reason.ok && outcome.pending.length > 0) {
    sections.push(`[note: ${outcome.pending.length} child call(s) were still running when the program returned and were cancelled: ${outcome.pending.join(", ")}]`);
  }
  return { output: sections.join("\n\n"), isError, meta: { childCalls: outcome.completed.length } };
}

async function runProgram(input: RunCodeInput, ctx: ToolContext): Promise<ToolExecutionResult> {
  const timeoutMs = input.timeout_ms ?? DEFAULT_TIMEOUT_MS;
  const toolNames = [...ctx.toolStep.keys()].filter((name) => name !== runCodeTool.name);
  const childController = new AbortController();
  const childSignal = anySignal([ctx.signal, childController.signal]);

  try {
    const worker = new Worker(WORKER_SOURCE, {
      eval: true,
      workerData: { code: input.code, toolNames, syncTimeoutMs: SYNC_TIMEOUT_MS },
      resourceLimits: RESOURCE_LIMITS,
    });
    try {
      const outcome = await new Promise<WorkerOutcome>((resolve) => {
        const queue: ChildCall[] = [];
        const pending = new Set<string>();
        const completed: CompletedRecord[] = [];
        const consoleLines: string[] = [];
        let consoleBytes = 0;
        let inFlight = 0;
        let callCount = 0;
        let stopped = false;
        let settled = false;

        const appendConsole = (line: string): void => {
          if (consoleBytes >= MAX_CONSOLE_BYTES) return;
          const clipped = line.length > 2000 ? `${line.slice(0, 2000)}…` : line;
          consoleLines.push(clipped);
          consoleBytes += clipped.length + 1;
        };

        const postToWorker = (message: unknown): void => {
          if (stopped) return;
          try {
            worker.postMessage(message);
          } catch {
            // The worker is gone; there is nothing left to deliver to.
          }
        };

        const finish = (reason: StopReason): void => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          ctx.signal.removeEventListener("abort", onAbort);
          stopped = true;
          queue.length = 0;
          childController.abort();
          resolve({ reason, logs: consoleLines.join("\n"), completed: [...completed], pending: [...pending] });
        };

        const pump = (): void => {
          if (stopped) return;
          while (inFlight < MAX_CHILD_IN_FLIGHT && queue.length > 0) {
            const call = queue.shift();
            if (!call) break;
            void startCall(call);
          }
        };

        const startCall = async (call: ChildCall): Promise<void> => {
          inFlight++;
          pending.add(call.id);
          let record: CompletedRecord | undefined;
          try {
            let argsJson: string;
            try {
              argsJson = call.args === undefined ? "{}" : (JSON.stringify(call.args) ?? "{}");
            } catch (error) {
              postToWorker({ type: "result", id: call.workerId, result: { output: `Arguments for tools.${call.name} could not be serialized: ${errorMessage(error)}. Pass plain JSON values (no cycles, no BigInt).`, isError: true } });
              return;
            }
            const argBytes = Buffer.byteLength(argsJson, "utf8");
            if (argBytes > MAX_CHILD_MESSAGE_BYTES) {
              postToWorker({ type: "result", id: call.workerId, result: { output: `Arguments for tools.${call.name} were ${formatBytes(argBytes)}, over the ${formatBytes(MAX_CHILD_MESSAGE_BYTES)} limit. Pass less data: slice strings, filter first, or write it to a file and pass the path.`, isError: true } });
              return;
            }
            const executed = await executeToolBatch({
              calls: [{ id: call.id, name: call.name, arguments: argsJson }],
              tools: ctx.toolStep,
              cwd: ctx.cwd,
              session: ctx.session,
              signal: childSignal,
              config: ctx.config,
              services: ctx.services,
              parentCallId: ctx.callId,
              maxParallel: MAX_CHILD_IN_FLIGHT,
            });
            const result = executed[0]?.result ?? { output: `tools.${call.name} produced no result.`, isError: true };
            const resultBytes = Buffer.byteLength(result.output, "utf8");
            if (resultBytes > MAX_CHILD_MESSAGE_BYTES) {
              const preview = truncateMiddle(result.output, 2000, "\n…\n").text;
              postToWorker({ type: "result", id: call.workerId, result: { output: `tools.${call.name} returned ${formatBytes(resultBytes)}, over the ${formatBytes(MAX_CHILD_MESSAGE_BYTES)} limit for child results. Narrow the call (limit lines, filter with grep) and retry.\n\nPreview:\n${preview}`, isError: true } });
              record = { id: call.id, ok: false, summary: safeSummary(call.name, call.args), detail: "result exceeded the 8 MiB limit" };
              return;
            }
            postToWorker({ type: "result", id: call.workerId, result: { output: result.output, isError: result.isError === true } });
            const detail = firstLine(result.output);
            record = { id: call.id, ok: result.isError !== true, summary: safeSummary(call.name, call.args), ...(detail ? { detail } : {}) };
          } catch (error) {
            postToWorker({ type: "result", id: call.workerId, result: { output: `tools.${call.name} failed to execute: ${errorMessage(error)}`, isError: true } });
            record = { id: call.id, ok: false, summary: safeSummary(call.name, call.args), detail: errorMessage(error) };
          } finally {
            if (record) completed.push(record);
            pending.delete(call.id);
            inFlight--;
            pump();
          }
        };

        const handleGuestCall = (workerId: string, name: string, args: unknown): void => {
          if (stopped) return;
          if (!ctx.toolStep.has(name)) {
            postToWorker({ type: "result", id: workerId, result: { output: `Unknown tool "${name}". Available tools: ${toolNames.length > 0 ? toolNames.join(", ") : "(none)"}`, isError: true } });
            return;
          }
          if (callCount >= MAX_CHILD_CALLS) {
            postToWorker({ type: "result", id: workerId, result: { output: `run_code child-call budget exhausted (${MAX_CHILD_CALLS} calls). Use the results you already have; start a new run_code to continue.`, isError: true } });
            return;
          }
          callCount++;
          queue.push({ workerId, id: `ptc_${callCount}`, name, args });
          pump();
        };

        worker.on("message", (message: unknown) => {
          const record = asRecord(message);
          if (!record) return;
          if (record.type === "log" && typeof record.line === "string") {
            appendConsole(record.line);
            return;
          }
          if (record.type === "call" && typeof record.id === "string" && typeof record.name === "string") {
            handleGuestCall(record.id, record.name, record.args);
            return;
          }
          if (record.type === "done") {
            if (record.ok === true) {
              const value = typeof record.value === "string" ? record.value : undefined;
              const hasValue = record.hasValue === true && value !== undefined;
              finish({ kind: "done", ok: true, hasValue, ...(hasValue && value !== undefined ? { value } : {}) });
            } else {
              finish({ kind: "done", ok: false, error: typeof record.error === "string" ? record.error : "The worker reported an unknown error." });
            }
          }
        });
        worker.on("error", (error: Error) => finish({ kind: "crashed", message: `the worker failed: ${error.message}` }));
        worker.on("exit", (code: number) => finish({ kind: "crashed", message: `the worker exited unexpectedly with code ${code}` }));

        const timer = setTimeout(() => finish({ kind: "timeout" }), timeoutMs);
        const onAbort = (): void => finish({ kind: "aborted" });
        ctx.signal.addEventListener("abort", onAbort, { once: true });
      });
      return formatOutcome(outcome, timeoutMs, ctx);
    } finally {
      childController.abort();
      worker.removeAllListeners();
      await worker.terminate().catch(() => undefined);
    }
  } catch (error) {
    return { output: `run_code could not run: ${errorMessage(error)}`, isError: true };
  } finally {
    childController.abort();
  }
}

export const runCodeTool = defineTool({
  name: "run_code",
  description: [
    "Run a JavaScript program that calls other tools programmatically, keeping loops, filtering and multi-step pipelines out of the conversation.",
    "The code is the body of an async function: call tools with `await tools.<tool_name>(args)`, log with console.log, and `return` a JSON value.",
    "Child calls still go through validation, hooks, permissions and session logging. Limits: 100 child calls, 4 in flight, 8 MiB per child message, 120s default wall clock (timeout_ms up to 600000).",
    "Prefer it when you would otherwise make many similar tool calls or need to post-process their results.",
    "Do not use it for a single straightforward call, or when each result must be inspected before choosing the next step.",
  ].join(" "),
  schema: runCodeSchema,
  concurrencySafe: false,
  searchHint: "run code program javascript loop batch multiple tools programmatically script",
  async execute(input, ctx): Promise<ToolExecutionResult> {
    if (ctx.signal.aborted) {
      return { output: "run_code was aborted before it started.", isError: true };
    }
    return runProgram(input, ctx);
  },
});

export const ptcTools = [runCodeTool];
