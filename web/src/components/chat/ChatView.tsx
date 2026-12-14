import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import type { UiMessage } from "@harness/core/projection";
import type { ViewProps } from "../../lib/contracts";
import { ApprovalCard } from "./ApprovalCard";
import { QuestionCard } from "./QuestionCard";
import { AgentAvatar, AgentTurn, Markdown, ReasoningBlock, UserMessage } from "./Message";
import { SubagentWindow, type SubagentWindowEntry } from "./SubagentWindow";
import { Dots, describeToolCounts, toolActivity } from "./ToolCard";
import { isResizing } from "../../lib/useResizable";
import "../../styles/chat.css";

const BANNER_DISMISS_MS = 7000;
const NEAR_BOTTOM_PX = 56;
const SCROLL_MEMORY_PREFIX = "subq:scroll:";
const SCROLL_SAVE_MS = 200;

function readScrollMemory(sessionId: string): number | undefined {
  try {
    const raw = window.localStorage.getItem(SCROLL_MEMORY_PREFIX + sessionId);
    if (raw === null) return undefined;
    const top = Number(raw);
    return Number.isFinite(top) ? top : undefined;
  } catch {
    return undefined;
  }
}

function writeScrollMemory(sessionId: string, top: number): void {
  try {
    window.localStorage.setItem(SCROLL_MEMORY_PREFIX + sessionId, String(top));
  } catch {
    return;
  }
}

export function ChatView({ view, actions }: ViewProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const releasedRef = useRef(false);
  const lastScrollTopRef = useRef(0);
  const lastMessageIdRef = useRef<string | undefined>(undefined);
  const programmaticRef = useRef(false);
  const scrollMemoryRef = useRef<Map<string, number>>(new Map());
  const restoreRef = useRef<number | undefined>(undefined);
  const saveTimerRef = useRef<number | undefined>(undefined);
  const pendingSaveRef = useRef<{ sessionId: string; top: number } | undefined>(undefined);
  const jumpFrameRef = useRef<number | undefined>(undefined);
  const jumpStartedAtRef = useRef(0);
  const [atBottom, setAtBottom] = useState(true);
  const [inspecting, setInspecting] = useState<SubagentWindowEntry[]>([]);
  const [activeSubagent, setActiveSubagent] = useState<string | undefined>(undefined);
  const listAnchorRef = useRef<HTMLDivElement | null>(null);
  const segmentsRef = useRef<ChatSegment[]>([]);
  const scrollbarDragRef = useRef(false);
  const [listMargin, setListMargin] = useState(0);

  const messages = view.projection?.messages ?? [];
  const projectionSeq = view.projection?.lastSeq;
  // The projection mutates its message array in place, so the sequence number
  // is the invalidation signal; streaming token updates keep both stable.
  const segments = useMemo(() => toSegments(messages), [messages, projectionSeq]);
  const subagentAccess = useMemo(() => {
    const ids = new Map<string, string>();
    const statuses = new Map<string, string>();
    for (const subagent of view.projection?.subagents ?? []) {
      const first = subagent.description.split("\n")[0] ?? "";
      for (const key of new Set([subagent.description, first.length > 140 ? `${first.slice(0, 140)}…` : first])) {
        ids.set(key, subagent.childSessionId);
        statuses.set(key, subagent.status);
      }
    }
    return {
      ids,
      statuses,
      inspect: (sessionId: string, title: string) => {
        setInspecting((current) =>
          current.some((entry) => entry.sessionId === sessionId) ? current : [...current, { sessionId, title }],
        );
        setActiveSubagent(sessionId);
      },
    };
  }, [view.projection?.subagents]);

  // Only the segments near the viewport are mounted, so very long sessions
  // stay cheap no matter how much history they hold.
  segmentsRef.current = segments;
  const getSegmentKey = useCallback((index: number) => {
    const segment = segmentsRef.current[index];
    return segment?.user?.id ?? segment?.assistants[0]?.id ?? index;
  }, []);
  const virtualizer = useVirtualizer({
    count: segments.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 180,
    getItemKey: getSegmentKey,
    overscan: 10,
    scrollMargin: listMargin,
  });

  // The list does not start at the top of the scroller (error banner, empty
  // state), so its offset is the virtualizer's scroll margin.
  useLayoutEffect(() => {
    const anchor = listAnchorRef.current;
    if (!anchor) return;
    setListMargin(anchor.offsetTop);
  }, [view.error, messages.length, view.activeSessionId]);

  // While the scrollbar thumb is being dragged, the pointer owns the scroll
  // position: correcting it on measurement makes the thumb slip off the cursor.
  useLayoutEffect(() => {
    virtualizer.shouldAdjustScrollPositionOnItemSizeChange = (item, _delta, instance) => {
      if (scrollbarDragRef.current) return false;
      return item.start < (instance.scrollOffset ?? 0);
    };
  }, [virtualizer]);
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
  const runningLabel = runningActivity(messages);
  const activity = runningLabel ?? (streamingActive ? "Reasoning" : "Waiting for the model");
  const dockLabel =
    approvals.length > 0 || questions.length > 0 ? "Waiting on you" : runningLabel ? undefined : activity;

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

  const scheduleScrollSave = (sessionId: string, top: number): void => {
    pendingSaveRef.current = { sessionId, top };
    if (saveTimerRef.current !== undefined) return;
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = undefined;
      const pending = pendingSaveRef.current;
      pendingSaveRef.current = undefined;
      if (pending) writeScrollMemory(pending.sessionId, pending.top);
    }, SCROLL_SAVE_MS);
  };

  useEffect(() => {
    return () => {
      if (saveTimerRef.current !== undefined) window.clearTimeout(saveTimerRef.current);
      if (jumpFrameRef.current !== undefined) cancelAnimationFrame(jumpFrameRef.current);
      const pending = pendingSaveRef.current;
      if (pending) writeScrollMemory(pending.sessionId, pending.top);
    };
  }, []);

  const onScroll = () => {
    const element = scrollRef.current;
    if (!element) return;
    if (isResizing()) return;
    const sessionId = view.activeSessionId;
    if (sessionId && view.projection?.id === sessionId) {
      scrollMemoryRef.current.set(sessionId, element.scrollTop);
      scheduleScrollSave(sessionId, element.scrollTop);
    }
    const top = element.scrollTop;
    const distance = element.scrollHeight - top - element.clientHeight;
    if (!programmaticRef.current) {
      if (top < lastScrollTopRef.current - 2) {
        releasedRef.current = true;
        stickRef.current = false;
      } else if (distance < 4) {
        releasedRef.current = false;
        stickRef.current = true;
      } else if (releasedRef.current) {
        stickRef.current = false;
      }
    }
    lastScrollTopRef.current = top;
    setAtBottom(distance < NEAR_BOTTOM_PX);
  };

  const scrollToBottom = useCallback((): void => {
    const element = scrollRef.current;
    if (!element) return;
    programmaticRef.current = true;
    element.scrollTop = element.scrollHeight;
    lastScrollTopRef.current = element.scrollTop;
    requestAnimationFrame(() => {
      programmaticRef.current = false;
    });
  }, []);

  // Off-screen messages are skipped (content-visibility: auto) with estimated
  // heights, so scrollHeight can be short right after a jump. Re-pin once the
  // revealed content has laid out.
  const settleToBottom = useCallback((element: HTMLDivElement): void => {
    const pin = (): void => {
      if (scrollRef.current !== element || !stickRef.current) return;
      element.scrollTop = element.scrollHeight;
      lastScrollTopRef.current = element.scrollTop;
    };
    pin();
    requestAnimationFrame(() => {
      pin();
      requestAnimationFrame(pin);
    });
  }, []);

  const releaseStick = useCallback((): void => {
    releasedRef.current = true;
    stickRef.current = false;
    setAtBottom(false);
  }, []);

  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const onWheel = (event: WheelEvent): void => {
      if (event.deltaY >= 0) return;
      if (jumpFrameRef.current !== undefined) return;
      if (element.scrollTop > 0) releaseStick();
    };
    let lastTouchY: number | undefined;
    const onTouchStart = (event: TouchEvent): void => {
      lastTouchY = event.touches[0]?.clientY;
    };
    const onTouchMove = (event: TouchEvent): void => {
      const y = event.touches[0]?.clientY;
      if (element.scrollTop > 0 && lastTouchY !== undefined && y !== undefined && y > lastTouchY) releaseStick();
      lastTouchY = y;
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      const target = event.target;
      if (target instanceof HTMLElement && target.closest("input, textarea, select, [contenteditable='true']")) return;
      if (event.key === "ArrowUp" || event.key === "PageUp" || event.key === "Home") releaseStick();
    };
    const onPointerDown = (event: PointerEvent): void => {
      const rect = element.getBoundingClientRect();
      const onScrollbar =
        event.clientX - rect.left >= element.clientWidth || event.clientY - rect.top >= element.clientHeight;
      if (!onScrollbar) return;
      scrollbarDragRef.current = true;
      releaseStick();
    };
    const onPointerUp = (): void => {
      scrollbarDragRef.current = false;
    };
    element.addEventListener("wheel", onWheel, { passive: true });
    element.addEventListener("touchstart", onTouchStart, { passive: true });
    element.addEventListener("touchmove", onTouchMove, { passive: true });
    element.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointerup", onPointerUp);
    window.addEventListener("pointercancel", onPointerUp);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      element.removeEventListener("wheel", onWheel);
      element.removeEventListener("touchstart", onTouchStart);
      element.removeEventListener("touchmove", onTouchMove);
      element.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointerup", onPointerUp);
      window.removeEventListener("pointercancel", onPointerUp);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [releaseStick]);

  useLayoutEffect(() => {
    const sessionId = view.activeSessionId;
    if (!sessionId) return;
    lastMessageIdRef.current = lastMessage?.id;
    const saved = scrollMemoryRef.current.get(sessionId) ?? readScrollMemory(sessionId);
    if (saved === undefined) {
      restoreRef.current = undefined;
      stickRef.current = true;
      releasedRef.current = false;
      setAtBottom(true);
      scrollToBottom();
      return;
    }
    scrollMemoryRef.current.set(sessionId, saved);
    restoreRef.current = saved;
  }, [view.activeSessionId, scrollToBottom]);

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    if (restoreRef.current !== undefined && view.projection?.id === view.activeSessionId) {
      const top = restoreRef.current;
      restoreRef.current = undefined;
      programmaticRef.current = true;
      element.scrollTop = top;
      requestAnimationFrame(() => {
        programmaticRef.current = false;
      });
      const nearBottom = element.scrollHeight - element.scrollTop - element.clientHeight < NEAR_BOTTOM_PX;
      stickRef.current = nearBottom;
      lastScrollTopRef.current = element.scrollTop;
      lastMessageIdRef.current = lastMessage?.id;
      setAtBottom(nearBottom);
      return;
    }
    if (lastMessage?.role === "user" && lastMessage.id !== lastMessageIdRef.current) {
      stickRef.current = true;
      releasedRef.current = false;
    }
    lastMessageIdRef.current = lastMessage?.id;
    if (!stickRef.current) return;
    if (jumpFrameRef.current !== undefined) return;
    scrollToBottom();
  }, [
    view.projection,
    view.activeSessionId,
    lastMessage,
    streamingText,
    streamingActive,
    approvals[0]?.approvalId,
    questions[0]?.questionId,
    running,
    scrollToBottom,
  ]);

  useEffect(() => {
    const element = scrollRef.current;
    const content = element?.firstElementChild;
    if (!element || !content) return;
    let lastWidth = element.clientWidth;
    const observer = new ResizeObserver(() => {
      const width = element.clientWidth;
      if (width !== lastWidth) {
        lastWidth = width;
        return;
      }
      if (!stickRef.current) return;
      programmaticRef.current = true;
      element.scrollTop = element.scrollHeight;
      requestAnimationFrame(() => {
        programmaticRef.current = false;
      });
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, []);

  const jumpToLatest = () => {
    const element = scrollRef.current;
    if (!element) return;
    stickRef.current = true;
    releasedRef.current = false;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      scrollToBottom();
      setAtBottom(true);
      return;
    }
    if (jumpFrameRef.current !== undefined) cancelAnimationFrame(jumpFrameRef.current);
    programmaticRef.current = true;
    jumpStartedAtRef.current = performance.now();
    const start = element.scrollTop;
    const startedAt = jumpStartedAtRef.current;
    const frame = (now: number): void => {
      if (scrollRef.current !== element) {
        jumpFrameRef.current = undefined;
        programmaticRef.current = false;
        return;
      }
      if (!stickRef.current) {
        jumpFrameRef.current = undefined;
        programmaticRef.current = false;
        const nearBottom = element.scrollHeight - element.scrollTop - element.clientHeight < NEAR_BOTTOM_PX;
        setAtBottom(nearBottom);
        return;
      }
      const target = element.scrollHeight - element.clientHeight;
      const progress = Math.min(1, (now - startedAt) / 260);
      const eased = 1 - Math.pow(1 - progress, 3);
      element.scrollTop = start + (target - start) * eased;
      if (progress < 1) {
        jumpFrameRef.current = requestAnimationFrame(frame);
      } else {
        jumpFrameRef.current = undefined;
        settleToBottom(element);
        programmaticRef.current = false;
        setAtBottom(true);
      }
    };
    jumpFrameRef.current = requestAnimationFrame(frame);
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
            {empty && !view.loading && !sessionPending && <EmptyState />}

            <div ref={listAnchorRef} />
            {segments.length > 0 && (
              <div className="chat__virtual" style={{ height: virtualizer.getTotalSize() }}>
                {virtualizer.getVirtualItems().map((row) => {
                  const segment = segments[row.index];
                  if (!segment) return null;
                  return (
                    <div
                      key={row.key}
                      data-index={row.index}
                      ref={virtualizer.measureElement}
                      className="chat__virtual-item"
                      style={{ transform: `translateY(${row.start - listMargin}px)` }}
                    >
                      {segment.user && <UserMessage message={segment.user} />}
                      {segment.assistants.length > 0 && (
                        <AgentTurn
                          messages={segment.assistants}
                          working={running && row.index === segments.length - 1}
                          subagents={subagentAccess}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {(streamingActive || running) && (renderedStreamingText || streamingReasoning || !runningLabel) && (
              <div className="message message--agent chat__streaming" aria-live="polite">
                <AgentAvatar working />
                <div className="message__body">
                  {streamingReasoning && <ReasoningBlock text={streamingReasoning} live />}
                  {renderedStreamingText ? <Markdown text={renderedStreamingText} /> : null}
                  <div className="chat__working">
                    {dockLabel ? <span>{dockLabel}</span> : null}
                    <Dots />
                  </div>
                </div>
              </div>
            )}

            {showBanner && turnBanner && (
              <div className="chat__tail">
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
        {!atBottom && (
          <div className="chat__jump-dock">
            <button type="button" className="chat__jump" onClick={jumpToLatest}>
              <svg className="icon" viewBox="0 0 16 16" aria-hidden="true">
                <path d="M4.5 6.5 8 10l3.5-3.5" />
              </svg>
              <span>Jump to latest</span>
            </button>
          </div>
        )}
      </div>
      {inspecting.length > 0 ? (
        <SubagentWindow
          sessions={inspecting}
          activeId={activeSubagent}
          onSelect={setActiveSubagent}
          onClose={(sessionId) => {
            setInspecting((current) => current.filter((entry) => entry.sessionId !== sessionId));
            setActiveSubagent((active) => (active === sessionId ? undefined : active));
          }}
        />
      ) : null}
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

function EmptyState() {
  return (
    <div className="chat__empty">
      <img className="brand-logo empty__logo" src="/brand/subq-symbol.svg" alt="" width={40} height={40} />
      <h2 className="empty__title">What are we building?</h2>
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

