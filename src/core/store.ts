import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import path from "node:path";
import { Session } from "./session.js";
import type { SessionEvent } from "./events.js";
import { newId } from "./ids.js";

export interface SessionMeta {
  id: string;
  title: string;
  cwd: string;
  model: string;
  createdAt: number;
  parentSessionId?: string;
  forkedFrom?: { sessionId: string; seq: number };
  inheritedEventCount?: number;
  archived?: boolean;
}

export interface CreateSessionOptions {
  cwd: string;
  model: string;
  title?: string;
  parentSessionId?: string;
  forkedFrom?: { sessionId: string; seq: number };
}

const META_FILE = "meta.json";
const LOG_FILE = "session.jsonl";

export class SessionStore {
  constructor(readonly root: string) {}

  static defaultRoot(): string {
    return process.env.SUBQ_HOME ?? path.join(homedir(), ".subq");
  }

  get sessionsRoot(): string {
    return path.join(this.root, "sessions");
  }

  get blobsRoot(): string {
    return path.join(this.root, "blobs");
  }

  projectSlug(cwd: string): string {
    const resolved = path.resolve(cwd);
    const base = path.basename(resolved).replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "project";
    const hash = createHash("sha1").update(resolved).digest("hex").slice(0, 8);
    return `${base}-${hash}`;
  }

  sessionDir(slug: string, id: string): string {
    return path.join(this.sessionsRoot, slug, id);
  }

  listSessions(slug?: string): SessionMeta[] {
    if (!existsSync(this.sessionsRoot)) return [];
    const slugs = slug ? [slug] : safeReaddir(this.sessionsRoot);
    const sessions: SessionMeta[] = [];
    for (const projectSlug of slugs) {
      const projectDir = path.join(this.sessionsRoot, projectSlug);
      for (const id of safeReaddir(projectDir)) {
        const dir = path.join(projectDir, id);
        const metaPath = path.join(dir, META_FILE);
        if (!existsSync(metaPath)) continue;
        try {
          const meta = JSON.parse(readFileSync(metaPath, "utf8")) as SessionMeta;
          const logPath = path.join(dir, LOG_FILE);
          const updatedAt = existsSync(logPath) ? statSync(logPath).mtimeMs : meta.createdAt;
          sessions.push({ ...meta, projectSlug } as SessionMeta & { projectSlug: string });
          void updatedAt;
        } catch {
          // A corrupt meta file hides that session from listings but keeps its log on disk.
        }
      }
    }
    return sessions.sort((a, b) => b.createdAt - a.createdAt);
  }

  findSession(id: string): { meta: SessionMeta; dir: string } | undefined {
    if (!existsSync(this.sessionsRoot)) return undefined;
    for (const slug of safeReaddir(this.sessionsRoot)) {
      const dir = path.join(this.sessionsRoot, slug, id);
      const metaPath = path.join(dir, META_FILE);
      if (existsSync(metaPath)) {
        return { meta: JSON.parse(readFileSync(metaPath, "utf8")) as SessionMeta, dir };
      }
    }
    return undefined;
  }

  createSession(options: CreateSessionOptions): Session {
    const id = newId("ses");
    const slug = this.projectSlug(options.cwd);
    const dir = this.sessionDir(slug, id);
    mkdirSync(dir, { recursive: true });
    const meta: SessionMeta = {
      id,
      title: options.title ?? "New session",
      cwd: options.cwd,
      model: options.model,
      createdAt: Date.now(),
      ...(options.parentSessionId ? { parentSessionId: options.parentSessionId } : {}),
      ...(options.forkedFrom ? { forkedFrom: options.forkedFrom } : {}),
    };
    writeFileSync(path.join(dir, META_FILE), JSON.stringify(meta, null, 2));
    writeFileSync(path.join(dir, LOG_FILE), "");
    const session = new Session(id);
    this.bindWriter(session, dir);
    return session;
  }

  openSession(id: string, options: { repair?: boolean } = {}): Session | undefined {
    const found = this.findSession(id);
    if (!found) return undefined;
    const logPath = path.join(found.dir, LOG_FILE);
    if (!existsSync(logPath)) return undefined;
    const raw = readFileSync(logPath, "utf8");
    const { events, tornBytes } = parseLog(raw);
    if (tornBytes > 0 && options.repair !== false) {
      truncateSync(logPath, Buffer.byteLength(raw, "utf8") - tornBytes);
    }
    const session = Session.fromEvents(id, events);
    this.bindWriter(session, found.dir);
    if (options.repair !== false) repairInterruptedTurn(session);
    return session;
  }

  readMeta(id: string): SessionMeta | undefined {
    return this.findSession(id)?.meta;
  }

  deleteSession(id: string): boolean {
    const found = this.findSession(id);
    if (!found) return false;
    rmSync(found.dir, { recursive: true, force: true });
    return true;
  }

  deleteWorkspace(cwd: string): number {
    const dir = path.join(this.sessionsRoot, this.projectSlug(cwd));
    if (!existsSync(dir)) return 0;
    const count = safeReaddir(dir).length;
    rmSync(dir, { recursive: true, force: true });
    return count;
  }

  updateMeta(id: string, patch: Partial<SessionMeta>): void {
    const found = this.findSession(id);
    if (!found) return;
    const meta = { ...found.meta, ...patch };
    writeFileSync(path.join(found.dir, META_FILE), JSON.stringify(meta, null, 2));
  }

  forkSession(source: Session, atSeq: number, options: { cwd?: string; title?: string } = {}): Session {
    const sourceMeta = this.readMeta(source.id);
    const cwd = options.cwd ?? sourceMeta?.cwd ?? process.cwd();
    const slug = this.projectSlug(cwd);
    const id = newId("ses");
    const dir = this.sessionDir(slug, id);
    mkdirSync(dir, { recursive: true });
    const inherited = source.all.filter((event) => event.seq <= atSeq);
    const meta: SessionMeta = {
      id,
      title: options.title ?? sourceMeta?.title ?? "Forked session",
      cwd,
      model: sourceMeta?.model ?? "subq-savant",
      createdAt: Date.now(),
      parentSessionId: source.id,
      forkedFrom: { sessionId: source.id, seq: atSeq },
      inheritedEventCount: inherited.length,
    };
    writeFileSync(path.join(dir, META_FILE), JSON.stringify(meta, null, 2));
    const lines = inherited.map((event) => JSON.stringify(event)).join("\n");
    writeFileSync(path.join(dir, LOG_FILE), inherited.length > 0 ? `${lines}\n` : "");
    const child = Session.fromEvents(id, inherited);
    this.bindWriter(child, dir);
    repairInterruptedTurn(child);
    return child;
  }

  writeBlob(content: string | Buffer): string {
    const buffer = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
    const hash = createHash("sha256").update(buffer).digest("hex");
    const file = this.blobPath(hash);
    if (!existsSync(file)) {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, buffer);
    }
    return hash;
  }

  readBlob(hash: string): Buffer | undefined {
    const file = this.blobPath(hash);
    return existsSync(file) ? readFileSync(file) : undefined;
  }

  blobPath(hash: string): string {
    return path.join(this.blobsRoot, hash.slice(0, 2), hash);
  }

  private bindWriter(session: Session, dir: string): void {
    const logPath = path.join(dir, LOG_FILE);
    session.onPersist((event) => {
      appendFileSync(logPath, `${JSON.stringify(event)}\n`);
    });
  }
}

function safeReaddir(dir: string): string[] {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
}

function parseLog(raw: string): { events: SessionEvent[]; tornBytes: number } {
  const events: SessionEvent[] = [];
  const lines = raw.split("\n");
  let consumed = 0;
  let lastGoodEnd = 0;
  for (const line of lines) {
    const lineBytes = Buffer.byteLength(line, "utf8") + 1;
    consumed += lineBytes;
    if (line.trim() === "") {
      lastGoodEnd = consumed;
      continue;
    }
    try {
      const event = JSON.parse(line) as SessionEvent;
      if (typeof event.seq !== "number" || typeof event.type !== "string") throw new Error("invalid event");
      events.push(event);
      lastGoodEnd = consumed;
    } catch {
      break;
    }
  }
  const tornBytes = consumed > lastGoodEnd ? Buffer.byteLength(raw, "utf8") - lastGoodEnd : 0;
  return { events, tornBytes };
}

export function repairInterruptedTurn(session: Session): void {
  const events = session.all;
  const openTurn = [...events].reverse().find((event) => event.type === "turn/start" || event.type === "turn/end");
  const calls = new Map<string, { name: string; answered: boolean }>();
  let lastTurnId: string | undefined;
  let turnOpen = false;
  for (const event of events) {
    if (event.type === "turn/start") {
      lastTurnId = event.data.turnId;
      turnOpen = true;
    } else if (event.type === "turn/end" && event.data.turnId === lastTurnId) {
      turnOpen = false;
    } else if (event.type === "tool/call") {
      calls.set(event.data.callId, { name: event.data.name, answered: false });
    } else if (event.type === "tool/result") {
      const call = calls.get(event.data.callId);
      if (call) call.answered = true;
    }
  }
  void openTurn;
  for (const [callId, call] of calls) {
    if (!call.answered) {
      session.append("tool/result", {
        callId,
        name: call.name,
        output: "Tool execution was interrupted before a result was recorded.",
        isError: true,
        durationMs: 0,
      });
    }
  }
  if (turnOpen && lastTurnId) {
    session.append("turn/end", { turnId: lastTurnId, reason: { kind: "aborted", message: "Interrupted by process restart" } });
  }
}
