import type { ServerResponse } from "node:http";

const MAX_BUFFERED_BYTES = 1024 * 1024;

export interface SseFrame {
  event?: string;
  data: unknown;
}

export class SseClient {
  private closed = false;
  private dropped = 0;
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

  send(frame: SseFrame, droppable = false): void {
    if (this.isClosed) return;
    if (droppable) {
      if (this.res.writableLength > MAX_BUFFERED_BYTES) {
        this.dropped += 1;
        return;
      }
      if (this.dropped > 0) {
        this.comment(`dropped ${this.dropped} live updates`);
        this.dropped = 0;
      }
    }
    if (frame.event) this.res.write(`event: ${frame.event}\n`);
    const payload = typeof frame.data === "string" ? frame.data : JSON.stringify(frame.data);
    let chunk = "";
    for (const line of payload.split("\n")) chunk += `data: ${line}\n`;
    this.res.write(`${chunk}\n`);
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
