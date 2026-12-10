import { useEffect, useRef, useState } from "react";
import type { NavProps, SessionSummary, WorkspacePage } from "../lib/contracts";

export interface TitlebarProps extends NavProps {
  onOpenPalette(): void;
  onToggleInspector(): void;
  inspectorOpen: boolean;
}

const NAV_ITEMS: { page: WorkspacePage; label: string; icon: string }[] = [
  { page: "agents", label: "Agents", icon: "i-agents" },
  { page: "runs", label: "Runs", icon: "i-runs" },
  { page: "tools", label: "Tools", icon: "i-tools" },
  { page: "memory", label: "Memory", icon: "i-memory" },
];

function statusLabel(status: SessionSummary["status"]): string {
  if (status === "running") return "Running";
  if (status === "waiting") return "Waiting";
  if (status === "error") return "Error";
  return "Idle";
}

export function Titlebar({
  view,
  actions,
  workspacePage,
  onWorkspacePage,
  onOpenPalette,
  onToggleInspector,
  inspectorOpen,
}: TitlebarProps) {
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const switcherRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!switcherOpen) return;
    const onPointerDown = (event: PointerEvent): void => {
      if (switcherRef.current && !switcherRef.current.contains(event.target as Node)) setSwitcherOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") setSwitcherOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [switcherOpen]);

  const workspace = view.workspace?.workspace;
  const sessions = view.sessions.filter((session) => !session.archived);
  const activeCount = sessions.filter((session) => session.status === "running" || session.status === "waiting").length;
  const page = workspacePage ?? "agents";
  const fleet = sessions.slice(0, 6);

  return (
    <header className="titlebar">
      <span className="brand">
        <span className="brand-mark" aria-hidden="true">
          <svg viewBox="0 0 20 20" width="20" height="20">
            <rect x="5.5" y="5.5" width="9" height="3" rx="1.5" fill="currentColor" />
            <rect x="5.5" y="11" width="5" height="3" rx="1.5" fill="currentColor" opacity=".62" />
          </svg>
        </span>
        subq
      </span>

      <span className="titlebar__divider" aria-hidden="true" />

      <div className="ws-switcher" ref={switcherRef}>
        <button
          type="button"
          className="chip"
          aria-haspopup="menu"
          aria-expanded={switcherOpen}
          onClick={() => setSwitcherOpen((prev) => !prev)}
        >
          <svg className="icon icon--md" aria-hidden="true">
            <use href="#i-folder" />
          </svg>
          <span className="chip__label truncate">{workspace?.name ?? "Workspace"}</span>
          <svg className="icon icon--sm" aria-hidden="true">
            <use href="#i-down" />
          </svg>
        </button>
        {switcherOpen ? (
          <div className="menu ws-menu" role="menu" aria-label="Workspace and sessions">
            <div className="menu__label">Workspace</div>
            <div className="menu__item" style={{ height: "auto", alignItems: "flex-start", padding: "6px 10px 8px" }}>
              <span className="stack" style={{ gap: 2, minWidth: 0 }}>
                <b>{workspace?.name ?? "Workspace"}</b>
                <span className="menu__sub truncate">{workspace?.path ?? ""}</span>
              </span>
            </div>
            <div className="menu__sep" />
            <div className="menu__label">Sessions</div>
            {sessions.length === 0 ? (
              <div className="menu__item" aria-disabled="true">
                <span className="menu__sub">No sessions yet</span>
              </div>
            ) : (
              sessions.slice(0, 8).map((session) => (
                <button
                  key={session.id}
                  type="button"
                  role="menuitem"
                  className={`menu__item${session.id === view.activeSessionId ? " is-selected" : ""}`}
                  onClick={() => {
                    setSwitcherOpen(false);
                    actions.selectSession(session.id);
                  }}
                >
                  <span className="truncate">{session.title}</span>
                  <span className="menu__sub">{statusLabel(session.status)}</span>
                </button>
              ))
            )}
            <div className="menu__sep" />
            <button
              type="button"
              role="menuitem"
              className="menu__item"
              onClick={() => {
                setSwitcherOpen(false);
                actions.newSession();
              }}
            >
              <span className="row">
                <svg className="icon icon--md" aria-hidden="true">
                  <use href="#i-plus" />
                </svg>
                New session
              </span>
            </button>
          </div>
        ) : null}
      </div>

      <span className="titlebar__divider" aria-hidden="true" />

      <nav className="titlebar__nav" aria-label="Workspace">
        {NAV_ITEMS.map((item) => (
          <button
            key={item.page}
            type="button"
            className={`chip${page === item.page ? " is-active" : ""}`}
            aria-current={page === item.page ? "page" : undefined}
            onClick={() => onWorkspacePage(item.page)}
          >
            <svg className="icon" aria-hidden="true">
              <use href={`#${item.icon}`} />
            </svg>
            <span className="chip__label">{item.label}</span>
          </button>
        ))}
      </nav>

      <div className="titlebar__actions">
        <button
          type="button"
          className="chip"
          aria-label={`Fleet activity: ${activeCount} active of ${sessions.length} sessions`}
          onClick={() => onWorkspacePage("runs")}
        >
          <span className="fleet-dots" aria-hidden="true">
            {Array.from({ length: 6 }, (_, index) => {
              const session = fleet[index];
              const state = session ? (session.status === "running" ? "is-running" : session.status === "waiting" ? "is-waiting" : session.status === "error" ? "is-error" : "") : "";
              return <i key={index} className={state} />;
            })}
          </span>
          <span className="chip__label">{activeCount} active</span>
        </button>

        <button
          type="button"
          className="drawer-toggle"
          aria-expanded={inspectorOpen}
          aria-label="Toggle run inspector"
          onClick={onToggleInspector}
        >
          <svg className="icon icon--md" aria-hidden="true">
            <use href="#i-layers" />
          </svg>
          <span>Inspector</span>
          {view.projection ? <time>{view.projection.turnCount} turns</time> : null}
        </button>

        <button type="button" className="find" aria-label="Find or run a command" onClick={onOpenPalette}>
          <svg className="icon" aria-hidden="true">
            <use href="#i-search" />
          </svg>
          <span>Find</span>
          <kbd>
            <svg className="icon" aria-hidden="true">
              <use href="#i-command" />
            </svg>
            K
          </kbd>
        </button>
      </div>
    </header>
  );
}
