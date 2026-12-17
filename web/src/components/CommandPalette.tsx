import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type { AppActions, AppView, SheetSection, WorkspacePage } from "../lib/contracts";
import { listModels } from "../lib/api";

export interface CommandPaletteProps {
  open: boolean;
  onClose(): void;
  view: AppView;
  actions: AppActions;
  section: SheetSection;
  onSection(section: SheetSection): void;
  onWorkspacePage(page: WorkspacePage): void;
  onToggleInspector(): void;
}

interface Command {
  id: string;
  group: string;
  label: string;
  hint?: string;
  icon?: string;
  keywords?: string;
  run(): void;
}

const TABS: [SheetSection, string][] = [
  ["chat", "Chat"],
  ["tasks", "Tasks"],
  ["artifacts", "Artifacts"],
  ["traces", "Traces"],
];

const PAGES: [WorkspacePage, string][] = [
  ["agents", "Agents"],
  ["runs", "Runs"],
  ["tools", "Tools"],
  ["memory", "Memory"],
];

function toggleTheme(): void {
  const root = document.documentElement;
  const current =
    root.dataset.theme === "dark"
      ? "dark"
      : root.dataset.theme === "light"
        ? "light"
        : window.matchMedia("(prefers-color-scheme: dark)").matches
          ? "dark"
          : "light";
  const next = current === "dark" ? "light" : "dark";
  root.dataset.theme = next;
  try {
    localStorage.setItem("subq-theme", next);
  } catch {
    // Storage can be unavailable in private modes; the theme still applies for this page.
  }
}

export function CommandPalette({
  open,
  onClose,
  view,
  actions,
  section,
  onSection,
  onWorkspacePage,
  onToggleInspector,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [models, setModels] = useState<string[]>([]);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setQuery("");
    setActive(0);
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
    inputRef.current?.focus();
    return () => previous?.focus();
  }, [open]);

  useEffect(() => {
    if (!open || models.length > 0) return;
    let cancelled = false;
    void listModels().then((result) => {
      if (!cancelled && result.ok && result.data) setModels(result.data);
    });
    return () => {
      cancelled = true;
    };
  }, [open, models.length]);

  const commands = useMemo<Command[]>(() => {
    const list: Command[] = [];
    const push = (command: Command): void => {
      list.push(command);
    };

    push({ id: "new-session", group: "Session", label: "New session", icon: "i-plus", run: () => actions.newSession() });
    push({ id: "fork", group: "Session", label: "Fork current session", icon: "i-fork", run: () => actions.forkSession() });
    push({ id: "archive", group: "Session", label: "Archive current session", icon: "i-file", run: () => actions.archiveSession() });
    push({
      id: "refresh",
      group: "Session",
      label: "Refresh workspace",
      icon: "i-clock",
      run: () => {
        void actions.refresh();
      },
    });

    for (const session of view.sessions.filter((entry) => !entry.archived).slice(0, 10)) {
      if (session.id === view.activeSessionId) continue;
      push({
        id: `session-${session.id}`,
        group: "Switch session",
        label: session.title,
        hint: session.model,
        icon: "i-agents",
        keywords: session.id,
        run: () => actions.selectSession(session.id),
      });
    }

    const currentModel = view.projection?.model ?? view.workspace?.config.model;
    for (const model of models) {
      if (model === currentModel) continue;
      push({
        id: `model-${model}`,
        group: "Model",
        label: model,
        hint: "Switch model",
        icon: "i-zap",
        run: () => actions.updateSession({ model }),
      });
    }

    const permission = view.projection?.permission ?? view.workspace?.config.permission;
    for (const mode of ["ask", "auto", "full"] as const) {
      if (mode === permission) continue;
      push({
        id: `permission-${mode}`,
        group: "Permission",
        label: `Permission: ${mode}`,
        icon: "i-check",
        run: () => actions.updateSession({ permission: mode }),
      });
    }

    const mode = view.projection?.mode ?? view.workspace?.config.mode;
    for (const value of ["build", "plan", "research", "orchestrator"] as const) {
      if (value === mode) continue;
      push({
        id: `mode-${value}`,
        group: "Mode",
        label: `Mode: ${value}`,
        icon: value === "plan" ? "i-report" : value === "research" ? "i-globe" : value === "orchestrator" ? "i-fork" : "i-pencil",
        run: () => actions.updateSession({ mode: value }),
      });
    }

    for (const [tab, label] of TABS) {
      if (tab === section) continue;
      push({ id: `tab-${tab}`, group: "Open", label: `Open ${label}`, icon: "i-log", run: () => onSection(tab) });
    }

    for (const [page, label] of PAGES) {
      push({ id: `page-${page}`, group: "Workspace", label: `Go to ${label}`, icon: "i-layers", run: () => onWorkspacePage(page) });
    }

    const approval = view.pendingApproval;
    if (approval) {
      push({
        id: "approve",
        group: "Approval",
        label: `Approve ${approval.toolName}`,
        hint: approval.summary,
        icon: "i-check",
        run: () => actions.resolveApproval(approval.approvalId, "approved", "once"),
      });
      push({
        id: "deny",
        group: "Approval",
        label: `Deny ${approval.toolName}`,
        hint: approval.summary,
        icon: "i-x",
        run: () => actions.resolveApproval(approval.approvalId, "denied", "once"),
      });
    }

    if (view.projection?.status === "running" || view.streaming.active) {
      push({ id: "interrupt", group: "Run", label: "Interrupt run", icon: "i-pause", run: () => actions.interrupt() });
    }

    push({ id: "toggle-inspector", group: "View", label: "Toggle inspector", icon: "i-layers", run: onToggleInspector });
    push({ id: "toggle-theme", group: "View", label: "Toggle theme", icon: "i-globe", run: toggleTheme });

    return list;
  }, [view, actions, models, section, onSection, onWorkspacePage, onToggleInspector]);

  const filtered = useMemo<Command[]>(() => {
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    if (terms.length === 0) return commands;
    return commands.filter((command) => {
      const haystack = `${command.label} ${command.group} ${command.hint ?? ""} ${command.keywords ?? ""}`.toLowerCase();
      return terms.every((term) => haystack.includes(term));
    });
  }, [commands, query]);

  useEffect(() => {
    setActive((index) => Math.min(index, Math.max(0, filtered.length - 1)));
  }, [filtered.length]);

  useEffect(() => {
    if (!open) return;
    const element = listRef.current?.querySelector<HTMLElement>("[data-active='true']");
    element?.scrollIntoView({ block: "nearest" });
  }, [active, filtered, open]);

  if (!open) return null;

  const run = (command: Command): void => {
    onClose();
    command.run();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((index) => Math.min(filtered.length - 1, index + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((index) => Math.max(0, index - 1));
    } else if (event.key === "Home") {
      event.preventDefault();
      setActive(0);
    } else if (event.key === "End") {
      event.preventDefault();
      setActive(Math.max(0, filtered.length - 1));
    } else if (event.key === "Enter") {
      event.preventDefault();
      const command = filtered[active];
      if (command) run(command);
    } else if (event.key === "Escape") {
      event.preventDefault();
      onClose();
    }
  };

  let lastGroup: string | undefined;
  let optionIndex = 0;

  return (
    <div
      className="palette"
      role="presentation"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="palette__dialog" role="dialog" aria-modal="true" aria-label="Command palette">
        <div className="palette__input-wrap">
          <svg className="icon" aria-hidden="true">
            <use href="#i-search" />
          </svg>
          <input
            ref={inputRef}
            className="palette__input"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Search commands, sessions, models…"
            aria-label="Command search"
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={filtered[active] ? `palette-opt-${active}` : undefined}
            aria-autocomplete="list"
          />
          <kbd>Esc</kbd>
        </div>
        <div className="palette__list" id="palette-list" role="listbox" aria-label="Commands" ref={listRef}>
          {filtered.length === 0 ? (
            <div className="palette__empty">No matching commands</div>
          ) : (
            filtered.map((command) => {
              const index = optionIndex++;
              const showGroup = command.group !== lastGroup;
              lastGroup = command.group;
              return (
                <Fragment key={command.id}>
                  {showGroup ? <div className="palette__group">{command.group}</div> : null}
                  <button
                    type="button"
                    id={`palette-opt-${index}`}
                    role="option"
                    aria-selected={index === active}
                    data-active={index === active}
                    className={`palette__item${index === active ? " is-active" : ""}`}
                    onPointerMove={() => setActive(index)}
                    onClick={() => run(command)}
                  >
                    {command.icon ? (
                      <svg className="icon" aria-hidden="true">
                        <use href={`#${command.icon}`} />
                      </svg>
                    ) : null}
                    <span className="truncate">{command.label}</span>
                    {command.hint ? <span className="palette__k truncate">{command.hint}</span> : null}
                  </button>
                </Fragment>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
