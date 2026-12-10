import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, KeyboardEvent, PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import type { Attachment, MemoryEntry, PermissionMode } from "@harness/protocol";
import type { AppActions, AppView } from "../../lib/contracts";
import { addModel, listModels } from "../../lib/api";
import "../../styles/composer.css";

const MAX_ATTACHMENTS = 5;
const MAX_ATTACHMENT_BYTES = 200 * 1024;
const MAX_INPUT_HEIGHT = 9 * 22 + 14;
const MEMORY_PREVIEW_LINES = 40;

const EFFORT_LEVELS = [
  { id: "low", label: "Low" },
  { id: "medium", label: "Medium" },
  { id: "high", label: "High" },
] as const;

const MODE_ORDER = ["build", "plan", "research"] as const;
const MODE_LABELS: Record<string, string> = { build: "Build", plan: "Plan", research: "Research" };

const ACCESS_LEVELS: { id: PermissionMode; icon: string; label: string; description: string }[] = [
  { id: "ask", icon: "i-alert", label: "Ask first", description: "Ask before every edit and risky command" },
  { id: "auto", icon: "i-pencil", label: "Accept edits", description: "Edits files and runs tests automatically" },
  { id: "full", icon: "i-zap", label: "Full access", description: "Runs everything without asking" },
] as const;

const DEFAULT_EFFORT_INDEX = 1;

function effortToIndex(value: string | undefined): number {
  const index = EFFORT_LEVELS.findIndex((level) => level.id === value);
  return index === -1 ? DEFAULT_EFFORT_INDEX : index;
}

export interface ComposerProps {
  view: AppView;
  actions: AppActions;
  draft?: string;
  onDraftChange?: (text: string) => void;
  focusToken?: number;
}

export const COMPOSER_PREFILL_EVENT = "subq:composer-prefill";

export function prefillComposer(text: string): void {
  window.dispatchEvent(new CustomEvent(COMPOSER_PREFILL_EVENT, { detail: text }));
}

interface MemoryGroup {
  source: string;
  entries: MemoryEntry[];
}

export function Composer({ view, actions, draft, onDraftChange, focusToken }: ComposerProps) {
  const [internalDraft, setInternalDraft] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [panel, setPanel] = useState<"memory" | "model" | "access" | null>(null);
  const [expandedMemory, setExpandedMemory] = useState<string | null>(null);
  const [effortIndex, setEffortIndex] = useState(() => effortToIndex(view.projection?.effort));
  const [modelQuery, setModelQuery] = useState("");
  const [modelTab, setModelTab] = useState<"all" | "savant" | "snap">("all");
  const [remoteModels, setRemoteModels] = useState<string[]>([]);
  const [modelPop, setModelPop] = useState<{ left: number; bottom: number; width: number } | undefined>(undefined);
  const [accessPop, setAccessPop] = useState<{ left: number; bottom: number; width: number } | undefined>(undefined);
  const [addingModel, setAddingModel] = useState(false);
  const [newModel, setNewModel] = useState({ model: "", baseUrl: "", apiKey: "" });
  const [addBusy, setAddBusy] = useState(false);
  const [addError, setAddError] = useState<string | undefined>(undefined);
  const [addEffort, setAddEffort] = useState<boolean | undefined>(undefined);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const memoryButtonRef = useRef<HTMLButtonElement>(null);
  const modelButtonRef = useRef<HTMLButtonElement>(null);
  const accessButtonRef = useRef<HTMLButtonElement>(null);
  const accessPopRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const modelPopRef = useRef<HTMLDivElement>(null);
  const effortTrackRef = useRef<HTMLDivElement>(null);
  const effortDragging = useRef(false);

  const running = view.streaming.active || view.projection?.status === "running";
  const loading = view.loading;
  const readOnly = view.readOnly;
  const locked = loading || readOnly;
  const mode = view.projection?.mode ?? view.workspace?.config.mode ?? "build";
  const permission = view.projection?.permission ?? view.workspace?.config.permission ?? "ask";
  const accessLevel = ACCESS_LEVELS.find((level) => level.id === permission) ?? ACCESS_LEVELS[0]!;

  const cycleMode = (): void => {
    const index = MODE_ORDER.indexOf(mode);
    const next = MODE_ORDER[(index + 1) % MODE_ORDER.length];
    if (next) actions.updateSession({ mode: next });
  };

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "m") {
        event.preventDefault();
        const index = MODE_ORDER.indexOf(mode);
        const next = MODE_ORDER[(index + 1) % MODE_ORDER.length];
        if (next) actions.updateSession({ mode: next });
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [mode, actions]);
  const currentModel = view.projection?.model || view.workspace?.config.model || "Model";
  const models = useMemo(
    () =>
      Array.from(
        new Set(
          [
            view.projection?.model,
            view.workspace?.config.model,
            ...remoteModels,
          ].filter((value): value is string => Boolean(value)),
        ),
      ),
    [remoteModels, view.projection?.model, view.workspace?.config.model],
  );
  const contextWindow = view.workspace?.config.contextWindow ?? 4_194_304;
  const filteredModels = useMemo(() => {
    const query = modelQuery.trim().toLowerCase();
    return models.filter((model) => {
      const family = modelFamily(model);
      if (modelTab !== "all" && family !== modelTab) return false;
      if (query && !model.includes(query)) return false;
      return true;
    });
  }, [models, modelQuery, modelTab]);
  const memory = view.workspace?.memory;
  const memoryGroups = useMemo(() => groupMemory(memory ?? []), [memory]);
  const cwd = view.detail?.summary.cwd ?? view.workspace?.workspace.path ?? "";
  const draftValue = draft ?? internalDraft;
  const updateDraft = onDraftChange ?? setInternalDraft;
  const skills = view.workspace?.skills ?? [];
  const slashQuery = draftValue.startsWith("/") && !draftValue.includes(" ") ? draftValue.slice(1).toLowerCase() : undefined;
  const slashMenu = slashQuery === undefined ? [] : skills.filter((skill) => skill.name.toLowerCase().includes(slashQuery)).slice(0, 8);
  const pickSkill = (name: string): void => {
    updateDraft(`Use the skill "${name}" for this task. `);
    textareaRef.current?.focus();
  };
  const canSend = !locked && (draftValue.trim().length > 0 || attachments.length > 0);
  const effortLevel = EFFORT_LEVELS[effortIndex] ?? EFFORT_LEVELS[DEFAULT_EFFORT_INDEX];
  const effortPct = (effortIndex / (EFFORT_LEVELS.length - 1)) * 100;
  const canAddModel =
    newModel.model.trim().length > 0 &&
    newModel.baseUrl.trim().length > 0 &&
    newModel.apiKey.trim().length > 0 &&
    !addBusy;
  const placeholder = readOnly
    ? "Read-only session - open its folder to continue."
    : running
      ? "Queue a message…"
      : "Describe a task…";

  useEffect(() => {
    const element = textareaRef.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, MAX_INPUT_HEIGHT)}px`;
  }, [draftValue]);

  useEffect(() => {
    if (focusToken && !locked) textareaRef.current?.focus();
  }, [focusToken, locked]);

  useEffect(() => {
    const onPrefill = (event: Event) => {
      const text = (event as CustomEvent<unknown>).detail;
      if (typeof text !== "string") return;
      if (onDraftChange) onDraftChange(text);
      else setInternalDraft(text);
      textareaRef.current?.focus();
    };
    window.addEventListener(COMPOSER_PREFILL_EVENT, onPrefill);
    return () => window.removeEventListener(COMPOSER_PREFILL_EVENT, onPrefill);
  }, [onDraftChange]);

  const closePanel = useCallback(() => {
    setPanel(null);
    setExpandedMemory(null);
  }, []);

  useEffect(() => {
    if (!panel) return;
    const onPointerDown = (event: globalThis.PointerEvent) => {
      const target = event.target as Node;
      if (panelRef.current?.contains(target)) return;
      if (memoryButtonRef.current?.contains(target) || modelButtonRef.current?.contains(target)) return;
      if (accessButtonRef.current?.contains(target)) return;
      if (accessPopRef.current?.contains(target)) return;
      if (modelPopRef.current?.contains(target)) return;
      closePanel();
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      closePanel();
      const target = panel === "memory" ? memoryButtonRef : panel === "model" ? modelButtonRef : accessButtonRef;
      target.current?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [panel, closePanel]);

  const resetAddModel = () => {
    setAddingModel(false);
    setNewModel({ model: "", baseUrl: "", apiKey: "" });
    setAddBusy(false);
    setAddError(undefined);
    setAddEffort(undefined);
  };

  const togglePanel = (next: "memory" | "model" | "access") => {
    if (panel === next) {
      setPanel(null);
      return;
    }
    setPanel(next);
    setExpandedMemory(null);
    if (next === "memory") return;
    const anchor = next === "model" ? modelButtonRef.current : accessButtonRef.current;
    const rect = anchor?.getBoundingClientRect();
    const width = Math.min(next === "model" ? 386 : 320, window.innerWidth - 20);
    if (rect) {
      const position = {
        left: Math.max(10, Math.min(rect.left, window.innerWidth - width - 10)),
        bottom: window.innerHeight - rect.top + 8,
        width,
      };
      if (next === "model") setModelPop(position);
      else setAccessPop(position);
    }
    if (next === "access") return;
    resetAddModel();
    setEffortIndex(effortToIndex(view.projection?.effort));
    setModelQuery("");
    void listModels().then((result) => {
      if (result.ok && result.data) setRemoteModels(result.data);
    });
  };

  const setEffort = (index: number): void => {
    const next = Math.max(0, Math.min(EFFORT_LEVELS.length - 1, index));
    setEffortIndex(next);
    const level = EFFORT_LEVELS[next];
    if (level && level.id !== view.projection?.effort) actions.updateSession({ effort: level.id });
  };

  const effortFromClientX = (clientX: number): number => {
    const rect = effortTrackRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0) return effortIndex;
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    return Math.round(ratio * (EFFORT_LEVELS.length - 1));
  };

  const onEffortPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    effortDragging.current = true;
    event.currentTarget.setPointerCapture(event.pointerId);
    setEffort(effortFromClientX(event.clientX));
  };

  const onEffortPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (effortDragging.current) setEffort(effortFromClientX(event.clientX));
  };

  const onEffortPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    effortDragging.current = false;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };

  const onEffortKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    let next: number | undefined;
    if (event.key === "ArrowRight" || event.key === "ArrowUp") next = effortIndex + 1;
    else if (event.key === "ArrowLeft" || event.key === "ArrowDown") next = effortIndex - 1;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = EFFORT_LEVELS.length - 1;
    if (next === undefined) return;
    event.preventDefault();
    setEffort(next);
  };

  const submit = () => {
    const text = draftValue.trim();
    if (locked || (!text && attachments.length === 0)) return;
    actions.send({
      text,
      ...(attachments.length > 0 ? { attachments } : {}),
      ...(running ? { mode: "queue" as const } : {}),
    });
    updateDraft("");
    setAttachments([]);
    setPanel(null);
  };

  const submitModel = async () => {
    if (!canAddModel) return;
    const model = newModel.model.trim();
    setAddBusy(true);
    setAddError(undefined);
    setAddEffort(undefined);
    const result = await addModel({
      model,
      baseUrl: newModel.baseUrl.trim(),
      apiKey: newModel.apiKey.trim(),
    });
    setAddBusy(false);
    if (!result.ok) {
      setAddError(result.error ?? "Could not add model");
      return;
    }
    actions.toast(`Added ${model}`);
    setRemoteModels((current) => (current.includes(model) ? current : [...current, model]));
    setNewModel({ model: "", baseUrl: "", apiKey: "" });
    setAddEffort(readEffortSupported(result.data));
    setAddingModel(false);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || event.shiftKey) return;
    event.preventDefault();
    submit();
  };

  const attachFiles = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    if (files.length === 0) return;
    const accepted: Attachment[] = [];
    for (const file of files) {
      if (attachments.length + accepted.length >= MAX_ATTACHMENTS) {
        actions.toast(`Attach up to ${MAX_ATTACHMENTS} files`);
        break;
      }
      if (file.size > MAX_ATTACHMENT_BYTES) {
        actions.toast(`${file.name} is over 200 KB`);
        continue;
      }
      accepted.push({ name: file.name, mime: file.type || "text/plain", content: await file.text() });
    }
    if (accepted.length > 0) setAttachments((current) => [...current, ...accepted]);
  };

  return (
    <div className="composer-shell">
      <div className={`composer${readOnly ? " is-readonly" : ""}`}>
        {attachments.length > 0 && (
          <div className="composer__attachments">
            {attachments.map((attachment, index) => (
              <span className="composer__attachment" key={`${attachment.name}-${index}`}>
                <svg className="icon" aria-hidden="true">
                  <use href="#i-file" />
                </svg>
                <span className="truncate">{attachment.name}</span>
                <button
                  type="button"
                  aria-label={`Remove ${attachment.name}`}
                  disabled={locked}
                  onClick={() => setAttachments((current) => current.filter((_, itemIndex) => itemIndex !== index))}
                >
                  <svg className="icon" aria-hidden="true">
                    <use href="#i-close" />
                  </svg>
                </button>
              </span>
            ))}
          </div>
        )}

        {readOnly && (
          <div className="composer__readonly">
            <svg className="icon icon--sm" aria-hidden="true">
              <use href="#i-folder" />
            </svg>
            <span>Read-only session</span>
            {cwd && (
              <span className="composer__readonly-path truncate" title={cwd}>
                {cwd}
              </span>
            )}
          </div>
        )}

        <textarea
          ref={textareaRef}
          className="composer__input"
          rows={1}
          value={draftValue}
          placeholder={placeholder}
          aria-label="Message the agent"
          disabled={locked}
          onChange={(event) => updateDraft(event.target.value)}
          onKeyDown={onKeyDown}
        />

        {slashMenu.length > 0 && panel === null ? (
          <div className="composer__slash" role="listbox" aria-label="Skills">
            {slashMenu.map((skill) => (
              <button
                key={skill.name}
                type="button"
                role="option"
                aria-selected={false}
                className="composer__slash-item"
                onClick={() => pickSkill(skill.name)}
              >
                <svg className="icon icon--sm" aria-hidden="true">
                  <use href="#i-spark" />
                </svg>
                <span className="composer__slash-name">{skill.name}</span>
                <span className="composer__slash-desc truncate">{skill.description}</span>
              </button>
            ))}
          </div>
        ) : null}

        <div className="composer__panels" ref={panelRef}>
          <div id="composer-memory-panel" className={`composer__panel${panel === "memory" ? " is-open" : ""}`}>
            <div className="composer__panel-clip">
              <div className="composer__panel-inner" role="region" aria-label="Project memory">
                <div className="composer__mem-head">
                  <svg className="icon icon--sm" aria-hidden="true">
                    <use href="#i-memory" />
                  </svg>
                  <span>Project memory</span>
                  <span className="composer__mem-count">{memory?.length ?? 0}</span>
                </div>
                {memoryGroups.length === 0 ? (
                  <div className="composer__mem-empty">
                    <svg className="icon" aria-hidden="true">
                      <use href="#i-memory" />
                    </svg>
                    <p>No project memory yet</p>
                    <span>Instruction files and MEMORY.md notes appear here.</span>
                  </div>
                ) : (
                  <ul className="composer__mem-list">
                    {memoryGroups.map((group) => {
                      const { base, dir } = splitSource(group.source);
                      const open = expandedMemory === group.source;
                      return (
                        <li key={group.source} className={`composer__mem-group${open ? " is-open" : ""}`}>
                          <button
                            type="button"
                            className="composer__mem-row"
                            aria-expanded={open}
                            onClick={() => setExpandedMemory(open ? null : group.source)}
                          >
                            <svg className="icon icon--sm" aria-hidden="true">
                              <use href="#i-file" />
                            </svg>
                            <span className="composer__mem-name truncate">{base}</span>
                            {dir && (
                              <span className="composer__mem-dir truncate" title={dir}>
                                {dir}
                              </span>
                            )}
                            <span className="composer__mem-badge">{group.entries.length}</span>
                            <svg className="icon icon--sm composer__mem-chevron" aria-hidden="true">
                              <use href="#i-down" />
                            </svg>
                          </button>
                          {open && <pre className="composer__mem-preview">{memoryPreview(group.entries)}</pre>}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </div>
          </div>
        </div>

        <div className="composer__bar">
          <input
            ref={fileRef}
            type="file"
            multiple
            hidden
            accept=".txt,.md,.markdown,.json,.jsonl,.ts,.tsx,.js,.jsx,.mjs,.cjs,.css,.scss,.html,.xml,.yaml,.yml,.toml,.ini,.py,.go,.rs,.java,.kt,.swift,.rb,.php,.sql,.sh,.ps1,.bat,.csv,.tsv,.log,.diff,.patch"
            onChange={(event) => void attachFiles(event)}
          />
          <button
            type="button"
            className="ctl ctl--icon composer__ctl"
            aria-label="Attach files"
            title="Attach files"
            disabled={locked}
            onClick={() => fileRef.current?.click()}
          >
            <svg className="icon" aria-hidden="true">
              <use href="#i-plus" />
            </svg>
          </button>

          <button
            ref={memoryButtonRef}
            type="button"
            className={`ctl ctl--icon composer__ctl${panel === "memory" ? " is-active" : ""}`}
            aria-label="Project memory"
            title="Project memory"
            aria-expanded={panel === "memory"}
            aria-controls="composer-memory-panel"
            disabled={locked}
            onClick={() => togglePanel("memory")}
          >
            <svg className="icon" aria-hidden="true">
              <use href="#i-memory" />
            </svg>
          </button>

          <button
            type="button"
            className="ctl composer__mode"
            title="Switch agent mode (Ctrl+Shift+M)"
            aria-label={`Agent mode: ${mode}`}
            disabled={locked}
            onClick={cycleMode}
          >
            {MODE_LABELS[mode] ?? mode}
          </button>

          <button
            ref={accessButtonRef}
            type="button"
            className={`ctl composer__access${panel === "access" ? " is-active" : ""}`}
            aria-expanded={panel === "access"}
            aria-controls="composer-access-panel"
            title={`Access: ${accessLevel.label}`}
            disabled={locked}
            onClick={() => togglePanel("access")}
          >
            <svg className="icon icon--sm" aria-hidden="true">
              <use href={`#${accessLevel.icon}`} />
            </svg>
            <span className="truncate">{accessLevel.label}</span>
            <svg className="icon icon--sm composer__access-chevron" aria-hidden="true">
              <use href="#i-down" />
            </svg>
          </button>

          <span className="grow" />

          <button
            ref={modelButtonRef}
            type="button"
            className={`ctl composer__model${panel === "model" ? " is-active" : ""}`}
            aria-expanded={panel === "model"}
            aria-controls="composer-model-pop"
            title={currentModel}
            disabled={locked}
            onClick={() => togglePanel("model")}
          >
            <span className="truncate">{currentModel}</span>
            <span className={`composer__effort-tag is-${effortLevel.id}`}>{effortLevel.label}</span>
            <svg className="icon icon--sm" aria-hidden="true">
              <use href="#i-down" />
            </svg>
          </button>

          <button
            type="button"
            className="send composer__send"
            aria-label={running ? "Queue message" : "Send message"}
            disabled={!canSend}
            onClick={submit}
          >
            <svg className="icon" aria-hidden="true">
              <use href="#i-arrow-up" />
            </svg>
          </button>
        </div>
      </div>

      {panel === "access" && accessPop
        ? createPortal(
            <div
              id="composer-access-pop"
              ref={accessPopRef}
              className="mpop mpop--access"
              role="dialog"
              aria-label="Access level"
              style={{ left: accessPop.left, bottom: accessPop.bottom, width: accessPop.width }}
            >
              <div className="mpop__card">
                <div className="mpop__top mpop__top--stack">
                  <span className="mpop__title">Access</span>
                  <span className="mpop__hint">How much the agent may do without asking</span>
                </div>
                <div className="mpop__list" role="listbox" aria-label="Access levels">
                  {ACCESS_LEVELS.map((level) => {
                    const selected = level.id === accessLevel.id;
                    return (
                      <button
                        key={level.id}
                        type="button"
                        role="option"
                        aria-selected={selected}
                        className={`m-item${selected ? " is-selected" : ""}`}
                        onClick={() => {
                          if (!selected) actions.updateSession({ permission: level.id });
                          setPanel(null);
                        }}
                      >
                        <span className="m-icon">
                          <svg className="icon icon--sm" aria-hidden="true">
                            <use href={`#${level.icon}`} />
                          </svg>
                        </span>
                        <span className="m-info">
                          <span className="m-name-row">
                            <span className="m-name">{level.label}</span>
                          </span>
                          <span className="m-desc">{level.description}</span>
                        </span>
                        {selected ? (
                          <svg className="icon icon--sm" aria-hidden="true">
                            <use href="#i-check" />
                          </svg>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="mpop__foot">
                <span>{accessLevel.label}</span>
                <span>Applies from the next message</span>
              </div>
            </div>,
            document.body,
          )
        : null}

      {panel === "model" && modelPop
        ? createPortal(
            <div
              id="composer-model-pop"
              ref={modelPopRef}
              className="mpop"
              role="dialog"
              aria-label="Select model and reasoning effort"
              style={{ left: modelPop.left, bottom: modelPop.bottom, width: modelPop.width }}
            >
              <div className="mpop__card">
                <div className="mpop__top">
                  <label className="mpop__search">
                    <svg className="icon icon--sm" aria-hidden="true">
                      <use href="#i-search" />
                    </svg>
                    <input
                      type="search"
                      value={modelQuery}
                      placeholder="Filter models…"
                      onChange={(event) => setModelQuery(event.target.value)}
                    />
                  </label>
                  <div className="mpop__tabs" role="tablist" aria-label="Model family">
                    {MODEL_TABS.map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        role="tab"
                        aria-selected={modelTab === tab.id}
                        className={modelTab === tab.id ? "is-active" : ""}
                        onClick={() => setModelTab(tab.id)}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="mpop__list" role="listbox" aria-label="Models">
                  {filteredModels.length === 0 ? (
                    <div className="mpop__empty">No matching models</div>
                  ) : (
                    filteredModels.map((model) => {
                      const family = modelFamily(model);
                      const selected = model === currentModel;
                      return (
                        <button
                          key={model}
                          type="button"
                          role="option"
                          aria-selected={selected}
                          className={`m-item${selected ? " is-selected" : ""}`}
                          onClick={() => {
                            if (!selected) actions.updateSession({ model });
                          }}
                        >
                          <i className={`m-dot m-dot--${family}`} aria-hidden="true" />
                          <span className="m-info">
                            <span className="m-name-row">
                              <span className="m-name">{model}</span>
                              <span className="m-tag">{family === "other" ? "model" : family}</span>
                            </span>
                            <span className="m-desc">Served by api.subq.ai</span>
                          </span>
                          <span className="m-specs">
                            <span className="m-ctx">{formatWindow(contextWindow)} ctx</span>
                          </span>
                          {selected ? (
                            <svg className="icon icon--sm" aria-hidden="true">
                              <use href="#i-check" />
                            </svg>
                          ) : null}
                        </button>
                      );
                    })
                  )}
                </div>

                <div className="mpop__add">
                  <button
                    type="button"
                    className="mpop__add-row"
                    aria-expanded={addingModel}
                    aria-controls={addingModel ? "mpop-add-form" : undefined}
                    onClick={() => {
                      setAddingModel((open) => !open);
                      setAddError(undefined);
                    }}
                  >
                    <svg className="icon icon--sm" aria-hidden="true">
                      <use href="#i-plus" />
                    </svg>
                    <span>Add model</span>
                  </button>
                  {addingModel && (
                    <form
                      id="mpop-add-form"
                      className="mpop__add-form"
                      onSubmit={(event) => {
                        event.preventDefault();
                        void submitModel();
                      }}
                    >
                      <label className="mpop__add-field">
                        <span>Model ID</span>
                        <input
                          className="input input--sm input--well"
                          value={newModel.model}
                          placeholder="savant-1.4"
                          autoFocus
                          disabled={addBusy}
                          onChange={(event) => setNewModel((current) => ({ ...current, model: event.target.value }))}
                        />
                      </label>
                      <label className="mpop__add-field">
                        <span>Base URL</span>
                        <input
                          className="input input--sm input--well"
                          type="url"
                          value={newModel.baseUrl}
                          placeholder="https://api.example.com/v1"
                          disabled={addBusy}
                          onChange={(event) => setNewModel((current) => ({ ...current, baseUrl: event.target.value }))}
                        />
                      </label>
                      <label className="mpop__add-field">
                        <span>API key</span>
                        <input
                          className="input input--sm input--well"
                          type="password"
                          value={newModel.apiKey}
                          placeholder="sk-…"
                          autoComplete="off"
                          disabled={addBusy}
                          onChange={(event) => setNewModel((current) => ({ ...current, apiKey: event.target.value }))}
                        />
                      </label>
                      {addError && (
                        <p className="mpop__add-error" role="alert">
                          {addError}
                        </p>
                      )}
                      <div className="mpop__add-actions">
                        <button type="button" className="btn btn--ghost btn--sm" disabled={addBusy} onClick={resetAddModel}>
                          Cancel
                        </button>
                        <button type="submit" className="btn btn--primary btn--sm" disabled={!canAddModel}>
                          {addBusy ? "Adding…" : "Add"}
                        </button>
                      </div>
                    </form>
                  )}
                  {addEffort !== undefined && (
                    <p className="mpop__add-note" role="status">
                      <svg className="icon icon--sm" aria-hidden="true">
                        <use href={addEffort ? "#i-spark" : "#i-alert"} />
                      </svg>
                      {addEffort ? "This provider supports reasoning effort" : "Effort is ignored by this provider"}
                    </p>
                  )}
                </div>

                <div className="mpop__effort">
                  <div className="eff-head">
                    <span className="eff-title">
                      <svg className="icon icon--sm" aria-hidden="true">
                        <use href="#i-spark" />
                      </svg>
                      Effort
                      <span className={`eff-pill is-${effortLevel.id}`}>{effortLevel.label}</span>
                    </span>
                  </div>
                  <div
                    ref={effortTrackRef}
                    className="eff-track"
                    role="slider"
                    tabIndex={0}
                    aria-label="Reasoning effort"
                    aria-valuemin={1}
                    aria-valuemax={EFFORT_LEVELS.length}
                    aria-valuenow={effortIndex + 1}
                    aria-valuetext={effortLevel.label}
                    onPointerDown={onEffortPointerDown}
                    onPointerMove={onEffortPointerMove}
                    onPointerUp={onEffortPointerUp}
                    onPointerCancel={onEffortPointerUp}
                    onKeyDown={onEffortKeyDown}
                  >
                    <div className={`eff-fill is-${effortLevel.id}`} style={{ width: `${effortPct}%` }} />
                    <div className="eff-detents" aria-hidden="true">
                      {EFFORT_LEVELS.map((level) => (
                        <i key={level.id} />
                      ))}
                    </div>
                  </div>
                  <div className="eff-labels">
                    {EFFORT_LEVELS.map((level, index) => (
                      <button
                        key={level.id}
                        type="button"
                        className={`eff-lbl${index === effortIndex ? " is-active" : ""}`}
                        onClick={() => setEffort(index)}
                      >
                        {level.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              <div className="mpop__foot">
                <span>{currentModel}</span>
                <span>
                  {formatWindow(contextWindow)} context · effort {effortLevel.label.toLowerCase()}
                </span>
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}

function groupMemory(entries: MemoryEntry[]): MemoryGroup[] {
  const groups = new Map<string, MemoryEntry[]>();
  for (const entry of entries) {
    const list = groups.get(entry.source);
    if (list) list.push(entry);
    else groups.set(entry.source, [entry]);
  }
  return [...groups].map(([source, grouped]) => ({ source, entries: grouped }));
}

function splitSource(source: string): { base: string; dir: string } {
  const normalized = source.replace(/\\/g, "/");
  const index = normalized.lastIndexOf("/");
  if (index === -1) return { base: normalized, dir: "" };
  return { base: normalized.slice(index + 1), dir: normalized.slice(0, index) };
}

function memoryPreview(entries: MemoryEntry[]): string {
  return entries
    .map((entry) => entry.text)
    .join("\n")
    .split(/\r?\n/)
    .slice(0, MEMORY_PREVIEW_LINES)
    .join("\n");
}

const MODEL_TABS: { id: "all" | "savant" | "snap"; label: string }[] = [
  { id: "all", label: "All" },
  { id: "savant", label: "Savant" },
  { id: "snap", label: "Snap" },
];

function modelFamily(model: string): "savant" | "snap" | "other" {
  if (model.includes("savant")) return "savant";
  if (model.includes("snap")) return "snap";
  return "other";
}

function formatWindow(tokens: number): string {
  if (tokens >= 1_000_000) {
    const millions = tokens / 1_000_000;
    return `${millions % 1 === 0 ? millions.toFixed(0) : millions.toFixed(1)}M`;
  }
  if (tokens >= 1000) return `${Math.round(tokens / 1000)}k`;
  return String(tokens);
}

function readEffortSupported(data: unknown): boolean | undefined {
  if (!data || typeof data !== "object" || !("effortSupported" in data)) return undefined;
  const value = (data as { effortSupported?: unknown }).effortSupported;
  return typeof value === "boolean" ? value : undefined;
}
