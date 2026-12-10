import { useLayoutEffect, useRef, useState } from "react";
import type { UiMessage, UiToolCall } from "@harness/core/projection";
import type { ViewProps, QueuedMessage } from "../../lib/contracts";
import { removeQueuedMessage, moveQueuedMessage, steerQueuedMessage } from "../../lib/api";
import { ApprovalCard } from "./ApprovalCard";
import { AgentAvatar, Markdown, Message } from "./Message";
import { prefillComposer } from "./Composer";
import { Dots, Spinner, toolTarget, toolTitle } from "./ToolCard";
import "../../styles/chat.css";

const SUGGESTIONS = [
  {
    title: "Explain this codebase",
    hint: "Map the architecture and main entry points",
    prompt: "Explain the architecture of this codebase and where the main entry points are.",
  },
  {
    title: "Find and fix a bug",
    hint: "Trace a failure and patch it",
    prompt: "Find the most likely bug in my current changes, explain it, and fix it.",
  },
  {
    title: "Write tests",
    hint: "Cover the last change and run them",
    prompt: "Write tests for the last change and run them.",
  },
  {
    title: "Review my diff",
    hint: "Check correctness and edge cases",
    prompt: "Review my uncommitted changes for correctness, edge cases, and style.",
  },
];

export function ChatView({ view, actions }: ViewProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const atBottomRef = useRef(true);
  const [atBottom, setAtBottom] = useState(true);

  const messages = view.projection?.messages ?? [];
  const lastMessage = messages[messages.length - 1];
  const queue = view.queue;
  const approval = view.pendingApproval;
  const streamingActive = view.streaming.active;
  const streamingText = view.streaming.text;
  const running = streamingActive || view.projection?.status === "running";
  const empty = messages.length === 0 && !streamingActive && !running;
  const activity = runningActivity(messages) ?? (streamingActive ? "Reasoning" : "Waiting for the model");

  const steerMessage = (messageId: string) => {
    const sessionId = view.activeSessionId;
    if (!sessionId) return;
    void steerQueuedMessage(sessionId, messageId).then((result) => {
      if (!result.ok) {
        actions.toast(result.status === 404 ? "This server does not support queue actions yet. Restart subq web." : (result.error ?? "Failed to steer message"));
        return;
      }
      if (!result.data?.steered) actions.toast("That message is no longer steerable.");
    });
  };

  const removeMessage = (messageId: string) => {
    const sessionId = view.activeSessionId;
    if (!sessionId) return;
    void removeQueuedMessage(sessionId, messageId).then((result) => {
      if (!result.ok) {
        actions.toast(result.status === 404 ? "This server does not support queue actions yet. Restart subq web." : (result.error ?? "Failed to remove message"));
        return;
      }
      if (!result.data?.removed) actions.toast("That message is already running.");
    });
  };

  const moveMessage = (messageId: string, offset: number) => {
    const sessionId = view.activeSessionId;
    if (!sessionId) return;
    void moveQueuedMessage(sessionId, messageId, offset).then((result) => {
      if (!result.ok) actions.toast(result.error ?? "Failed to reorder message");
    });
  };

  const retryMessage = (item: QueuedMessage) => {
    actions.send({
      text: item.text,
      ...(item.attachments && item.attachments.length > 0 ? { attachments: item.attachments } : {}),
    });
    removeMessage(item.id);
  };

  const onScroll = () => {
    const element = scrollRef.current;
    if (!element) return;
    const nearBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 56;
    atBottomRef.current = nearBottom;
    setAtBottom(nearBottom);
  };

  useLayoutEffect(() => {
    if (!atBottomRef.current && lastMessage?.role !== "user") return;
    const element = scrollRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [
    view.projection?.lastSeq,
    lastMessage,
    streamingText,
    streamingActive,
    queue.length,
    approval?.approvalId,
    running,
  ]);

  useLayoutEffect(() => {
    atBottomRef.current = true;
    setAtBottom(true);
    const element = scrollRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [view.activeSessionId]);

  const jumpToLatest = () => {
    const element = scrollRef.current;
    if (!element) return;
    atBottomRef.current = true;
    setAtBottom(true);
    element.scrollTop = element.scrollHeight;
  };

  return (
    <div className="chat">
      <div className="chat__main">
        <div className="chat__scroll" ref={scrollRef} onScroll={onScroll} aria-label="Conversation">
          <div className="col chat__col">
            {view.error && (
              <div className="chat__error" role="alert">
                {view.error}
              </div>
            )}

            {empty && view.loading && <LoadingState />}
            {empty && !view.loading && <EmptyState onPick={prefillComposer} />}

            {messages.map((message) => (
              <Message key={message.id} message={message} />
            ))}

            {streamingActive && (
              <div className="message message--agent chat__streaming" aria-live="polite">
                <AgentAvatar />
                <div className="message__body">
                  {streamingText ? (
                    <Markdown text={streamingText} />
                  ) : (
                    <div className="chat__thinking">
                      <Spinner />
                      <span>{activity}</span>
                      <Dots />
                    </div>
                  )}
                </div>
              </div>
            )}

            {running && !streamingActive && (
              <div className="chat__working" aria-live="polite">
                <Spinner />
                <span>{activity}</span>
              </div>
            )}

            {(queue.length > 0 || approval || !atBottom) && (
              <div className="chat__dock">
                {!atBottom && (
                  <button type="button" className="chat__jump" onClick={jumpToLatest}>
                    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
                      <path d="M4.5 6.5 8 10l3.5-3.5" />
                    </svg>
                    <span>Jump to latest</span>
                  </button>
                )}
                {queue.length > 0 && (
                  <div className="chat__queue" aria-label="Message queue">
                    {queue.filter((item) => item.status !== "running").map((item) => {
                      const queuedIds = queue.filter((entry) => entry.status === "queued").map((entry) => entry.id);
                      const position = queuedIds.indexOf(item.id);
                      return (
                        <div className={`chat__queue-chip is-${item.status}`} key={item.id}>
                          {item.status === "running" ? <span className="badge badge--live">running</span> : null}
                          {item.status === "completed" ? (
                            <svg className="icon icon--sm chat__queue-state" aria-hidden="true"><use href="#i-check" /></svg>
                          ) : null}
                          {item.status === "failed" ? (
                            <svg className="icon icon--sm chat__queue-state is-error" aria-hidden="true"><use href="#i-x" /></svg>
                          ) : null}
                          <span className="chat__queue-text truncate" title={item.error ?? item.text}>
                            {item.text}
                          </span>
                          {item.attachments && item.attachments.length > 0 && (
                            <span className="chat__queue-count">+{item.attachments.length}</span>
                          )}
                          {item.status === "queued" ? (
                            <span className="chat__queue-actions">
                              <button
                                type="button"
                                className="chat__queue-move"
                                aria-label="Move earlier"
                                title="Move earlier"
                                disabled={position <= 0}
                                onClick={() => moveMessage(item.id, -1)}
                              >
                                <svg className="icon" aria-hidden="true"><use href="#i-left" /></svg>
                              </button>
                              <button
                                type="button"
                                className="chat__queue-move"
                                aria-label="Move later"
                                title="Move later"
                                disabled={position === -1 || position >= queuedIds.length - 1}
                                onClick={() => moveMessage(item.id, 1)}
                              >
                                <svg className="icon" aria-hidden="true"><use href="#i-right" /></svg>
                              </button>
                              <button
                                type="button"
                                className="chat__queue-steer"
                                aria-label={`Steer queued message: ${item.text}`}
                                title="Stop the current step and send this now"
                                disabled={!running}
                                onClick={() => steerMessage(item.id)}
                              >
                                Steer
                              </button>
                              <button
                                type="button"
                                className="chat__queue-remove"
                                aria-label={`Remove queued message: ${item.text}`}
                                title="Remove from queue"
                                onClick={() => removeMessage(item.id)}
                              >
                                <svg className="icon" aria-hidden="true"><use href="#i-close" /></svg>
                              </button>
                            </span>
                          ) : item.status === "failed" ? (
                            <span className="chat__queue-actions">
                              <button type="button" className="chat__queue-steer" onClick={() => retryMessage(item)}>
                                Retry
                              </button>
                              <button type="button" className="chat__queue-remove" aria-label="Dismiss" onClick={() => removeMessage(item.id)}>
                                <svg className="icon" aria-hidden="true"><use href="#i-close" /></svg>
                              </button>
                            </span>
                          ) : item.status === "completed" ? (
                            <button type="button" className="chat__queue-remove" aria-label="Dismiss" onClick={() => removeMessage(item.id)}>
                              <svg className="icon" aria-hidden="true"><use href="#i-close" /></svg>
                            </button>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                )}
                {approval && <ApprovalCard approval={approval} actions={actions} />}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function runningActivity(messages: UiMessage[]): string | undefined {
  const lastAssistant = [...messages].reverse().find((message) => message.role === "assistant");
  if (!lastAssistant) return undefined;
  const running = [...lastAssistant.toolCalls].reverse().find((call) => call.status === "running");
  return running ? describeCall(running) : undefined;
}

function describeCall(call: UiToolCall): string {
  const target = toolTarget(call);
  switch (call.name) {
    case "read":
      return target ? `Reading ${target}` : "Reading";
    case "glob":
    case "grep":
      return target ? `Searching ${target}` : "Searching";
    case "edit":
    case "write":
    case "multi_edit":
      return target ? `Editing ${target}` : "Editing";
    case "shell":
      return target ? `Running ${target}` : "Running a command";
    case "task":
      return "Delegating";
    case "web_fetch":
    case "web_search":
      return target ? `Fetching ${target}` : "Fetching";
    case "todo_write":
      return "Updating the plan";
    case "mcp_invoke":
      return `Calling ${target || "tool"}`;
    default:
      if (call.name.startsWith("mcp__")) return `Calling ${call.name.slice(5)}`;
      return target ? `${toolTitle(call.name)}: ${target}` : toolTitle(call.name);
  }
}

function EmptyState({ onPick }: { onPick: (prompt: string) => void }) {
  return (
    <div className="chat__empty">
      <span className="empty__icon" aria-hidden="true">
        <svg className="icon" viewBox="0 0 16 16">
          <path d="M8 1.9 13.3 4.95v6.1L8 14.1l-5.3-3.05v-6.1L8 1.9Z" />
          <path d="M2.9 5.1 8 8l5.1-2.9M8 8v5.9" />
        </svg>
      </span>
      <h2 className="empty__title">What are we building?</h2>
      <p className="empty__text">
        Describe a task, paste an error, or pick a starting point. The agent can read files, run commands, and edit
        code in this workspace.
      </p>
      <div className="chat__suggestions">
        {SUGGESTIONS.map((suggestion) => (
          <button
            type="button"
            className="chat__suggestion"
            key={suggestion.title}
            onClick={() => onPick(suggestion.prompt)}
          >
            <span className="chat__suggestion-title">{suggestion.title}</span>
            <span className="chat__suggestion-hint">{suggestion.hint}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

function LoadingState() {
  return (
    <div className="chat__loading" aria-label="Loading conversation">
      <span className="skeleton skeleton--text" />
      <span className="skeleton skeleton--text" />
      <span className="skeleton skeleton--text" />
    </div>
  );
}

export default ChatView;

