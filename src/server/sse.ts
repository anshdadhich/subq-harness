import type { ServerResponse } from "node:http";

export interface SseFrame {
  event?: string;
  data: unknown;
}

export class SseClient {
  private closed = false;
  private readonly heartbeat: ReturnType<typeof setInterval>;

  constructor(
    private readonly res: ServerResponse,
    heartbeatMs = 20_000,
  ) {
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store, no-transform",
      connection: "keep-alive",
      "x-accel-buffering": "no",
    });
    res.write(": connected\n\n");
    this.heartbeat = setInterval(() => this.comment("keep-alive"), heartbeatMs);
    res.on("close", () => {
      this.closed = true;
      clearInterval(this.heartbeat);
    });
  }

  get isClosed(): boolean {
    return this.closed || this.res.writableEnded;
  }

  send(frame: SseFrame): void {
    if (this.isClosed) return;
    if (frame.event) this.res.write(`event: ${frame.event}\n`);
    const payload = typeof frame.data === "string" ? frame.data : JSON.stringify(frame.data);
    for (const line of payload.split("\n")) this.res.write(`data: ${line}\n`);
    this.res.write("\n");
  }

  comment(text: string): void {
    if (this.isClosed) return;
    this.res.write(`: ${text}\n\n`);
  }

  close(): void {
    if (this.isClosed) return;
    clearInterval(this.heartbeat);
    this.closed = true;
    this.res.end();
  }
}
