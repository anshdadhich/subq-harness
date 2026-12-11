import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { exec } from "node:child_process";
import type { AddressInfo } from "node:net";
import { Router, readBody, sendJson, sendText, HttpError, type RequestContext } from "./http.js";
import type { SessionEvent } from "../core/events.js";
import { SseClient } from "./sse.js";
import { serveStatic } from "./static.js";
import type { CreateSessionInput, HarnessApi, SendMessageInput, UpdateModelInput, UpdateSessionInput } from "./api.js";

export interface HarnessServerOptions {
  port?: number;
  host?: string;
  webRoot?: string;
  open?: boolean;
}

export class HarnessServer {
  private readonly router = new Router();
  private readonly server;
  private readonly api: HarnessApi;
  private readonly options: HarnessServerOptions;
  private url = "";

  constructor(api: HarnessApi, options: HarnessServerOptions = {}) {
    this.api = api;
    this.options = options;
    this.server = createServer((req, res) => {
      void this.handle(req, res);
    });
    this.registerRoutes();
  }

  get address(): string {
    return this.url;
  }

  async start(): Promise<string> {
    const host = this.options.host ?? "127.0.0.1";
    const base = this.options.port ?? 3080;
    for (let attempt = 0; attempt < 20; attempt++) {
      const port = base + attempt;
      try {
        await new Promise<void>((resolve, reject) => {
          const onError = (error: NodeJS.ErrnoException) => {
            this.server.off("listening", onListening);
            reject(error);
          };
          const onListening = () => {
            this.server.off("error", onError);
            resolve();
          };
          this.server.once("error", onError);
          this.server.once("listening", onListening);
          this.server.listen(port, host);
        });
        const address = this.server.address() as AddressInfo;
        this.url = `http://${host}:${address.port}`;
        if (this.options.open) openBrowser(this.url);
        return this.url;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
      }
    }
    throw new Error(`No free port in ${base}-${base + 19}`);
  }

  async stop(): Promise<void> {
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "127.0.0.1"}`);
    const ctx: RequestContext = {
      req,
      res,
      url,
      params: {},
      body: <T>() => readBody<T>(req),
    };
    try {
      const handled = await this.router.dispatch(ctx);
      if (handled) return;
      if ((req.method === "GET" || req.method === "HEAD") && this.options.webRoot) {
        if (serveStatic(this.options.webRoot, url.pathname, res)) return;
      }
      if (url.pathname.startsWith("/api/")) {
        sendJson(res, 404, { error: "Not found", path: url.pathname });
        return;
      }
      sendText(res, 404, "Not found");
    } catch (error) {
      if (res.writableEnded) return;
      if (error instanceof HttpError) {
        sendJson(res, error.status, { error: error.message, code: error.code ?? "HTTP_ERROR" });
      } else {
        sendJson(res, 500, { error: error instanceof Error ? error.message : "Internal error", code: "INTERNAL" });
      }
    }
  }

  private registerRoutes(): void {
    const api = this.api;
    const id = (ctx: RequestContext): string => {
      const value = ctx.params.id;
      if (!value) throw new HttpError(400, "Missing session id");
      return value;
    };

    this.router.get("/api/health", (ctx) => {
      sendJson(ctx.res, 200, { ok: true, cwd: api.cwd, version: "0.1.0" });
      return true;
    });

    this.router.get("/api/state", async (ctx) => {
      sendJson(ctx.res, 200, await api.workspaceState());
      return true;
    });

    this.router.get("/api/models", async (ctx) => {
      const catalog = await api.listModelCatalog();
      sendJson(ctx.res, 200, { models: catalog.map((entry) => entry.id), catalog });
      return true;
    });

    this.router.post("/api/models", async (ctx) => {
      const body = await ctx.body<{ model?: string; baseUrl?: string; apiKey?: string; name?: string }>();
      const model = body.model?.trim();
      const baseUrl = body.baseUrl?.trim();
      if (!model) throw new HttpError(400, "model is required");
      if (!baseUrl) throw new HttpError(400, "baseUrl is required");
      try {
        const result = await api.addModel({
          model,
          baseUrl,
          apiKey: body.apiKey?.trim() ?? "",
          ...(body.name?.trim() ? { name: body.name.trim() } : {}),
        });
        sendJson(ctx.res, 201, result);
      } catch (error) {
        throw new HttpError(400, error instanceof Error ? error.message : "Failed to add model", "MODEL_ADD_FAILED");
      }
      return true;
    });

    this.router.get("/api/providers", (ctx) => {
      sendJson(ctx.res, 200, { providers: api.listProviders() });
      return true;
    });

    this.router.patch("/api/models/:model", async (ctx) => {
      const body = await ctx.body<UpdateModelInput>();
      try {
        const result = await api.updateModel(ctx.params.model ?? "", body);
        sendJson(ctx.res, 200, result);
      } catch (error) {
        throw new HttpError(400, error instanceof Error ? error.message : "Failed to update model", "MODEL_UPDATE_FAILED");
      }
      return true;
    });

    this.router.get("/api/sessions", (ctx) => {
      sendJson(ctx.res, 200, { sessions: api.listSessions() });
      return true;
    });

    this.router.post("/api/sessions", async (ctx) => {
      const body = await ctx.body<CreateSessionInput>();
      try {
        const session = api.createSession(body);
        sendJson(ctx.res, 201, { session: api.sessionDetail(session.id)?.summary });
      } catch (error) {
        throw new HttpError(400, error instanceof Error ? error.message : "Could not create the session");
      }
      return true;
    });

    this.router.get("/api/fs", (ctx) => {
      const target = ctx.url.searchParams.get("path") ?? undefined;
      try {
        sendJson(ctx.res, 200, api.listDirectories(target));
      } catch (error) {
        throw new HttpError(400, error instanceof Error ? error.message : "Could not list that folder");
      }
      return true;
    });

    this.router.post("/api/fs/pick", async (ctx) => {
      sendJson(ctx.res, 200, { path: await api.pickFolder() });
      return true;
    });

    this.router.get("/api/files", async (ctx) => {
      const query = ctx.url.searchParams.get("q") ?? "";
      sendJson(ctx.res, 200, { files: await api.searchFiles(query) });
      return true;
    });

    this.router.get("/api/sessions/:id", (ctx) => {
      const detail = api.sessionDetail(id(ctx));
      if (!detail) throw new HttpError(404, "Session not found");
      sendJson(ctx.res, 200, detail);
      return true;
    });

    this.router.get("/api/sessions/:id/events", (ctx) => {
      const session = api.openSession(id(ctx));
      if (!session) throw new HttpError(404, "Session not found");
      const after = Number(ctx.url.searchParams.get("after") ?? 0);
      sendJson(ctx.res, 200, { events: session.all.filter((event) => event.seq > after) });
      return true;
    });

    this.router.get("/api/sessions/:id/stream", (ctx) => {
      const session = api.openSession(id(ctx));
      if (!session) throw new HttpError(404, "Session not found");
      const client = new SseClient(ctx.res);
      const after = Number(ctx.url.searchParams.get("after") ?? 0);
      const detail = api.sessionDetail(session.id);
      let maxSent = after;
      let replaying = true;
      const buffered: { sessionId: string; event: SessionEvent }[] = [];

      const unsubscribeEvents = api.subscribe((hubEvent) => {
        if (hubEvent.sessionId !== session.id) return;
        if (replaying) buffered.push(hubEvent);
        else if (hubEvent.event.seq > maxSent) {
          maxSent = hubEvent.event.seq;
          client.send({ data: { kind: "event", event: hubEvent.event } });
        }
      });

      client.send({
        event: "ready",
        data: {
          sessionId: session.id,
          lastSeq: session.lastSeq,
          queue: detail?.queue ?? [],
        },
      });
      for (const event of session.all) {
        if (event.seq > after) {
          maxSent = Math.max(maxSent, event.seq);
          client.send({ data: { kind: "event", event } });
        }
      }
      replaying = false;
      for (const hubEvent of buffered) {
        if (hubEvent.event.seq > maxSent) {
          maxSent = hubEvent.event.seq;
          client.send({ data: { kind: "event", event: hubEvent.event } });
        }
      }

      const unsubscribeLive = api.subscribeLive((frame) => {
        if (frame.sessionId === session.id) client.send({ data: { kind: "live", frame } }, true);
      });
      const unsubscribeQueue = api.subscribeQueue((sessionId, queue) => {
        if (sessionId === session.id) client.send({ data: { kind: "queue", queue } });
      });
      ctx.res.on("close", () => {
        unsubscribeEvents();
        unsubscribeLive();
        unsubscribeQueue();
        client.close();
      });
      return true;
    });

    this.router.post("/api/sessions/:id/messages", async (ctx) => {
      const sessionId = id(ctx);
      const body = await ctx.body<SendMessageInput>();
      if (!body.text || !body.text.trim()) throw new HttpError(400, "text is required");
      try {
        const result = await api.sendMessage(sessionId, body);
        sendJson(ctx.res, 200, result);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Failed to send message";
        if (message.includes("not found")) throw new HttpError(404, message, "SESSION_NOT_FOUND");
        if (message.includes("belongs to")) throw new HttpError(409, message, "SESSION_WORKSPACE_MISMATCH");
        throw error;
      }
      return true;
    });

    this.router.post("/api/sessions/:id/interrupt", (ctx) => {
      sendJson(ctx.res, 200, { interrupted: api.interrupt(id(ctx)) });
      return true;
    });

    this.router.post("/api/sessions/:id/queue/:messageId/steer", (ctx) => {
      sendJson(ctx.res, 200, { steered: api.steerQueued(id(ctx), ctx.params.messageId ?? "") });
      return true;
    });

    this.router.delete("/api/sessions/:id/queue/:messageId", (ctx) => {
      sendJson(ctx.res, 200, { removed: api.removeQueued(id(ctx), ctx.params.messageId ?? "") });
      return true;
    });

    this.router.post("/api/sessions/:id/queue/:messageId/move", async (ctx) => {
      const body = await ctx.body<{ offset?: number }>();
      sendJson(ctx.res, 200, { moved: api.moveQueued(id(ctx), ctx.params.messageId ?? "", body.offset === -1 ? -1 : 1) });
      return true;
    });

    this.router.delete("/api/sessions/:id", (ctx) => {
      sendJson(ctx.res, 200, { deleted: api.deleteSession(id(ctx)) });
      return true;
    });

    this.router.delete("/api/workspaces", (ctx) => {
      const target = ctx.url.searchParams.get("path");
      if (!target) throw new HttpError(400, "path is required");
      try {
        sendJson(ctx.res, 200, { deleted: api.deleteWorkspace(target) });
      } catch (error) {
        throw new HttpError(409, error instanceof Error ? error.message : "Workspace could not be deleted", "WORKSPACE_BUSY");
      }
      return true;
    });

    this.router.post("/api/sessions/:id/approvals/:approvalId", async (ctx) => {
      const body = await ctx.body<{ decision?: "approved" | "denied"; scope?: "once" | "session" | "always"; pattern?: string }>();
      const decision = body.decision ?? "denied";
      const scope = body.scope ?? "once";
      const resolved = api.resolveApproval(id(ctx), ctx.params.approvalId ?? "", decision, scope, body.pattern);
      sendJson(ctx.res, 200, { resolved });
      return true;
    });

    this.router.post("/api/sessions/:id/questions/:questionId", async (ctx) => {
      const body = await ctx.body<{ answers?: string[] }>();
      const answered = api.answerQuestion(id(ctx), ctx.params.questionId ?? "", body.answers ?? []);
      sendJson(ctx.res, 200, { answered });
      return true;
    });

    this.router.patch("/api/sessions/:id", async (ctx) => {
      const patch = await ctx.body<UpdateSessionInput>();
      api.updateSession(id(ctx), patch);
      const detail = api.sessionDetail(id(ctx));
      sendJson(ctx.res, 200, detail?.summary ?? {});
      return true;
    });

    this.router.post("/api/sessions/:id/fork", async (ctx) => {
      const body = await ctx.body<{ seq?: number }>();
      const session = api.forkSession(id(ctx), body.seq);
      sendJson(ctx.res, 201, { session: api.sessionDetail(session.id)?.summary });
      return true;
    });

    this.router.post("/api/sessions/:id/rewind", async (ctx) => {
      const body = await ctx.body<{ seq?: number }>();
      if (typeof body.seq !== "number") throw new HttpError(400, "seq is required");
      const result = api.rewindSession(id(ctx), body.seq);
      sendJson(ctx.res, 201, {
        session: api.sessionDetail(result.session.id)?.summary,
        restored: result.restored,
        skipped: result.skipped,
      });
      return true;
    });

    this.router.post("/api/sessions/:id/archive", (ctx) => {
      api.archiveSession(id(ctx));
      sendJson(ctx.res, 200, { archived: true });
      return true;
    });

    this.router.get("/api/sessions/:id/file", (ctx) => {
      const filePath = ctx.url.searchParams.get("path");
      if (!filePath) throw new HttpError(400, "path is required");
      const view = api.fileView(id(ctx), filePath);
      if (!view) throw new HttpError(404, "File not found in this session");
      sendJson(ctx.res, 200, view);
      return true;
    });

    this.router.get("/api/tools", (ctx) => {
      sendJson(ctx.res, 200, { tools: api.listTools() });
      return true;
    });

    this.router.patch("/api/tools/:name", async (ctx) => {
      const body = await ctx.body<{ enabled?: boolean }>();
      api.setToolEnabled(ctx.params.name ?? "", body.enabled !== false);
      sendJson(ctx.res, 200, { ok: true });
      return true;
    });

    this.router.get("/api/mcp", (ctx) => {
      sendJson(ctx.res, 200, { servers: api.mcpStatus() });
      return true;
    });

    this.router.post("/api/mcp/reload", async (ctx) => {
      await api.reloadMcp();
      sendJson(ctx.res, 200, { servers: api.mcpStatus() });
      return true;
    });

    this.router.get("/api/skills", (ctx) => {
      sendJson(ctx.res, 200, { skills: api.skillList() });
      return true;
    });

    this.router.get("/api/memory", (ctx) => {
      sendJson(ctx.res, 200, { memory: api.memoryList() });
      return true;
    });

    this.router.post("/api/memory", async (ctx) => {
      const body = await ctx.body<{ text?: string }>();
      if (!body.text?.trim()) throw new HttpError(400, "text is required");
      sendJson(ctx.res, 201, { entry: api.addMemory(body.text.trim()) });
      return true;
    });

    this.router.delete("/api/memory/:id", (ctx) => {
      sendJson(ctx.res, 200, { removed: api.removeMemory(ctx.params.id ?? "") });
      return true;
    });
  }
}

function openBrowser(url: string): void {
  const command = process.platform === "win32" ? `start "" "${url}"` : process.platform === "darwin" ? `open "${url}"` : `xdg-open "${url}"`;
  exec(command, () => {
    // Opening a browser is best-effort; the URL is printed anyway.
  });
}
