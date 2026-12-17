import * as readline from "node:readline";
import path from "node:path";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { HarnessRuntime } from "../runtime.js";
import type { Session } from "../core/session.js";
import type { Attachment, SessionEvent } from "../core/events.js";
import { projectSession, type SessionProjection } from "../core/projection.js";
import { verifyChain } from "../core/receipts.js";
import type { LiveFrame } from "../protocol.js";
import { compactNow } from "../agent/compaction.js";
import {
  Spinner,
  formatClock,
  formatTokens,
  heading,
  keyValue,
  oneLine,
  renderCall,
  renderDiff,
  renderResult,
  style,
  sym,
  table,
} from "./render.js";

export interface ReplOptions {
  initialPrompt?: string;
}

interface PendingApproval {
  approvalId: string;
  callId: string;
  toolName: string;
  summary: string;
}

export async function startRepl(runtime: HarnessRuntime, session: Session, options: ReplOptions = {}): Promise<void> {
  runtime.permissions.setApprovalAvailable(true);
  runtime.questions.setAnswerAvailable(true);
  let active = session;
  let busy = false;
  let streamedText = false;
  let verbose = false;
  let pendingApproval: PendingApproval | undefined;
  let pendingQuestion: { questionId: string; options: string[]; multiple: boolean } | undefined;
  let turnStartedAt = 0;
  let sigintHits = 0;
  const spinner = new Spinner();

  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    prompt: `${style.amber(sym.chevron)} `,
    historySize: 500,
    terminal: process.stdout.isTTY === true,
  });

  const setPrompt = (prompt: string) => {
    rl.setPrompt(prompt);
    rl.prompt();
  };

  const print = (line = "") => {
    process.stdout.write(`${line}\n`);
  };

  const footer = (projection: SessionProjection) => {
    const usage = projection.usage;
    const tokens = usage.inputTokens + usage.outputTokens;
    const elapsed = turnStartedAt > 0 ? Date.now() - turnStartedAt : 0;
    const parts = [
      elapsed > 0 ? formatClock(elapsed) : undefined,
      `${formatTokens(tokens)} tokens`,
      usage.cachedTokens > 0 ? `${formatTokens(usage.cachedTokens)} cached` : undefined,
    ].filter(Boolean);
    print(style.gray(parts.join(" · ")));
  };

  const onEvent = (event: SessionEvent) => {
    switch (event.type) {
      case "turn/start":
        busy = true;
        turnStartedAt = Date.now();
        spinner.start("waiting for model");
        break;
      case "user/message":
        spinner.stop();
        print(`${style.amber(sym.chevron)} ${style.bold(oneLine(event.data.text, 400))}`);
        break;
      case "assistant/message": {
        spinner.stop();
        if (streamedText) print();
        else if (event.data.text) print(event.data.text);
        streamedText = false;

        break;
      }
      case "assistant/attempt":
        spinner.stop();
        print(style.yellow(`↻ retry ${event.data.attempt}: ${event.data.error}`));
        spinner.start("retrying");
        break;
      case "tool/call":
        spinner.stop();
        print(`${renderCall(event.data.name, event.data.input)}`);
        break;
      case "tool/result":
        if (!event.data.parentCallId) {
          print(renderResult(event.data.output, event.data.isError, event.data.durationMs));
        }
        break;
      case "file/change":
        print(
          `  ${style.gray("└")} ${style.bold(event.data.path)} ${style.green(`+${event.data.additions}`)} ${style.red(`−${event.data.deletions}`)}`,
        );
        if (verbose && event.data.diff) {
          for (const line of renderDiff(event.data.diff, 40)) print(line);
        }
        break;
      case "approval/request":
        pendingApproval = {
          approvalId: event.data.approvalId,
          callId: event.data.callId,
          toolName: event.data.toolName,
          summary: event.data.summary,
        };
        spinner.stop();
        print();
        print(style.amber(`┌ approval · ${pendingApproval.toolName}`));
        print(`│ ${style.bold(oneLine(pendingApproval.summary, 300))}`);
        print(`│ ${style.gray("[a] allow once   [s] allow for session   [A] always   [d] deny")}`);
        print(style.amber("└─"));
        setPrompt(style.amber("approval? › "));
        break;
      case "approval/decision":
        pendingApproval = undefined;
        print(
          event.data.decision === "approved"
            ? style.green(`${sym.check} approved (${event.data.scope})`)
            : style.red(`${sym.cross} denied`),
        );
        setPrompt(busy ? busyPrompt() : idlePrompt(active));
        break;
      case "question/request":
        pendingQuestion = {
          questionId: event.data.questionId,
          options: event.data.options,
          multiple: event.data.multiple,
        };
        spinner.stop();
        print();
        print(style.amber(`┌ question${event.data.header ? ` · ${event.data.header}` : ""}`));
        print(`│ ${style.bold(oneLine(event.data.question, 300))}`);
        event.data.options.forEach((option, index) => print(`│ ${style.gray(`${index + 1}.`)} ${option}`));
        print(`│ ${style.gray(pendingQuestion.multiple ? "Numbers or text, comma separated" : "A number, or type your own answer")}`);
        print(style.amber("└─"));
        setPrompt(style.amber("answer? › "));
        break;
      case "question/answer":
        pendingQuestion = undefined;
        print(
          event.data.answers.length > 0
            ? style.green(`${sym.check} answered: ${event.data.answers.join(", ")}`)
            : style.gray("question dismissed"),
        );
        setPrompt(busy ? busyPrompt() : idlePrompt(active));
        break;
      case "turn/end": {
        spinner.stop();
        busy = false;
        footer(projectSession(active.all));
        if (event.data.reason.kind !== "completed") {
          print(style.yellow(`turn ${event.data.reason.kind}${event.data.reason.message ? `: ${event.data.reason.message}` : ""}`));
        }
        setPrompt(idlePrompt(active));
        break;
      }
      case "compaction":
        print(style.gray(`◫ compacted ${formatTokens(event.data.beforeTokens)} → ${formatTokens(event.data.afterTokens)} tokens`));
        break;
      case "subagent/start":
        print(style.magenta(`${sym.agent} subagent ${event.data.agentType} started · ${oneLine(event.data.description)}`));
        break;
      case "subagent/end":
        print(style.magenta(`${sym.agent} subagent ${event.data.status}`));
        break;
      case "job/start":
        print(style.gray(`${sym.shell} background job ${event.data.jobId}: ${oneLine(event.data.command)}`));
        break;
      case "job/end":
        print(style.gray(`${sym.shell} job ${event.data.jobId} exited ${event.data.exitCode ?? "?"}`));
        break;
      case "system/notice":
        print(style.gray(`· ${event.data.text}`));
        break;
      case "error":
        print(style.red(`${sym.cross} ${event.data.message}`));
        break;
      default:
        break;
    }
  };

  const onLive = (frame: LiveFrame) => {
    if (frame.sessionId !== active.id) return;
    if (frame.type === "text" && frame.text) {
      spinner.stop();
      streamedText = true;
      process.stdout.write(frame.text);
    } else if (frame.type === "attempt") {
      spinner.stop();
      print(style.yellow(`↻ ${frame.error ?? "retrying"}`));
      spinner.start("retrying");
    }
  };

  const unsubscribeEvents = runtime.subscribe(({ sessionId, event }) => {
    if (sessionId === active.id) onEvent(event);
  });
  const unsubscribeLive = runtime.subscribeLive(onLive);

  const shutdown = () => {
    unsubscribeEvents();
    unsubscribeLive();
    rl.close();
    void runtime.dispose().finally(() => process.exit(0));
  };

  const idlePrompt = (target: Session): string => {
    const projection = projectSession(target.all);
    const mode = projection.mode === "plan" ? style.cyan("plan ") : "";
    return `${mode}${style.amber(sym.chevron)} `;
  };
  const busyPrompt = (): string => `${style.gray("steer")} ${style.amber(sym.chevron)} `;

  const submit = async (text: string, attachments?: Attachment[]): Promise<void> => {
    setPrompt(busyPrompt());
    await runtime.sendMessage(active.id, { text, ...(attachments ? { attachments } : {}) });
  };

  const handleApproval = (line: string) => {
    if (!pendingApproval) return;
    const answer = line.trim();
    const decision =
      answer === "a" ? { outcome: "approved" as const, scope: "once" as const }
      : answer === "s" ? { outcome: "approved" as const, scope: "session" as const }
      : answer === "A" ? { outcome: "approved" as const, scope: "always" as const }
      : answer === "d" ? { outcome: "denied" as const, scope: "once" as const }
      : undefined;
    if (!decision) {
      print(style.gray("Answer with a, s, A, or d."));
      setPrompt(style.amber("approval? › "));
      return;
    }
    runtime.resolveApproval(active.id, pendingApproval.approvalId, decision.outcome, decision.scope);
    pendingApproval = undefined;
  };

  const handleQuestion = (line: string) => {
    if (!pendingQuestion) return;
    const parts = line.split(",").map((part) => part.trim()).filter(Boolean);
    const answers = parts.map((part) => {
      const index = Number(part);
      return Number.isInteger(index) && index >= 1 && index <= pendingQuestion!.options.length
        ? (pendingQuestion!.options[index - 1] ?? part)
        : part;
    });
    if (answers.length === 0) {
      setPrompt(style.amber("answer? › "));
      return;
    }
    runtime.answerQuestion(active.id, pendingQuestion.questionId, pendingQuestion.multiple ? answers : answers.slice(0, 1));
    pendingQuestion = undefined;
  };

  const printHistory = (target: Session) => {
    const projection = projectSession(target.all);
    if (projection.messages.length === 0) return;
    print(style.gray(`resumed ${projection.title} · ${projection.messages.length} messages`));
    for (const message of projection.messages.slice(-6)) {
      if (message.role === "user") print(`${style.amber(sym.chevron)} ${oneLine(message.text, 220)}`);
      else if (message.text) print(style.gray(oneLine(message.text, 220)));
    }
    print();
  };

  const switchSession = (target: Session) => {
    active = target;
    printHistory(target);
    setPrompt(idlePrompt(target));
  };

  const handleCommand = async (line: string): Promise<void> => {
    const space = line.indexOf(" ");
    const command = (space === -1 ? line.slice(1) : line.slice(1, space)).trim();
    const argument = space === -1 ? "" : line.slice(space + 1).trim();
    const projection = () => projectSession(active.all);

    switch (command) {
      case "help":
        print(heading("commands"));
        for (const [name, description] of COMMANDS) print(`  ${style.bold(name.padEnd(20))} ${style.gray(description)}`);
        print(style.gray("  Any other text is sent to the agent. While it runs, plain text steers it; /queue <text> queues a follow-up."));
        break;
      case "quit":
      case "exit":
        shutdown();
        return;
      case "new":
      case "clear": {
        const fresh = runtime.createSession();
        switchSession(fresh);
        break;
      }
      case "model": {
        if (argument) {
          runtime.updateSession(active.id, { model: argument });
          print(style.gray(`model → ${argument}`));
        } else {
          print(style.gray(`model: ${projection().model}`));
          const models = await runtime.listModels();
          print(style.gray(models.join(", ")));
        }
        break;
      }
      case "mode": {
        if (argument === "build" || argument === "plan" || argument === "research" || argument === "orchestrator") {
          runtime.updateSession(active.id, { mode: argument });
          print(style.gray(`mode → ${argument}`));
        } else {
          print(style.gray(`mode: ${projection().mode} (use /mode build|plan|research|orchestrator)`));
        }
        break;
      }
      case "permission": {
        if (argument === "ask" || argument === "auto" || argument === "full") {
          runtime.updateSession(active.id, { permission: argument });
          print(style.gray(`permission → ${argument}`));
        } else {
          print(style.gray(`permission: ${projection().permission} (use /permission ask|auto|full)`));
        }
        break;
      }
      case "autonomy": {
        const level = Number(argument);
        if (Number.isInteger(level) && level >= 0 && level <= 4) {
          runtime.updateSession(active.id, { autonomy: level });
          print(style.gray(`autonomy → ${level}`));
        } else {
          print(style.gray(`autonomy: ${projection().autonomy} (0 ask first … 4 deploy)`));
        }
        break;
      }
      case "effort": {
        if (argument) {
          runtime.updateSession(active.id, { effort: argument });
          print(style.gray(`reasoning effort → ${argument}`));
        } else {
          print(style.gray(`effort: ${projection().effort ?? runtime.config.reasoningEffort ?? "default"} (low | medium | high)`));
        }
        break;
      }
      case "status": {
        const p = projection();
        print(heading("status"));
        for (const line of keyValue([
          ["session", `${p.title} · ${p.id}`],
          ["model", p.model],
          ["mode", p.mode],
          ["permission", `${p.permission} · autonomy ${p.autonomy}`],
          ["state", p.status],
          ["turns", String(p.turnCount)],
          ["tokens", `${formatTokens(p.usage.inputTokens)} in · ${formatTokens(p.usage.cachedTokens)} cached · ${formatTokens(p.usage.outputTokens)} out`],
          ["files", `${p.files.length} changed`],
          ["context", p.context ? `${formatTokens(p.context.totalTokens)} / ${formatTokens(p.context.maxTokens)}` : "unknown"],
        ])) print(`  ${line}`);
        break;
      }
      case "context": {
        const p = projection();
        if (!p.context) {
          print(style.gray("No context snapshot yet."));
          break;
        }
        const c = p.context;
        print(heading("context"));
        for (const line of keyValue([
          ["system", formatTokens(c.systemTokens)],
          ["tools", formatTokens(c.toolsTokens)],
          ["messages", formatTokens(c.messagesTokens)],
          ["total", `${formatTokens(c.totalTokens)} / ${formatTokens(c.maxTokens)}`],
          ["tool count", String(c.toolCount)],
        ])) print(`  ${line}`);
        break;
      }
      case "compact": {
        if (busy) {
          print(style.gray("Wait for the current turn to finish."));
          break;
        }
        const controller = new AbortController();
        const compacted = await compactNow({ config: runtime.config, llm: runtime.llm }, active, controller.signal, { manual: true });
        print(style.gray(compacted ? "Context compacted." : "Nothing to compact."));
        break;
      }
      case "fork": {
        const child = runtime.forkSession(active.id);
        switchSession(child);
        print(style.gray(`forked → ${child.id}`));
        break;
      }
      case "rewind": {
        const seq = Number(argument);
        if (!Number.isInteger(seq) || seq <= 0) {
          print(style.gray("Usage: /rewind <seq>. Find seq numbers in /status or the web traces."));
          break;
        }
        const result = runtime.rewindSession(active.id, seq);
        switchSession(result.session);
        print(style.gray(`rewound → ${result.session.id} · restored ${result.restored.length} files${result.skipped.length ? ` · skipped ${result.skipped.join(", ")}` : ""}`));
        break;
      }
      case "sessions": {
        const sessions = runtime.listSessions();
        print(heading("sessions"));
        for (const line of table(
          ["id", "title", "model", "status"],
          sessions.slice(0, 20).map((session) => [session.id.slice(0, 12), oneLine(session.title, 42), session.model, session.status]),
        )) print(line);
        print(style.gray("Resume with /resume <id>."));
        break;
      }
      case "resume": {
        const target = argument ? runtime.openSession(argument) : runtime.openSession(runtime.listSessions()[0]?.id ?? "");
        if (!target) {
          print(style.red("Session not found."));
          break;
        }
        switchSession(target);
        break;
      }
      case "memory": {
        const entries = runtime.memoryList();
        print(heading("memory"));
        if (entries.length === 0) print(style.gray("No memory entries."));
        for (const entry of entries) print(`  ${style.gray(entry.pinned ? "★" : "·")} ${entry.text} ${style.gray(`(${entry.source})`)}`);
        break;
      }
      case "tools": {
        print(heading("tools"));
        for (const tool of runtime.listTools()) {
          print(`  ${tool.enabled ? style.green(sym.check) : style.gray(sym.ring)} ${style.bold(tool.name.padEnd(18))} ${style.gray(oneLine(tool.description, 90))}`);
        }
        break;
      }
      case "skills": {
        const skills = runtime.skillList();
        print(heading("skills"));
        if (skills.length === 0) print(style.gray("No skills installed."));
        for (const skill of skills) print(`  ${style.bold(skill.name)} ${style.gray(oneLine(skill.description, 110))}`);
        break;
      }
      case "mcp": {
        print(heading("mcp"));
        if (runtime.mcpStatus().length === 0) print(style.gray("No MCP servers configured."));
        for (const server of runtime.mcpStatus()) {
          print(`  ${server.status === "connected" ? style.green(sym.check) : style.red(sym.cross)} ${style.bold(server.name)} ${style.gray(`${server.toolCount} tools${server.error ? ` · ${server.error}` : ""}`)}`);
        }
        break;
      }
      case "tasks": {
        const p = projection();
        print(heading("tasks"));
        if (p.subagents.length === 0 && p.jobs.length === 0) print(style.gray("No background work."));
        for (const sub of p.subagents) print(`  ${sym.agent} ${sub.agentType} · ${sub.status} · ${oneLine(sub.description, 80)} ${style.gray(sub.childSessionId)}`);
        for (const job of p.jobs) print(`  ${sym.shell} ${job.status} · ${oneLine(job.command, 80)} ${style.gray(job.jobId)}`);
        break;
      }
      case "jobs": {
        const jobs = runtime.jobs.list();
        print(heading("jobs"));
        if (jobs.length === 0) print(style.gray("No background jobs."));
        for (const job of jobs) print(`  ${job.running ? "▶" : "■"} ${job.id} ${style.gray(job.command)}`);
        break;
      }
      case "verbose":
        verbose = !verbose;
        print(style.gray(`verbose ${verbose ? "on" : "off"}`));
        break;
      case "verify": {
        const result = verifyChain(active.all);
        print(
          result.ok
            ? style.green(`${sym.check} event chain verified (${active.all.length} events)`)
            : style.red(`${sym.cross} chain broken at event ${result.brokenAt}`),
        );
        break;
      }
      case "cost": {
        const usage = projection().usage;
        print(heading("usage"));
        for (const line of keyValue([
          ["input", formatTokens(usage.inputTokens)],
          ["cached", formatTokens(usage.cachedTokens)],
          ["output", formatTokens(usage.outputTokens)],
          ...(usage.costUsd ? [["cost", `$${usage.costUsd.toFixed(4)}`] as [string, string]] : []),
        ])) print(`  ${line}`);
        break;
      }
      case "init":
        await submit(INIT_PROMPT);
        return;
      case "export": {
        const target = argument || path.join(process.cwd(), `subq-transcript-${active.id.slice(0, 8)}.md`);
        writeFileSync(target, exportTranscript(active));
        print(style.gray(`transcript → ${target}`));
        break;
      }
      case "queue": {
        if (!argument) {
          print(style.gray("Usage: /queue <message>"));
          break;
        }
        void runtime.runner.submit(active, argument);
        print(style.gray("queued."));
        break;
      }
      case "steer": {
        if (!argument) break;
        const steered = runtime.runner.steer(active, argument);
        print(style.gray(steered ? "steering the running turn." : "nothing is running; sending as a new message."));
        if (!steered) await submit(argument);
        break;
      }
      case "stop":
        runtime.interrupt(active.id);
        break;
      default:
        print(style.gray(`Unknown command /${command}. Try /help.`));
        break;
    }
    setPrompt(busy ? busyPrompt() : idlePrompt(active));
  };

  rl.on("line", (line) => {
    void (async () => {
      if (pendingApproval) {
        handleApproval(line);
        return;
      }
      if (pendingQuestion) {
        handleQuestion(line);
        return;
      }
      const text = line.trim();
      if (!text) {
        setPrompt(busy ? busyPrompt() : idlePrompt(active));
        return;
      }
      if (text.startsWith("/")) {
        await handleCommand(text);
        return;
      }
      if (text.startsWith("!")) {
        const { shellTool } = await import("../tools/shell.js");
        const result = await shellTool.execute(
          { command: text.slice(1).trim() },
          {
            cwd: runtime.cwd,
            session: active,
            signal: AbortSignal.timeout(120_000),
            config: runtime.config,
            callId: `user_shell_${Date.now()}`,
            services: runtime.services,
            toolStep: new Map(),
          },
        );
        print(result.output);
        setPrompt(idlePrompt(active));
        return;
      }
      if (busy) {
        runtime.runner.steer(active, text);
        print(style.gray("↳ steered into the running turn"));
        setPrompt(busyPrompt());
        return;
      }
      const attachments = collectFileAttachments(runtime.cwd, text);
      await submit(text, attachments.length > 0 ? attachments : undefined);
    })();
  });

  rl.on("SIGINT", () => {
    if (busy) {
      runtime.interrupt(active.id);
      print(style.gray("\ninterrupted"));
      sigintHits = 0;
      setPrompt(busyPrompt());
      return;
    }
    sigintHits++;
    if (sigintHits >= 2) {
      shutdown();
      return;
    }
    print(style.gray("\npress ctrl+c again to exit"));
    setTimeout(() => {
      sigintHits = 0;
    }, 1500);
    setPrompt(idlePrompt(active));
  });

  rl.on("close", () => shutdown());

  print(`${style.amber("subq")} ${style.gray("0.1.0")} · ${style.bold(runtime.config.model)} · ${style.gray(runtime.cwd)}`);
  print(style.gray("Type /help for commands. Ctrl+C interrupts, twice to exit."));
  print();
  printHistory(active);
  setPrompt(idlePrompt(active));

  if (options.initialPrompt) await submit(options.initialPrompt);
}

const COMMANDS: [string, string][] = [
  ["/help", "Show this command list"],
  ["/model [name]", "Show or switch the model"],
  ["/mode [build|plan]", "Show or switch build/plan mode"],
  ["/permission [mode]", "ask, auto, or full access"],
  ["/autonomy [0-4]", "How much runs without asking"],
  ["/effort [level]", "Reasoning effort: low, medium, high"],
  ["/status", "Session summary"],
  ["/context", "Context window breakdown"],
  ["/compact", "Summarize history to free context"],
  ["/new", "Start a fresh session"],
  ["/sessions", "List recent sessions"],
  ["/resume [id]", "Switch to a session"],
  ["/fork", "Branch this session"],
  ["/rewind <seq>", "Restore files and branch from an earlier point"],
  ["/memory", "Project memory entries"],
  ["/tools", "Registered tools"],
  ["/skills", "Installed skills"],
  ["/mcp", "MCP server status"],
  ["/tasks", "Background subagents and jobs"],
  ["/jobs", "Background shell jobs"],
  ["/queue <text>", "Queue a follow-up for after this turn"],
  ["/steer <text>", "Guide the running turn"],
  ["/stop", "Interrupt the running turn"],
  ["/verbose", "Toggle reasoning and diff detail"],
  ["/cost", "Token usage"],
  ["/verify", "Check the session event hash chain"],
  ["/export [path]", "Write a markdown transcript"],
  ["/init", "Generate SUBQ.md for this project"],
  ["/quit", "Exit"],
];

const INIT_PROMPT =
  "Analyze this repository and write a SUBQ.md file at the project root. Include: what the project is, the architecture and key directories, exact build/test/lint commands you verified in package manifests or docs, code conventions, and any gotchas. Read the manifests and a representative sample of source files first. Keep it under 120 lines. Do not modify anything else.";

function collectFileAttachments(cwd: string, text: string): Attachment[] {
  const attachments: Attachment[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(/@([^\s@]+)/g)) {
    const raw = match[1];
    if (!raw) continue;
    const target = path.resolve(cwd, raw);
    if (seen.has(target) || !target.startsWith(path.resolve(cwd)) || !existsSync(target)) continue;
    try {
      const content = readFileSync(target, "utf8");
      if (content.length > 200_000) continue;
      seen.add(target);
      attachments.push({ name: raw, path: target, content });
      if (attachments.length >= 5) break;
    } catch {
      // Unreadable attachments are skipped; the path stays in the prompt.
    }
  }
  return attachments;
}

export function exportTranscript(session: Session): string {
  const projection = projectSession(session.all);
  const lines = [`# ${projection.title}`, "", `Session: ${projection.id}`, `Model: ${projection.model}`, ""];
  for (const message of projection.messages) {
    lines.push(message.role === "user" ? "## User" : "## Assistant", "", message.text || "(no text)", "");
    for (const call of message.toolCalls) {
      lines.push(`<details><summary>${call.name}</summary>`, "", "```json", JSON.stringify(call.input, null, 2), "```");
      if (call.output) lines.push("```", call.output.slice(0, 8_000), "```");
      lines.push("</details>", "");
    }
  }
  return lines.join("\n");
}
