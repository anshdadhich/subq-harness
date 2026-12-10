import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { motion } from "motion/react";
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

const PAGE_LABELS: Record<WorkspacePage, string> = {
  agents: "Agents",
  runs: "Runs",
  tools: "Tools",
  memory: "Memory",
};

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
  } = useApp();

  const left = useResizable({ key: "left", initial: 268, min: 216, max: 420 });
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

  return (
    <div
      className={`app-shell${sidebarOpen ? " is-sidebar-open" : " app-shell--no-left"}`}
      style={style}
    >
      {sidebarOpen ? (
        <Sidebar
          view={view}
          actions={actions}
          page={page}
          onPage={onWorkspacePage}
          section={section}
          onSection={onSection}
          onOpenPalette={() => setPaletteOpen(true)}
          onToggleInspector={() => setInspectorOpen(!inspectorOpen)}
          inspectorOpen={inspectorOpen}
          onClose={() => setSidebarOpen(false)}
        />
      ) : null}

      {sidebarOpen ? (
        <div
          className="resizer resizer--left"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize sidebar"
          onPointerDown={left.onPointerDown}
          onDoubleClick={left.reset}
        />
      ) : null}

      <main className={`stage${inspectorOpen ? "" : " stage--solo"}`}>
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
              <div className="sheet__title">
                <span className="sheet__title-text truncate">{sessionTitle}</span>
                <span className={`status-pill status-pill--${status}`}>
                  <i aria-hidden="true" />
                  {status}
                </span>
              </div>
            </div>

            {showSheet ? (
              <div className="seg" role="tablist" aria-label="Workspace views">
                {TABS.map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={section === tab.id}
                    className={section === tab.id ? "is-active" : undefined}
                    onClick={() => onSection(tab.id)}
                  >
                    {tab.label}
                    {tab.id === "tasks" && taskCount > 0 ? <span className="count">{taskCount}</span> : null}
                    {tab.id === "artifacts" && fileCount > 0 ? <span className="count">{fileCount}</span> : null}
                    {tab.id === "chat" && pendingCount > 0 ? <span className="count">{pendingCount}</span> : null}
                  </button>
                ))}
              </div>
            ) : (
              <span className="badge">{PAGE_LABELS[page]}</span>
            )}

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
                {menuOpen ? (
                  <div className="menu sheet-menu" role="menu" aria-label="Session options">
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
                  </div>
                ) : null}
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

          <motion.div
            key={`${page}:${section}`}
            className="view-pane"
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.16, ease: [0.3, 0.7, 0.2, 1] }}
          >
            {renderBody()}
          </motion.div>

          {showSheet && section === "chat" ? (
            <footer className="composer-wrap">
              <Composer view={view} actions={actions} />
            </footer>
          ) : null}
        </section>

        {inspectorOpen ? (
          <div
            className="resizer resizer--right"
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize inspector"
            onPointerDown={right.onPointerDown}
            onDoubleClick={right.reset}
          />
        ) : null}

        <Inspector view={view} actions={actions} open={inspectorOpen} onClose={() => setInspectorOpen(false)} />
      </main>

      {sidebarOpen && compact ? (
        <div
          className="drawer-backdrop is-open"
          aria-hidden="true"
          onClick={() => setSidebarOpen(false)}
        />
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

