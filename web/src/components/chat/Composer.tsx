import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, CSSProperties, KeyboardEvent } from "react";
import type { Attachment, MemoryEntry } from "@harness/protocol";
import type { AppActions, AppView } from "../../lib/contracts";
import "../../styles/composer.css";

const MAX_ATTACHMENTS = 5;
const MAX_ATTACHMENT_BYTES = 200 * 1024;
const MAX_INPUT_HEIGHT = 9 * 22 + 14;
const MEMORY_PREVIEW_LINES = 40;

const EFFORT_LEVELS = [
  { id: "low", label: "Low", caption: "Fast" },
  { id: "medium", label: "Medium", caption: "Balanced" },
  { id: "high", label: "High", caption: "Deep reasoning" },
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
  const [panel, setPanel] = useState<"memory" | "model" | null>(null);
  const [expandedMemory, setExpandedMemory] = useState<string | null>(null);
  const [sendMode, setSendMode] = useState<"steer" | "queue">("steer");
  const [effortIndex, setEffortIndex] = useState(() => effortToIndex(view.projection?.effort));
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const memoryButtonRef = useRef<HTMLButtonElement>(null);
  const modelButtonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const running = view.streaming.active || view.projection?.status === "running";
  const loading = view.loading;
  const readOnly = view.readOnly;
  const locked = loading || readOnly;
  const mode = view.projection?.mode ?? view.workspace?.config.mode ?? "build";
  const currentModel = view.projection?.model || view.workspace?.config.model || "Model";
  const models = Array.from(
    new Set(
      [view.projection?.model, view.workspace?.config.model].filter((value): value is string => Boolean(value)),
    ),
  );
  const memory = view.workspace?.memory;
  const memoryGroups = useMemo(() => groupMemory(memory ?? []), [memory]);
  const cwd = view.detail?.summary.cwd ?? view.workspace?.workspace.path ?? "";
  const draftValue = draft ?? internalDraft;
  const updateDraft = onDraftChange ?? setInternalDraft;
  const canSend = !locked && (draftValue.trim().length > 0 || attachments.length > 0);
  const effortLevel = EFFORT_LEVELS[effortIndex] ?? EFFORT_LEVELS[DEFAULT_EFFORT_INDEX];
  const effortFill = `${(effortIndex / (EFFORT_LEVELS.length - 1)) * 100}%`;
  const effortStyle = { "--effort-fill": effortFill } as CSSProperties;
  const placeholder = readOnly
    ? "Read-only session - open its folder to continue."
    : !running
      ? "Describe a task…"
      : sendMode === "steer"
        ? "Steer the run…"
        : "Queue a message…";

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
      closePanel();
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      closePanel();
      (panel === "memory" ? memoryButtonRef.current : modelButtonRef.current)?.focus();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [panel, closePanel]);

  const togglePanel = (next: "memory" | "model") => {
    if (panel === next) {
      setPanel(null);
    } else {
      setPanel(next);
      if (next === "model") setEffortIndex(effortToIndex(view.projection?.effort));
    }
    setExpandedMemory(null);
  };

  const onEffortChange = (event: ChangeEvent<HTMLInputElement>) => {
    const next = Math.max(0, Math.min(EFFORT_LEVELS.length - 1, Number(event.target.value)));
    setEffortIndex(next);
    const level = EFFORT_LEVELS[next];
    if (level && level.id !== view.projection?.effort) actions.updateSession({ effort: level.id });
  };

  const submit = () => {
    const text = draftValue.trim();
    if (locked || (!text && attachments.length === 0)) return;
    const outgoingMode = running ? sendMode : undefined;
    actions.send({
      text,
      ...(attachments.length > 0 ? { attachments } : {}),
      ...(outgoingMode ? { mode: outgoingMode } : {}),
    });
    updateDraft("");
    setAttachments([]);
    setPanel(null);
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

        <div className="composer__panels" ref={panelRef}>
          <div id="composer-model-panel" className={`composer__panel${panel === "model" ? " is-open" : ""}`}>
            <div className="composer__panel-clip">
              <div className="composer__panel-inner" role="region" aria-label="Model and reasoning effort">
                <div className="menu__label">Model</div>
                {models.length === 0 ? (
                  <p className="composer__pop-empty">No model configured.</p>
                ) : (
                  <div className="composer__model-list">
                    {models.map((model) => (
                      <button
                        key={model}
                        type="button"
                        className={`composer__model-option${model === currentModel ? " is-selected" : ""}`}
                        aria-pressed={model === currentModel}
                        onClick={() => {
                          if (model !== currentModel) actions.updateSession({ model });
                        }}
                      >
                        <span className="truncate">{model}</span>
                        {model === currentModel && (
                          <svg className="icon icon--sm" aria-hidden="true">
                            <use href="#i-check" />
                          </svg>
                        )}
                      </button>
                    ))}
                  </div>
                )}

                <div className="composer__effort">
                  <div className="composer__effort-head">
                    <label className="composer__effort-label" htmlFor="composer-effort">
                      Effort
                    </label>
                    <span className="composer__effort-value">{effortLevel.label}</span>
                  </div>
                  <input
                    id="composer-effort"
                    className="composer__effort-range"
                    type="range"
                    min={0}
                    max={EFFORT_LEVELS.length - 1}
                    step={1}
                    value={effortIndex}
                    style={effortStyle}
                    aria-valuetext={effortLevel.label}
                    aria-describedby="composer-effort-caption"
                    onChange={onEffortChange}
                  />
                  <div className="composer__effort-scale" aria-hidden="true">
                    {EFFORT_LEVELS.map((level, index) => (
                      <span key={level.id} className={index === effortIndex ? "is-active" : undefined}>
                        {level.label}
                      </span>
                    ))}
                  </div>
                  <p id="composer-effort-caption" className="composer__effort-caption">
                    {effortLevel.caption}
                  </p>
                </div>
              </div>
            </div>
          </div>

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

          <div className="seg composer__mode" role="group" aria-label="Agent mode">
            {(["build", "plan"] as const).map((value) => (
              <button
                key={value}
                type="button"
                className={mode === value ? "is-active" : ""}
                aria-pressed={mode === value}
                disabled={locked}
                onClick={() => {
                  if (mode !== value) actions.updateSession({ mode: value });
                }}
              >
                {value === "build" ? "Build" : "Plan"}
              </button>
            ))}
          </div>

          <span className="grow" />

          <button
            ref={modelButtonRef}
            type="button"
            className={`ctl composer__model${panel === "model" ? " is-active" : ""}`}
            aria-expanded={panel === "model"}
            aria-controls="composer-model-panel"
            title={currentModel}
            disabled={locked}
            onClick={() => togglePanel("model")}
          >
            <img className="brand-logo" src="/subq-logo.png" alt="" width={16} height={16} />
            <span className="truncate">{currentModel}</span>
            <svg className="icon icon--sm" aria-hidden="true">
              <use href="#i-down" />
            </svg>
          </button>

          {running && (
            <div className="seg composer__send-mode" role="group" aria-label="Delivery mode">
              {(["steer", "queue"] as const).map((value) => (
                <button
                  key={value}
                  type="button"
                  className={sendMode === value ? "is-active" : ""}
                  aria-pressed={sendMode === value}
                  disabled={locked}
                  onClick={() => setSendMode(value)}
                >
                  {value === "steer" ? "Steer" : "Queue"}
                </button>
              ))}
            </div>
          )}

          <button
            type="button"
            className="send composer__send"
            aria-label={running ? (sendMode === "steer" ? "Steer the run" : "Queue message") : "Send message"}
            disabled={!canSend}
            onClick={submit}
          >
            <svg className="icon" aria-hidden="true">
              <use href="#i-arrow-up" />
            </svg>
          </button>
        </div>
      </div>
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
