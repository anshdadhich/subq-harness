import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { homedir } from "node:os";
import { existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, mkdirSync, openSync, readSync, closeSync } from "node:fs";
import type { SessionEvent } from "./core/events.js";
import type { HarnessConfig } from "./core/config.js";
import { loadConfig, saveProviderConfig } from "./core/config.js";
import { SessionStore } from "./core/store.js";
import type { Session } from "./core/session.js";
import { SessionHub } from "./core/hub.js";
import { bootstrapSession } from "./core/lifecycle.js";
import type { MemoryEntry, McpServerStatus, SkillSummary, ToolServices } from "./core/contracts.js";
import { projectSession } from "./core/projection.js";
import { unifiedDiff } from "./shared/diff.js";
import { OpenAiCompatibleProvider } from "./llm/openai.js";
import { RoutingProvider, normalizeBaseUrl } from "./llm/routing.js";
import type { ChatRequest, LlmProvider } from "./llm/types.js";
import { ToolRegistry } from "./tools/types.js";
import { fsTools } from "./tools/fs.js";
import { globTool, grepTool, findFiles } from "./tools/search.js";
import { backgroundTools, shellTool } from "./tools/shell.js";
import { gitTools } from "./tools/git.js";
import { webTools } from "./tools/web.js";
import { mcpTools, mcpToolDefinitions } from "./tools/mcp.js";
import { taskTools } from "./tools/task.js";
import { todoWriteTool, TodoStoreImpl } from "./tools/todo.js";
import { skillTool } from "./tools/skill.js";
import { memoryTool } from "./tools/memory.js";
import { submitPlanTool } from "./tools/plan.js";
import { questionTool } from "./tools/question.js";
import { ptcTools } from "./tools/run-code.js";
import { JobManagerImpl } from "./jobs/manager.js";
import { McpManagerImpl } from "./mcp/manager.js";
import { SkillRegistryImpl } from "./skills/registry.js";
import { MemoryServiceImpl } from "./memory/service.js";
import { HookRunnerImpl } from "./hooks/runner.js";
import { PermissionServiceImpl } from "./permissions/service.js";
import { ruleContent } from "./permissions/service.js";
import { QuestionServiceImpl } from "./questions/service.js";
import { PluginHost } from "./plugins/host.js";
import { SubagentManagerImpl } from "./agent/subagents.js";
import { SessionRunner } from "./agent/runner.js";
import { AgentLoop } from "./agent/loop.js";
import { SUBAGENT_REPORT_MARKER, type LiveFrame, type QueuedMessage } from "./protocol.js";
import type {
  AddModelInput,
  CreateSessionInput,
  DirListing,
  FileView,
  HarnessApi,
  ProviderModelInfo,
  ModelInfo,
  RewindResult,
  SendMessageInput,
  SessionDetail,
  SessionSummary,
  ToolInfo,
  UpdateModelInput,
  UpdateSessionInput,
  WorkspaceState,
} from "./server/api.js";

export interface RuntimeOptions {
  cwd: string;
  config?: Partial<HarnessConfig>;
}

const DEFERRED_MCP_TOKEN_BUDGET = 27_500;
const DEFERRED_MCP_TOOL_COUNT = 64;
const MODEL_CATALOG_TTL_MS = 30_000;

export class HarnessRuntime implements HarnessApi {
  readonly cwd: string;
  readonly config: HarnessConfig;
  readonly store: SessionStore;
  readonly hub: SessionHub;
  readonly llm: LlmProvider;
  readonly tools: ToolRegistry;
  readonly services: ToolServices;
  readonly permissions: PermissionServiceImpl;
  readonly questions: QuestionServiceImpl;
  readonly jobs: JobManagerImpl;
  readonly mcp: McpManagerImpl;
  readonly skills: SkillRegistryImpl;
  readonly memory: MemoryServiceImpl;
  readonly todos: TodoStoreImpl;
  readonly hooks: HookRunnerImpl;
  readonly subagents: SubagentManagerImpl;
  readonly runner: SessionRunner;
  readonly plugins: PluginHost;

  private readonly sessions = new Map<string, Session>();
  private readonly routing: RoutingProvider;
  private readonly liveListeners = new Set<(frame: LiveFrame) => void>();
  private readonly queueListeners = new Set<(sessionId: string, queue: QueuedMessage[]) => void>();
  private readonly mcpDisposers: (() => void)[] = [];
  private readonly summaryCache = new Map<string, { lastSeq: number; title: string; summary: SessionSummary }>();
  private readonly folderDialog = new FolderDialogHost();
  private modelCatalogCache: { at: number; entries: ModelInfo[] } | undefined;
  private readonly bootReady: Promise<void>;

  constructor(options: RuntimeOptions) {
    this.cwd = path.resolve(options.cwd);
    this.config = loadConfig(this.cwd, options.config);
    this.store = new SessionStore(this.config.dataDir);
    this.hub = new SessionHub();

    this.routing = new RoutingProvider({
      baseUrl: this.config.baseUrl,
      apiKey: this.config.apiKey,
      providers: this.config.providers,
    });
    this.llm = this.routing;

    this.permissions = new PermissionServiceImpl({ config: this.config });
    this.questions = new QuestionServiceImpl();
    this.plugins = new PluginHost({ cwd: this.cwd, dataDir: this.config.dataDir });
    const pluginConfig = this.plugins.declarativeConfig();
    const mergedHooks = { ...this.config.hooks };
    for (const [event, matchers] of Object.entries(pluginConfig.hooks)) {
      mergedHooks[event] = [...(mergedHooks[event] ?? []), ...matchers];
    }
    this.hooks = new HookRunnerImpl({ ...this.config, hooks: mergedHooks });
    const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
    const bundledSkills = resourcesPath ? path.join(resourcesPath, "skills") : undefined;
    this.skills = new SkillRegistryImpl({
      cwd: this.cwd,
      home: this.config.dataDir,
      extraDirs: [
        ...(bundledSkills && existsSync(bundledSkills) ? [bundledSkills] : []),
        ...(this.config.skills.dirs ?? []),
        ...pluginConfig.skillsDirs,
      ],
    });
    this.memory = new MemoryServiceImpl({ cwd: this.cwd, dataDir: this.config.dataDir });
    this.todos = new TodoStoreImpl();
    this.jobs = new JobManagerImpl();
    this.mcp = new McpManagerImpl({ ...this.config.mcpServers, ...pluginConfig.mcpServers }, this.cwd);
    this.tools = new ToolRegistry();

    for (const tool of [
      ...fsTools,
      globTool,
      grepTool,
      shellTool,
      ...backgroundTools,
      ...gitTools,
      ...webTools,
      ...taskTools,
      ...mcpTools,
      todoWriteTool,
      skillTool,
      memoryTool,
      submitPlanTool,
      questionTool,
      ...ptcTools,
    ]) {
      this.tools.register(tool);
    }

    this.subagents = new SubagentManagerImpl({
      config: this.config,
      cwd: this.cwd,
      llm: this.llm,
      tools: this.tools,
      store: this.store,
      hub: this.hub,
      onLive: (frame) => this.emitLive(frame),
      onSettled: (report) => {
        if (this.runner.isRunning(report.parentSession.id)) return;
        const text = `${SUBAGENT_REPORT_MARKER} "${report.description}" (${report.childSessionId}) ${report.status}: ${report.output || "No report."}\n\nInspect and verify this work with task_output before relaying it.`;
        void this.runner.submit(report.parentSession, text);
      },
    });

    this.services = {
      permissions: this.permissions,
      questions: this.questions,
      store: this.store,
      jobs: this.jobs,
      subagents: this.subagents,
      mcp: this.mcp,
      skills: this.skills,
      memory: this.memory,
      todos: this.todos,
      hooks: this.hooks,
      llm: this.llm,
    };
    this.subagents.bind(this.services);

    this.runner = new SessionRunner({
      createLoop: (session) => this.createLoop(session),
      onQueueChange: (sessionId, queue) => {
        for (const listener of this.queueListeners) listener(sessionId, queue);
      },
    });

    const plugins = this.plugins;
    const tools = this.tools;
    this.bootReady = (async () => {
      await plugins.activate({ tools, commands: plugins.commands });
      await this.setupMcp();
    })();
  }

  async dispose(): Promise<void> {
    this.folderDialog.dispose();
    for (const job of this.jobs.list()) {
      if (job.running) this.jobs.stop(job.id);
    }
    this.plugins.dispose();
    await this.mcp.close().catch(() => undefined);
  }

  createLoop(session: Session): AgentLoop {
    const cwd = sessionCwd(session) ?? this.cwd;
    const services = isSamePath(cwd, this.cwd)
      ? this.services
      : { ...this.services, memory: new MemoryServiceImpl({ cwd, dataDir: this.config.dataDir }) };
    return new AgentLoop({
      config: this.config,
      llm: this.llm,
      tools: this.tools,
      services,
      cwd,
      onLive: (frame) => this.emitLive(frame),
      pendingSteers: () => this.runner.takeSteers(session),
      availableSubagents: ["explore", "worker", "verifier", "general"],
    });
  }

  createSession(input: CreateSessionInput = {}): Session {
    const cwd = input.cwd ? path.resolve(input.cwd) : this.cwd;
    if (!existsSync(cwd) || !statSync(cwd).isDirectory()) {
      throw new Error(`Not a folder: ${cwd}`);
    }
    const session = this.store.createSession({
      cwd,
      model: input.model ?? this.config.model,
      ...(input.title ? { title: input.title } : {}),
    });
    this.attach(session);
    bootstrapSession(session, {
      title: input.title ?? "New session",
      cwd,
      model: input.model ?? this.config.model,
      permission: this.config.permission,
      mode: "build",
    });
    return session;
  }

  openSession(id: string): Session | undefined {
    const cached = this.sessions.get(id);
    if (cached) {
      if (!this.staleSession(cached)) return cached;
      this.sessions.delete(id);
    }
    const session = this.store.openSession(id);
    if (!session) return undefined;
    this.attach(session);
    return session;
  }

  // Another process (a CLI watch, a second terminal) can append to a session
  // this runtime has open. Never reload while a run is active here; otherwise
  // compare the last sequence on disk with the one in memory and reopen.
  private staleSession(session: Session): boolean {
    if (this.runner.isRunning(session.id)) return false;
    const cwd = session.first("session/created")?.data.cwd;
    if (!cwd) return false;
    const logPath = path.join(this.store.sessionDir(this.store.projectSlug(cwd), session.id), "session.jsonl");
    try {
      const size = statSync(logPath).size;
      if (size === 0) return false;
      const length = Math.min(size, 16_384);
      const fd = openSync(logPath, "r");
      const buffer = Buffer.alloc(length);
      try {
        readSync(fd, buffer, 0, length, size - length);
      } finally {
        closeSync(fd);
      }
      const lines = buffer
        .toString("utf8")
        .split("\n")
        .filter((line) => line.startsWith("{\"") && line.trimEnd().endsWith("}"));
      const last = lines.at(-1);
      if (!last) return false;
      const parsed = JSON.parse(last) as { seq?: unknown };
      return typeof parsed.seq === "number" && parsed.seq > session.lastSeq;
    } catch {
      return false;
    }
  }

  listSessions(): SessionSummary[] {
    const summaries = new Map<string, SessionSummary>();
    const metas = this.store.listSessions();
    let openBudget = 16;
    for (const meta of metas) {
      if (this.sessions.has(meta.id)) continue;
      if (openBudget-- <= 0) break;
      const opened = this.store.openSession(meta.id, { repair: false });
      if (opened) this.attach(opened);
    }
    for (const meta of metas) {
      const cached = this.sessions.get(meta.id);
      if (cached) summaries.set(meta.id, this.summaryOf(cached, meta.title));
      else summaries.set(meta.id, {
        id: meta.id,
        title: meta.title,
        model: meta.model,
        cwd: meta.cwd,
        createdAt: meta.createdAt,
        status: "idle",
        turnCount: 0,
        lastSeq: 0,
        ...(meta.parentSessionId ? { parentSessionId: meta.parentSessionId } : {}),
        ...(meta.archived ? { archived: true } : {}),
      });
    }
    for (const [id, session] of this.sessions) {
      if (!summaries.has(id)) {
        const meta = this.store.readMeta(id);
        summaries.set(id, this.summaryOf(session, meta?.title ?? "Session"));
      }
    }
    return [...summaries.values()].sort((a, b) => b.createdAt - a.createdAt);
  }

  sessionDetail(id: string): SessionDetail | undefined {
    const session = this.openSession(id);
    if (!session) return undefined;
    const meta = this.store.readMeta(id);
    this.runner.resume(session);
    return {
      summary: this.summaryOf(session, meta?.title ?? "Session"),
      projection: projectSession(session.all),
      queue: this.runner.queued(session),
    };
  }

  async sendMessage(id: string, input: SendMessageInput): Promise<{ queued: boolean; steered: boolean }> {
    await this.bootReady;
    const session = this.openSession(id);
    if (!session) throw new Error(`Session ${id} not found`);
    const created = session.all.find((event) => event.type === "session/created");
    const cwd = created?.type === "session/created" ? created.data.cwd : undefined;
    if (cwd && !existsSync(cwd)) {
      throw new Error(`This session's working folder no longer exists: ${cwd}`);
    }
    if (!input.text.trim()) throw new Error("Message text is empty");
    this.maybeAutoTitle(session, input.text);

    if (input.mode === "steer" && this.runner.steer(session, input.text)) {
      return { queued: false, steered: true };
    }
    void this.runner.submit(session, input.text, input.attachments);
    return { queued: true, steered: false };
  }

  interrupt(id: string): boolean {
    const session = this.openSession(id);
    if (!session) return false;
    this.subagents.cancelForParent(session.id);
    return this.runner.interrupt(session);
  }

  steerQueued(id: string, messageId: string): boolean {
    const session = this.openSession(id);
    return session ? this.runner.steerQueued(session, messageId) : false;
  }

  removeQueued(id: string, messageId: string): boolean {
    const session = this.openSession(id);
    return session ? this.runner.removeQueued(session, messageId) : false;
  }

  moveQueued(id: string, messageId: string, offset: number): boolean {
    const session = this.openSession(id);
    return session ? this.runner.moveQueued(session, messageId, offset) : false;
  }

  deleteSession(id: string): boolean {
    if (this.runner.isRunning(id)) return false;
    this.sessions.delete(id);
    this.summaryCache.delete(id);
    return this.store.deleteSession(id);
  }

  deleteWorkspace(cwd: string): number {
    const targets = this.listSessions().filter((session) => isSamePath(session.cwd, cwd));
    if (targets.some((session) => this.runner.isRunning(session.id))) {
      throw new Error("A session in this workspace is still running. Stop it first.");
    }
    for (const session of targets) {
      this.sessions.delete(session.id);
      this.summaryCache.delete(session.id);
    }
    return this.store.deleteWorkspace(cwd);
  }

  resolveApproval(
    sessionId: string,
    approvalId: string,
    decision: "approved" | "denied",
    scope: "once" | "session" | "always",
    pattern?: string,
  ): boolean {
    const session = this.openSession(sessionId);
    if (!session) return false;
    const request = session.all.find(
      (event): event is Extract<SessionEvent, { type: "approval/request" }> =>
        event.type === "approval/request" && event.data.approvalId === approvalId,
    );
    const call = request
      ? session.all.find(
          (event): event is Extract<SessionEvent, { type: "tool/call" }> =>
            event.type === "tool/call" && event.data.callId === request.data.callId,
        )
      : undefined;
    const toolName = request?.data.toolName ?? "";
    const content = call ? ruleContentOf(toolName, call.data.input) : "";
    return this.permissions.resolve(approvalId, { outcome: decision, scope, ...(pattern ? { pattern } : {}) }, toolName, content);
  }

  answerQuestion(sessionId: string, questionId: string, answers: string[]): boolean {
    const session = this.openSession(sessionId);
    if (!session) return false;
    if (!this.questions.answer(questionId, answers)) return false;
    session.append("question/answer", { questionId, answers });
    return true;
  }

  updateSession(id: string, patch: UpdateSessionInput): void {
    const session = this.openSession(id);
    if (!session) return;
    if (patch.title !== undefined && patch.title.trim()) {
      session.append("session/title", { title: patch.title.trim() });
      this.store.updateMeta(id, { title: patch.title.trim() });
    }
    if (patch.model !== undefined || patch.effort !== undefined) {
      const projection = projectSession(session.all);
      const model = patch.model?.trim() || projection.model || this.config.model;
      const effort = patch.effort ?? projection.effort ?? this.config.reasoningEffort;
      session.append("session/model", { model, ...(effort ? { effort } : {}) });
      this.store.updateMeta(id, { model });
      if (patch.model) this.config.model = model;
      if (effort) this.config.reasoningEffort = effort;
    }
    if (patch.mode !== undefined) session.append("session/mode", { mode: patch.mode });
    if (patch.permission !== undefined || patch.autonomy !== undefined) {
      const current = projectSession(session.all);
      session.append("session/permission", {
        permission: patch.permission ?? current.permission,
        autonomy: (patch.autonomy ?? current.autonomy) as HarnessConfig["autonomy"],
      });
      if (patch.permission) this.config.permission = patch.permission;
      if (patch.autonomy !== undefined) this.config.autonomy = patch.autonomy as HarnessConfig["autonomy"];
      this.permissions.setPermission(patch.permission ?? current.permission);
      this.permissions.setAutonomy(patch.autonomy ?? current.autonomy);
    }
  }

  forkSession(id: string, seq?: number): Session {
    const session = this.openSession(id);
    if (!session) throw new Error(`Session ${id} not found`);
    const at = seq ?? session.lastSeq;
    const child = this.store.forkSession(session, at, { cwd: this.cwd });
    this.attach(child);
    this.announceFork(child, session, at);
    return child;
  }

  rewindSession(id: string, seq: number): RewindResult {
    const session = this.openSession(id);
    if (!session) throw new Error(`Session ${id} not found`);
    const restored: string[] = [];
    const skipped: string[] = [];
    const changes = session.all.filter(
      (event): event is Extract<SessionEvent, { type: "file/change" }> =>
        event.type === "file/change" && event.seq > seq,
    );
    for (const change of [...changes].reverse()) {
      try {
        const target = path.isAbsolute(change.data.path)
          ? change.data.path
          : path.join(sessionCwd(session) ?? this.cwd, change.data.path);
        if (change.data.kind === "add") {
          if (existsSync(target)) rmSync(target, { force: true });
          restored.push(change.data.path);
          continue;
        }
        if (!change.data.beforeHash) {
          skipped.push(change.data.path);
          continue;
        }
        const blob = this.store.readBlob(change.data.beforeHash);
        if (!blob) {
          skipped.push(change.data.path);
          continue;
        }
        mkdirSync(path.dirname(target), { recursive: true });
        writeFileSync(target, blob);
        restored.push(change.data.path);
      } catch {
        skipped.push(change.data.path);
      }
    }
    const child = this.forkSession(id, seq);
    return { session: child, restored, skipped };
  }

  archiveSession(id: string): void {
    const session = this.openSession(id);
    if (!session) return;
    session.append("session/archived", { archived: true });
    this.store.updateMeta(id, { archived: true });
  }

  fileView(id: string, filePath: string): FileView | undefined {
    const session = this.openSession(id);
    if (!session) return undefined;
    const changes = session.all.filter(
      (event): event is Extract<SessionEvent, { type: "file/change" }> =>
        event.type === "file/change" && (event.data.path === filePath || event.data.path.endsWith(filePath)),
    );
    if (changes.length === 0) return undefined;
    const first = changes[0];
    const last = changes[changes.length - 1];
    if (!first || !last) return undefined;
    const absolute = path.isAbsolute(filePath) ? filePath : path.join(sessionCwd(session) ?? this.cwd, filePath);
    const content = existsSync(absolute) ? readFileSync(absolute, "utf8") : "";
    const original = first.data.beforeHash ? this.store.readBlob(first.data.beforeHash)?.toString("utf8") : undefined;
    const diff = original !== undefined ? unifiedDiff(original, content, first.data.path).unified : last.data.diff;
    return {
      path: first.data.path,
      content,
      ...(original !== undefined ? { original } : {}),
      ...(diff ? { diff } : {}),
    };
  }

  listDirectories(target?: string): DirListing {
    const dir = target && target.trim() ? path.resolve(target.trim()) : this.cwd;
    if (!existsSync(dir)) throw new Error(`Folder not found: ${dir}`);
    if (!statSync(dir).isDirectory()) throw new Error(`Not a folder: ${dir}`);
    const dirs = readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => ({ name: entry.name, path: path.join(dir, entry.name) }))
      .sort(
        (a, b) =>
          Number(a.name.startsWith(".")) - Number(b.name.startsWith(".")) || a.name.localeCompare(b.name),
      );
    const parent = path.dirname(dir);
    return { path: dir, ...(parent !== dir ? { parent } : {}), home: homedir(), dirs };
  }

  pickFolder(): Promise<string | undefined> {
    return process.platform === "win32" ? this.folderDialog.pick() : openFolderDialog();
  }

  setToolEnabled(name: string, enabled: boolean): void {
    const disabled = new Set(this.config.tools.disabled ?? []);
    if (enabled) disabled.delete(name);
    else disabled.add(name);
    this.config.tools.disabled = [...disabled];
    this.persistToolSettings();
  }

  mcpStatus(): McpServerStatus[] {
    return this.mcp.servers();
  }

  async reloadMcp(): Promise<void> {
    await this.setupMcp();
  }

  skillList(): SkillSummary[] {
    return this.skills.list();
  }

  memoryList(): MemoryEntry[] {
    return this.memory.entries();
  }

  addMemory(text: string): MemoryEntry {
    return this.memory.add(text);
  }

  removeMemory(id: string): boolean {
    return this.memory.remove(id);
  }

  async searchFiles(query: string): Promise<string[]> {
    return findFiles(this.cwd, query);
  }

  async listModels(): Promise<string[]> {
    return (await this.listModelCatalog()).map((entry) => entry.id);
  }

  async listModelCatalog(): Promise<ModelInfo[]> {
    const cached = this.modelCatalogCache;
    if (cached && Date.now() - cached.at < MODEL_CATALOG_TTL_MS) return cached.entries;
    const listings = await this.llm.listModels?.().catch(() => undefined);
    const entries = new Map<string, ModelInfo>();
    for (const listing of listings ?? []) entries.set(listing.id, listing);
    if (!entries.has(this.config.model)) entries.set(this.config.model, { id: this.config.model });
    const catalog = [...entries.values()].map((listing) => {
      const provider = this.config.providers?.[listing.id];
      const name = provider?.name ?? listing.name;
      const baseUrl = provider?.baseUrl ?? this.config.baseUrl;
      const hasApiKey = Boolean(provider?.apiKey ?? this.config.apiKey);
      const contextWindow = provider?.contextWindow ?? listing.contextWindow;
      return {
        id: listing.id,
        ...(name ? { name } : {}),
        ...(listing.ownedBy ? { ownedBy: listing.ownedBy } : {}),
        ...(contextWindow ? { contextWindow } : {}),
        ...(baseUrl ? { baseUrl } : {}),
        hasApiKey,
      };
    });
    this.modelCatalogCache = { at: Date.now(), entries: catalog };
    return catalog;
  }

  listProviders(): ProviderModelInfo[] {
    return Object.entries(this.config.providers ?? {}).map(([id, provider]) => ({
      id,
      ...(provider.name ? { name: provider.name } : {}),
      baseUrl: provider.baseUrl ?? this.config.baseUrl,
      hasApiKey: Boolean(provider.apiKey),
    }));
  }

  async addModel(input: AddModelInput): Promise<{ model: string; effortSupported: boolean }> {
    const model = input.model.trim();
    if (!model) throw new Error("Model name is required");
    const baseUrl = normalizeBaseUrl(input.baseUrl);
    const apiKey = input.apiKey.trim();
    const name = input.name?.trim();
    const provider = new OpenAiCompatibleProvider({ baseUrl, apiKey });
    let contextWindow: number | undefined;
    try {
      const listings = await provider.listModels();
      contextWindow = listings.find((entry) => entry.id === model)?.contextWindow;
    } catch (error) {
      throw new Error(`Could not validate credentials for ${baseUrl}: ${error instanceof Error ? error.message : String(error)}`);
    }
    const effortSupported = await probeEffortSupport(provider, model);
    const entry = { baseUrl, apiKey, ...(name ? { name } : {}), ...(contextWindow ? { contextWindow } : {}) };
    saveProviderConfig(this.config.dataDir, model, entry);
    this.routing.setModelProvider(model, entry);
    this.config.providers = { ...(this.config.providers ?? {}), [model]: entry };
    this.modelCatalogCache = undefined;
    return { model, effortSupported };
  }

  async updateModel(model: string, patch: UpdateModelInput): Promise<{ model: string; effortSupported: boolean }> {
    const id = model.trim();
    if (!id) throw new Error("Model name is required");
    const current = this.config.providers?.[id];
    const baseUrl = normalizeBaseUrl(patch.baseUrl?.trim() || current?.baseUrl || this.config.baseUrl);
    const apiKey = patch.apiKey?.trim() || current?.apiKey || this.config.apiKey;
    const name = patch.name?.trim();
    const provider = new OpenAiCompatibleProvider({ baseUrl, apiKey });
    let contextWindow = current?.contextWindow;
    try {
      const listings = await provider.listModels();
      contextWindow = listings.find((entry) => entry.id === id)?.contextWindow ?? contextWindow;
    } catch (error) {
      throw new Error(`Could not validate credentials for ${baseUrl}: ${error instanceof Error ? error.message : String(error)}`);
    }
    const effortSupported = await probeEffortSupport(provider, id);
    const entry = { baseUrl, apiKey, ...(name ? { name } : {}), ...(contextWindow ? { contextWindow } : {}) };
    saveProviderConfig(this.config.dataDir, id, entry);
    this.routing.setModelProvider(id, entry);
    this.config.providers = { ...(this.config.providers ?? {}), [id]: entry };
    this.modelCatalogCache = undefined;
    return { model: id, effortSupported };
  }

  listTools(): ToolInfo[] {
    const disabled = new Set(this.config.tools.disabled ?? []);
    return this.tools.list().map((tool) => ({
      name: tool.name,
      description: tool.description,
      source: tool.name.startsWith("mcp__") || tool.name === "mcp_invoke" || tool.name === "tool_search" ? "mcp" : "builtin",
      enabled: !disabled.has(tool.name),
      parameters: tool.parameters,
    }));
  }

  subscribe(listener: (event: { sessionId: string; event: SessionEvent }) => void): () => void {
    return this.hub.subscribe(listener);
  }

  subscribeLive(listener: (frame: LiveFrame) => void): () => void {
    this.liveListeners.add(listener);
    return () => this.liveListeners.delete(listener);
  }

  subscribeQueue(listener: (sessionId: string, queue: QueuedMessage[]) => void): () => void {
    this.queueListeners.add(listener);
    return () => this.queueListeners.delete(listener);
  }

  async workspaceState(): Promise<WorkspaceState> {
    await this.bootReady;
    const sessions = this.listSessions();
    const primary = sessions.find((session) => !session.archived && isSamePath(session.cwd, this.cwd));
    return {
      workspace: { name: path.basename(this.cwd), path: this.cwd },
      config: {
        model: this.config.model,
        baseUrl: this.config.baseUrl,
        hasApiKey: (this.config.providers?.[this.config.model]?.apiKey ?? this.config.apiKey).length > 0,
        contextWindow: this.config.contextWindow,
        maxOutputTokens: this.config.maxOutputTokens,
        permission: this.config.permission,
        autonomy: this.config.autonomy,
        mode: "build",
        compactionTrigger: this.config.compactionTrigger,
        theme: this.config.theme,
        maxSteps: this.config.maxSteps,
        ...(this.config.reasoningEffort ? { reasoningEffort: this.config.reasoningEffort } : {}),
      },
      sessions,
      tools: this.listTools(),
      mcp: this.mcpStatus(),
      skills: this.skillList(),
      memory: this.memoryList(),
      ...(primary ? { primarySessionId: primary.id } : {}),
      version: "0.1.0",
    };
  }

  private attach(session: Session): void {
    this.sessions.set(session.id, session);
    session.subscribe((event) => this.hub.publish(session.id, event));
  }

  private announceFork(child: Session, parent: Session, seq: number): void {
    const meta = this.store.readMeta(parent.id);
    child.append("session/created", {
      sessionId: child.id,
      title: `${meta?.title ?? "Session"} (fork)`,
      cwd: this.cwd,
      model: meta?.model ?? this.config.model,
      permission: this.config.permission,
      mode: "build",
      forkedFrom: { sessionId: parent.id, seq },
    });
  }

  private summaryOf(session: Session, title: string): SessionSummary {
    const cached = this.summaryCache.get(session.id);
    if (cached && cached.lastSeq === session.lastSeq && cached.title === title) return cached.summary;
    const projection = projectSession(session.all);
    const meta = this.store.readMeta(session.id);
    const live = this.runner.isRunning(session.id);
    const status = projection.status === "running" && !live ? "idle" : projection.status;
    const summary: SessionSummary = {
      id: session.id,
      title: projection.title && projection.title !== "New session" ? projection.title : title,
      model: projection.model || this.config.model,
      cwd: projection.cwd || this.cwd,
      createdAt: meta?.createdAt ?? projection.startedAt ?? Date.now(),
      status,
      turnCount: projection.turnCount,
      lastSeq: session.lastSeq,
      tokens: projection.usage.inputTokens + projection.usage.outputTokens,
      ...(meta?.parentSessionId ? { parentSessionId: meta.parentSessionId } : {}),
      ...(meta?.archived ? { archived: true } : {}),
    };
    this.summaryCache.set(session.id, { lastSeq: session.lastSeq, title, summary });
    return summary;
  }

  private maybeAutoTitle(session: Session, text: string): void {
    if (session.last("user/message")) return;
    const firstLine = text.trim().split("\n")[0] ?? "";
    if (!firstLine) return;
    const title = firstLine.length > 70 ? `${firstLine.slice(0, 70)}…` : firstLine;
    session.append("session/title", { title });
    this.store.updateMeta(session.id, { title });
  }

  private emitLive(frame: LiveFrame): void {
    for (const listener of this.liveListeners) listener(frame);
  }

  private async setupMcp(): Promise<void> {
    for (const dispose of this.mcpDisposers.splice(0)) dispose();
    try {
      await this.mcp.reload();
    } catch {
      return;
    }
    const tools = this.mcp.listTools();
    if (tools.length === 0) return;
    const schemaTokens = tools.reduce((total, tool) => total + JSON.stringify(tool.inputSchema).length / 4, 0);
    const budget = Math.min(DEFERRED_MCP_TOKEN_BUDGET, this.config.contextWindow * 0.15);
    const deferred = tools.length > DEFERRED_MCP_TOOL_COUNT || schemaTokens > budget;
    if (!deferred) {
      for (const tool of mcpToolDefinitions(this.mcp, tools)) {
        this.mcpDisposers.push(this.tools.register(tool));
      }
    }
  }

  private persistToolSettings(): void {
    const file = path.join(this.cwd, ".subq", "config.json");
    try {
      const current = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>) : {};
      const tools = (current.tools ?? {}) as Record<string, unknown>;
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify({ ...current, tools: { ...tools, disabled: this.config.tools.disabled ?? [] } }, null, 2));
    } catch {
      // Persisting is best-effort; the in-memory setting still applies to this process.
    }
  }
}

function ruleContentOf(toolName: string, input: unknown): string {
  return ruleContent(toolName, input);
}

async function probeEffortSupport(provider: LlmProvider, model: string): Promise<boolean> {
  const request: ChatRequest = {
    model,
    messages: [{ role: "user", content: "ping" }],
    maxTokens: 1,
    reasoningEffort: "high",
  };
  for await (const event of provider.stream(request)) {
    if (event.type === "error") {
      if (event.status === 400 && /reasoning|effort|unsupported/i.test(event.message)) return false;
      throw new Error(`Model probe failed: ${event.message}`);
    }
    if (event.type === "done") return true;
  }
  return true;
}

function sessionCwd(session: Session): string | undefined {
  const created = session.all.find((event) => event.type === "session/created");
  return created?.type === "session/created" ? created.data.cwd : undefined;
}

function isSamePath(a: string, b: string): boolean {
  const norm = (value: string): string => {
    const resolved = path.resolve(value).replace(/\\/g, "/").replace(/\/+$/, "");
    return /^[a-zA-Z]:\//.test(resolved) ? resolved.toLowerCase() : resolved;
  };
  return norm(a) === norm(b);
}

const FOLDER_DIALOG_TIMEOUT_MS = 10 * 60 * 1000;

const WINDOWS_FOLDER_WORKER = `Add-Type -AssemblyName System.Windows.Forms
$path = $null
$modern = $false
try {
  Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;

public static class ModernFolder
{
    [ComImport]
    [Guid("42f85136-db7e-439c-85f1-e4075d135fc8")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IFileDialog
    {
        [PreserveSig] int Show(IntPtr parent);
        void SetFileTypes(uint cFileTypes, IntPtr rgFilterSpec);
        void SetFileTypeIndex(uint iFileType);
        void GetFileTypeIndex(out uint piFileType);
        void Advise(IntPtr pfde, out uint pdwCookie);
        void Unadvise(uint dwCookie);
        void SetOptions(uint fos);
        void GetOptions(out uint pfos);
        void SetDefaultFolder(IShellItem psi);
        void SetFolder(IShellItem psi);
        void GetFolder(out IShellItem ppsi);
        void GetCurrentSelection(out IShellItem ppsi);
        void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string pszName);
        void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string pszName);
        void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string pszTitle);
        void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string pszText);
        void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string pszLabel);
        void GetResult(out IShellItem ppsi);
        void AddPlace(IShellItem psi, int fdap);
        void SetDefaultExtension([MarshalAs(UnmanagedType.LPWStr)] string pszDefaultExtension);
        void Close(int hr);
        void SetClientGuid(ref Guid guid);
        void ClearClientData();
        void SetFilter(IntPtr pFilter);
    }

    [ComImport]
    [Guid("d57c7288-d4ad-4768-be02-9d969532d960")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IFileOpenDialog
    {
        [PreserveSig] int Show(IntPtr parent);
        void SetFileTypes(uint cFileTypes, IntPtr rgFilterSpec);
        void SetFileTypeIndex(uint iFileType);
        void GetFileTypeIndex(out uint piFileType);
        void Advise(IntPtr pfde, out uint pdwCookie);
        void Unadvise(uint dwCookie);
        void SetOptions(uint fos);
        void GetOptions(out uint pfos);
        void SetDefaultFolder(IShellItem psi);
        void SetFolder(IShellItem psi);
        void GetFolder(out IShellItem ppsi);
        void GetCurrentSelection(out IShellItem ppsi);
        void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string pszName);
        void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string pszName);
        void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string pszTitle);
        void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string pszText);
        void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string pszLabel);
        void GetResult(out IShellItem ppsi);
        void AddPlace(IShellItem psi, int fdap);
        void SetDefaultExtension([MarshalAs(UnmanagedType.LPWStr)] string pszDefaultExtension);
        void Close(int hr);
        void SetClientGuid(ref Guid guid);
        void ClearClientData();
        void SetFilter(IntPtr pFilter);
        void GetResults(out IntPtr ppenum);
        void GetSelectedItems(out IntPtr ppsai);
    }

    [ComImport]
    [Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")]
    private class FileOpenDialogRCW
    {
    }

    [ComImport]
    [Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellItem
    {
        void BindToHandler(IntPtr pbc, ref Guid bhid, ref Guid riid, out IntPtr ppv);
        void GetParent(out IShellItem ppsi);
        void GetDisplayName(uint sigdnName, out IntPtr ppszName);
        void GetAttributes(uint sfgaoMask, out uint psfgaoAttribs);
        void Compare(IShellItem psi, uint hint, out int piOrder);
    }

    private const uint FOS_PICKFOLDERS = 0x00000020;
    private const uint FOS_FORCEFILESYSTEM = 0x00000040;
    private const uint SIGDN_FILESYSPATH = 0x80058000;

    [DllImport("user32.dll")]
    private static extern IntPtr GetForegroundWindow();

    [DllImport("user32.dll")]
    private static extern bool SetProcessDPIAware();

    [DllImport("user32.dll")]
    private static extern bool SetProcessDpiAwarenessContext(IntPtr value);

    public static void EnableDpiAwareness()
    {
        try
        {
            if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return;
        }
        catch
        {
        }
        try
        {
            SetProcessDPIAware();
        }
        catch
        {
        }
    }

    public static string Pick(string title)
    {
        var dialog = (IFileOpenDialog)new FileOpenDialogRCW();
        uint options;
        dialog.GetOptions(out options);
        dialog.SetOptions(options | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM);
        dialog.SetTitle(title);
        int hr = dialog.Show(GetForegroundWindow());
        if (hr != 0) return null;
        IShellItem item;
        dialog.GetResult(out item);
        IntPtr name;
        item.GetDisplayName(SIGDN_FILESYSPATH, out name);
        string result = Marshal.PtrToStringUni(name);
        Marshal.FreeCoTaskMem(name);
        return result;
    }
}
"@
  [ModernFolder]::EnableDpiAwareness()
  $modern = $true
} catch {
  $modern = $false
}
[Console]::Out.WriteLine('SUBQ_FOLDER_READY')
[Console]::Out.Flush()
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($line -eq $null) { break }
  if ($line -ne 'PICK') { continue }
  $path = $null
  if ($modern) {
    try {
      $path = [ModernFolder]::Pick('Choose a project folder')
    } catch {
      $modern = $false
    }
  }
  if (-not $modern) {
    $o = New-Object System.Windows.Forms.Form
    $o.FormBorderStyle = 'None'
    $o.Size = New-Object System.Drawing.Size(1, 1)
    $o.StartPosition = 'CenterScreen'
    $o.ShowInTaskbar = $false
    $o.TopMost = $true
    $o.Opacity = 0
    $o.Show()
    $d = New-Object System.Windows.Forms.FolderBrowserDialog
    $d.Description = 'Choose a project folder'
    $d.ShowNewFolderButton = $true
    $r = $d.ShowDialog($o)
    $o.Close()
    if ($r -eq [System.Windows.Forms.DialogResult]::OK) { $path = $d.SelectedPath }
  }
  [Console]::Out.WriteLine('PATH:' + $path)
  [Console]::Out.Flush()
}`;

const CLASSIC_FOLDER_SCRIPT = `Add-Type -AssemblyName System.Windows.Forms
$o = New-Object System.Windows.Forms.Form
$o.FormBorderStyle = 'None'
$o.Size = New-Object System.Drawing.Size(1, 1)
$o.StartPosition = 'CenterScreen'
$o.ShowInTaskbar = $false
$o.TopMost = $true
$o.Opacity = 0
$o.Show()
$d = New-Object System.Windows.Forms.FolderBrowserDialog
$d.Description = 'Choose a project folder'
$d.ShowNewFolderButton = $true
$r = $d.ShowDialog($o)
$o.Close()
if ($r -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($d.SelectedPath) }`;

function openFolderDialog(): Promise<string | undefined> {
  const command =
    process.platform === "win32"
      ? { file: "powershell.exe", args: ["-NoProfile", "-STA", "-WindowStyle", "Hidden", "-Command", CLASSIC_FOLDER_SCRIPT] }
      : process.platform === "darwin"
        ? { file: "osascript", args: ["-e", 'POSIX path of (choose folder with prompt "Choose a project folder")'] }
        : { file: "zenity", args: ["--file-selection", "--directory", "--title=Choose a project folder"] };
  return new Promise((resolve) => {
    const child = spawn(command.file, command.args, { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] });
    let output = "";
    const timer = setTimeout(() => {
      child.kill();
      resolve(undefined);
    }, FOLDER_DIALOG_TIMEOUT_MS);
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      output += chunk;
    });
    child.on("error", () => {
      clearTimeout(timer);
      resolve(undefined);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const chosen = output.trim();
      resolve(code === 0 && chosen ? chosen : undefined);
    });
  });
}

const FOLDER_READY_LINE = "SUBQ_FOLDER_READY";
const FOLDER_PATH_PREFIX = "PATH:";
const FOLDER_HOST_START_MS = 15_000;

class FolderDialogHost {
  private child: ChildProcess | undefined;
  private ready: Promise<void> | undefined;
  private settleReady: (() => void) | undefined;
  private failReady: ((error: Error) => void) | undefined;
  private readyTimer: ReturnType<typeof setTimeout> | undefined;
  private pending: ((value: string | undefined) => void) | undefined;
  private output = "";
  private chain: Promise<unknown> = Promise.resolve();

  pick(): Promise<string | undefined> {
    const next = this.chain.then(() => this.pickFromHost().catch(() => openFolderDialog()));
    this.chain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  dispose(): void {
    this.child?.kill();
    this.child = undefined;
    this.pending?.(undefined);
    this.pending = undefined;
    this.clearReady();
  }

  private pickFromHost(): Promise<string | undefined> {
    return this.ensure().then(
      () =>
        new Promise<string | undefined>((resolve) => {
          this.pending = resolve;
          this.child?.stdin?.write("PICK\n");
        }),
    );
  }

  private ensure(): Promise<void> {
    if (this.ready) return this.ready;
    const child = spawn("powershell.exe", ["-NoProfile", "-STA", "-WindowStyle", "Hidden", "-Command", WINDOWS_FOLDER_WORKER], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "ignore"],
    });
    this.child = child;
    this.output = "";
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => this.receive(chunk));
    child.on("error", () => this.reset());
    child.on("exit", () => this.reset());
    this.ready = new Promise<void>((resolve, reject) => {
      this.settleReady = resolve;
      this.failReady = reject;
      this.readyTimer = setTimeout(() => {
        this.reset(new Error("Folder dialog host did not start"));
      }, FOLDER_HOST_START_MS);
    });
    return this.ready;
  }

  private receive(chunk: string): void {
    this.output += chunk;
    let index = this.output.indexOf("\n");
    while (index >= 0) {
      const line = this.output.slice(0, index).replace(/\r$/, "");
      this.output = this.output.slice(index + 1);
      if (line === FOLDER_READY_LINE) {
        this.settleReady?.();
        this.settleReady = undefined;
        this.failReady = undefined;
        if (this.readyTimer !== undefined) clearTimeout(this.readyTimer);
        this.readyTimer = undefined;
      } else if (line.startsWith(FOLDER_PATH_PREFIX)) {
        const chosen = line.slice(FOLDER_PATH_PREFIX.length);
        this.pending?.(chosen || undefined);
        this.pending = undefined;
      }
      index = this.output.indexOf("\n");
    }
  }

  private reset(error?: Error): void {
    this.child?.kill();
    this.child = undefined;
    this.pending?.(undefined);
    this.pending = undefined;
    const fail = this.failReady;
    this.clearReady();
    if (error) fail?.(error);
  }

  private clearReady(): void {
    if (this.readyTimer !== undefined) clearTimeout(this.readyTimer);
    this.readyTimer = undefined;
    this.settleReady = undefined;
    this.failReady = undefined;
    this.ready = undefined;
  }
}
