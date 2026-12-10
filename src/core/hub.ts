import type { SessionEvent } from "./events.js";

export interface HubEvent {
  sessionId: string;
  event: SessionEvent;
}

type HubListener = (event: HubEvent) => void;

export class SessionHub {
  private readonly listeners = new Set<HubListener>();

  publish(sessionId: string, event: SessionEvent): void {
    for (const listener of this.listeners) {
      try {
        listener({ sessionId, event });
      } catch {
        // A failing subscriber must never break the session that emitted the event.
      }
    }
  }

  subscribe(listener: HubListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}
