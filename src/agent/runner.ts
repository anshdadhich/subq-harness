import type { Session } from "../core/session.js";
import type { Attachment, QueueItem } from "../core/events.js";
import type { AgentLoop } from "./loop.js";

export type QueuedMessage = QueueItem;

export interface SessionRunnerDeps {
  createLoop(session: Session): AgentLoop;
  onQueueChange?: (sessionId: string, queue: QueueItem[]) => void;
}

interface RunnerState {
  queue: QueueItem[];
  loop?: AgentLoop;
  running: boolean;
  hydrated: boolean;
  done: Promise<void>;
  resolveDone?: () => void;
}

const MAX_SETTLED = 5;

export class SessionRunner {
  private readonly states = new Map<string, RunnerState>();
  private counter = 0;

  constructor(private readonly deps: SessionRunnerDeps) {}

  submit(session: Session, text: string, attachments?: Attachment[]): Promise<void> {
    this.hydrate(session);
    const state = this.state(session.id);
    this.push(state, session, {
      text,
      ...(attachments && attachments.length > 0 ? { attachments } : {}),
      status: "queued",
      createdAt: Date.now(),
    });
    void this.drain(session);
    return state.done;
  }

  steer(session: Session, text: string): boolean {
    this.hydrate(session);
    const state = this.state(session.id);
    if (!state.running) return false;
    this.recordSteer(session, text);
    state.loop?.interrupt("Steered by the user");
    this.push(
      state,
      session,
      { text, status: "queued", createdAt: Date.now(), steer: true },
      true,
    );
    return true;
  }

  interrupt(session: Session): boolean {
    const state = this.states.get(session.id);
    if (!state?.loop?.isRunning) return false;
    state.loop.interrupt();
    return true;
  }

  isRunning(sessionId: string): boolean {
    return this.states.get(sessionId)?.running === true;
  }

  queued(session: Session): QueueItem[] {
    this.hydrate(session);
    return [...this.state(session.id).queue];
  }

  resume(session: Session): void {
    this.hydrate(session);
    const state = this.state(session.id);
    if (!state.running && state.queue.some((item) => item.status === "queued")) void this.drain(session);
  }

  moveQueued(session: Session, messageId: string, offset: number): boolean {
    this.hydrate(session);
    const state = this.state(session.id);
    const queued = state.queue.filter((item) => item.status === "queued");
    const position = queued.findIndex((item) => item.id === messageId);
    if (position === -1 || offset === 0) return false;
    const target = queued[position + (offset > 0 ? 1 : -1)];
    if (!target) return false;
    const index = state.queue.findIndex((item) => item.id === messageId);
    const swap = state.queue.findIndex((item) => item.id === target.id);
    if (index === -1 || swap === -1) return false;
    const current = state.queue[index];
    state.queue[index] = state.queue[swap] as QueueItem;
    state.queue[swap] = current as QueueItem;
    this.persist(state, session);
    this.notify(session.id, state);
    return true;
  }

  steerQueued(session: Session, messageId: string): boolean {
    this.hydrate(session);
    const state = this.state(session.id);
    const item = state.queue.find((entry) => entry.id === messageId && entry.status === "queued");
    if (!item || !state.running) return false;
    this.recordSteer(session, item.text);
    state.loop?.interrupt("Steered by the user");
    item.steer = true;
    state.queue = [item, ...state.queue.filter((entry) => entry.id !== messageId)];
    this.persist(state, session);
    this.notify(session.id, state);
    return true;
  }

  takeSteers(session: Session): string[] {
    const state = this.states.get(session.id);
    if (!state) return [];
    const items = state.queue.filter((item) => item.status === "queued" && item.steer);
    if (items.length === 0) return [];
    for (const item of items) item.status = "completed";
    this.persist(state, session);
    this.notify(session.id, state);
    return items.map((item) => item.text);
  }

  removeQueued(session: Session, messageId: string): boolean {
    this.hydrate(session);
    const state = this.state(session.id);
    const item = state.queue.find((entry) => entry.id === messageId);
    if (!item || item.status === "running") return false;
    state.queue = state.queue.filter((entry) => entry.id !== messageId);
    this.persist(state, session);
    this.notify(session.id, state);
    return true;
  }

  clearQueue(session: Session): void {
    this.hydrate(session);
    const state = this.state(session.id);
    state.queue = state.queue.filter((item) => item.status === "running");
    this.persist(state, session);
    this.notify(session.id, state);
  }

  async wait(sessionId: string): Promise<void> {
    const state = this.states.get(sessionId);
    if (state) await state.done;
  }

  private recordSteer(session: Session, text: string): void {
    const lastAssistant = session.last("assistant/message");
    session.append("steer/receipt", {
      text,
      atSeq: session.lastSeq,
      lastToolCalls: lastAssistant ? lastAssistant.data.toolCalls.map((call) => call.name) : [],
    });
  }

  private hydrate(session: Session): void {    const state = this.state(session.id);
    if (state.hydrated) return;
    state.hydrated = true;
    let last: QueueItem[] | undefined;
    for (let index = session.all.length - 1; index >= 0; index--) {
      const event = session.all[index];
      if (event?.type === "queue/update") {
        last = event.data.items;
        break;
      }
    }
    if (!last) return;
    state.queue = last
      .filter((item) => item.status === "queued" || item.status === "running")
      .map((item) => (item.status === "running" ? { ...item, status: "queued" as const } : item));
    this.notify(session.id, state);
  }

  private state(sessionId: string): RunnerState {
    let state = this.states.get(sessionId);
    if (!state) {
      let resolveDone!: () => void;
      const done = new Promise<void>((resolve) => {
        resolveDone = resolve;
      });
      state = { queue: [], running: false, hydrated: false, done, resolveDone };
      this.states.set(sessionId, state);
    }
    return state;
  }

  private push(
    state: RunnerState,
    session: Session,
    item: Omit<QueueItem, "id">,
    front = false,
  ): QueueItem {
    const entry: QueueItem = { ...item, id: `msg_${Date.now().toString(36)}_${this.counter++}` };
    if (front) {
      const runningCount = state.queue.filter((existing) => existing.status === "running").length;
      state.queue.splice(runningCount, 0, entry);
    } else {
      state.queue.push(entry);
    }
    this.trimSettled(state);
    this.persist(state, session);
    this.notify(session.id, state);
    return entry;
  }

  private trimSettled(state: RunnerState): void {
    const settled = state.queue.filter((item) => item.status === "completed" || item.status === "failed");
    if (settled.length <= MAX_SETTLED) return;
    const drop = new Set(settled.slice(0, settled.length - MAX_SETTLED).map((item) => item.id));
    state.queue = state.queue.filter((item) => !drop.has(item.id));
  }

  private persist(state: RunnerState, session: Session): void {
    session.append("queue/update", {
      items: state.queue.map((item) => ({
        ...item,
        ...(item.attachments ? { attachments: item.attachments.map((attachment) => ({ ...attachment })) } : {}),
      })),
    });
  }

  private notify(sessionId: string, state: RunnerState): void {
    this.deps.onQueueChange?.(sessionId, [...state.queue]);
  }

  private async drain(session: Session): Promise<void> {
    const state = this.state(session.id);
    if (state.running) return;
    state.running = true;
    try {
      while (true) {
        const item = state.queue.find((entry) => entry.status === "queued");
        if (!item) break;
        item.status = "running";
        this.persist(state, session);
        this.notify(session.id, state);
        const loop = this.deps.createLoop(session);
        state.loop = loop;
        try {
          const result = await loop.run(session, item.text, item.attachments ? { attachments: item.attachments } : {});
          if (result.stopReason === "aborted") {
            item.status = "failed";
            item.error = "Interrupted";
          } else {
            item.status = "completed";
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          item.status = "failed";
          item.error = message;
          session.append("error", { message });
        } finally {
          state.loop = undefined;
          this.trimSettled(state);
          this.persist(state, session);
          this.notify(session.id, state);
          if (item.status === "completed" || item.status === "failed") {
            const timer = setTimeout(() => {
              const current = this.states.get(session.id);
              if (!current) return;
              const settled = current.queue.find((entry) => entry.id === item.id);
              if (!settled || (settled.status !== "completed" && settled.status !== "failed")) return;
              current.queue = current.queue.filter((entry) => entry.id !== item.id);
              this.persist(current, session);
              this.notify(session.id, current);
            }, 4000);
            timer.unref();
          }
        }
      }
    } finally {
      state.running = false;
      state.resolveDone?.();
      let resolveDone!: () => void;
      state.done = new Promise<void>((resolve) => {
        resolveDone = resolve;
      });
      state.resolveDone = resolveDone;
      if (state.queue.some((entry) => entry.status === "queued")) void this.drain(session);
    }
  }
}
