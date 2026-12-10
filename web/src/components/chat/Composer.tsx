import { useCallback, useEffect, useRef, useState } from "react";
import type { ChangeEvent, KeyboardEvent, ReactNode } from "react";
import type { Attachment } from "@harness/protocol";
import type { AppActions, AppView } from "../../lib/contracts";

const MAX_ATTACHMENTS = 5;
const MAX_ATTACHMENT_BYTES = 200 * 1024;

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

export function Composer({ view, actions, draft, onDraftChange, focusToken }: ComposerProps) {
  const [internalDraft, setInternalDraft] = useState("");
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [popover, setPopover] = useState<"tools" | "memory" | "model" | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const running = view.streaming.active || view.projection?.status === "running";
  const loading = view.loading;
  const mode = view.projection?.mode ?? view.workspace?.config.mode ?? "build";
  const currentModel = view.projection?.model || view.workspace?.config.model || "Model";
  const models = Array.from(
    new Set(
      [view.projection?.model, view.detail?.summary.model, view.workspace?.config.model].filter(
        (value): value is string => Boolean(value),
      ),
    ),
  );
  const tools = (view.workspace?.tools ?? []).filter((tool) => tool.enabled);
  const memory = view.workspace?.memory ?? [];
  const draftValue = draft ?? internalDraft;
  const updateDraft = onDraftChange ?? setInternalDraft;
  const canSend = !loading && (draftValue.trim().length > 0 || attachments.length > 0);

  useEffect(() => {
    const element = textareaRef.current;
    if (!element) return;
    element.style.height = "auto";
    const max = 8 * 22 + 14;
    element.style.height = `${Math.min(element.scrollHeight, max)}px`;
  }, [draftValue]);

  useEffect(() => {
    if (focusToken) textareaRef.current?.focus();
  }, [focusToken]);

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

  const closePopover = useCallback(() => setPopover(null), []);

  const submit = (sendMode?: "queue" | "steer") => {
    const text = draftValue.trim();
    if (loading || (!text && attachments.length === 0)) return;
    actions.send({
      text,
      ...(attachments.length > 0 ? { attachments } : {}),
      ...(sendMode ? { mode: sendMode } : {}),
    });
    updateDraft("");
    setAttachments([]);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== "Enter" || event.shiftKey) return;
    event.preventDefault();
    if (loading) return;
    if (running) submit(event.ctrlKey || event.metaKey ? "queue" : "steer");
    else submit();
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
      <div className="composer">
        {attachments.length > 0 && (
          <div className="composer__attachments">
            {attachments.map((attachment, index) => (
              <span className="composer__attachment" key={`${attachment.name}-${index}`}>
                <FileIcon />
                <span className="truncate">{attachment.name}</span>
                <button
                  type="button"
                  aria-label={`Remove ${attachment.name}`}
                  onClick={() => setAttachments((current) => current.filter((_, itemIndex) => itemIndex !== index))}
                >
                  <CloseIcon />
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
          placeholder={running ? "Steer the run…" : "Describe a task…"}
          aria-label="Message the agent"
          disabled={loading}
          onChange={(event) => updateDraft(event.target.value)}
          onKeyDown={onKeyDown}
        />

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
            className="ctl ctl--icon"
            aria-label="Attach files"
            disabled={loading}
            onClick={() => fileRef.current?.click()}
          >
            <PlusIcon />
          </button>

          <button
            type="button"
            className={`ctl composer__pill${popover === "tools" ? " is-active" : ""}`}
            aria-haspopup="dialog"
            aria-expanded={popover === "tools"}
            disabled={loading}
            onClick={() => setPopover(popover === "tools" ? null : "tools")}
          >
            <ToolsIcon />
            <span>{tools.length} tools</span>
            <ChevronDown />
          </button>

          <button
            type="button"
            className={`ctl composer__pill${popover === "memory" ? " is-active" : ""}`}
            aria-haspopup="dialog"
            aria-expanded={popover === "memory"}
            disabled={loading}
            onClick={() => setPopover(popover === "memory" ? null : "memory")}
          >
            <MemoryIcon />
            <span>Memory</span>
            <ChevronDown />
          </button>

          <div className="seg composer__mode" role="group" aria-label="Agent mode">
            {(["build", "plan"] as const).map((value) => (
              <button
                key={value}
                type="button"
                className={mode === value ? "is-active" : ""}
                aria-pressed={mode === value}
                disabled={loading}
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
            type="button"
            className={`ctl composer__model${popover === "model" ? " is-active" : ""}`}
            aria-haspopup="dialog"
            aria-expanded={popover === "model"}
            title={currentModel}
            disabled={loading}
            onClick={() => setPopover(popover === "model" ? null : "model")}
          >
            <ModelIcon />
            <span className="truncate">{currentModel}</span>
            <ChevronDown />
          </button>

          <button
            type="button"
            className="send"
            aria-label={running ? "Steer the run" : "Send message"}
            disabled={!canSend}
            onClick={() => submit(running ? "steer" : undefined)}
          >
            <SendIcon />
          </button>
        </div>

        {running && (
          <div className="composer__hint">
            <span>Enter steers</span>
            <span aria-hidden="true">·</span>
            <kbd>Ctrl</kbd>
            <span>Enter queues</span>
            <span aria-hidden="true">·</span>
            <span>Shift+Enter newline</span>
          </div>
        )}

        <Popover open={popover === "tools"} onClose={closePopover} label="Enabled tools">
          <div className="menu__label">Enabled tools</div>
          {tools.length === 0 ? (
            <p className="composer__pop-empty">No tools enabled.</p>
          ) : (
            <ul>
              {tools.map((tool) => (
                <li key={tool.name} className="menu__item">
                  <span className="truncate">{tool.name}</span>
                  <span className="menu__sub">{tool.source}</span>
                </li>
              ))}
            </ul>
          )}
        </Popover>

        <Popover open={popover === "memory"} onClose={closePopover} label="Project memory">
          <div className="menu__label">Project memory</div>
          {memory.length === 0 ? (
            <p className="composer__pop-empty">No memory entries.</p>
          ) : (
            <ul>
              {memory.map((entry) => (
                <li key={entry.id} className="menu__item composer__memory-item">
                  <span className="composer__memory-text">{entry.text}</span>
                  <span className="menu__sub">{entry.source}</span>
                </li>
              ))}
            </ul>
          )}
        </Popover>

        <Popover open={popover === "model"} onClose={closePopover} align="right" label="Model">
          <div className="menu__label">Model</div>
          {models.length === 0 ? (
            <p className="composer__pop-empty">No model configured.</p>
          ) : (
            models.map((model) => (
              <button
                key={model}
                type="button"
                className={`menu__item${model === currentModel ? " is-selected" : ""}`}
                onClick={() => {
                  if (model !== currentModel) actions.updateSession({ model });
                  closePopover();
                }}
              >
                <span className="truncate">{model}</span>
                {model === currentModel && <CheckIcon />}
              </button>
            ))
          )}
        </Popover>
      </div>
    </div>
  );
}

interface PopoverProps {
  open: boolean;
  onClose: () => void;
  align?: "left" | "right";
  label: string;
  children: ReactNode;
}

export function Popover({ open, onClose, align = "left", label, children }: PopoverProps) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: globalThis.PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) onClose();
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div
      ref={ref}
      className={`menu composer__menu${align === "right" ? " composer__menu--right" : ""}`}
      role="dialog"
      aria-label={label}
    >
      {children}
    </div>
  );
}

function PlusIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M8 3.3v9.4M3.3 8h9.4" />
    </svg>
  );
}

function ToolsIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M6 2.2v2.6M10 2.2v2.6M4.3 4.8h7.4v2.4a3.7 3.7 0 0 1-7.4 0V4.8ZM8 10.9v3" />
    </svg>
  );
}

function MemoryIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <ellipse cx="8" cy="4.2" rx="4.8" ry="2" />
      <path d="M3.2 4.2v7.6c0 1.1 2.15 2 4.8 2s4.8-.9 4.8-2V4.2M3.2 8c0 1.1 2.15 2 4.8 2s4.8-.9 4.8-2" />
    </svg>
  );
}

function ModelIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <rect x="2.6" y="3.4" width="10.8" height="7.2" rx="1.6" />
      <path d="M8 10.6v2.2M5.4 12.8h5.2M5.4 6h.2M10.4 6h.2M8 6h.2M5.4 8h.2M8 8h.2M10.4 8h.2" />
    </svg>
  );
}

function ChevronDown() {
  return (
    <svg className="icon icon--sm" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M4.5 6.5 8 10l3.5-3.5" />
    </svg>
  );
}

function SendIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M13.7 2.3 2.5 6.6c-.3.12-.3.54 0 .66l4.3 1.7 1.7 4.3c.12.3.54.3.66 0L13.7 2.3Z" />
      <path d="m6.9 8.9 2.7-2.7" />
    </svg>
  );
}

function FileIcon() {
  return (
    <svg className="icon icon--sm" viewBox="0 0 16 16" aria-hidden="true">
      <path d="M4.4 2.2h4.5l3.3 3.3v7.1c0 .66-.54 1.2-1.2 1.2H4.4c-.66 0-1.2-.54-1.2-1.2V3.4c0-.66.54-1.2 1.2-1.2Z" />
      <path d="M8.8 2.4v2.2c0 .55.45 1 1 1H12" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
      <path d="m4.3 4.3 7.4 7.4M11.7 4.3l-7.4 7.4" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg className="icon icon--sm" viewBox="0 0 16 16" aria-hidden="true">
      <path d="m3.8 8.4 2.7 2.7 5.7-6" />
    </svg>
  );
}
