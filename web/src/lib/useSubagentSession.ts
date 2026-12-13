import { useEffect, useRef, useState } from "react";
import { ProjectionAccumulator, type SessionProjection } from "@harness/core/projection";
import type { QueuedMessage } from "@harness/protocol";
import * as api from "./api";

export interface SubagentSnapshot {
  projection?: SessionProjection;
  queue?: QueuedMessage[];
  error?: string;
}

export function useSubagentSession(sessionId: string | undefined): SubagentSnapshot {
  const [snapshot, setSnapshot] = useState<SubagentSnapshot>({});
  const frameRef = useRef<number | undefined>(undefined);
  const queueRef = useRef<QueuedMessage[]>([]);

  useEffect(() => {
    if (!sessionId) {
      setSnapshot({});
      return;
    }
    const accumulator = new ProjectionAccumulator();
    let disposed = false;
    let ready = false;
    const flush = (): void => {
      frameRef.current = undefined;
      if (disposed) return;
      setSnapshot({ projection: accumulator.snapshot(), queue: queueRef.current });
    };
    const schedule = (): void => {
      if (frameRef.current !== undefined) return;
      frameRef.current = requestAnimationFrame(flush);
    };
    const close = api.connectSessionStream(sessionId, 0, {
      onReady: (frame) => {
        ready = true;
        queueRef.current = frame.queue;
        flush();
      },
      onEvent: (event) => {
        accumulator.push(event);
        schedule();
      },
      onLive: () => undefined,
      onQueue: (queue) => {
        queueRef.current = queue;
        schedule();
      },
      onError: () => {
        if (!ready) setSnapshot({ error: "Could not load the subagent session" });
      },
    });
    return () => {
      disposed = true;
      if (frameRef.current !== undefined) cancelAnimationFrame(frameRef.current);
      close();
    };
  }, [sessionId]);

  return snapshot;
}
