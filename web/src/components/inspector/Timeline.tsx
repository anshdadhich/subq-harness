import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from "react";
import type { StepSummary, TraceEntry } from "@harness/core/projection";
import type { ViewProps } from "../../lib/contracts";
import StepPopover from "./StepPopover";
import type { StepCallView } from "./StepPopover";

export interface TimelineProps extends ViewProps {
  onOpenFile(path: string): void;
}

const LANES = [
  { id: "model", label: "Model", top: 19 },
  { id: "tools", label: "Tools", top: 43 },
  { id: "files", label: "Files", top: 67 },
] as const;

const PLOT_LEFT = 52;
const PLOT_RIGHT = 6;

interface TimelineEntry {
  trace: TraceEntry;
  start: number;
  end: number;
}

interface StepSpan {
  start: number;
  end: number;
}

function formatSeconds(value: number): string {
  if (value >= 60) {
    const minutes = Math.floor(value / 60);
    const seconds = Math.round(value % 60);
    return `${minutes}:${String(seconds).padStart(2, "0")}`;
  }
  return `${Math.round(value * 10) / 10}s`;
}

function formatClock(value: number): string {
  const tenths = Math.round(value * 10);
  return `${Math.floor(tenths / 600)}:${String(Math.floor(tenths / 10) % 60).padStart(2, "0")}.${tenths % 10}`;
}

function formatSpan(start: number, end: number): string {
  const short = (value: number) => `${Math.floor(value / 60)}:${String(Math.floor(value % 60)).padStart(2, "0")}`;
  return `${short(start)} – ${short(end)}`;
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

export default function Timeline({ view, actions, onOpenFile }: TimelineProps) {
  const projection = view.projection;
  const traces = projection?.traces ?? [];
  const steps = projection?.steps ?? [];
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
  const [probe, setProbe] = useState<{ x: number; t: number } | null>(null);

  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const measure = () => setWidth(element.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(
    () => () => {
      if (closeTimer.current !== undefined) window.clearTimeout(closeTimer.current);
    },
    [],
  );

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
      if (!containerRef.current?.contains(event.target as Node)) setSelected(null);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [selected, pinned]);

  const firstTs = traces[0]?.ts ?? steps[0]?.startedAt ?? projection?.startedAt ?? 0;
  const entries: TimelineEntry[] = traces.map((trace) => {
    const start = Math.max(0, (trace.ts - firstTs) / 1000);
    const duration = Math.max(0, (trace.durationMs ?? 0) / 1000);
    return { trace, start, end: start + duration };
  });
  const rawLast = entries.reduce((max, entry) => Math.max(max, entry.end), 0);
  const stepEnds = steps.map((step, index) => {
    const next = steps[index + 1];
    const raw = step.endedAt ?? next?.startedAt ?? firstTs + rawLast * 1000;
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

  const keep = (index: number) => {
    cancelClose();
    setSelected(index);
    setPinned(true);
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

  const openInChat = () => {
    if (!selectedStep) return;
    const targets = Array.from(document.querySelectorAll<HTMLElement>("[data-step-id]"));
    const target = targets.find((element) => element.dataset.stepId === selectedStep.id);
    target?.scrollIntoView({ behavior: "smooth", block: "center" });
  };

  const viewFiles = () => {
    const first = files[0];
    if (!first) {
      actions.toast("No changed files yet");
      return;
    }
    onOpenFile(first.path);
  };

  const caretLeft =
    selectedSpan && width > 0
      ? `clamp(18px, calc(100% - ${Math.round(Math.max(0, width - xOf((selectedSpan.start + selectedSpan.end) / 2)))}px), calc(100% - 22px))`
      : "50%";

  const probeStyle = { "--probe-x": `${probe?.x ?? 0}px` } as CSSProperties;

  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "touch") return;
    if ((event.target as Element).closest(".timeline__pop")) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const x = Math.max(PLOT_LEFT, Math.min(rect.width - PLOT_RIGHT, event.clientX - rect.left));
    const t = pxPerSec > 0 ? Math.min(axisTotal, Math.max(0, (x - PLOT_LEFT) / pxPerSec)) : 0;
    setProbe({ x, t });
  };

  const onPointerLeave = () => {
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
  const humanEntries = entries.filter((entry) => entry.trace.lane === "human");

  return (
    <div
      ref={containerRef}
      className="timeline timeline--run"
      role="group"
      aria-label="Execution timeline"
      style={probeStyle}
      data-probing={probe ? "true" : undefined}
      onPointerMove={onPointerMove}
      onPointerEnter={cancelClose}
      onPointerLeave={onPointerLeave}
    >
      <div className="timeline__band" style={{ left: selectedSpan ? xOf(selectedSpan.start) - 3 : 0, width: selectedSpan ? Math.max(6, (selectedSpan.end - selectedSpan.start) * pxPerSec + 6) : 0, opacity: selectedSpan ? 1 : 0 }} aria-hidden="true" />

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
              onClick={() => keep(index)}
            />
          );
        })}
        {axisTotal - lastT > 0.5 && (
          <i className="timeline__segment is-rest" style={{ left: xInPlot(lastT) + 3, width: Math.max(0, (axisTotal - lastT) * pxPerSec - 4) }} aria-hidden="true" />
        )}
      </div>

      {LANES.map((lane) => (
        <div key={lane.id} className="timeline__lane" style={{ top: lane.top }}>
          <span className="timeline__lane-label">{lane.label}</span>
          {entries
            .filter((entry) => entry.trace.lane === lane.id)
            .map(({ trace, start, end }) => {
              const isBar = end - start > 0.05;
              const classes = ["timeline__event"];
              if (trace.lane === "files") classes.push("is-square");
              if (isBar) classes.push("is-bar");
              if (trace.status === "running") classes.push("is-now");
              if (trace.status === "error") classes.push("is-error");
              const size = trace.lane === "model" ? 8 : 6;
              return (
                <i
                  key={trace.seq}
                  className={classes.join(" ")}
                  title={`${trace.name}${trace.detail ? ` · ${trace.detail}` : ""}`}
                  style={isBar ? { left: xOf(start), width: Math.max(6, (end - start) * pxPerSec), height: 6 } : { left: xOf(start), width: size, height: size }}
                  aria-hidden="true"
                />
              );
            })}
        </div>
      ))}

      <div className="timeline__ruler" aria-hidden="true" />
      <div className="timeline__axis" aria-hidden="true">
        {ticks.map((tick) => (
          <span key={tick} className={probe && Math.abs(tick - probe.t) * pxPerSec < 29 ? "is-covered" : undefined} style={{ left: xOf(tick) }}>
            {formatSeconds(tick)}
          </span>
        ))}
      </div>

      {live && entries.length > 0 && <i className="timeline__now" style={{ left: xOf(lastT) }} aria-hidden="true" />}

      {humanEntries.length > 0 && (
        <div className="timeline__human" aria-hidden="true">
          <span className="timeline__human-label">You</span>
          {humanEntries.map((entry) => (
            <i key={entry.trace.seq} style={{ left: xOf(entry.start) }} title={entry.trace.name} />
          ))}
        </div>
      )}

      <i className="timeline__probe" aria-hidden="true" />
      <span className="timeline__readout" aria-hidden="true">
        {probe ? formatClock(probe.t) : ""}
      </span>

      {selectedStep && selectedSpan && activeIndex !== null && (
        <StepPopover
          rootRef={popoverRef}
          step={selectedStep}
          index={activeIndex}
          total={steps.length}
          spanLabel={formatSpan(selectedSpan.start, selectedSpan.end)}
          calls={calls}
          pinned={pinned}
          caretLeft={caretLeft}
          filesAvailable={files.length > 0}
          onPin={() => setPinned((value) => !value)}
          onClose={closePopover}
          onPrev={() => go(-1)}
          onNext={() => go(1)}
          onOpenChat={openInChat}
          onFork={() => actions.forkSession()}
          onViewFiles={viewFiles}
        />
      )}
    </div>
  );
}
