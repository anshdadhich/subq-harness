import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { AnimatePresence, motion } from "motion/react";
import { useApp } from "./lib/store";
import { useResizable } from "./lib/useResizable";
import type { SheetSection, WorkspacePage } from "./lib/contracts";
import { Sidebar } from "./components/Sidebar";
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
  { page: "agents", label: "Agents", icon: "i-agents" },
  { page: "runs", label: "Runs", icon: "i-runs" },
  { page: "tools", label: "Tools", icon: "i-tools" },
  { page: "memory", label: "Memory", icon: "i-memory" },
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

  const left = useResizable({ key: "left", initial: 268, min: 200, max: 420 });
  const right = useResizable({ key: "right", initial: 332, min: 272, max: 560, invert: true });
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
    try {
      window.localStorage.setItem("subq:sidebar", sidebarOpen ? "open" : "closed");
    } catch {
      // Persisting the layout is a convenience.
    }
  }, [sidebarOpen]);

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
  const status = view.projection?.status ?? "idle";

  const style = useMemo(
    () =>
      ({
        "--left-w": `${left.size}px`,
        "--right-w": `${right.size}px`,
      }) as CSSProperties,
    [left.size, right.size],
  );

  const toggleTheme = (): void => {
    const next = theme === "light" ? "dark" : "light";
    setTheme(next);
    document.documentElement.dataset.theme = next;
    try {
      window.localStorage.setItem("subq-theme", next);
    } catch {
      // Theme persistence is best-effort.
    }
  };

  const share = (): void => {
    const url = window.location.href;
    if (navigator.clipboard) {
      void navigator.clipboard.writeText(url).then(
        () => actions.toast("Link copied"),
        () => actions.toast("Could not copy link"),
      );
    } else {
      actions.toast(url);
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
    <Inspector view={view} actions={actions} open={inspectorOpen} onClose={() => setInspectorOpen(false)} />
  );

  return (
    <div className="app-shell" style={style}>
      {compact ? (
        <AnimatePresence>
          {sidebarOpen ? (
            <motion.div
              className="left-overlay"
              initial={{ x: -24, opacity: 0 }}
              animate={{ x: 0, opacity: 1 }}
              exit={{ x: -24, opacity: 0 }}
              transition={{ duration: 0.18, ease: EASE }}
            >
              {sidebar}
            </motion.div>
          ) : null}
        </AnimatePresence>
      ) : (
        <motion.div
          className="left-slot"
          initial={false}
          animate={{ width: sidebarOpen ? left.size : 0, opacity: sidebarOpen ? 1 : 0 }}
          transition={{ type: "spring", stiffness: 700, damping: 45, mass: 0.6 }}
        >
          <div className="left-slot__inner" style={{ width: left.size }}>
            {sidebar}
          </div>
        </motion.div>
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
                  {status !== "idle" ? (
                    <span className={`status-pill status-pill--${status}`}>
                      <i aria-hidden="true" />
                      {status}
                    </span>
                  ) : null}
                </div>
              ) : null}
            </div>

            <div className="seg seg--sliding" role="tablist" aria-label="Workspace views">
              {TABS.map((tab) => {
                const active = showSheet && section === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    className={active ? "is-active" : undefined}
                    onClick={() => onSection(tab.id)}
                  >
                    {active ? (
                      <motion.span
                        layoutId="sheet-tab-thumb"
                        className="seg__thumb"
                        transition={{ type: "spring", stiffness: 520, damping: 40 }}
                      />
                    ) : null}
                    <span className="seg__label">{tab.label}</span>
                    {tab.id === "tasks" && taskCount > 0 ? <span className="count">{taskCount}</span> : null}
                    {tab.id === "artifacts" && fileCount > 0 ? <span className="count">{fileCount}</span> : null}
                    {tab.id === "chat" && pendingCount > 0 ? <span className="count">{pendingCount}</span> : null}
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
              <button type="button" className="btn btn--ghost btn--icon" aria-label="Share workspace link" onClick={share}>
                <svg className="icon" aria-hidden="true">
                  <use href="#i-share" />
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
                    </motion.div>
                  ) : null}
                </AnimatePresence>
              </div>
            </div>
          </header>

          {view.readOnly ? (
            <div className="readonly-banner" role="status">
              <svg className="icon" aria-hidden="true"><use href="#i-alert" /></svg>
              <span>
                This session belongs to <b>{view.detail?.summary.cwd}</b>. Open that folder to continue it; you can still read it here.
              </span>
            </div>
          ) : null}

          <AnimatePresence mode="wait" initial={false}>
            <motion.div
              key={`${page}:${section}`}
              className="view-pane"
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -2 }}
              transition={{ duration: 0.14, ease: EASE }}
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
            <motion.div
              className="right-slot"
              initial={false}
              animate={{ width: inspectorOpen ? right.size : 0, opacity: inspectorOpen ? 1 : 0 }}
              transition={{ type: "spring", stiffness: 700, damping: 45, mass: 0.6 }}
            >
              <div className="right-slot__inner" style={{ width: right.size }}>
                {inspector}
              </div>
            </motion.div>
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
    </div>
  );
}
