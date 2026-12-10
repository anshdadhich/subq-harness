import { useEffect, useMemo, useRef, useState } from "react";
import { motion } from "motion/react";
import type { SessionSummary, SheetSection, ViewProps, WorkspacePage } from "../lib/contracts";
import * as api from "../lib/api";
import "../styles/sidebar.css";

export interface SidebarProps extends ViewProps {
  page: WorkspacePage;
  onPage(page: WorkspacePage): void;
  section: SheetSection;
  onSection(section: SheetSection): void;
  onOpenPalette(): void;
  onToggleInspector(): void;
  inspectorOpen: boolean;
  onClose?(): void;
}

type ConfirmTarget =
  | { kind: "session"; id: string; title: string }
  | { kind: "workspace"; cwd: string; name: string; count: number };

const RAIL: { page: WorkspacePage; label: string; icon: string }[] = [
  { page: "agents", label: "Agents", icon: "i-agents" },
  { page: "runs", label: "Runs", icon: "i-runs" },
  { page: "tools", label: "Tools", icon: "i-tools" },
  { page: "memory", label: "Memory", icon: "i-memory" },
];

const SESSION_PAGE_SIZE = 8;
const FOLDER_PAGE_SIZE = 6;

export function Sidebar({ view, actions, page, onPage, onOpenPalette, onToggleInspector, inspectorOpen, onClose }: SidebarProps) {
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [bellOpen, setBellOpen] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [showAll, setShowAll] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmTarget | undefined>(undefined);
  const [deleting, setDeleting] = useState(false);
  const [theme, setTheme] = useState<"light" | "dark">(() =>
    (document.documentElement.dataset.theme as "light" | "dark" | undefined) ?? "light",
  );
  const switcherRef = useRef<HTMLDivElement | null>(null);
  const bellRef = useRef<HTMLDivElement | null>(null);

  const workspace = view.workspace?.workspace;
  const sessions = view.sessions.filter((session) => !session.archived);

  const folders = useMemo(() => {
    const map = new Map<string, SessionSummary[]>();
    for (const session of sessions) {
      const list = map.get(session.cwd) ?? [];
      list.push(session);
      map.set(session.cwd, list);
    }
    return [...map.entries()]
      .map(([cwd, items]) => ({
        cwd,
        name: folderName(cwd),
        sessions: items.sort((a, b) => b.createdAt - a.createdAt),
      }))
      .sort((a, b) => {
        const current = workspace?.path;
        if (a.cwd === current) return -1;
        if (b.cwd === current) return 1;
        return (b.sessions[0]?.createdAt ?? 0) - (a.sessions[0]?.createdAt ?? 0);
      });
  }, [sessions, workspace?.path]);

  useEffect(() => {
    if (!workspace?.path) return;
    setExpanded((prev) => (prev.has(workspace.path) ? prev : new Set([...prev, workspace.path])));
  }, [workspace?.path]);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Node;
      if (switcherRef.current && !switcherRef.current.contains(target)) setSwitcherOpen(false);
      if (bellRef.current && !bellRef.current.contains(target)) setBellOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        setSwitcherOpen(false);
        setBellOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  const toggleFolder = (cwd: string): void => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(cwd)) next.delete(cwd);
      else next.add(cwd);
      return next;
    });
  };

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

  const selectSession = (id: string): void => {
    actions.selectSession(id);
    onClose?.();
  };

  const performDelete = async (): Promise<void> => {
    if (!confirm || deleting) return;
    setDeleting(true);
    try {
      if (confirm.kind === "session") {
        const result = await api.deleteSession(confirm.id);
        if (!result.ok) {
          actions.toast(result.error ?? "Failed to delete session");
          return;
        }
        actions.toast("Session deleted");
        if (view.activeSessionId === confirm.id) actions.newSession();
        else await actions.refresh();
      } else {
        const result = await api.deleteWorkspace(confirm.cwd);
        if (!result.ok) {
          actions.toast(result.error ?? "Failed to delete workspace");
          return;
        }
        actions.toast(`Workspace deleted (${result.data?.deleted ?? 0} sessions)`);
        const activeInWorkspace = view.sessions.find((session) => session.id === view.activeSessionId)?.cwd === confirm.cwd;
        if (activeInWorkspace) actions.newSession();
        else await actions.refresh();
      }
      setConfirm(undefined);
    } finally {
      setDeleting(false);
    }
  };

  const visibleFolders = showAll ? folders : folders.slice(0, FOLDER_PAGE_SIZE);
  const recent = sessions.slice(0, 5);

  return (
    <>
      <motion.aside
        className="left-dock"
        aria-label="Projects and sessions"
        initial={{ opacity: 0, x: -8 }}
        animate={{ opacity: 1, x: 0 }}
        transition={{ duration: 0.16, ease: [0.3, 0.7, 0.2, 1] }}
      >
        <nav className="rail" aria-label="Primary">
          <button type="button" className="rail__btn rail__brand" aria-label="SubQ home" onClick={() => onPage("agents")}>
            <img className="brand-logo" src="/subq-logo.png" alt="" width={22} height={22} />
          </button>
          <span className="rail__divider" aria-hidden="true" />
          <div className="rail__group">
            {RAIL.map((item) => (
              <button
                key={item.page}
                type="button"
                className={`rail__btn${page === item.page ? " is-active" : ""}`}
                aria-label={item.label}
                aria-current={page === item.page ? "page" : undefined}
                data-tip={item.label}
                onClick={() => onPage(item.page)}
              >
                <svg className="icon" aria-hidden="true">
                  <use href={`#${item.icon}`} />
                </svg>
              </button>
            ))}
          </div>
          <div className="rail__group rail__group--end">
            <button type="button" className="rail__btn" aria-label="Search or run a command" data-tip="Find Ctrl+K" onClick={onOpenPalette}>
              <svg className="icon" aria-hidden="true">
                <use href="#i-search" />
              </svg>
            </button>
            <button
              type="button"
              className={`rail__btn${inspectorOpen ? " is-active" : ""}`}
              aria-label="Toggle inspector"
              aria-pressed={inspectorOpen}
              data-tip="Inspector Ctrl+B"
              onClick={onToggleInspector}
            >
              <svg className="icon" aria-hidden="true">
                <use href="#i-panel-right" />
              </svg>
            </button>
            <button type="button" className="rail__btn" aria-label="Toggle theme" data-tip="Theme" onClick={toggleTheme}>
              <svg className="icon" aria-hidden="true">
                <use href={theme === "light" ? "#i-moon" : "#i-sun"} />
              </svg>
            </button>
          </div>
        </nav>

        <div className="sidebar">
          <header className="sidebar__head">
            <div className="ws-switcher" ref={switcherRef}>
              <button
                type="button"
                className="ws-btn"
                aria-haspopup="menu"
                aria-expanded={switcherOpen}
                onClick={() => setSwitcherOpen((prev) => !prev)}
              >
                <span className="ws-btn__mark" aria-hidden="true">
                  <img className="brand-logo" src="/subq-logo.png" alt="" width={20} height={20} />
                </span>
                <span className="ws-btn__name truncate">{workspace?.name ?? "subq"}</span>
                <svg className="icon icon--sm" aria-hidden="true">
                  <use href="#i-down" />
                </svg>
              </button>
              {switcherOpen ? (
                <div className="menu ws-menu" role="menu" aria-label="Workspace">
                  <div className="menu__label">Workspace</div>
                  <div className="menu__item ws-menu__info">
                    <span className="stack" style={{ gap: 2, minWidth: 0 }}>
                      <b>{workspace?.name ?? "Workspace"}</b>
                      <span className="menu__sub truncate">{workspace?.path ?? ""}</span>
                    </span>
                  </div>
                  <div className="menu__sep" />
                  <button type="button" role="menuitem" className="menu__item" onClick={() => { setSwitcherOpen(false); actions.newSession(); }}>
                    <span className="row"><svg className="icon icon--md" aria-hidden="true"><use href="#i-plus" /></svg>New session</span>
                  </button>
                  <button type="button" role="menuitem" className="menu__item" onClick={() => { setSwitcherOpen(false); onOpenPalette(); }}>
                    <span className="row"><svg className="icon icon--md" aria-hidden="true"><use href="#i-search" /></svg>Find or run a command</span>
                  </button>
                  <button type="button" role="menuitem" className="menu__item" onClick={() => { setSwitcherOpen(false); onPage("runs"); }}>
                    <span className="row"><svg className="icon icon--md" aria-hidden="true"><use href="#i-clock" /></svg>All runs</span>
                  </button>
                </div>
              ) : null}
            </div>

            <div className="sidebar__head-actions">
              <div className="bell-wrap" ref={bellRef}>
                <button
                  type="button"
                  className="btn btn--ghost btn--icon btn--sm"
                  aria-label="Notifications"
                  aria-haspopup="menu"
                  aria-expanded={bellOpen}
                  onClick={() => setBellOpen((prev) => !prev)}
                >
                  <svg className="icon" aria-hidden="true">
                    <use href="#i-bell" />
                  </svg>
                  {recent.some((session) => session.status === "waiting" || session.status === "error") ? <span className="bell-dot" aria-hidden="true" /> : null}
                </button>
                {bellOpen ? (
                  <div className="menu bell-menu" role="menu" aria-label="Recent activity">
                    <div className="menu__label">Recent activity</div>
                    {recent.length === 0 ? (
                      <div className="menu__item" aria-disabled="true"><span className="menu__sub">Nothing yet</span></div>
                    ) : (
                      recent.map((session) => (
                        <button
                          key={session.id}
                          type="button"
                          role="menuitem"
                          className="menu__item"
                          onClick={() => { setBellOpen(false); selectSession(session.id); }}
                        >
                          <span className="notification">
                            <span className="notification__title truncate">{session.title}</span>
                            <span className="notification__preview truncate">
                              {session.status === "running" ? "Running now" : session.status === "waiting" ? "Waiting on you" : session.status === "error" ? "Last run failed" : `${session.turnCount} turns · ${session.model}`}
                            </span>
                          </span>
                          <span className={`dot dot--${session.status}`} />
                        </button>
                      ))
                    )}
                    <div className="menu__sep" />
                    <button type="button" role="menuitem" className="menu__item" onClick={() => { setBellOpen(false); onPage("runs"); }}>
                      <span className="row">View all runs</span>
                    </button>
                  </div>
                ) : null}
              </div>
              <button type="button" className="btn btn--ghost btn--icon btn--sm" aria-label="Search" onClick={onOpenPalette}>
                <svg className="icon" aria-hidden="true">
                  <use href="#i-search" />
                </svg>
              </button>
            </div>
          </header>

          <button type="button" className="new-chat" onClick={() => actions.newSession()}>
            <svg className="icon" aria-hidden="true">
              <use href="#i-plus" />
            </svg>
            <span>New chat</span>
            <kbd>Ctrl N</kbd>
          </button>

          <div className="sidebar__scroll">
            <div className="sidebar__label">
              Projects
              <span className="sidebar__label-count">{folders.length}</span>
            </div>
            <ul className="project-tree">
              {visibleFolders.map((folder) => {
                const isOpen = expanded.has(folder.cwd);
                const visible = showAll ? folder.sessions : folder.sessions.slice(0, SESSION_PAGE_SIZE);
                const hidden = folder.sessions.length - visible.length;
                return (
                  <li key={folder.cwd} className="project">
                    <div className="project-row-wrap">
                      <button
                        type="button"
                        className={`project__row${folder.cwd === workspace?.path ? " is-current" : ""}`}
                        aria-expanded={isOpen}
                        onClick={() => toggleFolder(folder.cwd)}
                        title={folder.cwd}
                      >
                        <svg className={`icon icon--sm project__chev${isOpen ? " is-open" : ""}`} aria-hidden="true">
                          <use href="#i-chevron" />
                        </svg>
                        <svg className="icon icon--sm" aria-hidden="true">
                          <use href="#i-folder" />
                        </svg>
                        <span className="project__name">{folder.name}</span>
                        <span className="project__count">{folder.sessions.length}</span>
                      </button>
                      <button
                        type="button"
                        className="row-action"
                        aria-label={`Delete workspace ${folder.name}`}
                        title="Delete workspace"
                        onClick={() => setConfirm({ kind: "workspace", cwd: folder.cwd, name: folder.name, count: folder.sessions.length })}
                      >
                        <svg className="icon icon--sm" aria-hidden="true">
                          <use href="#i-x" />
                        </svg>
                      </button>
                    </div>
                    {isOpen ? (
                      <ul className="session-tree">
                        {visible.map((session) => (
                          <li key={session.id} className="session-item">
                            <button
                              type="button"
                              className={`session${session.id === view.activeSessionId ? " is-active" : ""}${session.cwd !== workspace?.path ? " is-foreign" : ""}`}
                              onClick={() => selectSession(session.id)}
                              title={session.cwd !== workspace?.path ? `Belongs to ${session.cwd}` : session.title}
                            >
                              <span className={`dot dot--${session.status}`} aria-hidden="true" />
                              <span className="session__title">{session.title}</span>
                              <time className="session__when">{relativeTime(session.createdAt)}</time>
                            </button>
                            <button
                              type="button"
                              className="row-action"
                              aria-label={`Delete session ${session.title}`}
                              title="Delete session"
                              onClick={() => setConfirm({ kind: "session", id: session.id, title: session.title })}
                            >
                              <svg className="icon icon--sm" aria-hidden="true">
                                <use href="#i-x" />
                              </svg>
                            </button>
                          </li>
                        ))}
                        {hidden > 0 ? (
                          <li>
                            <button type="button" className="session session--more" onClick={() => setShowAll(true)}>
                              +{hidden} more
                            </button>
                          </li>
                        ) : null}
                      </ul>
                    ) : null}
                  </li>
                );
              })}
            </ul>
            {!showAll && folders.length > FOLDER_PAGE_SIZE ? (
              <button type="button" className="show-more" onClick={() => setShowAll(true)}>
                Show more
              </button>
            ) : null}
            {folders.length === 0 ? <div className="sidebar__empty">No sessions yet</div> : null}
          </div>

          <footer className="sidebar__foot">
            <span className="sandbox">
              <span className="dot dot--ok" aria-hidden="true" />
              local
            </span>
            <span className="sidebar__path truncate" title={workspace?.path ?? ""}>{shortPath(workspace?.path ?? "")}</span>
          </footer>
        </div>
      </motion.aside>

      {confirm ? (
        <div className="backdrop" role="presentation" onClick={() => setConfirm(undefined)}>
          <div
            className="dialog dialog--sm"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="confirm-title"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="dialog__header">
              <h2 className="dialog__title" id="confirm-title">
                Delete {confirm.kind === "session" ? "session" : "workspace"}?
              </h2>
            </div>
            <div className="dialog__body">
              {confirm.kind === "session" ? (
                <p>
                  <b>{confirm.title}</b> and its full transcript will be removed from disk. This cannot be undone.
                </p>
              ) : (
                <p>
                  <b>{confirm.name}</b> and all {confirm.count} of its sessions will be removed from disk. This cannot be undone.
                </p>
              )}
            </div>
            <div className="dialog__footer">
              <button type="button" className="btn btn--ghost" onClick={() => setConfirm(undefined)}>
                Cancel
              </button>
              <button type="button" className="btn btn--danger" disabled={deleting} onClick={() => void performDelete()}>
                {deleting ? "Deleting…" : "Delete"}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}

function folderName(cwd: string): string {
  const parts = cwd.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? cwd;
}

function shortPath(value: string): string {
  if (!value) return "";
  const parts = value.split(/[\\/]/).filter(Boolean);
  return parts.length <= 2 ? value : `…/${parts.slice(-2).join("/")}`;
}

export function relativeTime(ts: number): string {
  const diff = Date.now() - ts;
  if (diff < 60_000) return "now";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h`;
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)}d`;
  return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}
