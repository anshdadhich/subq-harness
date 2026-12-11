import { writeFileSync } from "node:fs";
import { app, BrowserWindow } from "electron";

const url = process.env.PROBE_URL ?? "http://127.0.0.1:3080";
const width = Number(process.env.PROBE_WIDTH ?? 1516);
const height = Number(process.env.PROBE_HEIGHT ?? 900);
const sessionId = process.env.PROBE_SESSION;
const out = "probe-out.json";
const log = [];

const write = () => writeFileSync(out, JSON.stringify(log, null, 2));
const mark = (entry) => {
  log.push(entry);
  write();
};

const timeout = setTimeout(() => {
  mark({ stage: "timeout" });
  app.exit(1);
}, 20_000);

app.whenReady().then(async () => {
  try {
    mark({ stage: "ready" });
    const win = new BrowserWindow({ width, height, show: false });
    win.webContents.on("did-fail-load", (_event, code, description) => mark({ stage: "load-failed", code, description }));
    win.webContents.on("render-process-gone", (_event, details) => mark({ stage: "renderer-gone", reason: details.reason }));
    win.webContents.on("did-finish-load", () => mark({ stage: "did-finish-load" }));
    await win.loadURL(url);
    mark({ stage: "loaded" });
    if (sessionId) {
      await win.webContents.executeJavaScript(`localStorage.setItem("subq:active-session", ${JSON.stringify(sessionId)})`);
      await win.webContents.reload();
      await new Promise((resolve) => setTimeout(resolve, 3500));
      mark({ stage: "reloaded" });
    }
    const result = await win.webContents.executeJavaScript(`(() => {
      const box = (el) => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { left: Math.round(r.left), right: Math.round(r.right), width: Math.round(r.width) };
      };
      const sel = (s) => box(document.querySelector(s));
      const overflowing = [];
      for (const el of document.querySelectorAll("body *")) {
        if (el.scrollWidth > el.clientWidth + 1) {
          const style = getComputedStyle(el);
          if (style.overflowX === "visible" || style.overflowX === "clip") {
            overflowing.push({ tag: el.tagName, cls: String(el.className).slice(0, 70), scroll: el.scrollWidth, client: el.clientWidth });
            if (overflowing.length >= 12) break;
          }
        }
      }
      const md = [...document.querySelectorAll(".md")].slice(0, 3).map((el) => ({ width: Math.round(el.getBoundingClientRect().width), scroll: el.scrollWidth, text: (el.textContent || "").slice(0, 40) }));
      return {
        innerWidth: window.innerWidth,
        appShell: sel(".app-shell"),
        stage: sel(".stage"),
        sheet: sel(".sheet"),
        viewPane: sel(".view-pane"),
        chat: sel(".chat"),
        chatScroll: sel(".chat__scroll"),
        chatCol: sel(".chat__col"),
        message: sel(".message--agent"),
        rightSlot: sel(".right-slot"),
        inspector: sel(".inspector"),
        composer: sel(".composer"),
        messageCount: document.querySelectorAll(".message").length,
        md,
        overflowing,
      };
    })()`);
    mark({ stage: "measured", result });
    clearTimeout(timeout);
    app.exit(0);
  } catch (error) {
    clearTimeout(timeout);
    mark({ stage: "error", message: error instanceof Error ? error.message : String(error) });
    app.exit(1);
  }
});
