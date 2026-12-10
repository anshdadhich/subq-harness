import { useEffect, useRef, useState } from "react";
import { useApp } from "./lib/store";
import type { SheetSection, WorkspacePage } from "./lib/contracts";
import { Titlebar } from "./components/Titlebar";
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
    narrow,
  } = useApp();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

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
  const workspaceName = view.workspace?.workspace.name ?? "Workspace";
  const sessionTitle = view.projection?.title ?? view.detail?.summary.title ?? "New session";
  const pendingCount = view.projection?.approvals.length ?? 0;
  const taskCount = view.projection?.todos.length ?? 0;
  const fileCount = view.projection?.files.length ?? 0;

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
    <div className="app-shell">
      <Titlebar
        view={view}
        actions={actions}
        section={section}
        onSection={onSection}
        onWorkspacePage={onWorkspacePage}
        workspacePage={workspacePage}
        onOpenPalette={() => setPaletteOpen(true)}
        onToggleInspector={() => setInspectorOpen(!inspectorOpen)}
        inspectorOpen={inspectorOpen}
      />

      <main className={`stage${inspectorOpen ? " is-drawer-open" : " stage--solo"}`}>
        <section className="sheet" aria-label="Workspace sheet">
          <header className="sheet__head">
            <div className="crumb">
              <button
                type="button"
                className="crumb__item"
                aria-label={`Workspace ${workspaceName}`}
                onClick={() => onWorkspacePage("agents")}
              >
                <svg className="icon icon--md" aria-hidden="true">
                  <use href="#i-folder" />
                </svg>
                <span className="crumb__label">{workspaceName}</span>
              </button>
              <span className="crumb__sep" aria-hidden="true">
                /
              </span>
              <button
                type="button"
                className="crumb__item is-current"
                aria-label="Switch session"
                onClick={() => setPaletteOpen(true)}
              >
                <span className="tile" aria-hidden="true">
                  <svg className="icon">
                    <use href="#i-agents" />
                  </svg>
                </span>
                <span className="crumb__label">{sessionTitle}</span>
                <svg className="icon icon--sm" aria-hidden="true">
                  <use href="#i-down" />
                </svg>
              </button>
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
                    <button
                      type="button"
                      role="menuitem"
                      className="menu__item"
                      onClick={() => {
                        setMenuOpen(false);
                        actions.forkSession();
                      }}
                    >
                      Fork session
                      <svg className="icon icon--md" aria-hidden="true">
                        <use href="#i-fork" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="menu__item"
                      onClick={() => {
                        setMenuOpen(false);
                        actions.archiveSession();
                      }}
                    >
                      Archive session
                      <svg className="icon icon--md" aria-hidden="true">
                        <use href="#i-file" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="menu__item"
                      onClick={() => {
                        setMenuOpen(false);
                        copySessionId();
                      }}
                    >
                      Copy session ID
                      <svg className="icon icon--md" aria-hidden="true">
                        <use href="#i-copy" />
                      </svg>
                    </button>
                    <div className="menu__sep" />
                    <button
                      type="button"
                      role="menuitem"
                      className="menu__item"
                      onClick={() => {
                        setMenuOpen(false);
                        void actions.refresh();
                      }}
                    >
                      Refresh
                      <svg className="icon icon--md" aria-hidden="true">
                        <use href="#i-clock" />
                      </svg>
                    </button>
                  </div>
                ) : null}
              </div>
            </div>
          </header>

          <div className="view-pane">{renderBody()}</div>

          {showSheet && section === "chat" ? (
            <footer className="composer-wrap">
              <Composer view={view} actions={actions} />
            </footer>
          ) : null}
        </section>

        {narrow ? (
          <div
            className={`drawer-backdrop${inspectorOpen ? " is-open" : ""}`}
            aria-hidden="true"
            onClick={() => setInspectorOpen(false)}
          />
        ) : null}

        <Inspector view={view} actions={actions} />
      </main>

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
