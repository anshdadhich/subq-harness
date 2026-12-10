import type { Session } from "../core/session.js";
import type { Attachment } from "../core/events.js";
import type { QueuedMessage } from "../protocol.js";
import type { AgentLoop } from "./loop.js";

export interface SessionRunnerDeps {
  createLoop(session: Session): AgentLoop;
  onQueueChange?: (sessionId: string, queue: QueuedMessage[]) => void;
}

interface RunnerState {
  queue: QueuedMessage[];
  loop?: AgentLoop;
  running: boolean;
  done: Promise<void>;
  resolveDone?: () => void;
}

export class SessionRunner {
  private readonly states = new Map<string, RunnerState>();
  private counter = 0;

  constructor(private readonly deps: SessionRunnerDeps) {}

  submit(session: Session, text: string, attachments?: Attachment[]): Promise<void> {
    const state = this.state(session.id);
    const item: QueuedMessage = {
      id: `msg_${Date.now().toString(36)}_${this.counter++}`,
      text,
      ...(attachments && attachments.length > 0 ? { attachments } : {}),
      status: "queued",
      createdAt: Date.now(),
    };
    state.queue.push(item);
    this.notify(session.id, state);
    void this.drain(session);
    return state.done;
  }

  steer(session: Session, text: string): boolean {
    const state = this.states.get(session.id);
    if (!state?.running) return false;
    state.loop?.interrupt("Steered by the user");
    state.queue.unshift({
      id: `msg_${Date.now().toString(36)}_${this.counter++}`,
      text,
      status: "queued",
      createdAt: Date.now(),
      steer: true,
    });
    this.notify(session.id, state);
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

  queued(sessionId: string): QueuedMessage[] {
    return [...(this.states.get(sessionId)?.queue ?? [])];
  }

  clearQueue(sessionId: string): void {
    const state = this.states.get(sessionId);
    if (!state) return;
    state.queue = state.queue.filter((item) => item.status === "running");
    this.notify(sessionId, state);
  }

  steerQueued(sessionId: string, messageId: string): boolean {
    const state = this.states.get(sessionId);
    const item = state?.queue.find((entry) => entry.id === messageId);
    if (!state || !item || !state.running) return false;
    state.loop?.interrupt("Steered by the user");
    state.queue = [item, ...state.queue.filter((entry) => entry.id !== messageId)];
    this.notify(sessionId, state);
    return true;
  }

  removeQueued(sessionId: string, messageId: string): boolean {
    const state = this.states.get(sessionId);
    if (!state) return false;
    const before = state.queue.length;
    state.queue = state.queue.filter((entry) => entry.id !== messageId || entry.status === "running");
    const removed = state.queue.length !== before;
    if (removed) this.notify(sessionId, state);
    return removed;
  }

  async wait(sessionId: string): Promise<void> {
    const state = this.states.get(sessionId);
    if (state) await state.done;
  }

  private state(sessionId: string): RunnerState {
    let state = this.states.get(sessionId);
    if (!state) {
      let resolveDone!: () => void;
      const done = new Promise<void>((resolve) => {
        resolveDone = resolve;
      });
      state = { queue: [], running: false, done, resolveDone };
      this.states.set(sessionId, state);
    }
    return state;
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
        this.notify(session.id, state);
        const loop = this.deps.createLoop(session);
        state.loop = loop;
        try {
          await loop.run(session, item.text, item.attachments ? { attachments: item.attachments } : {});
        } catch (error) {
          session.append("error", { message: error instanceof Error ? error.message : String(error) });
        } finally {
          state.queue = state.queue.filter((entry) => entry.id !== item.id);
          state.loop = undefined;
          this.notify(session.id, state);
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
      if (state.queue.length > 0) void this.drain(session);
    }
  }

  private notify(sessionId: string, state: RunnerState): void {
    this.deps.onQueueChange?.(sessionId, [...state.queue]);
  }
}
