import { useEffect, useState } from "react";
import { ProjectionAccumulator, type SessionProjection } from "@harness/core/projection";
import * as api from "./api";

export interface SubagentSnapshot {
  projection?: SessionProjection;
  error?: string;
}

export function useSubagentSession(sessionId: string | undefined, intervalMs = 2000): SubagentSnapshot {
  const [snapshot, setSnapshot] = useState<SubagentSnapshot>({});

  useEffect(() => {
    if (!sessionId) {
      setSnapshot({});
      return;
    }
    let cancelled = false;
    const load = async (): Promise<void> => {
      const result = await api.getEvents(sessionId, 0);
      if (cancelled) return;
      if (!result.ok || !result.data) {
        setSnapshot({ error: result.error ?? "Could not load the subagent session" });
        return;
      }
      const accumulator = new ProjectionAccumulator();
      for (const event of result.data) accumulator.push(event);
      setSnapshot({ projection: accumulator.snapshot() });
    };
    void load();
    const timer = window.setInterval(() => void load(), intervalMs);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [sessionId, intervalMs]);

  return snapshot;
}
