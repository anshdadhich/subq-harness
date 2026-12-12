import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { motion } from "motion/react";
import type { SessionSummary, WorkspacePage, ViewProps } from "../lib/contracts";
import * as api from "../lib/api";
import { FolderPicker } from "./FolderPicker";
import { UpdateCard } from "./UpdateCard";
import "../styles/sidebar.css";

export interface SidebarProps extends ViewProps {
  onPage(page: WorkspacePage): void;
  onOpenPalette(): void;
  onClose?(): void;
}

type ConfirmTarget =
  | { kind: "session"; id: string; title: string }
  | { kind: "workspace"; cwd: string; name: string; count: number };

type SortMode = "recent" | "name" | "custom";

const SESSION_PAGE_SIZE = 10;
const PROJECT_ORDER_KEY = "subq:project-order";

function readProjectOrder(): string[] {
  try {
    const raw = window.localStorage.getItem(PROJECT_ORDER_KEY);
    if (!raw) return [];
    const value = JSON.parse(raw) as unknown;
    return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
  } catch {
    return [];
  }
}

function writeProjectOrder(order: string[]): void {
  try {
    window.localStorage.setItem(PROJECT_ORDER_KEY, JSON.stringify(order));
  } catch {
    return;
  }
}

export function Sidebar({ view, actions, onPage, onOpenPalette, onClose }: SidebarProps) {
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [bellOpen, setBellOpen] = useState(false);
  const [projectsMenuOpen, setProjectsMenuOpen] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(() => {
    const initial = view.workspace?.workspace?.path;
    return initial ? new Set([initial]) : new Set();
  });
  const [showAll, setShowAll] = useState(false);
  const [showArchived, setShowArchived] = useState(false);
  const [sortMode, setSortMode] = useState<SortMode>("recent");
  const [projectOrder, setProjectOrder] = useState<string[]>(readProjectOrder);
  const [draggingProject, setDraggingProject] = useState<string | undefined>(undefined);
  const [dropTarget, setDropTarget] = useState<{ cwd: string; after: boolean } | undefined>(undefined);
  const [confirm, setConfirm] = useState<ConfirmTarget | undefined>(undefined);
  const [deleting, setDeleting] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [wsAnchor, setWsAnchor] = useState<{ top: number; left: number } | undefined>(undefined);
  const [bellAnchor, setBellAnchor] = useState<{ top: number; left: number } | undefined>(undefined);
  const [projectsAnchor, setProjectsAnchor] = useState<{ top: number; left: number } | undefined>(undefined);
  const switcherRef = useRef<HTMLDivElement | null>(null);
  const bellRef = useRef<HTMLDivElement | null>(null);
  const projectsRef = useRef<HTMLButtonElement | null>(null);
  const lastActiveRef = useRef<string | undefined>(undefined);
  const deletingRef = useRef(false);

  const workspace = view.workspace?.workspace;
  const sessions = view.sessions.filter(
    (session) => (showArchived || !session.archived) && !session.parentSessionId,
  );
  const activeCwd = view.activeSessionId
    ? sessions.find((session) => session.id === view.activeSessionId)?.cwd
    : undefined;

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
        createdAt: items.reduce((earliest, session) => Math.min(earliest, session.createdAt), Number.POSITIVE_INFINITY),
        sessions: items.sort((a, b) => (sortMode === "name" ? a.title.localeCompare(b.title) : b.createdAt - a.createdAt)),
      }))
      .sort((a, b) => {
        if (sortMode === "name") return a.name.localeCompare(b.name);
        if (sortMode === "custom") {
          const aIndex = projectOrder.indexOf(a.cwd);
          const bIndex = projectOrder.indexOf(b.cwd);
          if (aIndex !== -1 || bIndex !== -1) {
            if (aIndex === -1) return 1;
            if (bIndex === -1) return -1;
            return aIndex - bIndex;
          }
        }
        return b.createdAt - a.createdAt;
      });
  }, [sessions, sortMode, projectOrder]);

  useEffect(() => {
    if (!workspace?.path) return;
    setExpanded((prev) => (prev.has(workspace.path) ? prev : new Set([...prev, workspace.path])));
  }, [workspace?.path]);

  useEffect(() => {
    const activeId = view.activeSessionId;
    if (!activeId || lastActiveRef.current === activeId) return;
    lastActiveRef.current = activeId;
    const active = sessions.find((session) => session.id === activeId);
    if (!active) return;
    setExpanded((prev) => (prev.has(active.cwd) ? prev : new Set([...prev, active.cwd])));
  }, [view.activeSessionId, sessions]);

  useEffect(() => {
    const onNewProject = (): void => setPickerOpen(true);
    window.addEventListener("subq:new-project", onNewProject);
    return () => window.removeEventListener("subq:new-project", onNewProject);
  }, []);

  const openProjectFolder = (): void => {
    const nativePick = window.subq?.pickFolder;
    if (nativePick) {
      void nativePick().then((folder) => {
        if (folder) actions.newSession(folder);
      });
      return;
    }
    void api.pickFolder().then((result) => {
      if (!result.ok) {
        setPickerOpen(true);
        return;
      }
      if (result.data?.path) actions.newSession(result.data.path);
    });
  };

  const reorderProject = (source: string, target: string, after: boolean): void => {
    const current = folders.map((folder) => folder.cwd);
    const next = current.filter((cwd) => cwd !== source);
    const index = next.indexOf(target);
    if (index < 0) return;
    next.splice(after ? index + 1 : index, 0, source);
    setProjectOrder(next);
    writeProjectOrder(next);
    setSortMode("custom");
  };

  useEffect(() => {
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target as Node;
      const insideMenu = (selector: string): boolean => target instanceof Element && target.closest(selector) !== null;
      if (switcherRef.current && !switcherRef.current.contains(target) && !insideMenu(".ws-menu")) setSwitcherOpen(false);
      if (bellRef.current && !bellRef.current.contains(target) && !insideMenu(".bell-menu")) setBellOpen(false);
      if (projectsRef.current && !projectsRef.current.contains(target) && !insideMenu(".projects-menu")) setProjectsMenuOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        setSwitcherOpen(false);
        setBellOpen(false);
        setProjectsMenuOpen(false);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  const dropBelow = (element: HTMLElement, width: number, align: "left" | "right" = "left"): { top: number; left: number } => {
    const rect = element.getBoundingClientRect();
    const left = align === "left" ? rect.left : rect.right - width;
    return {
      top: Math.min(rect.bottom + 6, window.innerHeight - 60),
      left: Math.max(8, Math.min(left, window.innerWidth - width - 8)),
    };
  };

  const toggleFolder = (cwd: string): void => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(cwd)) next.delete(cwd);
      else next.add(cwd);
      return next;
    });
  };

  const selectSession = (id: string): void => {
    actions.selectSession(id);
    onClose?.();
  };

  const performDelete = async (): Promise<void> => {
    if (!confirm || deletingRef.current) return;
    deletingRef.current = true;
    setDeleting(true);
    try {
      if (confirm.kind === "session") {
        const result = await api.deleteSession(confirm.id);
        if (!result.ok) {
          actions.toast(result.error ?? "Failed to delete session");
          return;
        }
        if (!result.data?.deleted) {
          actions.toast("This session is still running. Stop it, then delete it.");
          return;
        }
        actions.toast("Session deleted");
        const wasActive = view.activeSessionId === confirm.id;
        await actions.refresh();
        if (wasActive) actions.newSession();
      } else {
        const result = await api.deleteWorkspace(confirm.cwd);
        if (!result.ok) {
          actions.toast(result.error ?? "Failed to delete workspace");
          return;
        }
        actions.toast(`Workspace deleted (${result.data?.deleted ?? 0} sessions)`);
        const activeInWorkspace = view.sessions.find((session) => session.id === view.activeSessionId)?.cwd === confirm.cwd;
        await actions.refresh();
        if (activeInWorkspace) actions.newSession();
      }
      setConfirm(undefined);
    } finally {
      deletingRef.current = false;
      setDeleting(false);
    }
  };

  const visibleFolders = showAll ? folders : folders.slice(0, 8);
  const recent = sessions.slice(0, 5);

  const wsMenu = switcherOpen && wsAnchor
    ? createPortal(
        <div className="menu ws-menu" role="menu" aria-label="Workspace" style={{ position: "fixed", top: wsAnchor.top, left: wsAnchor.left }}>
          <div className="menu__label">Workspace</div>
          <div className="menu__item ws-menu__info">
            <span className="stack" style={{ gap: 2, minWidth: 0 }}>
              <b>{workspace?.name ?? "Workspace"}</b>
              <span className="menu__sub truncate">{workspace?.path ?? ""}</span>
            </span>
          </div>
          <div className="menu__sep" />
          <button type="button" role="menuitem" className="menu__item" onClick={() => { setSwitcherOpen(false); actions.newSession(); }}>
            <span className="row"><Icon name="i-plus" />New session</span>
          </button>
          <button type="button" role="menuitem" className="menu__item" onClick={() => { setSwitcherOpen(false); onOpenPalette(); }}>
            <span className="row"><Icon name="i-search" />Find or run a command</span>
          </button>
          <button type="button" role="menuitem" className="menu__item" onClick={() => { setSwitcherOpen(false); onPage("runs"); }}>
            <span className="row"><Icon name="i-clock" />All runs</span>
          </button>
        </div>,
        document.body,
      )
    : null;

  const bellMenu = bellOpen && bellAnchor
    ? createPortal(
        <div className="menu bell-menu" role="menu" aria-label="Recent activity" style={{ position: "fixed", top: bellAnchor.top, left: bellAnchor.left }}>
          <div className="menu__label">Recent activity</div>
          {recent.length === 0 ? (
            <div className="menu__item" aria-disabled="true"><span className="menu__sub">Nothing yet</span></div>
          ) : (
            recent.map((session) => (
              <button key={session.id} type="button" role="menuitem" className="menu__item" onClick={() => { setBellOpen(false); selectSession(session.id); }}>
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
        </div>,
        document.body,
      )
    : null;

  const projectsMenu = projectsMenuOpen && projectsAnchor
    ? createPortal(
        <div className="menu projects-menu" role="menu" aria-label="Project list options" style={{ position: "fixed", top: projectsAnchor.top, left: projectsAnchor.left }}>
          <button type="button" role="menuitem" className="menu__item" onClick={() => { setProjectsMenuOpen(false); setPickerOpen(true); }}>
            <span className="row"><Icon name="i-plus" />New project folder</span>
          </button>
          <div className="menu__sep" />
          <div className="menu__label">Sort</div>
          {(["recent", "name"] as const).map((mode) => (
            <button key={mode} type="button" role="menuitemradio" aria-checked={sortMode === mode} className={`menu__item${sortMode === mode ? " is-selected" : ""}`} onClick={() => setSortMode(mode)}>
              {mode === "recent" ? "Recent first" : "Name (A to Z)"}
            </button>
          ))}
          {projectOrder.length > 0 ? (
            <button type="button" role="menuitemradio" aria-checked={sortMode === "custom"} className={`menu__item${sortMode === "custom" ? " is-selected" : ""}`} onClick={() => setSortMode("custom")}>
              Custom order
            </button>
          ) : null}
          <div className="menu__sep" />
          <button type="button" role="menuitemcheckbox" aria-checked={showArchived} className="menu__item" onClick={() => setShowArchived((prev) => !prev)}>
            Show archived
            <span className="menu__sub">{showArchived ? "on" : "off"}</span>
          </button>
          <button type="button" role="menuitem" className="menu__item" onClick={() => setExpanded(new Set())}>
            Collapse all
          </button>
          <button type="button" role="menuitem" className="menu__item" onClick={() => setExpanded(new Set(folders.map((folder) => folder.cwd)))}>
            Expand all
          </button>
        </div>,
        document.body,
      )
    : null;

  return (
    <>
      <motion.aside
        className="left-dock"
        aria-label="Projects and sessions"
        initial={{ opacity: 0, x: -8 }}
        animate={{ opacity: 1, x: 0 }}
        transition={{ duration: 0.16, ease: [0.3, 0.7, 0.2, 1] }}
      >
        <div className="sidebar">
          <header className="sidebar__head">
            <div className="ws-switcher" ref={switcherRef}>
              <button
                type="button"
                className="ws-btn"
                aria-haspopup="menu"
                aria-expanded={switcherOpen}
                onClick={(event) => {
                  setWsAnchor(dropBelow(event.currentTarget, 272));
                  setSwitcherOpen((prev) => !prev);
                }}
              >
                <span className="ws-btn__mark" aria-hidden="true">
                  <img className="brand-logo" src="/brand/subq-symbol.svg" alt="" width={20} height={20} />
                </span>
                <span className="ws-btn__name truncate">{workspace?.name ?? "subq"}</span>
                <svg className="icon icon--sm" aria-hidden="true">
                  <use href="#i-down" />
                </svg>
              </button>
            </div>

            <div className="sidebar__head-actions">
              <div className="bell-wrap" ref={bellRef}>
                <button
                  type="button"
                  className="btn btn--ghost btn--icon btn--sm"
                  aria-label="Notifications"
                  aria-haspopup="menu"
                  aria-expanded={bellOpen}
                  onClick={(event) => {
                    setBellAnchor(dropBelow(event.currentTarget, 284, "right"));
                    setBellOpen((prev) => !prev);
                  }}
                >
                  <Icon name="i-bell" />
                  {recent.some((session) => session.status === "waiting" || session.status === "error") ? <span className="bell-dot" aria-hidden="true" /> : null}
                </button>
              </div>
              <button type="button" className="btn btn--ghost btn--icon btn--sm" aria-label="Search" onClick={onOpenPalette}>
                <Icon name="i-search" />
              </button>
            </div>
          </header>

          <div className="projects-head">
            <span className="projects-head__title">Projects</span>
            <span className="projects-head__actions">
              <button
                type="button"
                className="projects-head__add"
                aria-label="Add project folder"
                title="Add project folder"
                onClick={openProjectFolder}
              >
                <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
                  <path d="M2.2 4.7c0-.66.54-1.2 1.2-1.2h2.5c.3 0 .6.12.82.33l.86.84H12.6c.66 0 1.2.54 1.2 1.2v5.43c0 .66-.54 1.2-1.2 1.2H3.4c-.66 0-1.2-.54-1.2-1.2V4.7Z" />
                  <path d="M8 6.4v4.2M5.9 8.5h4.2" />
                </svg>
              </button>
              <button
                type="button"
                ref={projectsRef}
                className="projects-head__menu"
                aria-label="Project list options"
                aria-haspopup="menu"
                aria-expanded={projectsMenuOpen}
                onClick={(event) => {
                  setProjectsAnchor(dropBelow(event.currentTarget, 224));
                  setProjectsMenuOpen((prev) => !prev);
                }}
              >
                <Icon name="i-down" />
              </button>
            </span>
          </div>

          <div className="sidebar__scroll">
            <ul className="project-tree">
              {visibleFolders.map((folder) => {
                const isOpen = expanded.has(folder.cwd);
                const visible = showAll ? folder.sessions : folder.sessions.slice(0, SESSION_PAGE_SIZE);
                const hidden = folder.sessions.length - visible.length;
                return (
                  <li key={folder.cwd} className={`project${draggingProject === folder.cwd ? " is-dragging" : ""}`}>
                    <div
                      className={`project-row-wrap${dropTarget?.cwd === folder.cwd ? (dropTarget.after ? " is-drop-after" : " is-drop-before") : ""}`}
                      draggable
                      onDragStart={(event) => {
                        event.dataTransfer.effectAllowed = "move";
                        event.dataTransfer.setData("text/plain", folder.cwd);
                        setDraggingProject(folder.cwd);
                      }}
                      onDragEnd={() => {
                        setDraggingProject(undefined);
                        setDropTarget(undefined);
                      }}
                      onDragOver={(event) => {
                        if (!draggingProject || draggingProject === folder.cwd) return;
                        event.preventDefault();
                        event.dataTransfer.dropEffect = "move";
                        const rect = event.currentTarget.getBoundingClientRect();
                        const after = event.clientY > rect.top + rect.height / 2;
                        setDropTarget((prev) =>
                          prev && prev.cwd === folder.cwd && prev.after === after ? prev : { cwd: folder.cwd, after },
                        );
                      }}
                      onDrop={(event) => {
                        event.preventDefault();
                        if (draggingProject && draggingProject !== folder.cwd) {
                          reorderProject(draggingProject, folder.cwd, dropTarget?.after ?? false);
                        }
                        setDraggingProject(undefined);
                        setDropTarget(undefined);
                      }}
                    >
                      <button
                        type="button"
                        className={`project__row${folder.cwd === (activeCwd ?? workspace?.path) ? " is-current" : ""}`}
                        aria-expanded={isOpen}
                        onClick={() => toggleFolder(folder.cwd)}
                        data-tip={folder.cwd}
                      >
                        <svg className={`icon icon--sm project__chev${isOpen ? " is-open" : ""}`} aria-hidden="true">
                          <use href="#i-chevron" />
                        </svg>
                        <Icon name="i-folder" />
                        <span className="project__name">{folder.name}</span>
                        <span className="project__count">({folder.sessions.length})</span>
                      </button>
                      <button
                        type="button"
                        className="row-action row-action--add"
                        aria-label={`New session in ${folder.name}`}
                        title="New session"
                        onClick={() => actions.newSession(folder.cwd)}
                      >
                        <Icon name="i-plus" />
                      </button>
                      <button
                        type="button"
                        className="row-action"
                        aria-label={`Delete workspace ${folder.name}`}
                        title="Delete workspace"
                        onClick={() => setConfirm({ kind: "workspace", cwd: folder.cwd, name: folder.name, count: folder.sessions.length })}
                      >
                        <Icon name="i-x" />
                      </button>
                    </div>
                    {isOpen ? (
                      <ul className="session-tree">
                        {visible.map((session) => (
                          <li key={session.id} className="session-item">
                            <button
                              type="button"
                              className={`session${session.id === view.activeSessionId ? " is-active" : ""}${session.cwd !== workspace?.path ? " is-foreign" : ""}${session.archived ? " is-archived" : ""}`}
                              onClick={() => selectSession(session.id)}
                              data-tip={session.cwd !== workspace?.path ? `Belongs to ${session.cwd}` : session.title}
                            >
                              {session.status !== "idle" ? <span className={`dot dot--${session.status}`} aria-hidden="true" /> : null}
                              <span className="session__title">{session.title}</span>
                            </button>
                            <button
                              type="button"
                              className="row-action"
                              aria-label={`Delete session ${session.title}`}
                              title="Delete session"
                              onClick={() => setConfirm({ kind: "session", id: session.id, title: session.title })}
                            >
                              <Icon name="i-x" />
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
            {!showAll && folders.length > 8 ? (
              <button type="button" className="show-more" onClick={() => setShowAll(true)}>
                Show more
              </button>
            ) : null}
            {folders.length === 0 ? <div className="sidebar__empty">No sessions yet</div> : null}
          </div>
          <UpdateCard />
        </div>
      </motion.aside>

      {wsMenu}
      {bellMenu}
      {projectsMenu}

      {pickerOpen
        ? createPortal(
            <FolderPicker
              initialPath={workspace?.path}
              onClose={() => setPickerOpen(false)}
              onSelect={(folder) => {
                setPickerOpen(false);
                actions.newSession(folder);
              }}
            />,
            document.body,
          )
        : null}

      {confirm ? (
        <div className="backdrop" role="presentation" onClick={() => setConfirm(undefined)}>
          <div
            className="dialog dialog--sm"
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="confirm-title"
            onClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
              if (event.key === "Escape") setConfirm(undefined);
            }}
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
              <button type="button" className="btn btn--ghost" autoFocus onClick={() => setConfirm(undefined)}>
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

function Icon({ name }: { name: string }) {
  return (
    <svg className="icon" aria-hidden="true">
      <use href={`#${name}`} />
    </svg>
  );
}

function folderName(cwd: string): string {
  const parts = cwd.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? cwd;
}
