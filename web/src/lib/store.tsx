import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ProjectionAccumulator, type SessionProjection } from "@harness/core/projection";
import type { SendMessageInput, UpdateSessionInput } from "@harness/protocol";
import * as api from "./api";
import type {
  AppActions,
  AppView,
  FileView,
  QueuedMessage,
  SessionDetail,
  SessionEvent,
  SessionSummary,
  SheetSection,
  StreamingState,
  WorkspacePage,
  WorkspaceState,
} from "./contracts";
import { useToast } from "../components/Toasts";

const NARROW_QUERY = "(max-width: 840px)";
const ACTIVE_SESSION_KEY = "subq:active-session";
const LIVE_FLUSH_MS = 50;
const IDLE_STREAMING: StreamingState = { active: false, text: "", reasoning: "" };

function readActiveSession(): string | undefined {
  try {
    return window.localStorage.getItem(ACTIVE_SESSION_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

function rememberActiveSession(id: string): void {
  try {
    window.localStorage.setItem(ACTIVE_SESSION_KEY, id);
  } catch {
    return;
  }
}

interface StoreState {
  workspace?: WorkspaceState;
  sessions: SessionSummary[];
  activeSessionId?: string;
  detail?: SessionDetail;
  projection?: SessionProjection;
  queue: QueuedMessage[];
  connected: boolean;
  streaming: StreamingState;
  loading: boolean;
  error?: string;
}

const INITIAL_STATE: StoreState = {
  sessions: [],
  queue: [],
  connected: false,
  streaming: IDLE_STREAMING,
  loading: true,
};

export interface AppContextValue {
  view: AppView;
  actions: AppActions;
  section: SheetSection;
  onSection(section: SheetSection): void;
  workspacePage?: WorkspacePage;
  onWorkspacePage(page: WorkspacePage): void;
  paletteOpen: boolean;
  setPaletteOpen(open: boolean): void;
  inspectorOpen: boolean;
  setInspectorOpen(open: boolean): void;
  narrow: boolean;
}

const AppContext = createContext<AppContextValue | undefined>(undefined);

function isNarrow(): boolean {
  return typeof window !== "undefined" && window.matchMedia(NARROW_QUERY).matches;
}

export function AppProvider({ children }: { children: ReactNode }) {
  const { toast } = useToast();
  const [state, setState] = useState<StoreState>(INITIAL_STATE);
  const [section, setSection] = useState<SheetSection>("chat");
  const [workspacePage, setWorkspacePage] = useState<WorkspacePage>("agents");
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(() => !isNarrow());
  const [narrow, setNarrow] = useState(isNarrow);

  const eventsRef = useRef<SessionEvent[]>([]);
  const lastSeqRef = useRef(0);
  const streamCloseRef = useRef<(() => void) | undefined>(undefined);
  const frameRef = useRef<number | undefined>(undefined);
  const projectionRef = useRef<ProjectionAccumulator | undefined>(undefined);
  const projectedIndexRef = useRef(0);
  const pendingProjectionRef = useRef(false);
  const liveFrameRef = useRef<number | undefined>(undefined);
  const lastLiveFlushRef = useRef(0);
  const liveTextRef = useRef("");
  const liveReasoningRef = useRef("");
  const activeIdRef = useRef<string | undefined>(undefined);
  const reconnectingRef = useRef(false);
  const paletteOpenRef = useRef(paletteOpen);
  const inspectorOpenRef = useRef(inspectorOpen);
  const actionsRef = useRef<AppActions | undefined>(undefined);
  const bootstrapRef = useRef<Promise<string | undefined> | undefined>(undefined);

  paletteOpenRef.current = paletteOpen;
  inspectorOpenRef.current = inspectorOpen;

  const patch = useCallback(
    (next: Partial<StoreState> | ((prev: StoreState) => Partial<StoreState>)): void => {
      setState((prev) => ({ ...prev, ...(typeof next === "function" ? next(prev) : next) }));
    },
    [],
  );

  const applyProjection = useCallback((): void => {
    frameRef.current = undefined;
    if (document.body.classList.contains("is-resizing")) {
      pendingProjectionRef.current = true;
      return;
    }
    const accumulator = projectionRef.current ?? (projectionRef.current = new ProjectionAccumulator());
    while (projectedIndexRef.current < eventsRef.current.length) {
      const event = eventsRef.current[projectedIndexRef.current];
      if (!event) break;
      accumulator.push(event);
      projectedIndexRef.current += 1;
    }
    const projection = accumulator.snapshot();
    setState((prev) => ({
      ...prev,
      projection,
      sessions: prev.sessions.map((session) =>
        session.id === projection.id
          ? {
              ...session,
              title: projection.title,
              model: projection.model,
              status: projection.status,
              turnCount: projection.turnCount,
              lastSeq: projection.lastSeq,
            }
          : session,
      ),
    }));
  }, []);

  const scheduleProjection = useCallback((): void => {
    if (frameRef.current !== undefined) return;
    frameRef.current = requestAnimationFrame(applyProjection);
  }, [applyProjection]);

  const flushLive = useCallback((): void => {
    liveFrameRef.current = undefined;
    if (document.body.classList.contains("is-resizing")) return;
    const text = liveTextRef.current;
    const reasoning = liveReasoningRef.current;
    if (!text && !reasoning) return;
    liveTextRef.current = "";
    liveReasoningRef.current = "";
    lastLiveFlushRef.current = performance.now();
    setState((prev) => ({
      ...prev,
      streaming: {
        active: true,
        text: prev.streaming.text + text,
        reasoning: prev.streaming.reasoning + reasoning,
      },
    }));
  }, []);

  const clearLive = useCallback((): void => {
    liveTextRef.current = "";
    liveReasoningRef.current = "";
    if (liveFrameRef.current !== undefined) {
      window.clearTimeout(liveFrameRef.current);
      liveFrameRef.current = undefined;
    }
  }, []);

  const openStream = useCallback(
    (id: string): void => {
      streamCloseRef.current?.();
      reconnectingRef.current = false;
      streamCloseRef.current = api.connectSessionStream(id, lastSeqRef.current, {
        onReady: (frame) => {
          if (activeIdRef.current !== id) return;
          reconnectingRef.current = false;
          setState((prev) => ({ ...prev, connected: true, queue: frame.queue }));
        },
        onEvent: (event) => {
          if (activeIdRef.current !== id) return;
          if (event.seq <= lastSeqRef.current) return;
          lastSeqRef.current = event.seq;
          eventsRef.current.push(event);
          scheduleProjection();
          if (event.type === "assistant/message") {
            clearLive();
            setState((prev) => ({ ...prev, streaming: IDLE_STREAMING }));
          } else if (event.type === "turn/end") {
            clearLive();
            setState((prev) => ({ ...prev, streaming: { ...prev.streaming, active: false } }));
          }
        },
        onLive: (frame) => {
          if (activeIdRef.current !== id) return;
          if (frame.type === "attempt") {
            clearLive();
            setState((prev) => ({ ...prev, streaming: { active: true, text: "", reasoning: "" } }));
            return;
          }
          if (frame.type === "text" && frame.text) liveTextRef.current += frame.text;
          else if (frame.type === "reasoning" && frame.text) liveReasoningRef.current += frame.text;
          else return;
          if (!document.body.classList.contains("is-resizing") && liveFrameRef.current === undefined) {
            const wait = Math.max(0, LIVE_FLUSH_MS - (performance.now() - lastLiveFlushRef.current));
            liveFrameRef.current = window.setTimeout(flushLive, wait);
          }
        },
        onQueue: (queue) => {
          if (activeIdRef.current === id) setState((prev) => ({ ...prev, queue }));
        },
        onError: () => {
          if (activeIdRef.current !== id) return;
          setState((prev) => ({ ...prev, connected: false }));
          if (!reconnectingRef.current) {
            reconnectingRef.current = true;
            toast("Connection lost · reconnecting…");
          }
        },
      });
    },
    [scheduleProjection, flushLive, clearLive, toast],
  );

  const loadSession = useCallback(
    async (id: string): Promise<void> => {
      activeIdRef.current = id;
      rememberActiveSession(id);
      streamCloseRef.current?.();
      streamCloseRef.current = undefined;
      clearLive();
      eventsRef.current = [];
      lastSeqRef.current = 0;
      projectionRef.current = undefined;
      projectedIndexRef.current = 0;
      patch({
        activeSessionId: id,
        detail: undefined,
        projection: undefined,
        queue: [],
        connected: false,
        streaming: IDLE_STREAMING,
      });
      const [detailResult, eventsResult] = await Promise.all([api.getSession(id), api.getEvents(id, 0)]);
      if (activeIdRef.current !== id) return;
      if (!detailResult.ok || !detailResult.data) {
        const message = detailResult.error ?? "Failed to load session";
        patch({ error: message });
        toast(message);
        return;
      }
      if (!eventsResult.ok || !eventsResult.data) {
        const message = eventsResult.error ?? "Failed to load session events";
        patch({ error: message });
        toast(message);
        return;
      }
      eventsRef.current = eventsResult.data;
      lastSeqRef.current = eventsRef.current.reduce((max, event) => Math.max(max, event.seq), 0);
      const accumulator = new ProjectionAccumulator();
      for (const event of eventsRef.current) accumulator.push(event);
      projectionRef.current = accumulator;
      projectedIndexRef.current = eventsRef.current.length;
      patch({
        detail: detailResult.data,
        projection: accumulator.snapshot(),
        queue: detailResult.data.queue,
        error: undefined,
      });
      openStream(id);
    },
    [openStream, patch, toast, clearLive],
  );

  useEffect(() => {
    let cancelled = false;
    bootstrapRef.current ??= (async (): Promise<string | undefined> => {
      const result = await api.getState();
      if (!result.ok || !result.data) {
        const message = result.error ?? "Failed to load workspace";
        patch({ loading: false, error: message });
        toast(message);
        return undefined;
      }
      const workspace = result.data;
      patch({ workspace, sessions: workspace.sessions, loading: false });
      const remembered = readActiveSession();
      const rememberedSession = remembered
        ? workspace.sessions.find((session) => session.id === remembered && !session.archived)
        : undefined;
      const existing =
        rememberedSession?.id ??
        workspace.primarySessionId ??
        workspace.sessions.find((session) => !session.archived)?.id;
      if (existing) return existing;
      const created = await api.createSession({});
      if (!created.ok || !created.data) {
        const message = created.error ?? "Failed to create a session";
        patch({ loading: false, error: message });
        toast(message);
        return undefined;
      }
      const sessions = await api.listSessions();
      if (sessions.ok && sessions.data) patch({ sessions: sessions.data });
      return created.data.id;
    })();
    void bootstrapRef.current.then((id) => {
      if (!cancelled && id) void loadSession(id);
    });
    return () => {
      cancelled = true;
      streamCloseRef.current?.();
      streamCloseRef.current = undefined;
      clearLive();
      if (frameRef.current !== undefined) {
        cancelAnimationFrame(frameRef.current);
        frameRef.current = undefined;
      }
    };
  }, [loadSession, patch, toast, clearLive]);

  useEffect(() => {
    const query = window.matchMedia(NARROW_QUERY);
    const onChange = (): void => setNarrow(query.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    const onResizeEnd = (): void => {
      requestAnimationFrame(() => {
        flushLive();
        if (pendingProjectionRef.current) {
          pendingProjectionRef.current = false;
          scheduleProjection();
        }
      });
    };
    window.addEventListener("subq:resize-end", onResizeEnd);
    return () => window.removeEventListener("subq:resize-end", onResizeEnd);
  }, [flushLive, scheduleProjection]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      const mod = event.metaKey || event.ctrlKey;
      if (mod && !event.altKey && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen((prev) => !prev);
        return;
      }
      if (mod && !event.altKey && event.key.toLowerCase() === "b") {
        event.preventDefault();
        setInspectorOpen((prev) => !prev);
        return;
      }
      if (mod && !event.altKey && event.key.toLowerCase() === "s") {
        event.preventDefault();
        window.dispatchEvent(new CustomEvent("subq:toggle-sidebar"));
        return;
      }
      if (mod && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "n") {
        event.preventDefault();
        window.dispatchEvent(new CustomEvent("subq:new-project"));
        return;
      }
      if (event.key === "Escape") {
        if (paletteOpenRef.current) setPaletteOpen(false);
        else if (inspectorOpenRef.current) setInspectorOpen(false);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, []);

  const send = useCallback(
    (input: SendMessageInput): void => {
      const id = activeIdRef.current;
      if (!id) return;
      void api.sendMessage(id, input).then((result) => {
        if (!result.ok) toast(result.error ?? "Failed to send message");
      });
    },
    [toast],
  );

  const interrupt = useCallback((): void => {
    const id = activeIdRef.current;
    if (!id) return;
    void api.interruptSession(id).then((result) => {
      if (!result.ok) toast(result.error ?? "Failed to interrupt");
      else if (!result.data?.interrupted) toast("Nothing to interrupt");
    });
  }, [toast]);

  const resolveApproval = useCallback(
    (
      approvalId: string,
      decision: "approved" | "denied",
      scope: "once" | "session" | "always",
      pattern?: string,
    ): Promise<boolean> => {
      const id = activeIdRef.current;
      if (!id) return Promise.resolve(false);
      return api.resolveApproval(id, approvalId, decision, scope, pattern).then((result) => {
        if (!result.ok) {
          toast(result.error ?? "Failed to resolve approval");
          return false;
        }
        return result.data?.resolved !== false;
      });
    },
    [toast],
  );

  const answerQuestion = useCallback(
    (questionId: string, answers: string[]): Promise<boolean> => {
      const id = activeIdRef.current;
      if (!id) return Promise.resolve(false);
      return api.answerQuestion(id, questionId, answers).then((result) => {
        if (!result.ok) {
          toast(result.error ?? "Failed to answer the question");
          return false;
        }
        return result.data?.answered !== false;
      });
    },
    [toast],
  );

  const newSession = useCallback((cwd?: string): void => {
    void api.createSession(cwd ? { cwd } : {}).then((result) => {
      if (!result.ok || !result.data) {
        toast(result.error ?? "Failed to create session");
        return;
      }
      const session = result.data;
      patch((prev) => ({ sessions: [session, ...prev.sessions.filter((entry) => entry.id !== session.id)] }));
      void loadSession(session.id);
    });
  }, [loadSession, patch, toast]);

  const selectSession = useCallback(
    (id: string): void => {
      if (id === activeIdRef.current) return;
      setWorkspacePage("agents");
      setSection("chat");
      void loadSession(id);
    },
    [loadSession],
  );

  const updateSession = useCallback(
    (input: UpdateSessionInput): void => {
      const id = activeIdRef.current;
      if (!id) return;
      void api.updateSession(id, input).then((result) => {
        if (!result.ok) {
          toast(result.error ?? "Failed to update session");
          return;
        }
        const summary = result.data;
        if (!summary) return;
        patch((prev) => ({
          sessions: prev.sessions.map((session) => (session.id === id ? { ...session, ...summary } : session)),
          ...(prev.detail ? { detail: { ...prev.detail, summary: { ...prev.detail.summary, ...summary } } } : {}),
        }));
      });
    },
    [patch, toast],
  );

  const setToolEnabled = useCallback(
    (name: string, enabled: boolean): void => {
      patch((prev) =>
        prev.workspace
          ? {
              workspace: {
                ...prev.workspace,
                tools: prev.workspace.tools.map((tool) => (tool.name === name ? { ...tool, enabled } : tool)),
              },
            }
          : {},
      );
      void api.setToolEnabled(name, enabled).then((result) => {
        if (result.ok) return;
        toast(result.error ?? "Failed to update tool");
        patch((prev) =>
          prev.workspace
            ? {
                workspace: {
                  ...prev.workspace,
                  tools: prev.workspace.tools.map((tool) => (tool.name === name ? { ...tool, enabled: !enabled } : tool)),
                },
              }
            : {},
        );
      });
    },
    [patch, toast],
  );

  const addMemory = useCallback(
    (text: string): void => {
      void api.addMemory(text).then((result) => {
        if (!result.ok || !result.data) {
          toast(result.error ?? "Failed to add memory");
          return;
        }
        const entry = result.data;
        patch((prev) =>
          prev.workspace
            ? { workspace: { ...prev.workspace, memory: [...prev.workspace.memory, entry] } }
            : {},
        );
      });
    },
    [patch, toast],
  );

  const removeMemory = useCallback(
    (id: string): void => {
      void api.removeMemory(id).then((result) => {
        if (!result.ok) {
          toast(result.error ?? "Failed to remove memory");
          return;
        }
        patch((prev) =>
          prev.workspace
            ? { workspace: { ...prev.workspace, memory: prev.workspace.memory.filter((entry) => entry.id !== id) } }
            : {},
        );
      });
    },
    [patch, toast],
  );

  const reloadMcp = useCallback(async (): Promise<void> => {
    const result = await api.reloadMcp();
    if (!result.ok || !result.data) {
      toast(result.error ?? "Failed to reload MCP");
      return;
    }
    const servers = result.data;
    patch((prev) => (prev.workspace ? { workspace: { ...prev.workspace, mcp: servers } } : {}));
    toast("MCP servers reloaded");
  }, [patch, toast]);

  const forkSession = useCallback((seq?: number): void => {
    const id = activeIdRef.current;
    if (!id) return;
    void api.forkSession(id, seq).then((result) => {
      if (!result.ok || !result.data) {
        toast(result.error ?? "Failed to fork session");
        return;
      }
      const session = result.data;
      patch((prev) => ({ sessions: [session, ...prev.sessions.filter((entry) => entry.id !== session.id)] }));
      void loadSession(session.id);
      toast("Session forked");
    });
  }, [loadSession, patch, toast]);

  const archiveSession = useCallback((): void => {
    const id = activeIdRef.current;
    if (!id) return;
    void api.archiveSession(id).then(async (result) => {
      if (!result.ok) {
        toast(result.error ?? "Failed to archive session");
        return;
      }
      const sessions = await api.listSessions();
      const nextSessions = sessions.ok && sessions.data ? sessions.data : [];
      patch({ sessions: nextSessions });
      const next = nextSessions.find((session) => !session.archived);
      if (next) {
        await loadSession(next.id);
      } else {
        const created = await api.createSession({});
        const session = created.data;
        if (created.ok && session) {
          patch((prev) => ({ sessions: [session, ...prev.sessions.filter((entry) => entry.id !== session.id)] }));
          await loadSession(session.id);
        }
      }
      toast("Session archived");
    });
  }, [loadSession, patch, toast]);

  const rewindSession = useCallback(
    (seq: number): void => {
      const id = activeIdRef.current;
      if (!id) return;
      void api.rewindSession(id, seq).then((result) => {
        if (!result.ok || !result.data) {
          toast(result.error ?? "Failed to rewind session");
          return;
        }
        const { session, restored, skipped } = result.data;
        patch((prev) => ({ sessions: [session, ...prev.sessions.filter((entry) => entry.id !== session.id)] }));
        void loadSession(session.id);
        toast(`Rewound · ${restored.length} restored${skipped.length > 0 ? `, ${skipped.length} skipped` : ""}`);
      });
    },
    [loadSession, patch, toast],
  );

  const refresh = useCallback(async (): Promise<void> => {
    const result = await api.getState();
    if (!result.ok || !result.data) {
      toast(result.error ?? "Failed to refresh workspace");
      return;
    }
    patch({ workspace: result.data, sessions: result.data.sessions });
    const id = activeIdRef.current;
    if (!id) return;
    const detail = await api.getSession(id);
    if (detail.ok && detail.data && activeIdRef.current === id) patch({ detail: detail.data, queue: detail.data.queue });
  }, [patch, toast]);

  const loadFile = useCallback(
    async (path: string): Promise<FileView | undefined> => {
      const id = activeIdRef.current;
      if (!id) return undefined;
      const result = await api.getFile(id, path);
      if (!result.ok || !result.data) {
        toast(result.error ?? "Failed to load file");
        return undefined;
      }
      return result.data;
    },
    [toast],
  );

  const actions = useMemo<AppActions>(
    () => ({
      send,
      interrupt,
      resolveApproval,
      answerQuestion,
      newSession,
      selectSession,
      updateSession,
      setToolEnabled,
      addMemory,
      removeMemory,
      reloadMcp,
      forkSession,
      archiveSession,
      rewindSession,
      refresh,
      loadFile,
      toast,
    }),
    [
      send,
      interrupt,
      resolveApproval,
      answerQuestion,
      newSession,
      selectSession,
      updateSession,
      setToolEnabled,
      addMemory,
      removeMemory,
      reloadMcp,
      forkSession,
      archiveSession,
      rewindSession,
      refresh,
      loadFile,
      toast,
    ],
  );

  actionsRef.current = actions;

  const view = useMemo<AppView>(() => {
    const pendingApproval = state.projection?.approvals[0];
    return {
      ...(state.workspace ? { workspace: state.workspace } : {}),
      sessions: state.sessions,
      ...(state.activeSessionId ? { activeSessionId: state.activeSessionId } : {}),
      ...(state.detail ? { detail: state.detail } : {}),
      ...(state.projection ? { projection: state.projection } : {}),
      queue: state.queue,
      connected: state.connected,
      streaming: state.streaming,
      ...(pendingApproval ? { pendingApproval } : {}),
      loading: state.loading,
      ...(state.error ? { error: state.error } : {}),
    };
  }, [state]);

  const value = useMemo<AppContextValue>(
    () => ({
      view,
      actions,
      section,
      onSection: (next: SheetSection) => {
        setSection(next);
        setWorkspacePage("agents");
      },
      workspacePage,
      onWorkspacePage: (page: WorkspacePage) => setWorkspacePage(page),
      paletteOpen,
      setPaletteOpen,
      inspectorOpen,
      setInspectorOpen,
      narrow,
    }),
    [view, actions, section, workspacePage, paletteOpen, inspectorOpen, narrow],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppContextValue {
  const context = useContext(AppContext);
  if (!context) throw new Error("useApp must be used within AppProvider");
  return context;
}
