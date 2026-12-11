import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { UiMessage } from "@harness/core/projection";
import type { ViewProps } from "../../lib/contracts";
import { ApprovalCard } from "./ApprovalCard";
import { QuestionCard } from "./QuestionCard";
import { AgentAvatar, AgentTurn, Markdown, ReasoningBlock, UserMessage } from "./Message";
import { prefillComposer } from "./Composer";
import { Dots, Spinner, describeToolCounts, toolActivity } from "./ToolCard";
import "../../styles/chat.css";

const BANNER_DISMISS_MS = 7000;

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
  const segments = toSegments(messages);
  const lastMessage = messages[messages.length - 1];
  const approvals = view.projection?.approvals ?? [];
  const questions = view.projection?.questions ?? [];
  const streamingActive = view.streaming.active;
  const streamingText = view.streaming.text;
  const streamingReasoning = view.streaming.reasoning;
  const renderedStreamingText = useThrottledValue(streamingText, 100);
  const running = streamingActive || view.projection?.status === "running";
  const empty = messages.length === 0 && !streamingActive && !running;
  const sessionPending = !view.projection && !view.error;
  const activity = runningActivity(messages) ?? (streamingActive ? "Reasoning" : "Waiting for the model");

  let lastUserIndex = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "user") {
      lastUserIndex = index;
      break;
    }
  }
  const turnCalls = messages.slice(lastUserIndex + 1).flatMap((message) => message.toolCalls);
  const failedCalls = turnCalls.filter((call) => call.status === "error").length;
  const turnBanner: { tone: "is-ok" | "is-warn"; label: string } | undefined =
    !running &&
    !streamingActive &&
    approvals.length === 0 &&
    lastMessage?.role === "assistant" &&
    turnCalls.length > 0 &&
    turnCalls.every((call) => call.status !== "running")
      ? failedCalls > 0
        ? { tone: "is-warn", label: `Run finished · ${failedCalls} of ${turnCalls.length} failed` }
        : { tone: "is-ok", label: `Run complete · ${describeToolCounts(turnCalls)}` }
      : undefined;

  const bannerKey = turnBanner?.label;
  const [dismissedBanner, setDismissedBanner] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (!bannerKey) {
      setDismissedBanner(undefined);
      return;
    }
    const timer = window.setTimeout(() => setDismissedBanner(bannerKey), BANNER_DISMISS_MS);
    return () => window.clearTimeout(timer);
  }, [bannerKey]);
  const showBanner = turnBanner !== undefined && dismissedBanner !== bannerKey;

  const copyResponse = (text: string) => {
    if (!text) {
      actions.toast("Nothing to copy");
      return;
    }
    void navigator.clipboard.writeText(text).then(
      () => actions.toast("Response copied"),
      () => actions.toast("Could not copy the response"),
    );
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
    approvals[0]?.approvalId,
    questions[0]?.questionId,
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

            {empty && (view.loading || sessionPending) && <LoadingState />}
            {empty && !view.loading && !sessionPending && <EmptyState onPick={prefillComposer} />}

            {segments.map((segment, index) => {
              const isLast = index === segments.length - 1;
              return (
                <Fragment key={segment.user?.id ?? segment.assistants[0]?.id ?? index}>
                  {segment.user && <UserMessage message={segment.user} />}
                  {segment.assistants.length > 0 && (
                    <AgentTurn messages={segment.assistants} working={running && isLast} />
                  )}
                </Fragment>
              );
            })}

            {(streamingActive || running) && (
              <div
                className={`message message--agent chat__streaming${lastMessage?.role === "assistant" ? " is-continuation" : ""}`}
                aria-live="polite"
              >
                {lastMessage?.role !== "assistant" && <AgentAvatar working />}
                <div className="message__body">
                  {streamingReasoning && <ReasoningBlock text={streamingReasoning} live />}
                  {renderedStreamingText ? (
                    <Markdown text={renderedStreamingText} />
                  ) : (
                    !streamingReasoning && (
                      <div className="chat__thinking">
                        <Spinner />
                        <span>{activity}</span>
                        <Dots />
                      </div>
                    )
                  )}
                </div>
              </div>
            )}

            {(!atBottom || showBanner) && (
              <div className="chat__tail">
                {showBanner && turnBanner && (
                  <div className={`inline-banner ${turnBanner.tone} chat__banner`}>
                    <span className="b-msg">
                      <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
                        <use href={turnBanner.tone === "is-warn" ? "#i-alert" : "#i-check"} />
                      </svg>
                      {turnBanner.label}
                    </span>
                    <span className="b-acts">
                      <button type="button" className="btn btn--ghost btn--sm" onClick={() => actions.forkSession()}>
                        Fork run
                      </button>
                      <button type="button" className="btn btn--sm" onClick={() => copyResponse(lastMessage?.text ?? "")}>
                        Copy response
                      </button>
                    </span>
                  </div>
                )}
                {!atBottom && (
                  <button type="button" className="chat__jump" onClick={jumpToLatest}>
                    <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
                      <path d="M4.5 6.5 8 10l3.5-3.5" />
                    </svg>
                    <span>Jump to latest</span>
                  </button>
                )}
              </div>
            )}

            {(approvals.length > 0 || questions.length > 0) && (
              <div className="chat__dock">
                {approvals.map((approval, index) => (
                  <ApprovalCard key={approval.approvalId} approval={approval} actions={actions} primary={index === 0} />
                ))}
                {questions.map((question) => (
                  <QuestionCard key={question.questionId} question={question} actions={actions} />
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

function useThrottledValue<T>(value: T, intervalMs: number): T {
  const [throttled, setThrottled] = useState(value);
  const lastRef = useRef(0);
  const timerRef = useRef<number | undefined>(undefined);
  useEffect(() => {
    const elapsed = Date.now() - lastRef.current;
    if (elapsed >= intervalMs) {
      lastRef.current = Date.now();
      setThrottled(value);
      return;
    }
    timerRef.current = window.setTimeout(() => {
      lastRef.current = Date.now();
      setThrottled(value);
    }, intervalMs - elapsed);
    return () => window.clearTimeout(timerRef.current);
  }, [value, intervalMs]);
  return throttled;
}

interface ChatSegment {
  user?: UiMessage;
  assistants: UiMessage[];
}

function toSegments(messages: UiMessage[]): ChatSegment[] {
  const segments: ChatSegment[] = [];
  let current: ChatSegment | undefined;
  for (const message of messages) {
    if (message.role === "user") {
      current = { user: message, assistants: [] };
      segments.push(current);
      continue;
    }
    if (!current) {
      current = { assistants: [] };
      segments.push(current);
    }
    current.assistants.push(message);
  }
  return segments;
}

function runningActivity(messages: UiMessage[]): string | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (!message || message.role !== "assistant") continue;
    const running = [...message.toolCalls].reverse().find((call) => call.status === "running");
    if (running) return toolActivity(running);
  }
  return undefined;
}

function EmptyState({ onPick }: { onPick: (prompt: string) => void }) {
  return (
    <div className="chat__empty">
      <span className="empty__icon" aria-hidden="true">
        <img className="brand-logo" src="/brand/subq-symbol.svg" alt="" width={18} height={18} />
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

