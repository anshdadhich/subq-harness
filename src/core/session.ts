import type { EventData, EventOf, SessionEvent, SessionEventType } from "./events.js";
import { newId } from "./ids.js";

export type EventListener = (event: SessionEvent) => void;

export class Session {
  readonly id: string;
  private readonly events: SessionEvent[] = [];
  private nextSeq = 1;
  private readonly listeners = new Set<EventListener>();
  private readonly writeListeners = new Set<EventListener>();

  constructor(id: string) {
    this.id = id;
  }

  static fromEvents(id: string, events: readonly SessionEvent[]): Session {
    const session = new Session(id);
    for (const event of events) session.load(event);
    return session;
  }

  get all(): readonly SessionEvent[] {
    return this.events;
  }

  get lastSeq(): number {
    return this.nextSeq - 1;
  }

  find<T extends SessionEventType>(type: T): EventOf<T>[] {
    return this.events.filter((event): event is EventOf<T> => event.type === type);
  }

  first<T extends SessionEventType>(type: T): EventOf<T> | undefined {
    return this.events.find((event): event is EventOf<T> => event.type === type);
  }

  last<T extends SessionEventType>(type: T): EventOf<T> | undefined {
    for (let i = this.events.length - 1; i >= 0; i--) {
      const event = this.events[i];
      if (event && event.type === type) return event as EventOf<T>;
    }
    return undefined;
  }

  append<T extends SessionEventType>(type: T, data: EventData<T>): EventOf<T> {
    const event = {
      id: newId("evt"),
      seq: this.nextSeq++,
      ts: Date.now(),
      type,
      data,
    } as EventOf<T>;
    this.events.push(event as SessionEvent);
    for (const listener of this.writeListeners) listener(event as SessionEvent);
    for (const listener of this.listeners) listener(event as SessionEvent);
    return event;
  }

  load(event: SessionEvent): void {
    this.events.push(event);
    if (event.seq >= this.nextSeq) this.nextSeq = event.seq + 1;
  }

  subscribe(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onPersist(listener: EventListener): () => void {
    this.writeListeners.add(listener);
    return () => this.writeListeners.delete(listener);
  }
}
