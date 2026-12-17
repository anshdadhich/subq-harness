import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { useApp } from "./lib/store";
import { playApprovalChime, playCompletionChime, playQuestionChime } from "./lib/sound";
import { useResizable, isResizing, onResizeEnd } from "./lib/useResizable";
import type { SheetSection, WorkspacePage } from "./lib/contracts";
import { Sidebar } from "./components/Sidebar";
import { Tooltip } from "./components/Tooltip";
import { CommandPalette } from "./components/CommandPalette";
import { ChatView } from "./components/chat/ChatView";
import { Composer } from "./components/chat/Composer";
import { Inspector } from "./components/inspector/Inspector";
import { TasksView } from "./components/views/TasksView";
import { ArtifactsView } from "./components/views/ArtifactsView";
import { TracesView } from "./components/views/TracesView";
import { RunsView } from "./components/views/RunsView";
import { ToolsView } from "./components/views/ToolsView";
import { MemoryView } from "./components/views/MemoryView";
import "./styles/shell.css";

const TABS: { id: SheetSection; label: string }[] = [
  { id: "chat", label: "Chat" },
  { id: "tasks", label: "Tasks" },
  { id: "artifacts", label: "Artifacts" },
  { id: "traces", label: "Traces" },
];

const PAGE_ITEMS: { page: WorkspacePage; label: string; icon: string }[] = [
  { page: "tools", label: "Tools", icon: "i-tools" },
];

const EASE: [number, number, number, number] = [0.3, 0.7, 0.2, 1];

export default function App() {
  const {
    view,
    actions,
    section,
    onSection,
    workspacePage,
    onWorkspacePage,
    paletteOpen,
    setPaletteOpen,
    inspectorOpen,
    setInspectorOpen,
    narrow,
  } = useApp();

  const leftSlotRef = useRef<HTMLDivElement | null>(null);
  const rightSlotRef = useRef<HTMLDivElement | null>(null);
  const left = useResizable({ key: "left", initial: 268, min: 200, max: 420, cssVar: "--left-w", targetRef: leftSlotRef });
  const right = useResizable({ key: "right", initial: 332, min: 272, max: 560, invert: true, cssVar: "--right-w", targetRef: rightSlotRef });
  const [menuOpen, setMenuOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(() => {
    try {
      const stored = window.localStorage.getItem("subq:sidebar");
      if (stored === "open" || stored === "closed") return stored === "open";
    } catch {
      // Fall through to the viewport default.
    }
    return window.innerWidth > 840;
  });
  const [compact, setCompact] = useState<boolean>(() => window.matchMedia("(max-width: 840px)").matches);
  const [theme, setTheme] = useState<"light" | "dark">(
    () => (document.documentElement.dataset.theme as "light" | "dark" | undefined) ?? "light",
  );
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const query = window.matchMedia("(max-width: 840px)");
    const onChange = (): void => setCompact(query.matches);
    onChange();
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  useEffect(() => {
    const onToggleSidebar = (): void => setSidebarOpen((open) => !open);
    window.addEventListener("subq:toggle-sidebar", onToggleSidebar);
    return () => window.removeEventListener("subq:toggle-sidebar", onToggleSidebar);
  }, []);

  useEffect(() => {
    try {
      window.localStorage.setItem("subq:sidebar", sidebarOpen ? "open" : "closed");
    } catch {
      // Persisting the layout is a convenience.
    }
  }, [sidebarOpen]);

  useEffect(() => {
    void window.subq?.setTheme?.(theme);
  }, [theme]);

  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: PointerEvent): void => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [menuOpen]);

  const page = workspacePage ?? "agents";
  const showSheet = page === "agents";
  const sessionTitle = view.projection?.title ?? view.detail?.summary.title ?? "New session";
  const pendingCount = view.projection?.approvals.length ?? 0;
  const taskCount = view.projection?.todos.length ?? 0;
  const fileCount = view.projection?.files.length ?? 0;

  const approvalKey = (view.projection?.approvals ?? []).map((approval) => approval.approvalId).join("\n");
  const heardApprovals = useRef<Set<string>>(new Set());
  const approvalsPrimed = useRef(false);
  useEffect(() => {
    const ids = approvalKey ? approvalKey.split("\n") : [];
    const isNew = ids.some((id) => !heardApprovals.current.has(id));
    for (const id of ids) heardApprovals.current.add(id);
    if (approvalsPrimed.current && isNew) playApprovalChime();
    approvalsPrimed.current = true;
  }, [approvalKey]);

  const questionKey = (view.projection?.questions ?? []).map((question) => question.questionId).join("\n");
  const heardQuestions = useRef<Set<string>>(new Set());
  const questionsPrimed = useRef(false);
  useEffect(() => {
    const ids = questionKey ? questionKey.split("\n") : [];
    const isNew = ids.some((id) => !heardQuestions.current.has(id));
    for (const id of ids) heardQuestions.current.add(id);
    if (questionsPrimed.current && isNew) playQuestionChime();
    questionsPrimed.current = true;
  }, [questionKey]);

  const lastRunRef = useRef<{ sessionId?: string; status?: string }>({});
  useEffect(() => {
    const sessionId = view.activeSessionId;
    const status = view.projection?.status;
    const previous = lastRunRef.current;
    lastRunRef.current = { sessionId, status };
    if (previous.sessionId === sessionId && previous.status === "running" && status === "idle") {
      playCompletionChime();
    }
  }, [view.activeSessionId, view.projection?.status]);

  const segRef = useRef<HTMLDivElement | null>(null);
  const tabRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const [thumb, setThumb] = useState<{ left: number; width: number } | null>(null);

  const measureThumb = useCallback(() => {
    const seg = segRef.current;
    const active = showSheet ? tabRefs.current[section] : undefined;
    if (!seg || !active) {
      setThumb(null);
      return;
    }
    const left = active.offsetLeft;
    const width = active.offsetWidth;
    setThumb((prev) => (prev && prev.left === left && prev.width === width ? prev : { left, width }));
  }, [section, showSheet]);

  useLayoutEffect(() => {
    measureThumb();
  }, [measureThumb, narrow, inspectorOpen, sidebarOpen, pendingCount, taskCount, fileCount]);

  useLayoutEffect(() => {
    const seg = segRef.current;
    if (!seg) return;
    let pending = false;
    const observer = new ResizeObserver(() => {
      if (isResizing()) {
        pending = true;
        return;
      }
      measureThumb();
    });
    observer.observe(seg);
    const off = onResizeEnd(() => {
      if (!pending) return;
      pending = false;
      measureThumb();
    });
    return () => {
      observer.disconnect();
      off();
    };
  }, [measureThumb]);

  const toggleTheme = (): void => {
    const next = theme === "light" ? "dark" : "light";
    setTheme(next);
    document.documentElement.dataset.theme = next;
    void window.subq?.setTheme?.(next);
    try {
      window.localStorage.setItem("subq-theme", next);
    } catch {
      // Theme persistence is best-effort.
    }
  };

  const copySessionId = (): void => {
    const id = view.activeSessionId;
    if (!id) return;
    if (navigator.clipboard) {
      void navigator.clipboard.writeText(id).then(
        () => actions.toast("Session ID copied"),
        () => actions.toast("Could not copy session ID"),
      );
    } else {
      actions.toast(id);
    }
  };

  const renderBody = () => {
    if (showSheet) {
      if (section === "chat") return <ChatView view={view} actions={actions} />;
      if (section === "tasks") return <TasksView view={view} actions={actions} />;
      if (section === "artifacts") return <ArtifactsView view={view} actions={actions} />;
      return <TracesView view={view} actions={actions} />;
    }
    if (page === "runs") return <RunsView view={view} actions={actions} />;
    if (page === "tools") return <ToolsView view={view} actions={actions} />;
    return <MemoryView view={view} actions={actions} />;
  };

  const sidebar = (
    <Sidebar
      view={view}
      actions={actions}
      onPage={onWorkspacePage}
      onOpenPalette={() => setPaletteOpen(true)}
      onClose={() => {
        if (compact) setSidebarOpen(false);
      }}
    />
  );

  const inspector = (
    <Inspector
      view={view}
      actions={actions}
      open={inspectorOpen}
      onClose={() => setInspectorOpen(false)}
      drawer={narrow}
    />
  );

  return (
    <div className="app-shell">
      {compact ? (
        <AnimatePresence>
          {sidebarOpen ? (
            <motion.div
              className="left-overlay"
              initial={{ x: -24, opacity: 0 }}
              animate={{ x: 0, opacity: 1 }}
              exit={{ x: -24, opacity: 0 }}
              transition={{ duration: 0.14, ease: EASE }}
            >
              {sidebar}
            </motion.div>
          ) : null}
        </AnimatePresence>
      ) : (
        <div ref={leftSlotRef} className={`left-slot${sidebarOpen ? " is-open" : ""}`} style={{ width: sidebarOpen ? "var(--left-w, 268px)" : 0 }}>
          <div className="left-slot__inner">{sidebar}</div>
        </div>
      )}

      <div
        className={`resizer resizer--left${sidebarOpen ? "" : " is-hidden"}`}
        role="separator"
        aria-orientation="vertical"
        aria-label="Resize sidebar"
        onPointerDown={left.onPointerDown}
        onDoubleClick={left.reset}
      />

      <main className="stage">
        <section className="sheet" aria-label="Workspace sheet">
          <header className="sheet__head">
            <div className="sheet__lead">
              <button
                type="button"
                className="btn btn--ghost btn--icon"
                aria-label={sidebarOpen ? "Hide sidebar" : "Show sidebar"}
                aria-pressed={sidebarOpen}
                onClick={() => setSidebarOpen(!sidebarOpen)}
              >
                <svg className="icon" aria-hidden="true">
                  <use href="#i-menu" />
                </svg>
              </button>
              {page !== "agents" ? (
                <button
                  type="button"
                  className="btn btn--ghost btn--icon"
                  aria-label="Back to chat"
                  onClick={() => onWorkspacePage("agents")}
                >
                  <svg className="icon" aria-hidden="true">
                    <use href="#i-left" />
                  </svg>
                </button>
              ) : null}
              {!sidebarOpen ? (
                <div className="sheet__title">
                  <span className="sheet__title-text truncate">{sessionTitle}</span>
                </div>
              ) : null}
            </div>

            <div className="seg seg--sliding" role="tablist" aria-label="Workspace views" ref={segRef}>
              {thumb && showSheet ? (
                <span
                  className="seg__thumb"
                  aria-hidden="true"
                  style={{ width: thumb.width, transform: `translateX(${thumb.left}px)` }}
                />
              ) : null}
              {TABS.map((tab) => {
                const active = showSheet && section === tab.id;
                const count = tab.id === "tasks" ? taskCount : tab.id === "artifacts" ? fileCount : tab.id === "chat" ? pendingCount : 0;
                return (
                  <button
                    key={tab.id}
                    ref={(element) => {
                      tabRefs.current[tab.id] = element;
                    }}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    className={active ? "is-active" : undefined}
                    onClick={() => onSection(tab.id)}
                  >
                    <span className="seg__label">{tab.label}</span>
                    {tab.id !== "traces" ? (
                      <span className={`count${count > 0 ? "" : " is-empty"}`}>{count}</span>
                    ) : null}
                  </button>
                );
              })}
            </div>

            <div className="sheet__actions">
              <button
                type="button"
                className="btn btn--ghost btn--icon"
                aria-label="Toggle inspector"
                aria-pressed={inspectorOpen}
                onClick={() => setInspectorOpen(!inspectorOpen)}
              >
                <svg className="icon" aria-hidden="true">
                  <use href="#i-panel-right" />
                </svg>
              </button>
              <button
                type="button"
                className="btn btn--ghost btn--icon"
                aria-label="Session history"
                onClick={() => onWorkspacePage("runs")}
              >
                <svg className="icon" aria-hidden="true">
                  <use href="#i-clock" />
                </svg>
              </button>
              <div className="sheet-menu-wrap" ref={menuRef}>
                <button
                  type="button"
                  className="btn btn--ghost btn--icon"
                  aria-label="More options"
                  aria-haspopup="menu"
                  aria-expanded={menuOpen}
                  onClick={() => setMenuOpen((prev) => !prev)}
                >
                  <svg className="icon" aria-hidden="true">
                    <use href="#i-more" />
                  </svg>
                </button>
                <AnimatePresence>
                  {menuOpen ? (
                    <motion.div
                      className="menu sheet-menu"
                      role="menu"
                      aria-label="Workspace and session options"
                      initial={{ opacity: 0, y: -4, scale: 0.98 }}
                      animate={{ opacity: 1, y: 0, scale: 1 }}
                      exit={{ opacity: 0, y: -4, scale: 0.98 }}
                      transition={{ duration: 0.13, ease: EASE }}
                    >
                      <div className="menu__label">Workspace</div>
                      {PAGE_ITEMS.map((item) => (
                        <button
                          key={item.page}
                          type="button"
                          role="menuitem"
                          className={`menu__item${page === item.page ? " is-selected" : ""}`}
                          onClick={() => {
                            setMenuOpen(false);
                            onWorkspacePage(item.page);
                          }}
                        >
                          <span className="row">
                            <svg className="icon icon--md" aria-hidden="true">
                              <use href={`#${item.icon}`} />
                            </svg>
                            {item.label}
                          </span>
                        </button>
                      ))}
                      <button type="button" role="menuitem" className="menu__item" onClick={toggleTheme}>
                        <span className="row">
                          <svg className="icon icon--md" aria-hidden="true">
                            <use href={theme === "light" ? "#i-moon" : "#i-sun"} />
                          </svg>
                          {theme === "light" ? "Dark theme" : "Light theme"}
                        </span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="menu__item"
                        onClick={() => {
                          setMenuOpen(false);
                          setSidebarOpen(!sidebarOpen);
                        }}
                      >
                        Toggle sidebar
                        <kbd>Ctrl S</kbd>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="menu__item"
                        onClick={() => {
                          setMenuOpen(false);
                          setInspectorOpen(!inspectorOpen);
                        }}
                      >
                        Toggle inspector
                        <kbd>Ctrl B</kbd>
                      </button>
                      <div className="menu__sep" />
                      <button type="button" role="menuitem" className="menu__item" onClick={() => { setMenuOpen(false); actions.forkSession(); }}>
                        Fork session
                        <svg className="icon icon--md" aria-hidden="true"><use href="#i-fork" /></svg>
                      </button>
                      <button type="button" role="menuitem" className="menu__item" onClick={() => { setMenuOpen(false); actions.archiveSession(); }}>
                        Archive session
                        <svg className="icon icon--md" aria-hidden="true"><use href="#i-file" /></svg>
                      </button>
                      <button type="button" role="menuitem" className="menu__item" onClick={() => { setMenuOpen(false); copySessionId(); }}>
                        Copy session ID
                        <svg className="icon icon--md" aria-hidden="true"><use href="#i-copy" /></svg>
                      </button>
                      <div className="menu__sep" />
                      <button type="button" role="menuitem" className="menu__item" onClick={() => { setMenuOpen(false); void actions.refresh(); }}>
                        Refresh
                        <svg className="icon icon--md" aria-hidden="true"><use href="#i-clock" /></svg>
                      </button>
                      {window.subq?.updates ? (
                        <button
                          type="button"
                          role="menuitem"
                          className="menu__item menu__item--update"
                          onClick={() => {
                            setMenuOpen(false);
                            const updates = window.subq?.updates;
                            if (!updates) return;
                            actions.toast("Checking for updates…");
                            void updates.check().then(async () => {
                              const state = await updates.getState();
                              if (state.status === "none") actions.toast("You are on the latest version");
                              else if (state.status === "error") actions.toast(state.message ?? "Update check failed");
                            });
                          }}
                        >
                          Check for updates
                          <svg className="icon icon--md" viewBox="0 0 16 16" aria-hidden="true">
                            <path d="M13 8a5 5 0 1 1-1.46-3.54" />
                            <path d="M13.2 2.6v3.2h-3.2" />
                          </svg>
                        </button>
                      ) : null}
                    </motion.div>
                  ) : null}
                </AnimatePresence>
              </div>
            </div>
          </header>

          <AnimatePresence mode="popLayout" initial={false}>
            <motion.div
              key={`${page}:${section}`}
              className="view-pane"
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -2 }}
              transition={{ duration: 0.1, ease: EASE }}
            >
              {renderBody()}
            </motion.div>
          </AnimatePresence>

          {showSheet && section === "chat" ? (
            <footer className="composer-wrap">
              <Composer view={view} actions={actions} />
            </footer>
          ) : null}
        </section>

        {narrow ? (
          inspector
        ) : (
          <>
            <div
              className={`resizer resizer--right${inspectorOpen ? "" : " is-hidden"}`}
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize inspector"
              onPointerDown={right.onPointerDown}
              onDoubleClick={right.reset}
            />
            <div
              ref={rightSlotRef}
              className={`right-slot${inspectorOpen ? " is-open" : ""}`}
              style={{ width: inspectorOpen ? "var(--right-w, 332px)" : 0 }}
            >
              <div className="right-slot__inner">{inspector}</div>
            </div>
          </>
        )}
      </main>

      {sidebarOpen && compact ? (
        <div className="drawer-backdrop is-open" aria-hidden="true" onClick={() => setSidebarOpen(false)} />
      ) : null}

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        view={view}
        actions={actions}
        section={section}
        onSection={onSection}
        onWorkspacePage={onWorkspacePage}
        onToggleInspector={() => setInspectorOpen(!inspectorOpen)}
      />
      <Tooltip />
    </div>
  );
}
