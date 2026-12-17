import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { existsSync } from "node:fs";
import { HarnessRuntime } from "../runtime.js";
import { SessionStore } from "../core/store.js";
import { loadConfig } from "../core/config.js";
import { startRepl } from "./repl.js";
import { HarnessServer } from "../server/server.js";
import { projectSession } from "../core/projection.js";
import { collectPrContext } from "../agent/pr-context.js";
import { watchStatus, sleepWithSignal, snapshotFromContext, watchPullRequest } from "../agent/pr-watch.js";
import type { HarnessConfig } from "../core/config.js";
import type { Session } from "../core/session.js";
import type { AutonomyLevel, PermissionMode } from "../core/events.js";
import { formatTokens, heading, keyValue, oneLine, style, sym, table } from "./render.js";

export const VERSION = "0.2.0";

const COMMANDS = new Set([
  "exec",
  "web",
  "sessions",
  "resume",
  "fork",
  "rewind",
  "init",
  "models",
  "doctor",
  "mcp",
  "config",
  "watch",
  "help",
  "version",
]);

interface ParsedArgs {
  command: string;
  positionals: string[];
  flags: Record<string, string | boolean>;
}

export function parseArgs(argv: string[]): ParsedArgs {
  const flags: Record<string, string | boolean> = {};
  const positionals: string[] = [];
  let command = "";
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === undefined) continue;
    if (arg === "--") {
      positionals.push(...argv.slice(index + 1));
      break;
    }
    if (arg.startsWith("--")) {
      const eq = arg.indexOf("=");
      const name = (eq === -1 ? arg.slice(2) : arg.slice(2, eq)).trim();
      if (eq !== -1) {
        flags[name] = arg.slice(eq + 1);
      } else {
        const next = argv[index + 1];
        if (next !== undefined && !next.startsWith("-")) {
          flags[name] = next;
          index++;
        } else {
          flags[name] = true;
        }
      }
    } else if (arg.startsWith("-") && arg.length > 1) {
      flags[arg.slice(1)] = true;
    } else if (!command && COMMANDS.has(arg)) {
      command = arg;
    } else {
      positionals.push(arg);
    }
  }
  return { command, positionals, flags };
}

export async function runCli(argv: string[]): Promise<number> {
  const { command, positionals, flags } = parseArgs(argv);
  if (flags.help === true || command === "help") {
    printHelp();
    return 0;
  }
  if (flags.version === true || command === "version") {
    console.log(`subq ${VERSION}`);
    return 0;
  }

  const cwd = typeof flags.cwd === "string" ? path.resolve(flags.cwd) : process.cwd();
  const overrides = configOverrides(flags);

  try {
    switch (command) {
      case "web":
        return await runWeb(cwd, overrides, flags);
      case "exec":
        return await runExec(cwd, overrides, positionals, flags);
      case "sessions":
        return await runSessions(cwd, overrides);
      case "resume":
        return await runResume(cwd, overrides, positionals[0]);
      case "fork":
        return await runFork(cwd, overrides, positionals[0], flags);
      case "rewind":
        return await runRewind(cwd, overrides, positionals[0], positionals[1]);
      case "init":
        return await runInit(cwd, overrides);
      case "models":
        return await runModels(cwd, overrides);
      case "doctor":
        return await runDoctor(cwd, overrides);
      case "mcp":
        return await runMcp(cwd, overrides, positionals[0]);
      case "config":
        return await runConfig(cwd, overrides, positionals);
      case "watch":
        return await runWatch(cwd, overrides, positionals[0], flags);
      default: {
        const runtime = new HarnessRuntime({ cwd, config: overrides });
        const session = runtime.createSession();
        const mode = requestedMode(flags);
        if (mode) runtime.updateSession(session.id, { mode });
        const initial = positionals.join(" ").trim();
        await startRepl(runtime, session, initial ? { initialPrompt: initial } : {});
        return 0;
      }
    }
  } catch (error) {
    console.error(style.red(`${sym.cross} ${error instanceof Error ? error.message : String(error)}`));
    return 1;
  }
}

function configOverrides(flags: Record<string, string | boolean>): Partial<HarnessConfig> {
  const overrides: Partial<HarnessConfig> = {};
  if (typeof flags.model === "string") overrides.model = flags.model;
  if (typeof flags.permission === "string" && ["ask", "auto", "full"].includes(flags.permission)) {
    overrides.permission = flags.permission as PermissionMode;
  }
  if (typeof flags.autonomy === "string" && Number.isFinite(Number(flags.autonomy))) {
    overrides.autonomy = Math.max(0, Math.min(4, Number(flags.autonomy))) as AutonomyLevel;
  }
  if (typeof flags["max-steps"] === "string") overrides.maxSteps = Number(flags["max-steps"]);
  if (typeof flags.effort === "string") overrides.reasoningEffort = flags.effort;
  if (typeof flags["context-window"] === "string") overrides.contextWindow = Number(flags["context-window"]);
  return overrides;
}

function requestedMode(flags: Record<string, string | boolean>): "build" | "plan" | "research" | "orchestrator" | undefined {
  return flags.mode === "plan" || flags.mode === "build" || flags.mode === "research" || flags.mode === "orchestrator"
    ? flags.mode
    : undefined;
}

async function runWeb(cwd: string, overrides: Partial<HarnessConfig>, flags: Record<string, string | boolean>): Promise<number> {
  const runtime = new HarnessRuntime({ cwd, config: overrides });
  runtime.permissions.setApprovalAvailable(true);
  runtime.questions.setAnswerAvailable(true);
  const port = typeof flags.port === "string" ? Number(flags.port) : runtime.config.web.port;
  const server = new HarnessServer(runtime, {
    port,
    open: flags.open === true || runtime.config.web.open,
    webRoot: path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../web/dist"),
  });
  const url = await server.start();
  console.log(`${style.amber("subq")} ${style.gray(VERSION)} ${style.gray("web")} → ${style.bold(url)}`);
  console.log(style.gray("ctrl+c to stop"));
  await new Promise<void>((resolve) => {
    const stop = () => {
      void server.stop().then(() => runtime.dispose()).then(() => resolve());
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  });
  return 0;
}

async function runExec(
  cwd: string,
  overrides: Partial<HarnessConfig>,
  positionals: string[],
  flags: Record<string, string | boolean>,
): Promise<number> {
  let targetCwd = cwd;
  if (typeof flags.session === "string") {
    const meta = new SessionStore(loadConfig(cwd, overrides).dataDir).readMeta(flags.session);
    if (meta?.cwd) targetCwd = meta.cwd;
  }
  const runtime = new HarnessRuntime({ cwd: targetCwd, config: overrides });
  const format = typeof flags["output-format"] === "string" ? flags["output-format"] : "text";
  let session: Session | undefined;
  if (typeof flags.session === "string") session = runtime.openSession(flags.session);
  else if (flags.continue === true) session = runtime.openSession(runtime.listSessions()[0]?.id ?? "");
  session ??= runtime.createSession();
  const mode = requestedMode(flags);
  if (mode) runtime.updateSession(session.id, { mode });

  let prompt = positionals.join(" ").trim();
  if (!prompt && !process.stdin.isTTY) prompt = await readStdin();

  if (runtime.config.permission === "ask") {
    console.error(style.yellow("! Approvals are unavailable in exec mode; calls that need approval will be denied. Use --permission auto or full, or run `subq web`."));
  }
  if (!prompt) {
    console.error(style.red("No prompt given. Usage: subq exec \"your task\""));
    await runtime.dispose();
    return 1;
  }

  let streamed = 0;
  const unsubscribe = runtime.subscribe(({ sessionId, event }) => {
    if (!session || sessionId !== session.id) return;
    if (format !== "stream-json") return;
    process.stdout.write(`${JSON.stringify(event)}\n`);
  });
  const unsubscribeLive = runtime.subscribeLive((frame) => {
    if (!session || frame.sessionId !== session.id) return;
    if (frame.type === "text" && frame.text) {
      streamed += frame.text.length;
      if (format === "text") process.stdout.write(frame.text);
    } else if (frame.type === "attempt" && format !== "stream-json") {
      process.stderr.write(style.yellow(`\n↻ retry: ${frame.error ?? ""}\n`));
    }
  });

  await runtime.sendMessage(session.id, { text: prompt });
  await runtime.runner.wait(session.id);
  unsubscribe();
  unsubscribeLive();

  const projection = projectSession(session.all);
  const last = [...projection.messages].reverse().find((message) => message.role === "assistant");
  if (format === "json") {
    console.log(
      JSON.stringify(
        {
          sessionId: session.id,
          status: projection.status,
          text: last?.text ?? "",
          usage: projection.usage,
          turns: projection.turnCount,
        },
        null,
        2,
      ),
    );
  } else if (format === "text") {
    if (streamed === 0 && last?.text) console.log(last.text);
    else console.log();
    const usage = projection.usage;
    console.error(
      style.gray(
        `${formatTokens(usage.inputTokens)} in · ${formatTokens(usage.outputTokens)} out · ${projection.turnCount} turns · session ${session.id.slice(0, 12)}`,
      ),
    );
  }
  await runtime.dispose();
  return projection.status === "error" ? 1 : 0;
}

async function runSessions(cwd: string, overrides: Partial<HarnessConfig>): Promise<number> {
  const runtime = new HarnessRuntime({ cwd, config: overrides });
  const sessions = runtime.listSessions();
  if (sessions.length === 0) {
    console.log(style.gray("No sessions in this workspace yet."));
  } else {
    for (const line of table(
      ["id", "title", "model", "status", "tokens"],
      sessions.map((session) => [
        session.id.slice(0, 14),
        oneLine(session.title, 48),
        session.model,
        session.status,
        formatTokens(session.tokens ?? 0),
      ]),
    )) {
      console.log(line);
    }
  }
  await runtime.dispose();
  return 0;
}

async function runResume(cwd: string, overrides: Partial<HarnessConfig>, id: string | undefined): Promise<number> {
  const dataDir = loadConfig(cwd, overrides).dataDir;
  const probeStore = new SessionStore(dataDir);
  const target = id ?? probeStore.listSessions()[0]?.id;
  if (!target) {
    console.error(style.red("No session to resume."));
    return 1;
  }
  const meta = probeStore.readMeta(target);
  const runtime = new HarnessRuntime({ cwd: meta?.cwd ?? cwd, config: overrides });
  const session = runtime.openSession(target);
  if (!session) {
    console.error(style.red(`Session ${target} not found.`));
    await runtime.dispose();
    return 1;
  }
  await startRepl(runtime, session);
  return 0;
}

async function runFork(cwd: string, overrides: Partial<HarnessConfig>, id: string | undefined, flags: Record<string, string | boolean>): Promise<number> {
  const runtime = new HarnessRuntime({ cwd, config: overrides });
  const source = runtime.openSession(id ?? runtime.listSessions()[0]?.id ?? "");
  if (!source) {
    console.error(style.red("Session not found."));
    await runtime.dispose();
    return 1;
  }
  const seq = typeof flags.seq === "string" ? Number(flags.seq) : undefined;
  const child = runtime.forkSession(source.id, seq);
  console.log(style.gray(`forked ${source.id} → ${child.id}`));
  await runtime.dispose();
  return 0;
}

async function runRewind(cwd: string, overrides: Partial<HarnessConfig>, id: string | undefined, rawSeq: string | undefined): Promise<number> {
  const seq = Number(rawSeq);
  if (!id || !Number.isInteger(seq)) {
    console.error(style.red("Usage: subq rewind <session-id> <seq>"));
    return 1;
  }
  const runtime = new HarnessRuntime({ cwd, config: overrides });
  const result = runtime.rewindSession(id, seq);
  console.log(style.gray(`rewound → ${result.session.id}`));
  console.log(style.gray(`restored ${result.restored.length} files${result.skipped.length ? `; skipped ${result.skipped.join(", ")}` : ""}`));
  await runtime.dispose();
  return 0;
}

async function runInit(cwd: string, overrides: Partial<HarnessConfig>): Promise<number> {
  const runtime = new HarnessRuntime({ cwd, config: overrides });
  const session = runtime.createSession();
  const prompt =
    "Analyze this repository and write a SUBQ.md file at the project root. Include: what the project is, the architecture and key directories, exact build/test/lint commands you verified in package manifests or docs, code conventions, and any gotchas. Read the manifests and a representative sample of source files first. Keep it under 120 lines. Do not modify anything else.";
  await runtime.sendMessage(session.id, { text: prompt });
  await runtime.runner.wait(session.id);
  const projection = projectSession(session.all);
  const last = [...projection.messages].reverse().find((message) => message.role === "assistant");
  console.log(last?.text ?? style.gray("Done."));
  await runtime.dispose();
  return projection.status === "error" ? 1 : 0;
}

async function runModels(cwd: string, overrides: Partial<HarnessConfig>): Promise<number> {
  const runtime = new HarnessRuntime({ cwd, config: overrides });
  const models = await runtime.listModels();
  for (const model of models) console.log(model);
  await runtime.dispose();
  return 0;
}

async function runDoctor(cwd: string, overrides: Partial<HarnessConfig>): Promise<number> {
  const runtime = new HarnessRuntime({ cwd, config: overrides });
  const checks: [string, boolean, string][] = [];
  checks.push(["Node.js", Number(process.versions.node.split(".")[0]) >= 22, process.versions.node]);
  checks.push(["API key", runtime.config.apiKey.length > 0, runtime.config.apiKey ? "configured" : "missing (set SUBQ_API_KEY in .env)"]);
  checks.push(["Base URL", true, runtime.config.baseUrl]);
  checks.push(["Model", true, runtime.config.model]);
  checks.push(["Data dir", true, runtime.config.dataDir]);
  checks.push(["Project", true, cwd]);
  checks.push(["Skills", true, `${runtime.skillList().length} found`]);
  checks.push(["MCP servers", true, runtime.mcpStatus().length === 0 ? "none configured" : `${runtime.mcpStatus().filter((server) => server.status === "connected").length}/${runtime.mcpStatus().length} connected`]);
  checks.push(["Web build", existsSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../web/dist/index.html")), "web/dist/index.html"]);
  console.log(heading("subq doctor"));
  for (const [name, ok, detail] of checks) {
    console.log(`  ${ok ? style.green(sym.check) : style.yellow("!")} ${name.padEnd(12)} ${style.gray(detail)}`);
  }
  await runtime.dispose();
  return 0;
}

async function runMcp(cwd: string, overrides: Partial<HarnessConfig>, action: string | undefined): Promise<number> {
  const runtime = new HarnessRuntime({ cwd, config: overrides });
  if (action === "reload") await runtime.reloadMcp();
  const servers = runtime.mcpStatus();
  if (servers.length === 0) console.log(style.gray("No MCP servers configured. Add them under mcpServers in subq.json."));
  for (const server of servers) {
    console.log(`${server.status === "connected" ? style.green(sym.check) : style.red(sym.cross)} ${style.bold(server.name)} ${style.gray(`${server.toolCount} tools${server.error ? ` · ${server.error}` : ""}`)}`);
  }
  if (action === "tools" || action === undefined) {
    for (const tool of runtime.mcp.listTools()) console.log(`  ${tool.qualifiedName} ${style.gray(oneLine(tool.description, 90))}`);
  }
  await runtime.dispose();
  return 0;
}

async function runConfig(cwd: string, overrides: Partial<HarnessConfig>, positionals: string[]): Promise<number> {
  const runtime = new HarnessRuntime({ cwd, config: overrides });
  const [action, key, ...rest] = positionals;
  if (action === "set" && key) {
    const value = rest.join(" ");
    const file = path.join(runtime.config.dataDir, "config.json");
    const { mkdirSync, readFileSync, writeFileSync } = await import("node:fs");
    let current: Record<string, unknown> = {};
    try {
      current = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>) : {};
    } catch {
      current = {};
    }
    const next = setDotted(current, key, coerce(value));
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(next, null, 2));
    console.log(style.gray(`${key} → ${value} (${file})`));
    await runtime.dispose();
    return 0;
  }
  const config = runtime.config;
  console.log(heading("config"));
  for (const line of keyValue([
    ["model", config.model],
    ["baseUrl", config.baseUrl],
    ["apiKey", config.apiKey ? `${config.apiKey.slice(0, 6)}… (${config.apiKey.length} chars)` : style.red("missing")],
    ["permission", config.permission],
    ["autonomy", String(config.autonomy)],
    ["contextWindow", String(config.contextWindow)],
    ["maxOutputTokens", String(config.maxOutputTokens)],
    ["compactionTrigger", String(config.compactionTrigger)],
    ["maxSteps", String(config.maxSteps)],
    ["dataDir", config.dataDir],
    ["theme", config.theme],
  ])) console.log(`  ${line}`);
  await runtime.dispose();
  return 0;
}

async function runWatch(
  cwd: string,
  overrides: Partial<HarnessConfig>,
  target: string | undefined,
  flags: Record<string, string | boolean>,
): Promise<number> {
  const runtime = new HarnessRuntime({ cwd, config: overrides });
  let session: Session | undefined;
  if (typeof flags.session === "string") session = runtime.openSession(flags.session);
  else if (flags.continue === true) session = runtime.openSession(runtime.listSessions()[0]?.id ?? "");
  session ??= runtime.createSession();
  const watchSession = session;
  let lastWatchState = "";

  if (runtime.config.permission === "ask") {
    console.error(
      style.yellow("! Approvals are unavailable in watch mode; calls that need approval will be denied. Use --permission auto or full, or run `subq web`."),
    );
  }

  const intervalSeconds = typeof flags.interval === "string" ? Number(flags.interval) : 30;
  const pollMs = Number.isFinite(intervalSeconds) && intervalSeconds >= 5 ? intervalSeconds * 1000 : 30_000;
  const controller = new AbortController();
  const onSignal = (): void => controller.abort();
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  console.log(
    `${style.amber("subq")} ${style.gray(VERSION)} ${style.gray("watch")} → ${style.bold(target ?? "the pull request of this branch")} ${style.gray(`(every ${Math.round(pollMs / 1000)}s)`)}`,
  );
  const state = await watchPullRequest({
    session: watchSession,
    runner: runtime.runner,
    signal: controller.signal,
    pollMs,
    sleep: sleepWithSignal,
    leaseDir: runtime.config.dataDir,
    observe: async () => {
      const context = await collectPrContext({
        cwd,
        signal: controller.signal,
        ...(target ? { pr: target } : {}),
      });
      if (!context) return undefined;
      return { context, snapshot: snapshotFromContext(context), headSha: context.headSha };
    },
    onState: (current) => {
      const status = watchStatus(current);
      if (!status) return;
      const line = `${status.label}|${status.tone}|${current.readiness?.status ?? ""}|${current.needsUser === true}|${current.turns}|${current.automaticTurns}`;
      if (line === lastWatchState) return;
      lastWatchState = line;
      const reason = current.readiness !== undefined && "reason" in current.readiness ? current.readiness.reason : undefined;
      watchSession.append("pr-watch/state", {
        prKey: current.prKey,
        label: status.label,
        tone: status.tone,
        ...(current.readiness ? { status: current.readiness.status } : {}),
        ...(reason ? { reason } : {}),
        ...(current.needsUser ? { needsUser: true } : {}),
        turns: current.turns,
        automaticTurns: current.automaticTurns,
        updatedAt: current.updatedAt,
      });
      console.log(style.gray(`[watch] ${status.label}`));
    },
    onWake: (wake, context) => {
      console.log(style.amber(`[watch] waking for ${wake.kind} on PR #${context.number} (head ${context.headSha.slice(0, 7)})`));
    },
    onError: (error) => {
      console.error(style.yellow(`[watch] ${error instanceof Error ? error.message : String(error)}`));
    },
  });

  process.removeListener("SIGINT", onSignal);
  process.removeListener("SIGTERM", onSignal);
  if (!state) {
    console.error(style.red("No pull request found. Is gh installed, and does this branch (or the given number) have a PR?"));
  } else {
    const status = watchStatus(state);
    console.log(style.gray(`[watch] stopped: ${status?.label ?? "no state"}`));
  }
  await runtime.dispose();
  return state ? 0 : 1;
}

function setDotted(target: Record<string, unknown>, dotted: string, value: unknown): Record<string, unknown> {
  const parts = dotted.split(".");
  const root: Record<string, unknown> = { ...target };
  let cursor = root;
  for (let i = 0; i < parts.length - 1; i++) {
    const part = parts[i];
    if (!part) continue;
    const existing = cursor[part];
    const next = existing !== null && typeof existing === "object" ? { ...(existing as Record<string, unknown>) } : {};
    cursor[part] = next;
    cursor = next;
  }
  const last = parts[parts.length - 1];
  if (last) cursor[last] = value;
  return root;
}

function coerce(value: string): unknown {
  if (value === "true") return true;
  if (value === "false") return false;
  if (value !== "" && Number.isFinite(Number(value))) return Number(value);
  return value;
}

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8").trim();
}

function printHelp(): void {
  console.log(`subq ${VERSION} · agentic coding harness

Usage:
  subq [prompt]                 Interactive session (optionally seeded with a prompt)
  subq exec [prompt]            Headless run; reads stdin when no prompt is given
  subq web [--port 3080]        Serve the web workspace
  subq sessions                List sessions in this workspace
  subq resume [id]             Continue a session in the terminal
  subq fork [id] [--seq N]      Branch a session
  subq rewind <id> <seq>        Restore files and branch from an earlier point
  subq init                    Generate SUBQ.md for this project
  subq models                  List models from the API
  subq mcp [tools|reload]       Inspect MCP servers
  subq doctor                  Check the local setup
  subq config [set k v]        Show or persist configuration
  subq watch [pr]              Watch a pull request and fix it until it is done

Global flags:
  --cwd <dir>        Project directory (default: current)
  --model <name>     Model override
  --permission <ask|auto|full>
  --autonomy <0-4>
  --effort <low|medium|high>    Reasoning effort sent to the API
  --context-window <tokens>     Override the model context window
  --session <id>     Resume a session (exec)
  --continue         Continue the latest session (exec)
  --mode <build|plan>
  --output-format <text|json|stream-json>   (exec)
  --port <n> --open  (web)
`);
}

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  runCli(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
