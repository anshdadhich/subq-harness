import type {
  ApiResult,
  DirListing,
  FileView,
  McpServerStatus,
  MemoryEntry,
  ModelInfo,
  ProviderModelInfo,
  ReadyFrame,
  SendMessageInput,
  SessionDetail,
  SessionEvent,
  SessionStreamHandlers,
  SessionSummary,
  SkillSummary,
  StreamFrame,
  ToolInfo,
  UpdateModelInput,
  UpdateSessionInput,
  WorkspaceState,
} from "@harness/protocol";

async function request<T>(path: string, init?: RequestInit): Promise<ApiResult<T>> {
  const headers = new Headers(init?.headers);
  if (init?.body !== undefined && !headers.has("content-type")) headers.set("content-type", "application/json");
  try {
    const response = await fetch(path, { ...init, headers });
    const text = await response.text();
    const payload = parsePayload(text);
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        error: errorMessage(payload) ?? (response.statusText || `Request failed (${response.status})`),
      };
    }
    return { ok: true, status: response.status, data: payload as T };
  } catch (error) {
    return { ok: false, status: 0, error: error instanceof Error ? error.message : "Network error" };
  }
}

function parsePayload(text: string): unknown {
  if (!text) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function errorMessage(payload: unknown): string | undefined {
  if (payload && typeof payload === "object" && "error" in payload) {
    const value = (payload as { error?: unknown }).error;
    if (typeof value === "string" && value) return value;
  }
  return undefined;
}

function mapResult<T, U>(result: ApiResult<T>, map: (value: T) => U): ApiResult<U> {
  if (result.ok && result.data !== undefined) return { ok: true, status: result.status, data: map(result.data) };
  return { ok: false, status: result.status, error: result.error ?? "Unexpected empty response" };
}

function jsonInit(method: string, body: unknown): RequestInit {
  return { method, body: JSON.stringify(body) };
}

function seg(value: string): string {
  return encodeURIComponent(value);
}

export function getState(): Promise<ApiResult<WorkspaceState>> {
  return request<WorkspaceState>("/api/state");
}

export async function listModels(): Promise<ApiResult<string[]>> {
  return mapResult(await request<{ models: string[] }>("/api/models"), (data) => data.models);
}

export async function getModelCatalog(): Promise<ApiResult<ModelInfo[]>> {
  return mapResult(await request<{ catalog?: ModelInfo[] }>("/api/models"), (data) => data.catalog ?? []);
}

export async function addModel(input: {
  model: string;
  baseUrl: string;
  apiKey: string;
  name?: string;
}): Promise<ApiResult<{ model: string; effortSupported: boolean }>> {
  return request<{ model: string; effortSupported: boolean }>("/api/models", jsonInit("POST", input));
}

export async function listProviders(): Promise<ApiResult<ProviderModelInfo[]>> {
  return mapResult(await request<{ providers: ProviderModelInfo[] }>("/api/providers"), (data) => data.providers);
}

export function updateModel(
  model: string,
  patch: UpdateModelInput,
): Promise<ApiResult<{ model: string; effortSupported: boolean }>> {
  return request(`/api/models/${seg(model)}`, jsonInit("PATCH", patch));
}

export async function listSessions(): Promise<ApiResult<SessionSummary[]>> {
  return mapResult(await request<{ sessions: SessionSummary[] }>("/api/sessions"), (data) => data.sessions);
}

export async function createSession(input: { title?: string; model?: string; cwd?: string } = {}): Promise<ApiResult<SessionSummary>> {
  return mapResult(await request<{ session: SessionSummary }>("/api/sessions", jsonInit("POST", input)), (data) => data.session);
}

export function listDirectories(path?: string): Promise<ApiResult<DirListing>> {
  return request<DirListing>(`/api/fs${path ? `?path=${seg(path)}` : ""}`);
}

export function pickFolder(): Promise<ApiResult<{ path?: string }>> {
  return request<{ path?: string }>("/api/fs/pick", jsonInit("POST", {}));
}

export async function searchFiles(query: string): Promise<ApiResult<string[]>> {
  return mapResult(await request<{ files: string[] }>(`/api/files?q=${seg(query)}`), (data) => data.files);
}

export function getSession(id: string): Promise<ApiResult<SessionDetail>> {
  return request<SessionDetail>(`/api/sessions/${seg(id)}`);
}

export async function getEvents(id: string, after = 0): Promise<ApiResult<SessionEvent[]>> {
  return mapResult(
    await request<{ events: SessionEvent[] }>(`/api/sessions/${seg(id)}/events?after=${after}`),
    (data) => data.events,
  );
}

export function sendMessage(id: string, input: SendMessageInput): Promise<ApiResult<{ queued: boolean; steered: boolean }>> {
  return request(`/api/sessions/${seg(id)}/messages`, jsonInit("POST", input));
}

export function steerQueuedMessage(sessionId: string, messageId: string): Promise<ApiResult<{ steered: boolean }>> {
  return request(`/api/sessions/${seg(sessionId)}/queue/${seg(messageId)}/steer`, { method: "POST" });
}

export function removeQueuedMessage(sessionId: string, messageId: string): Promise<ApiResult<{ removed: boolean }>> {
  return request(`/api/sessions/${seg(sessionId)}/queue/${seg(messageId)}`, { method: "DELETE" });
}

export function interruptSession(id: string): Promise<ApiResult<{ interrupted: boolean }>> {
  return request(`/api/sessions/${seg(id)}/interrupt`, { method: "POST" });
}

export function resolveApproval(
  id: string,
  approvalId: string,
  decision: "approved" | "denied",
  scope: "once" | "session" | "always",
  pattern?: string,
): Promise<ApiResult<{ resolved: boolean }>> {
  return request(
    `/api/sessions/${seg(id)}/approvals/${seg(approvalId)}`,
    jsonInit("POST", { decision, scope, ...(pattern ? { pattern } : {}) }),
  );
}

export function answerQuestion(
  id: string,
  questionId: string,
  answers: string[],
): Promise<ApiResult<{ answered: boolean }>> {
  return request(`/api/sessions/${seg(id)}/questions/${seg(questionId)}`, jsonInit("POST", { answers }));
}

export function updateSession(id: string, patch: UpdateSessionInput): Promise<ApiResult<SessionSummary>> {
  return request<SessionSummary>(`/api/sessions/${seg(id)}`, jsonInit("PATCH", patch));
}

export async function forkSession(id: string, seq?: number): Promise<ApiResult<SessionSummary>> {
  const body = seq === undefined ? {} : { seq };
  return mapResult(
    await request<{ session: SessionSummary }>(`/api/sessions/${seg(id)}/fork`, jsonInit("POST", body)),
    (data) => data.session,
  );
}

export interface RewindResponse {
  session: SessionSummary;
  restored: string[];
  skipped: string[];
}

export function rewindSession(id: string, seq: number): Promise<ApiResult<RewindResponse>> {
  return request<RewindResponse>(`/api/sessions/${seg(id)}/rewind`, jsonInit("POST", { seq }));
}

export function archiveSession(id: string): Promise<ApiResult<{ archived: boolean }>> {
  return request(`/api/sessions/${seg(id)}/archive`, { method: "POST" });
}

export function getFile(id: string, path: string): Promise<ApiResult<FileView>> {
  return request<FileView>(`/api/sessions/${seg(id)}/file?path=${seg(path)}`);
}

export async function listTools(): Promise<ApiResult<ToolInfo[]>> {
  return mapResult(await request<{ tools: ToolInfo[] }>("/api/tools"), (data) => data.tools);
}

export function setToolEnabled(name: string, enabled: boolean): Promise<ApiResult<{ ok: boolean }>> {
  return request(`/api/tools/${seg(name)}`, jsonInit("PATCH", { enabled }));
}

export async function getMcp(): Promise<ApiResult<McpServerStatus[]>> {
  return mapResult(await request<{ servers: McpServerStatus[] }>("/api/mcp"), (data) => data.servers);
}

export async function reloadMcp(): Promise<ApiResult<McpServerStatus[]>> {
  return mapResult(await request<{ servers: McpServerStatus[] }>("/api/mcp/reload", { method: "POST" }), (data) => data.servers);
}

export async function getSkills(): Promise<ApiResult<SkillSummary[]>> {
  return mapResult(await request<{ skills: SkillSummary[] }>("/api/skills"), (data) => data.skills);
}

export async function getMemory(): Promise<ApiResult<MemoryEntry[]>> {
  return mapResult(await request<{ memory: MemoryEntry[] }>("/api/memory"), (data) => data.memory);
}

export async function addMemory(text: string): Promise<ApiResult<MemoryEntry>> {
  return mapResult(await request<{ entry: MemoryEntry }>("/api/memory", jsonInit("POST", { text })), (data) => data.entry);
}

export async function removeMemory(id: string): Promise<ApiResult<boolean>> {
  return mapResult(await request<{ removed: boolean }>(`/api/memory/${seg(id)}`, { method: "DELETE" }), (data) => data.removed);
}

export function moveQueuedMessage(sessionId: string, messageId: string, offset: number): Promise<ApiResult<{ moved: boolean }>> {
  return request(`/api/sessions/${seg(sessionId)}/queue/${seg(messageId)}/move`, jsonInit("POST", { offset }));
}

export function deleteSession(id: string): Promise<ApiResult<{ deleted: boolean }>> {
  return request(`/api/sessions/${seg(id)}`, { method: "DELETE" });
}

export function deleteWorkspace(path: string): Promise<ApiResult<{ deleted: number }>> {
  return request(`/api/workspaces?path=${seg(path)}`, { method: "DELETE" });
}

function parseJson<T>(raw: string): T | undefined {
  try {
    return JSON.parse(raw) as T;
  } catch {
    return undefined;
  }
}

export function connectSessionStream(sessionId: string, afterSeq: number, handlers: SessionStreamHandlers): () => void {
  let closed = false;
  let source: EventSource | undefined;
  let retry = 0;
  let timer: number | undefined;
  let lastSeq = afterSeq;

  const open = (): void => {
    if (closed) return;
    source = new EventSource(`/api/sessions/${seg(sessionId)}/stream?after=${lastSeq}`);
    source.addEventListener("ready", (event) => {
      retry = 0;
      const frame = parseJson<ReadyFrame>((event as MessageEvent<string>).data);
      if (frame) handlers.onReady(frame);
    });
    source.onmessage = (event) => {
      const frame = parseJson<StreamFrame>(event.data as string);
      if (!frame) return;
      if (frame.kind === "event") {
        if (frame.event.seq <= lastSeq) return;
        lastSeq = frame.event.seq;
        handlers.onEvent(frame.event);
      } else if (frame.kind === "live") {
        handlers.onLive(frame.frame);
      } else {
        handlers.onQueue(frame.queue);
      }
    };
    source.onerror = () => {
      if (closed) return;
      source?.close();
      source = undefined;
      if (retry === 0) handlers.onError(new Error("Stream connection lost"));
      const delay = Math.min(15_000, 600 * 2 ** retry) + Math.round(Math.random() * 300);
      retry += 1;
      timer = window.setTimeout(open, delay);
    };
  };

  open();

  return () => {
    closed = true;
    if (timer !== undefined) window.clearTimeout(timer);
    source?.close();
    source = undefined;
  };
}
