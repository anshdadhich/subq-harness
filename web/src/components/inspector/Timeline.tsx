import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from "react";
import type { FileSummary, StepSummary, TraceEntry } from "@harness/core/projection";
import type { ViewProps } from "../../lib/contracts";
import { isResizing, onResizeEnd } from "../../lib/useResizable";
import StepPopover from "./StepPopover";
import type { StepCallView } from "./StepPopover";

export interface TimelineProps extends ViewProps {
  onOpenFile(path: string): void;
}

const LANES = [
  { id: "model", label: "Model", top: 16 },
  { id: "tools", label: "Tools", top: 38 },
  { id: "files", label: "Files", top: 60 },
] as const;

const PLOT_LEFT = 52;
const PLOT_RIGHT = 6;
const STORAGE_KEY = "subq:inspector:timeline-collapsed";
const POPOVER_GAP = 14;
const VIEWPORT_MARGIN = 8;

interface TimelineEntry {
  trace: TraceEntry;
  start: number;
  end: number;
}

interface StepSpan {
  start: number;
  end: number;
}

// A long run holds thousands of trace markers, many landing on the same pixel.
// Keep one marker per ~3px bucket (preferring bars and live/error events) so
// the strip looks the same with a fraction of the nodes.
function densifyEntries(entries: TimelineEntry[], xOf: (time: number) => number): TimelineEntry[] {
  if (entries.length <= 160) return entries;
  const buckets = new Map<number, TimelineEntry>();
  for (const entry of entries) {
    const key = Math.round(xOf(entry.start) / 3);
    const current = buckets.get(key);
    if (!current || markerRank(entry) >= markerRank(current)) buckets.set(key, entry);
  }
  return [...buckets.values()].sort((a, b) => a.start - b.start);
}

function markerRank(entry: TimelineEntry): number {
  const bar = entry.end - entry.start > 0.05 ? 2 : 0;
  const status = entry.trace.status === "error" ? 2 : entry.trace.status === "running" ? 1 : 0;
  return bar + status;
}

interface PopoverLayout {
  left: number;
  top: number;
  caret: number;
  below: boolean;
}

function prefersReducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

function scrollToStep(stepId: string): void {
  const targets = Array.from(document.querySelectorAll<HTMLElement>("[data-step-id]"));
  const target = targets.find((element) => element.dataset.stepId === stepId);
  if (!target) return;
  target.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "center" });
}

function formatSeconds(value: number): string {
  if (value >= 60) {
    const minutes = Math.floor(value / 60);
    const seconds = Math.round(value % 60);
    return `${minutes}:${String(seconds).padStart(2, "0")}`;
  }
  return `${Math.round(value * 10) / 10}s`;
}

function formatSpan(start: number, end: number): string {
  const short = (value: number) => `${Math.floor(value / 60)}:${String(Math.floor(value % 60)).padStart(2, "0")}`;
  return `${short(start)} – ${short(end)}`;
}

const FILE_WRITE_CALL = /(edit|write|patch|apply|replace|create)/;

function samePath(a: string, b: string): boolean {
  const norm = (value: string): string => value.replace(/\\/g, "/").toLowerCase();
  const left = norm(a);
  const right = norm(b);
  return left === right || left.endsWith(`/${right}`) || right.endsWith(`/${left}`);
}

function findChangedFile(calls: StepCallView[], files: FileSummary[]): string | undefined {
  for (const call of calls) {
    if (!FILE_WRITE_CALL.test(call.name.toLowerCase())) continue;
    const match = files.find((file) => samePath(file.path, call.target));
    if (match) return match.path;
  }
  return undefined;
}

function buildCalls(step: StepSummary, span: StepSpan, entries: TimelineEntry[]): StepCallView[] {
  return step.items.map((item, index) => {
    const space = item.indexOf(" ");
    const name = space === -1 ? item : item.slice(0, space);
    const target = space === -1 ? "" : item.slice(space + 1);
    const match = entries.find(
      (entry) =>
        entry.trace.lane === "tools" &&
        entry.trace.name === name &&
        entry.start >= span.start - 0.5 &&
        entry.start <= span.end + 0.5,
    );
    const status: StepCallView["status"] =
      match?.trace.status === "error" ? "error" : match?.trace.status === "running" ? "running" : "ok";
    const meta = match?.trace.durationMs !== undefined ? `${match.trace.durationMs}ms` : match?.trace.detail;
    return {
      key: `${step.id}-${index}`,
      name,
      target,
      status,
      ...(meta ? { meta } : {}),
    };
  });
}

function Timeline({ view, actions, onOpenFile }: TimelineProps) {
  const projection = view.projection;
  const allTraces = projection?.traces ?? [];
  const allSteps = projection?.steps ?? [];
  const files = projection?.files ?? [];
  const status = projection?.status ?? "idle";
  const live = status === "running" || status === "waiting";

  const containerRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const segmentRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const closeTimer = useRef<number | undefined>(undefined);
  const [width, setWidth] = useState(0);
  const [selected, setSelected] = useState<number | null>(null);
  const [pinned, setPinned] = useState(false);
  const [popLayout, setPopLayout] = useState<PopoverLayout | null>(null);
  const [placementTick, setPlacementTick] = useState(0);
  const [probe, setProbe] = useState<{ x: number; time: number } | null>(null);
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return window.localStorage.getItem(STORAGE_KEY) === "1";
    } catch {
      return false;
    }
  });

  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    let pending = false;
    const measure = () => {
      if (isResizing()) {
        pending = true;
        return;
      }
      setWidth(element.clientWidth);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    const off = onResizeEnd(() => {
      if (!pending) return;
      pending = false;
      measure();
    });
    return () => {
      observer.disconnect();
      off();
    };
  }, [collapsed]);

  useEffect(
    () => () => {
      if (closeTimer.current !== undefined) window.clearTimeout(closeTimer.current);
    },
    [],
  );

  useEffect(() => {
    if (selected === null) return;
    const onShift = (event: Event) => {
      if (event.type === "scroll" && popoverRef.current?.contains(event.target as Node)) return;
      setPlacementTick((tick) => tick + 1);
    };
    window.addEventListener("resize", onShift);
    document.addEventListener("scroll", onShift, true);
    return () => {
      window.removeEventListener("resize", onShift);
      document.removeEventListener("scroll", onShift, true);
    };
  }, [selected]);

  useEffect(() => {
    if (selected === null) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (closeTimer.current !== undefined) window.clearTimeout(closeTimer.current);
      setSelected(null);
      setPinned(false);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [selected]);

  useEffect(() => {
    if (selected === null || pinned) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (containerRef.current?.contains(target) || popoverRef.current?.contains(target)) return;
      setSelected(null);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [selected, pinned]);

  const toggleCollapsed = () => {
    const next = !collapsed;
    setCollapsed(next);
    try {
      window.localStorage.setItem(STORAGE_KEY, next ? "1" : "0");
    } catch {}
    if (next) {
      setSelected(null);
      setPinned(false);
    }
  };

  const traces = allTraces;
  const steps = allSteps;

  const firstTs = traces[0]?.ts ?? steps[0]?.startedAt ?? projection?.startedAt ?? 0;
  const entries: TimelineEntry[] = traces.map((trace) => {
    const start = Math.max(0, (trace.ts - firstTs) / 1000);
    const duration = Math.max(0, (trace.durationMs ?? 0) / 1000);
    return { trace, start, end: start + duration };
  });
  const rawLast = entries.reduce((max, entry) => Math.max(max, entry.end), 0);
  const stepEnds = steps.map((step, index) => {
    const next = steps[index + 1];
    const raw = step.endedAt ?? next?.startedAt ?? (live ? Date.now() : firstTs + rawLast * 1000);
    return Math.max(step.startedAt, raw);
  });
  const lastT = Math.max(rawLast, ...stepEnds.map((end) => Math.max(0, (end - firstTs) / 1000)), 0);
  const axisTotal = Math.max(10, Math.ceil(lastT / 10) * 10);
  const plotWidth = Math.max(0, width - PLOT_LEFT - PLOT_RIGHT);
  const pxPerSec = axisTotal > 0 ? plotWidth / axisTotal : 0;
  const xOf = (time: number) => PLOT_LEFT + Math.min(axisTotal, Math.max(0, time)) * pxPerSec;
  const xInPlot = (time: number) => Math.min(axisTotal, Math.max(0, time)) * pxPerSec;

  const spans: StepSpan[] = steps.map((step, index) => {
    const start = Math.min(axisTotal, Math.max(0, (step.startedAt - firstTs) / 1000));
    const endValue = stepEnds[index] ?? step.startedAt;
    const end = Math.max(start + 0.4, Math.min(axisTotal, (endValue - firstTs) / 1000));
    return { start, end };
  });

  const activeIndex = selected !== null && selected < steps.length ? selected : null;
  const selectedStep = activeIndex !== null ? steps[activeIndex] : undefined;
  const selectedSpan = activeIndex !== null ? spans[activeIndex] : undefined;
  const calls = selectedStep && selectedSpan ? buildCalls(selectedStep, selectedSpan, entries) : [];
  const stepChangedFile = findChangedFile(calls, files);

  useLayoutEffect(() => {
    if (activeIndex === null) {
      setPopLayout(null);
      return;
    }
    const pop = popoverRef.current;
    const anchor = segmentRefs.current[activeIndex];
    if (!pop || !anchor) return;
    const anchorRect = anchor.getBoundingClientRect();
    const popRect = pop.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const popWidth = popRect.width || Math.min(380, vw - 24);
    const popHeight = popRect.height;
    const anchorX = anchorRect.left + anchorRect.width / 2;
    const left = Math.max(
      VIEWPORT_MARGIN,
      Math.min(anchorX - popWidth / 2, vw - popWidth - VIEWPORT_MARGIN),
    );
    let top = anchorRect.top - POPOVER_GAP - popHeight;
    let below = false;
    if (top < VIEWPORT_MARGIN) {
      top = anchorRect.bottom + POPOVER_GAP;
      below = true;
    }
    top = Math.max(VIEWPORT_MARGIN, Math.min(top, vh - popHeight - VIEWPORT_MARGIN));
    const caret = Math.max(18, Math.min(anchorX - left, popWidth - 22));
    setPopLayout({ left, top, caret, below });
  }, [activeIndex, placementTick, width, steps.length, calls.length, collapsed]);

  const cancelClose = () => {
    if (closeTimer.current !== undefined) {
      window.clearTimeout(closeTimer.current);
      closeTimer.current = undefined;
    }
  };

  const scheduleClose = () => {
    if (pinned) return;
    cancelClose();
    closeTimer.current = window.setTimeout(() => setSelected(null), 220);
  };

  const preview = (index: number) => {
    if (pinned) return;
    cancelClose();
    setSelected(index);
  };

  const keep = (index: number, reveal = false) => {
    cancelClose();
    setSelected(index);
    setPinned(true);
    const step = steps[index];
    if (reveal && step) scrollToStep(step.id);
  };

  const closePopover = () => {
    cancelClose();
    if (selected !== null && popoverRef.current?.contains(document.activeElement)) {
      segmentRefs.current[selected]?.focus({ preventScroll: true });
    }
    setSelected(null);
    setPinned(false);
  };

  const go = (delta: number) => {
    setSelected((index) => {
      if (index === null) return index;
      return Math.max(0, Math.min(steps.length - 1, index + delta));
    });
  };

  const stepIndexAt = (ts: number): number => {
    const time = Math.max(0, (ts - firstTs) / 1000);
    let best = -1;
    let bestDistance = Number.POSITIVE_INFINITY;
    spans.forEach((span, index) => {
      const distance = time < span.start ? span.start - time : time > span.end ? time - span.end : 0;
      if (distance < bestDistance) {
        best = index;
        bestDistance = distance;
      }
    });
    return best;
  };

  const openInChat = () => {
    if (selectedStep) scrollToStep(selectedStep.id);
  };

  const viewFiles = () => {
    if (!stepChangedFile) {
      actions.toast("No changed file in this step");
      return;
    }
    onOpenFile(stepChangedFile);
  };

  const onTimelinePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (steps.length === 0) return;
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect || pxPerSec <= 0) return;
    const offset = Math.min(plotWidth, Math.max(0, event.clientX - rect.left - PLOT_LEFT));
    const time = offset / pxPerSec;
    setProbe({ x: PLOT_LEFT + offset, time });
    const index = stepIndexAt(firstTs + time * 1000);
    if (index !== -1) preview(index);
  };

  const onTimelinePointerLeave = () => {
    setProbe(null);
    scheduleClose();
  };

  const onTrackKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    if (steps.length === 0) return;
    const focused = segmentRefs.current.findIndex((element) => element === document.activeElement);
    const from = focused === -1 ? activeIndex ?? 0 : focused;
    const next = Math.max(0, Math.min(steps.length - 1, from + (event.key === "ArrowRight" ? 1 : -1)));
    event.preventDefault();
    segmentRefs.current[next]?.focus();
  };

  const ticks = [0, 0.25, 0.5, 0.75, 1].map((fraction) => fraction * axisTotal);
  const empty = entries.length === 0 && steps.length === 0;
  const lanes = LANES.map((lane) => ({
    lane,
    items: densifyEntries(
      entries.filter((entry) => entry.trace.lane === lane.id),
      xOf,
    ),
  }));

  return (
    <section className="timeline-section" aria-label="Execution timeline">
      <div className="inspector-label timeline-section__head">
        <button type="button" className="timeline-section__toggle" aria-expanded={!collapsed} onClick={toggleCollapsed}>
          <svg
            className={`icon icon--sm timeline-section__chevron${collapsed ? "" : " is-open"}`}
            viewBox="0 0 16 16"
            aria-hidden="true"
          >
            <path d="M6.5 4.5 10 8l-3.5 3.5" />
          </svg>
          Timeline
        </button>
        <span>{steps.length} steps</span>
      </div>

      {!collapsed && (
        <div className="timeline-collapse__inner">
          <div
            ref={containerRef}
            className={`timeline timeline--run${empty ? " timeline--empty" : ""}`}
            role="group"
            aria-label="Execution timeline"
            onPointerEnter={cancelClose}
            onPointerMove={onTimelinePointerMove}
            onPointerLeave={onTimelinePointerLeave}
          >
            <div
              className="timeline__band"
              style={{
                left: selectedSpan ? xOf(selectedSpan.start) - 3 : 0,
                width: selectedSpan ? Math.max(6, (selectedSpan.end - selectedSpan.start) * pxPerSec + 6) : 0,
                opacity: selectedSpan ? 1 : 0,
              }}
              aria-hidden="true"
            />

            {empty ? (
              <div className="timeline__empty">No activity recorded</div>
            ) : (
              <>
                <div className="timeline__track" role="group" aria-label="Execution steps" onKeyDown={onTrackKeyDown}>
                  {steps.map((step, index) => {
                    const span = spans[index];
                    if (!span) return null;
                    return (
                      <button
                        key={step.id}
                        ref={(element) => {
                          segmentRefs.current[index] = element;
                        }}
                        type="button"
                        className={`timeline__segment${activeIndex === index ? " is-selected" : ""}${step.status === "running" ? " is-live" : ""}`}
                        style={{ left: xInPlot(span.start), width: Math.max(6, (span.end - span.start) * pxPerSec - 2) }}
                        aria-label={`${step.title}, ${formatSeconds(span.start)} to ${formatSeconds(span.end)}`}
                        aria-expanded={activeIndex === index}
                        aria-controls="timeline-step-popover"
                        onPointerEnter={() => preview(index)}
                        onFocus={() => preview(index)}
                        onClick={() => keep(index, true)}
                      />
                    );
                  })}
                  {axisTotal - lastT > 0.5 && (
                    <i
                      className="timeline__segment is-rest"
                      style={{ left: xInPlot(lastT) + 3, width: Math.max(0, (axisTotal - lastT) * pxPerSec - 4) }}
                      aria-hidden="true"
                    />
                  )}
                </div>

                {lanes.map(({ lane, items }) => (
                  <div key={lane.id} className="timeline__lane" style={{ top: lane.top }}>
                    <span className="timeline__lane-label">{lane.label}</span>
                    {items.map(({ trace, start, end }) => {
                        const isBar = end - start > 0.05;
                        const classes = ["timeline__event"];
                        if (trace.lane === "files") classes.push("is-square");
                        if (isBar) classes.push("is-bar");
                        if (trace.status === "running") classes.push("is-now");
                        if (trace.status === "error") classes.push("is-error");
                        if (selectedSpan && start >= selectedSpan.start && start < selectedSpan.end) classes.push("is-on");
                        const size = trace.lane === "model" ? 8 : 6;
                        return (
                          <button
                            key={trace.seq}
                            type="button"
                            tabIndex={-1}
                            className={classes.join(" ")}
                            title={`${trace.name}${trace.detail ? ` · ${trace.detail}` : ""}`}
                            aria-label={`${trace.name}${trace.detail ? `, ${trace.detail}` : ""}`}
                            style={
                              isBar
                                ? { left: xOf(start), width: Math.max(6, (end - start) * pxPerSec), height: 6 }
                                : { left: xOf(start), width: size, height: size }
                            }
                            onClick={() => {
                              const index = stepIndexAt(trace.ts);
                              if (index !== -1) keep(index, true);
                            }}
                          />
                        );
                      })}
                  </div>
                ))}

                <div className="timeline__ruler" aria-hidden="true" />
                <div className="timeline__axis" aria-hidden="true">
                  {ticks.map((tick) => (
                    <span key={tick} style={{ left: xOf(tick) }}>
                      {formatSeconds(tick)}
                    </span>
                  ))}
                </div>

                {live && (entries.length > 0 || steps.length > 0) && (
                  <i className="timeline__now" style={{ left: xOf(lastT) }} aria-hidden="true" />
                )}

                {probe && (
                  <>
                    <i className="timeline__probe" style={{ left: probe.x }} aria-hidden="true" />
                    <span className="timeline__readout" style={{ left: probe.x }} aria-hidden="true">
                      {formatSeconds(probe.time)}
                    </span>
                  </>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {selectedStep &&
        selectedSpan &&
        activeIndex !== null &&
        createPortal(
          <StepPopover
            rootRef={popoverRef}
            step={selectedStep}
            index={activeIndex}
            total={steps.length}
            spanLabel={formatSpan(selectedSpan.start, selectedSpan.end)}
            calls={calls}
            pinned={pinned}
            caretLeft={`${Math.round(popLayout?.caret ?? 0)}px`}
            changedFile={stepChangedFile}
            below={popLayout?.below ?? false}
            style={{
              left: popLayout?.left ?? 0,
              top: popLayout?.top ?? 0,
              visibility: popLayout ? "visible" : "hidden",
            }}
            onPointerEnter={cancelClose}
            onPointerLeave={scheduleClose}
            onPin={() => setPinned((value) => !value)}
            onClose={closePopover}
            onPrev={() => go(-1)}
            onNext={() => go(1)}
            onOpenChat={openInChat}
            onFork={() => actions.forkSession(selectedStep?.seq)}
            onViewFiles={viewFiles}
          />,
          document.body,
        )}
    </section>
  );
}

// The projection mutates in place, so compare its sequence number instead of
// object identity: token updates never change the timeline's data.
export default memo(Timeline, (prev, next) => {
  return (
    prev.view.activeSessionId === next.view.activeSessionId &&
    prev.view.projection?.lastSeq === next.view.projection?.lastSeq
  );
});
