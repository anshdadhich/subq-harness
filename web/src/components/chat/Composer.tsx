import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, ClipboardEvent, DragEvent, KeyboardEvent, PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import type { Attachment, MemoryEntry, ModelInfo, ProviderModelInfo, UpdateModelInput } from "@harness/protocol";
import type { AppActions, AppView } from "../../lib/contracts";
import { addModel, getModelCatalog, listProviders, searchFiles, updateModel } from "../../lib/api";
import { ACCESS_LEVELS } from "../../lib/access";
import { QueueDock } from "./QueueDock";
import "../../styles/composer.css";

const MAX_ATTACHMENTS = 5;
const MAX_ATTACHMENT_BYTES = 200 * 1024;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"];
const MAX_INPUT_HEIGHT = 9 * 22 + 14;
const MEMORY_PREVIEW_LINES = 40;

const EFFORT_LEVELS = [
  { id: "low", label: "Low" },
  { id: "medium", label: "Medium" },
  { id: "high", label: "High" },
] as const;

const MODE_ORDER = ["build", "plan", "research", "orchestrator"] as const;
const MODE_LABELS: Record<string, string> = { build: "Build", plan: "Plan", research: "Research", orchestrator: "Orchestrator" };

function effortToIndex(value: string | undefined): number {
  if (!value) return -1;
  return EFFORT_LEVELS.findIndex((level) => level.id === value);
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

export function appendComposer(text: string): void {
  window.dispatchEvent(new CustomEvent(COMPOSER_PREFILL_EVENT, { detail: { text, append: true } }));
}

function isPrefillAppend(detail: unknown): detail is { text: string; append?: boolean } {
  return detail !== null && typeof detail === "object" && typeof (detail as { text?: unknown }).text === "string";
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
  const effortValue = view.projection?.effort ?? view.workspace?.config.reasoningEffort;
  const [effortIndex, setEffortIndex] = useState(() => effortToIndex(effortValue));
  const [modelQuery, setModelQuery] = useState("");
  const [modelTab, setModelTab] = useState<"all" | "savant" | "snap">("all");
  const [slashIndex, setSlashIndex] = useState(0);
  const [mention, setMention] = useState<{ query: string; start: number } | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const [mentionFiles, setMentionFiles] = useState<string[]>([]);
  const mentionListRef = useRef<HTMLDivElement | null>(null);
  const [catalog, setCatalog] = useState<ModelInfo[]>([]);
  const [modelPop, setModelPop] = useState<{ left: number; bottom: number; width: number } | undefined>(undefined);
  const [accessPop, setAccessPop] = useState<{ left: number; bottom: number; width: number } | undefined>(undefined);
  const [memoryPop, setMemoryPop] = useState<{ left: number; bottom: number; width: number } | undefined>(undefined);
  const [addingModel, setAddingModel] = useState(false);
  const [newModel, setNewModel] = useState({ model: "", baseUrl: "", apiKey: "", name: "" });
  const [addBusy, setAddBusy] = useState(false);
  const [addError, setAddError] = useState<string | undefined>(undefined);
  const [providers, setProviders] = useState<ProviderModelInfo[]>([]);
  const [editingModel, setEditingModel] = useState<string | null>(null);
  const [editForm, setEditForm] = useState({ name: "", baseUrl: "", apiKey: "" });
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState<string | undefined>(undefined);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const memoryButtonRef = useRef<HTMLButtonElement>(null);
  const modelButtonRef = useRef<HTMLButtonElement>(null);
  const accessButtonRef = useRef<HTMLButtonElement>(null);
  const accessPopRef = useRef<HTMLDivElement>(null);
  const memoryPopRef = useRef<HTMLDivElement>(null);
  const modelPopRef = useRef<HTMLDivElement>(null);
  const effortTrackRef = useRef<HTMLDivElement>(null);
  const effortDragging = useRef(false);

  const running = view.streaming.active || view.projection?.status === "running";
  const loading = view.loading;
  const locked = loading;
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
  const models = useMemo(() => {
    const entries = new Map<string, ModelInfo>();
    for (const entry of catalog) entries.set(entry.id, entry);
    for (const model of [view.projection?.model, view.workspace?.config.model]) {
      if (model && !entries.has(model)) entries.set(model, { id: model });
    }
    return [...entries.values()];
  }, [catalog, view.projection?.model, view.workspace?.config.model]);
  const contextWindow = view.workspace?.config.contextWindow ?? 4_194_304;
  const missingKey = view.workspace !== undefined && view.workspace.config.hasApiKey === false;
  const filteredModels = useMemo(() => {
    const query = modelQuery.trim().toLowerCase();
    return models.filter((entry) => {
      const family = modelFamily(entry.id);
      if (modelTab !== "all" && family !== modelTab) return false;
      if (query && !`${entry.id} ${entry.name ?? ""}`.toLowerCase().includes(query)) return false;
      return true;
    });
  }, [models, modelQuery, modelTab]);
  const memory = view.workspace?.memory;
  const memoryGroups = useMemo(() => groupMemory(memory ?? []), [memory]);
  const draftValue = draft ?? internalDraft;
  const updateDraft = onDraftChange ?? setInternalDraft;
  const skills = view.workspace?.skills ?? [];
  const slashQuery = draftValue.startsWith("/") && !draftValue.includes(" ") ? draftValue.slice(1).toLowerCase() : undefined;
  const slashMenu = slashQuery === undefined ? [] : skills.filter((skill) => skill.name.toLowerCase().includes(slashQuery));
  const pickSkill = (name: string): void => {
    updateDraft(`Use the skill "${name}" for this task. `);
    textareaRef.current?.focus();
  };
  const updateMention = (value: string): void => {
    const element = textareaRef.current;
    const caret = element?.selectionStart ?? value.length;
    const before = value.slice(0, caret);
    const match = /(?:^|\s)@([^\s@]*)$/.exec(before);
    if (!match) {
      setMention(null);
      return;
    }
    const query = match[1] ?? "";
    setMention({ query, start: before.length - query.length - 1 });
  };
  const pickMention = (file: string): void => {
    if (!mention) return;
    const before = draftValue.slice(0, mention.start);
    const after = draftValue.slice(mention.start + mention.query.length + 1);
    updateDraft(`${before}@${file} ${after}`);
    setMention(null);
    textareaRef.current?.focus();
  };
  useEffect(() => setSlashIndex(0), [slashQuery]);
  useEffect(() => {
    if (!mention) {
      setMentionFiles([]);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void searchFiles(mention.query).then((result) => {
        if (cancelled || !result.ok || !result.data) return;
        setMentionFiles(result.data);
        setMentionIndex(0);
      });
    }, 120);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [mention]);
  useEffect(() => {
    const list = mentionListRef.current;
    const active = list?.querySelector<HTMLElement>(".composer__slash-item.is-active");
    active?.scrollIntoView({ block: "nearest" });
  }, [mentionIndex, mentionFiles]);
  const canSend = !locked && (draftValue.trim().length > 0 || attachments.length > 0);
  const effortLevel = effortIndex >= 0 ? EFFORT_LEVELS[effortIndex] : undefined;
  const effortPct = effortIndex < 0 ? 0 : (effortIndex / (EFFORT_LEVELS.length - 1)) * 100;
  const canAddModel =
    newModel.model.trim().length > 0 &&
    newModel.baseUrl.trim().length > 0 &&
    newModel.apiKey.trim().length > 0 &&
    !addBusy;
  const placeholder = running ? "Queue a message… (Ctrl+Enter steers)" : "Describe a task…";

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
    if (!effortDragging.current) setEffortIndex(effortToIndex(effortValue));
  }, [effortValue]);

  useEffect(() => {
    const onPrefill = (event: Event) => {
      const detail = (event as CustomEvent<unknown>).detail;
      const text = typeof detail === "string" ? detail : isPrefillAppend(detail) ? detail.text : undefined;
      if (text === undefined) return;
      const append = isPrefillAppend(detail) && detail.append === true;
      if (append) {
        const current = textareaRef.current?.value ?? "";
        const next = current.trim() ? `${current.trimEnd()}\n\n${text}` : text;
        if (onDraftChange) onDraftChange(next);
        else setInternalDraft(next);
      } else if (onDraftChange) {
        onDraftChange(text);
      } else {
        setInternalDraft(text);
      }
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
      if (addingModel || editingModel) return;
      const target = event.target as Node;
      if (memoryButtonRef.current?.contains(target) || modelButtonRef.current?.contains(target)) return;
      if (accessButtonRef.current?.contains(target)) return;
      if (accessPopRef.current?.contains(target)) return;
      if (memoryPopRef.current?.contains(target)) return;
      if (modelPopRef.current?.contains(target)) return;
      closePanel();
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (addingModel || editingModel) {
        setAddingModel(false);
        setEditingModel(null);
        setAddError(undefined);
        setEditError(undefined);
        return;
      }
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
  }, [panel, closePanel, addingModel, editingModel]);

  const resetAddModel = () => {
    setAddingModel(false);
    setNewModel({ model: "", baseUrl: "", apiKey: "", name: "" });
    setAddBusy(false);
    setAddError(undefined);
    setEditingModel(null);
    setEditForm({ name: "", baseUrl: "", apiKey: "" });
    setEditError(undefined);
  };

  const refreshProviders = () => {
    void listProviders().then((result) => {
      if (result.ok && result.data) setProviders(result.data);
    });
    void getModelCatalog().then((result) => {
      if (result.ok && result.data) setCatalog(result.data);
    });
  };

  const startEditModel = (model: string) => {
    const provider = providers.find((entry) => entry.id === model);
    setEditingModel(model);
    setEditForm({ name: provider?.name ?? "", baseUrl: provider?.baseUrl ?? "", apiKey: "" });
    setEditError(undefined);
    setAddError(undefined);
    setAddingModel(false);
  };

  const submitEditModel = () => {
    if (!editingModel || editBusy) return;
    setEditBusy(true);
    setEditError(undefined);
    const patch: UpdateModelInput = {
      name: editForm.name.trim(),
      baseUrl: editForm.baseUrl.trim(),
      ...(editForm.apiKey.trim() ? { apiKey: editForm.apiKey.trim() } : {}),
    };
    void updateModel(editingModel, patch).then((result) => {
      setEditBusy(false);
      if (!result.ok) {
        setEditError(result.error ?? "Could not update model");
        return;
      }
      actions.toast(
        `Updated ${editingModel}${result.data?.effortSupported ? " · reasoning effort supported" : ""}`,
      );
      refreshProviders();
      void actions.refresh();
      setEditingModel(null);
    });
  };

  const togglePanel = (next: "memory" | "model" | "access") => {
    if (panel === next) {
      setPanel(null);
      return;
    }
    setPanel(next);
    setExpandedMemory(null);
    const anchor =
      next === "memory" ? memoryButtonRef.current : next === "model" ? modelButtonRef.current : accessButtonRef.current;
    const rect = anchor?.getBoundingClientRect();
    const width = Math.min(next === "model" ? 386 : next === "memory" ? 344 : 320, window.innerWidth - 20);
    if (rect) {
      const position = {
        left: Math.max(10, Math.min(rect.left, window.innerWidth - width - 10)),
        bottom: window.innerHeight - rect.top + 8,
        width,
      };
      if (next === "model") setModelPop(position);
      else if (next === "memory") setMemoryPop(position);
      else setAccessPop(position);
    }
    if (next !== "model") return;
    resetAddModel();
    setModelQuery("");
    refreshProviders();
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

  const submit = (mode: "queue" | "steer" = "queue") => {
    const text = draftValue.trim();
    if (locked || (!text && attachments.length === 0)) return;
    actions.send({
      text,
      ...(attachments.length > 0 ? { attachments } : {}),
      ...(running ? { mode } : {}),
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
    const result = await addModel({
      model,
      baseUrl: newModel.baseUrl.trim(),
      apiKey: newModel.apiKey.trim(),
      ...(newModel.name.trim() ? { name: newModel.name.trim() } : {}),
    });
    setAddBusy(false);
    if (!result.ok) {
      setAddError(result.error ?? "Could not add model");
      return;
    }
    actions.toast(`Added ${model}${readEffortSupported(result.data) ? " · reasoning effort supported" : ""}`);
    setNewModel({ model: "", baseUrl: "", apiKey: "", name: "" });
    setAddingModel(false);
    refreshProviders();
    void actions.refresh();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (mention && mentionFiles.length > 0) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const delta = event.key === "ArrowDown" ? 1 : -1;
        setMentionIndex((index) => (index + delta + mentionFiles.length) % mentionFiles.length);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        const file = mentionFiles[mentionIndex];
        if (file) pickMention(file);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setMention(null);
        return;
      }
    }
    if (slashMenu.length > 0 && panel === null && !mention) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const delta = event.key === "ArrowDown" ? 1 : -1;
        setSlashIndex((index) => (index + delta + slashMenu.length) % slashMenu.length);
        return;
      }
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        const skill = slashMenu[slashIndex];
        if (skill) pickSkill(skill.name);
        return;
      }
    }
    if (event.key !== "Enter" || event.shiftKey) return;
    event.preventDefault();
    submit(running && (event.ctrlKey || event.metaKey) ? "steer" : "queue");
  };

  const addFiles = async (files: File[]) => {
    if (files.length === 0) return;
    const accepted: Attachment[] = [];
    for (const file of files) {
      if (attachments.length + accepted.length >= MAX_ATTACHMENTS) {
        actions.toast(`Attach up to ${MAX_ATTACHMENTS} files`);
        break;
      }
      const image = file.type.startsWith("image/");
      if (image && !IMAGE_TYPES.includes(file.type)) {
        actions.toast(`${file.name} must be a PNG, JPEG or WebP image`);
        continue;
      }
      if (image && file.size > MAX_IMAGE_BYTES) {
        actions.toast(`${file.name} is over 4 MB`);
        continue;
      }
      if (!image && file.size > MAX_ATTACHMENT_BYTES) {
        actions.toast(`${file.name} is over 200 KB`);
        continue;
      }
      let content: string;
      try {
        content = image ? await readDataUrl(file) : await file.text();
      } catch {
        actions.toast(`Could not read ${file.name}`);
        continue;
      }
      accepted.push({ name: file.name, mime: file.type || "text/plain", content });
    }
    if (accepted.length > 0) setAttachments((current) => [...current, ...accepted]);
  };

  const attachFiles = async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = "";
    await addFiles(files);
  };

  const pasteFiles = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(event.clipboardData?.items ?? [])
      .filter((item) => item.kind === "file")
      .map((item) => item.getAsFile())
      .filter((file): file is File => file !== null);
    if (!files.some((file) => file.type.startsWith("image/"))) return;
    event.preventDefault();
    void addFiles(files);
  };

  const dragOverFiles = (event: DragEvent<HTMLTextAreaElement>) => {
    if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
  };

  const dropFiles = (event: DragEvent<HTMLTextAreaElement>) => {
    const files = Array.from(event.dataTransfer?.files ?? []);
    if (!files.some((file) => file.type.startsWith("image/"))) return;
    event.preventDefault();
    void addFiles(files);
  };

  return (
    <div className="composer-shell">
      <QueueDock view={view} actions={actions} />
      <div className="composer">
        {missingKey && (
          <div className="composer__notice" role="status">
            <svg className="icon" aria-hidden="true" viewBox="0 0 16 16">
              <use href="#i-alert" />
            </svg>
            <span className="grow">
              Please enter your SubQ API key to start. Add it in <code>.env</code> as <code>SUBQ_API_KEY</code>, or in the
              model menu below.
            </span>
          </div>
        )}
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

        <textarea
          ref={textareaRef}
          className="composer__input"
          rows={1}
          value={draftValue}
          placeholder={placeholder}
          aria-label="Message the agent"
          disabled={locked}
          onChange={(event) => {
            updateDraft(event.target.value);
            updateMention(event.target.value);
          }}
          onKeyDown={onKeyDown}
          onPaste={pasteFiles}
          onDragOver={dragOverFiles}
          onDrop={dropFiles}
        />

        {slashMenu.length > 0 && panel === null && !mention ? (
          <div className="composer__slash" role="listbox" aria-label="Skills">
            {slashMenu.map((skill, index) => (
              <button
                key={skill.name}
                type="button"
                role="option"
                aria-selected={index === slashIndex}
                className={`composer__slash-item${index === slashIndex ? " is-active" : ""}`}
                onMouseEnter={() => setSlashIndex(index)}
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

        {mention && mentionFiles.length > 0 ? (
          <div className="composer__slash composer__mention" role="listbox" aria-label="Files" ref={mentionListRef}>
            {mentionFiles.map((file, index) => {
              const isFolder = file.endsWith("/");
              const name = file.split("/").filter(Boolean).pop() ?? file;
              return (
                <button
                  key={file}
                  type="button"
                  role="option"
                  aria-selected={index === mentionIndex}
                  className={`composer__slash-item${index === mentionIndex ? " is-active" : ""}`}
                  onMouseEnter={() => setMentionIndex(index)}
                  onMouseDown={(event) => {
                    event.preventDefault();
                    pickMention(file);
                  }}
                >
                  <svg className="icon icon--sm" aria-hidden="true">
                    <use href={isFolder ? "#i-folder" : "#i-file"} />
                  </svg>
                  <span className="composer__slash-name">
                    {name}
                    {isFolder ? "/" : ""}
                  </span>
                  <span className="composer__slash-desc truncate">{file}</span>
                </button>
              );
            })}
          </div>
        ) : null}

        <div className="composer__bar">
          <input
            ref={fileRef}
            type="file"
            multiple
            hidden
            accept="image/png,image/jpeg,image/webp,.txt,.md,.markdown,.json,.jsonl,.ts,.tsx,.js,.jsx,.mjs,.cjs,.css,.scss,.html,.xml,.yaml,.yml,.toml,.ini,.py,.go,.rs,.java,.kt,.swift,.rb,.php,.sql,.sh,.ps1,.bat,.csv,.tsv,.log,.diff,.patch"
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
            aria-label="Instructions"
            title="Instructions"
            aria-expanded={panel === "memory"}
            aria-controls="composer-memory-panel"
            disabled={locked}
            onClick={() => togglePanel("memory")}
          >
            <svg className="icon" aria-hidden="true">
              <use href="#i-file" />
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
            {effortLevel ? <span className={`composer__effort-tag is-${effortLevel.id}`}>{effortLevel.label}</span> : null}
            <svg className="icon icon--sm" aria-hidden="true">
              <use href="#i-down" />
            </svg>
          </button>

          {running ? (
            canSend ? (
              <div className="send-group">
                <button
                  type="button"
                  className="btn-steer"
                  title="Send now and interrupt the current step (Ctrl+Enter)"
                  onClick={() => submit("steer")}
                >
                  <svg className="icon icon--sm" aria-hidden="true">
                    <use href="#i-steer" />
                  </svg>
                  Steer
                </button>
                <button
                  type="button"
                  className="send composer__send"
                  aria-label="Queue message"
                  title="Queue after the current step (Enter)"
                  onClick={() => submit("queue")}
                >
                  <svg className="icon" aria-hidden="true">
                    <use href="#i-arrow-up" />
                  </svg>
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="send composer__send is-stop"
                aria-label="Stop the run"
                title="Stop the run"
                onClick={() => actions.interrupt()}
              >
                <svg className="icon" aria-hidden="true">
                  <rect x="4" y="4" width="8" height="8" rx="2" fill="currentColor" stroke="none" />
                </svg>
              </button>
            )
          ) : (
            <button
              type="button"
              className="send composer__send"
              aria-label="Send message"
              disabled={!canSend}
              onClick={() => submit()}
            >
              <svg className="icon" aria-hidden="true">
                <use href="#i-arrow-up" />
              </svg>
            </button>
          )}
        </div>
      </div>

      {panel === "memory" && memoryPop
        ? createPortal(
            <div
              id="composer-memory-panel"
              ref={memoryPopRef}
              className="mpop mpop--memory"
              role="dialog"
              aria-label="Instructions"
              style={{ left: memoryPop.left, bottom: memoryPop.bottom, width: memoryPop.width }}
            >
              <div className="mpop__card">
                <div className="mpop__top mpop__top--stack">
                  <span className="mpop__title">Instructions</span>
                  <span className="mpop__hint">Instruction files and notes injected into context</span>
                </div>
                {memoryGroups.length === 0 ? (
                  <div className="mpop__empty">
                    No instructions yet. AGENTS.md, CLAUDE.md and MEMORY.md notes appear here.
                  </div>
                ) : (
                  <ul className="mpop__list mpop__list--memory">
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
                            <span className="m-icon">
                              <svg className="icon icon--sm" aria-hidden="true">
                                <use href="#i-file" />
                              </svg>
                            </span>
                            <span className="m-info">
                              <span className="m-name-row">
                                <span className="m-name">{base}</span>
                                <span className="m-tag">{group.entries.length}</span>
                              </span>
                              {dir && (
                                <span className="m-desc" title={dir}>
                                  {dir}
                                </span>
                              )}
                            </span>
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
              <div className="mpop__foot">
                <span>Instructions</span>
                <span>
                  {memory?.length ?? 0} entries · {memoryGroups.length} sources
                </span>
              </div>
            </div>,
            document.body,
          )
        : null}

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
                <span>Applies immediately, even mid-run</span>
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
                      const id = model.id;
                      const family = modelFamily(id);
                      const selected = id === currentModel;
                      const provider = providers.find((entry) => entry.id === id);
                      const label = model.name ?? provider?.name ?? id;
                      const baseUrl = model.baseUrl ?? provider?.baseUrl;
                      const hasApiKey = model.hasApiKey ?? provider?.hasApiKey;
                      return (
                        <div key={id} className="m-row">
                          <button
                            type="button"
                            role="option"
                            aria-selected={selected}
                            className={`m-item${selected ? " is-selected" : ""}`}
                            onClick={() => {
                              if (!selected) actions.updateSession({ model: id });
                            }}
                          >
                            <i className={`m-dot m-dot--${family}`} aria-hidden="true" />
                            <span className="m-info">
                              <span className="m-name-row">
                                <span className="m-name">{label}</span>
                                <span className="m-tag">{family === "other" ? "model" : family}</span>
                                {hasApiKey ? <span className="m-tag m-tag--key">key</span> : null}
                              </span>
                              <span className="m-desc">
                                {baseUrl ? `${id} · ${hostOf(baseUrl)}` : `${id} · served by api.subq.ai`}
                              </span>
                            </span>
                            <span className="m-specs">
                              {model.contextWindow ? (
                                <span className="m-ctx" title="Context window reported by the provider">
                                  {formatWindow(model.contextWindow)} ctx
                                </span>
                              ) : null}
                            </span>
                            {selected ? (
                              <svg className="icon icon--sm" aria-hidden="true">
                                <use href="#i-check" />
                              </svg>
                            ) : null}
                          </button>
                          <button
                            type="button"
                            className="m-edit"
                            aria-label={`Edit ${label}`}
                            title="Edit display name, base URL or API key"
                            onClick={() => startEditModel(id)}
                          >
                            <svg className="icon" aria-hidden="true">
                              <use href="#i-pencil" />
                            </svg>
                          </button>
                        </div>
                      );
                    })
                  )}
                </div>

                <div className="mpop__add">
                  <button
                    type="button"
                    className="mpop__add-row"
                    onClick={() => {
                      setAddingModel(true);
                      setEditingModel(null);
                      setAddError(undefined);
                    }}
                  >
                    <svg className="icon icon--sm" aria-hidden="true">
                      <use href="#i-plus" />
                    </svg>
                    <span>Add model</span>
                  </button>
                </div>

                <div className="mpop__effort">
                  <div className="eff-head">
                    <span className="eff-title">
                      <svg className="icon icon--sm" aria-hidden="true">
                        <use href="#i-spark" />
                      </svg>
                      Effort
                    </span>
                  </div>
                  <div
                    ref={effortTrackRef}
                    className="eff-track"
                    role="slider"
                    tabIndex={0}
                    aria-label="Reasoning effort"
                    aria-valuemin={0}
                    aria-valuemax={EFFORT_LEVELS.length - 1}
                    aria-valuenow={Math.max(0, effortIndex)}
                    aria-valuetext={effortLevel?.label ?? "Default"}
                    onPointerDown={onEffortPointerDown}
                    onPointerMove={onEffortPointerMove}
                    onPointerUp={onEffortPointerUp}
                    onPointerCancel={onEffortPointerUp}
                    onKeyDown={onEffortKeyDown}
                  >
                    <div className={`eff-fill${effortLevel ? ` is-${effortLevel.id}` : ""}`} style={{ width: `${effortPct}%` }} />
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
                  workspace context {formatWindow(contextWindow)} · effort {effortLevel ? effortLevel.label.toLowerCase() : "default"}
                </span>
              </div>
            </div>,
            document.body,
          )
        : null}

      {addingModel || editingModel
        ? createPortal(
            <div
              className="palette"
              role="presentation"
              onPointerDown={(event) => {
                if (event.target === event.currentTarget) resetAddModel();
              }}
            >
              <div
                className="palette__dialog model-dialog"
                role="dialog"
                aria-modal="true"
                aria-label={editingModel ? `Edit ${editingModel}` : "Add model"}
              >
                <div className="palette__input-wrap">
                  <svg className="icon" aria-hidden="true">
                    <use href={editingModel ? "#i-pencil" : "#i-plus"} />
                  </svg>
                  <span className="model-dialog__title truncate">{editingModel ?? "Add model"}</span>
                  <kbd>Esc</kbd>
                </div>
                {editingModel ? (
                  <form
                    className="model-dialog__form"
                    onSubmit={(event) => {
                      event.preventDefault();
                      submitEditModel();
                    }}
                  >
                    <label className="mpop__add-field">
                      <span>Display name</span>
                      <input
                        className="input input--sm input--well"
                        value={editForm.name}
                        placeholder={editingModel}
                        disabled={editBusy}
                        onChange={(event) => setEditForm((current) => ({ ...current, name: event.target.value }))}
                      />
                    </label>
                    <label className="mpop__add-field">
                      <span>Base URL</span>
                      <input
                        className="input input--sm input--well"
                        type="url"
                        value={editForm.baseUrl}
                        placeholder="https://api.example.com/v1"
                        disabled={editBusy}
                        onChange={(event) => setEditForm((current) => ({ ...current, baseUrl: event.target.value }))}
                      />
                    </label>
                    <label className="mpop__add-field">
                      <span>API key</span>
                      <input
                        className="input input--sm input--well"
                        type="password"
                        value={editForm.apiKey}
                        placeholder="Leave blank to keep the current key"
                        autoComplete="off"
                        disabled={editBusy}
                        onChange={(event) => setEditForm((current) => ({ ...current, apiKey: event.target.value }))}
                      />
                    </label>
                    {editError && (
                      <p className="mpop__add-error" role="alert">
                        {editError}
                      </p>
                    )}
                    <div className="model-dialog__actions">
                      <button type="button" className="btn btn--ghost" disabled={editBusy} onClick={resetAddModel}>
                        Cancel
                      </button>
                      <button type="submit" className="btn btn--primary" disabled={editBusy}>
                        {editBusy ? "Saving…" : "Save"}
                      </button>
                    </div>
                  </form>
                ) : (
                  <form
                    className="model-dialog__form"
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
                    <label className="mpop__add-field">
                      <span>Display name (optional)</span>
                      <input
                        className="input input--sm input--well"
                        value={newModel.name}
                        placeholder="My model"
                        disabled={addBusy}
                        onChange={(event) => setNewModel((current) => ({ ...current, name: event.target.value }))}
                      />
                    </label>
                    {addError && (
                      <p className="mpop__add-error" role="alert">
                        {addError}
                      </p>
                    )}
                    <div className="model-dialog__actions">
                      <button type="button" className="btn btn--ghost" disabled={addBusy} onClick={resetAddModel}>
                        Cancel
                      </button>
                      <button type="submit" className="btn btn--primary" disabled={!canAddModel}>
                        {addBusy ? "Adding…" : "Add"}
                      </button>
                    </div>
                  </form>
                )}
              </div>
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}

function hostOf(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return url;
  }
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

function readDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(reader.error ?? new Error("Could not read the file"));
    reader.readAsDataURL(file);
  });
}
