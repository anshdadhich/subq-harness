import { hashText } from "../shared/text.js";
import type { SessionEvent } from "./events.js";

export function chainHash(previous: string | undefined, event: SessionEvent): string {
  const payload = JSON.stringify({
    id: event.id,
    seq: event.seq,
    ts: event.ts,
    type: event.type,
    data: event.data,
  });
  return hashText(`${previous ?? ""}\n${payload}`);
}

export function verifyChain(events: readonly SessionEvent[]): { ok: boolean; brokenAt?: number } {
  let previous = "";
  for (const event of events) {
    if (!event.hash) continue;
    if (event.hash !== chainHash(previous, event)) return { ok: false, brokenAt: event.seq };
    previous = event.hash;
  }
  return { ok: true };
}
