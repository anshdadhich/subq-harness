import { registerHooks } from "node:module";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.endsWith(".css")) {
      return { url: "data:text/javascript,export%20default%20{}", shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const listeners = new Set<() => void>();
const mediaQuery = {
  matches: false,
  media: "",
  addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
  removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
};
const storage = new Map<string, string>();
const localStore = {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => storage.set(key, value),
  removeItem: (key: string) => storage.delete(key),
};

Object.assign(globalThis, {
  window: {
    matchMedia: () => mediaQuery,
    localStorage: localStore,
    location: { href: "http://127.0.0.1:3080/" },
    setTimeout,
    clearTimeout,
    requestAnimationFrame: (callback: () => void) => setTimeout(callback, 0),
    cancelAnimationFrame: (handle: ReturnType<typeof setTimeout>) => clearTimeout(handle),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    innerWidth: 1440,
    innerHeight: 900,
  },
  document: {
    documentElement: { dataset: {} as Record<string, string> },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    querySelector: () => null,
    querySelectorAll: () => [],
    body: { classList: { add: () => undefined, remove: () => undefined } },
  },
  localStorage: localStore,
  matchMedia: () => mediaQuery,
});

const { createElement } = await import("react");
const { renderToString } = await import("react-dom/server");
const { Sidebar } = await import("../web/src/components/Sidebar.js");
const { ChatView } = await import("../web/src/components/chat/ChatView.js");
const { Composer } = await import("../web/src/components/chat/Composer.js");
const { Inspector } = await import("../web/src/components/inspector/Inspector.js");
const { TasksView } = await import("../web/src/components/views/TasksView.js");
const { ArtifactsView } = await import("../web/src/components/views/ArtifactsView.js");
const { TracesView } = await import("../web/src/components/views/TracesView.js");
type AppView = import("../web/src/lib/contracts.js").AppView;
type AppActions = import("../web/src/lib/contracts.js").AppActions;

const base = Date.UTC(2026, 11, 12, 9, 30);
const cwd = "C:\\demo\\acme-app";

const view: AppView = {
  workspace: {
    workspace: { name: "acme-app", path: cwd },
    config: {
      model: "subq-savant-latest",
      baseUrl: "https://api.subq.ai/v1",
      hasApiKey: true,
      contextWindow: 4_194_304,
      maxOutputTokens: 32_000,
      permission: "auto",
      autonomy: 2,
      mode: "build",
      compactionTrigger: 0.8,
      theme: "light",
      maxSteps: 80,
      reasoningEffort: "high",
    },
    sessions: [],
    tools: [],
    mcp: [],
    skills: [],
    memory: [
      {
        id: "mem_demo",
        text: "Run `npm test` before marking a change complete.",
        source: "C:\\demo\\acme-app\\AGENTS.md",
        createdAt: base,
      },
    ],
    primarySessionId: "ses_demo001",
    version: "0.1.0",
  },
  sessions: [
    {
      id: "ses_demo001",
      title: "Rate limiter for invite emails",
      model: "subq-savant-latest",
      cwd,
      createdAt: base + 60_000,
      status: "idle",
      turnCount: 2,
      lastSeq: 42,
      tokens: 1_540,
    },
    {
      id: "ses_demo002",
      title: "Fix flaky auth test",
      model: "subq-savant-latest",
      cwd,
      createdAt: base + 40_000,
      status: "idle",
      turnCount: 4,
      lastSeq: 88,
      tokens: 3_200,
    },
    {
      id: "ses_demo003",
      title: "Document the deploy flow",
      model: "subq-snap-1.3",
      cwd,
      createdAt: base + 20_000,
      status: "idle",
      turnCount: 1,
      lastSeq: 12,
      tokens: 640,
    },
  ],
  activeSessionId: "ses_demo001",
  queue: [
    { id: "msg_demo1", text: "Then add a test for the 429 response", status: "queued", createdAt: base + 120_000 },
  ],
  connected: true,
  streaming: { active: false, text: "", reasoning: "" },
  loading: false,
  projection: {
    id: "ses_demo001",
    title: "Rate limiter for invite emails",
    model: "subq-savant-latest",
    effort: "high",
    mode: "build",
    permission: "auto",
    autonomy: 2,
    cwd,
    status: "waiting",
    messages: [
      {
        id: "evt_demo01",
        seq: 3,
        ts: base + 62_000,
        role: "user",
        text: "Add a rate limit to the invite email endpoint and run the tests.",
        toolCalls: [],
      },
      {
        id: "evt_demo02",
        seq: 8,
        ts: base + 70_000,
        role: "assistant",
        text: "I'll add a sliding-window limiter keyed by workspace and verify it end to end.",
        model: "subq-savant-latest",
        durationMs: 6_600,
        firstTokenMs: 900,
        usage: { inputTokens: 620, cachedTokens: 480, outputTokens: 98 },
        toolCalls: [
          {
            callId: "call_demo01",
            name: "read",
            input: { path: "src/middleware/rateLimit.ts" },
            status: "done",
            startedAt: base + 75_000,
            durationMs: 9,
            output: " 1| export function enforceInviteLimit() {}\n 2|",
          },
          {
            callId: "call_demo02",
            name: "grep",
            input: { pattern: "enforceInviteLimit", path: "src" },
            status: "done",
            startedAt: base + 76_000,
            durationMs: 41,
            output: "src/routes/invites.ts:14:  enforceInviteLimit(workspaceId)",
          },
        ],
      },
      {
        id: "evt_demo03",
        seq: 16,
        ts: base + 90_000,
        role: "assistant",
        text: "The limiter is wired into the invite route and the suite passes (14 tests).",
        model: "subq-savant-latest",
        durationMs: 5_200,
        firstTokenMs: 800,
        usage: { inputTokens: 980, cachedTokens: 800, outputTokens: 142 },
        toolCalls: [
          {
            callId: "call_demo03",
            name: "write",
            input: { path: "src/middleware/rateLimit.ts" },
            status: "done",
            startedAt: base + 92_000,
            durationMs: 20,
            meta: { additions: 9, deletions: 0 },
            output: "Created src/middleware/rateLimit.ts (+9 lines)",
          },
          {
            callId: "call_demo04",
            name: "shell",
            input: { command: "npm test -- invites" },
            status: "done",
            startedAt: base + 93_000,
            durationMs: 2_400,
            output: "$ npm test -- invites\nTests 14 passed (14)\n[exit code: 0]",
          },
        ],
      },
    ],
    traces: [
      { seq: 8, ts: base + 70_000, lane: "model", name: "Model step", detail: "subq-savant-latest · 718 tokens", durationMs: 6_600, status: "ok" },
      { seq: 9, ts: base + 75_000, lane: "tools", name: "read", detail: "ok · 60 chars", durationMs: 9, status: "ok" },
      { seq: 11, ts: base + 76_000, lane: "tools", name: "grep", detail: "ok · 48 chars", durationMs: 41, status: "ok" },
      { seq: 13, ts: base + 80_000, lane: "files", name: "Modify rateLimit.ts", detail: "+9 −0", status: "ok" },
      { seq: 16, ts: base + 90_000, lane: "model", name: "Model step", detail: "subq-savant-latest · 1.1k tokens", durationMs: 5_200, status: "ok" },
      { seq: 17, ts: base + 92_000, lane: "files", name: "Add rateLimit.ts", detail: "+9 −0", status: "ok" },
      { seq: 19, ts: base + 93_000, lane: "tools", name: "shell", detail: "ok · exit 0", durationMs: 2_400, status: "ok" },
    ],
    steps: [
      { id: "evt_demo02", seq: 8, index: 0, title: "Explore", kind: "search", status: "done", startedAt: base + 70_000, endedAt: base + 76_000, items: ["read src/middleware/rateLimit.ts", "grep enforceInviteLimit"] },
      { id: "evt_demo03", seq: 16, index: 1, title: "Edit code", kind: "edit", status: "done", startedAt: base + 90_000, endedAt: base + 93_000, items: ["write src/middleware/rateLimit.ts", "shell npm test -- invites"] },
    ],
    files: [
      { path: "src/middleware/rateLimit.ts", kind: "add", additions: 9, deletions: 0, touches: 2 },
      { path: "src/routes/invites.ts", kind: "modify", additions: 4, deletions: 1, touches: 1 },
      { path: "tests/invites.test.ts", kind: "modify", additions: 12, deletions: 0, touches: 1 },
    ],
    todos: [
      { id: "todo_demo1", content: "Add sliding-window limiter keyed by workspace", status: "completed" },
      { id: "todo_demo2", content: "Wire it into the invite route", status: "completed" },
      { id: "todo_demo3", content: "Cover the 429 response with a test", status: "in_progress" },
    ],
    usage: { inputTokens: 1_200, cachedTokens: 980, outputTokens: 340, costUsd: 0.02 },
    approvals: [
      {
        approvalId: "apr_demo01",
        callId: "call_demo05",
        toolName: "shell",
        summary: "shell npm run migrate -- --dry-run",
        detail: "npm run migrate -- --dry-run",
        displayReason: "Touches the database schema",
        expiresAt: base + 600_000,
      },
    ],
    questions: [
      {
        questionId: "q_demo01",
        callId: "call_demo06",
        question: "Should the limiter key on workspace or user?",
        header: "Rate limit key",
        options: ["Workspace", "User", "IP address"],
        multiple: false,
      },
    ],
    subagents: [
      {
        childSessionId: "ses_demo_child",
        description: "Scan for other invite endpoints",
        agentType: "explore",
        background: true,
        status: "running",
      },
    ],
    jobs: [
      {
        jobId: "job_demo01",
        command: "npm run dev",
        cwd,
        output: "server listening on http://localhost:3000",
        status: "running",
      },
    ],
    context: { systemTokens: 7_100, toolsTokens: 2_900, messagesTokens: 12_400, totalTokens: 22_400, maxTokens: 4_194_304, toolCount: 18 },
    turnCount: 2,
    stepCount: 2,
    lastSeq: 42,
    startedAt: base + 60_000,
    endedAt: base + 95_000,
    notices: [],
  },
};

const actions: AppActions = {
  send() {},
  interrupt() {},
  resolveApproval: async () => false,
  answerQuestion: async () => false,
  newSession() {},
  selectSession() {},
  updateSession() {},
  setToolEnabled() {},
  addMemory() {},
  removeMemory() {},
  reloadMcp: async () => {},
  forkSession() {},
  archiveSession() {},
  rewindSession() {},
  refresh: async () => {},
  loadFile: async () => undefined,
  toast() {},
};

const noop = () => {};

const rendered = renderToString(
  createElement(
    "div",
    { className: "app-shell site-shell" },
    createElement(
      "div",
      { className: "left-slot is-open", style: { width: 268 } },
      createElement("div", { className: "left-slot__inner" }, createElement(Sidebar, { view, actions, onPage: noop, onOpenPalette: noop })),
    ),
    createElement("div", { className: "resizer resizer--left" }),
    createElement(
      "main",
      { className: "stage" },
      createElement(
        "section",
        { className: "sheet" },
        createElement(
          "header",
          { className: "sheet__head" },
          createElement(
            "div",
            { className: "sheet__lead" },
            createElement("button", { type: "button", className: "btn btn--ghost btn--icon", "aria-label": "Hide sidebar" }, createElement("svg", { className: "icon" }, createElement("use", { href: "#i-menu" }))),
          ),
          createElement(
            "div",
            { className: "seg seg--sliding", role: "tablist", "aria-label": "Workspace views" },
            [
              ["chat", "Chat", 0],
              ["tasks", "Tasks", 3],
              ["artifacts", "Artifacts", 2],
              ["traces", "Traces", 0],
            ].map(([id, label, count], index) =>
              createElement(
                "button",
                {
                  key: id,
                  type: "button",
                  role: "tab",
                  "data-tab": id,
                  "aria-selected": index === 0,
                  className: index === 0 ? "is-active" : undefined,
                },
                index === 0 ? createElement("span", { className: "seg__thumb" }) : null,
                createElement("span", { className: "seg__label" }, label),
                id !== "traces" ? createElement("span", { className: `count${count ? "" : " is-empty"}` }, String(count)) : null,
              ),
            ),
          ),
          createElement(
            "div",
            { className: "sheet__actions" },
            createElement("button", { type: "button", className: "btn btn--ghost btn--icon", "aria-label": "Toggle inspector" }, createElement("svg", { className: "icon" }, createElement("use", { href: "#i-panel-right" }))),
            createElement("button", { type: "button", className: "btn btn--ghost btn--icon", "aria-label": "Session history" }, createElement("svg", { className: "icon" }, createElement("use", { href: "#i-clock" }))),
          ),
        ),
        createElement("div", { className: "view-pane", "data-pane": "chat" }, createElement(ChatView, { view, actions })),
        createElement("div", { className: "view-pane", "data-pane": "tasks", hidden: true }, createElement(TasksView, { view, actions })),
        createElement("div", { className: "view-pane", "data-pane": "artifacts", hidden: true }, createElement(ArtifactsView, { view, actions })),
        createElement("div", { className: "view-pane", "data-pane": "traces", hidden: true }, createElement(TracesView, { view, actions })),
        createElement("footer", { className: "composer-wrap", "data-pane": "chat" }, createElement(Composer, { view, actions })),
      ),
      createElement("div", { className: "resizer resizer--right" }),
      createElement(
        "div",
        { className: "right-slot is-open", style: { width: 332 } },
        createElement("div", { className: "right-slot__inner" }, createElement(Inspector, { view, actions, open: true })),
      ),
    ),
  ),
);

const assets = path.join(process.cwd(), "web", "dist", "assets");
const cssFile = readdirSync(assets).find((name) => name.startsWith("index-") && name.endsWith(".css"));
if (!cssFile) throw new Error("built web CSS not found; run npm run build:web first");
const appCss = readFileSync(path.join(assets, cssFile), "utf8").replaceAll("url(/assets/", "url(../web/dist/assets/");
const markup = rendered.replaceAll('src="/brand/', 'src="../web/public/brand/');

const siteCss = `
html,body{height:100%}
body{display:grid;grid-template-rows:52px minmax(0,1fr);overflow:hidden}
.site-body{min-height:0;padding:0 8px 8px}
.site-shell{height:100%;border-radius:var(--radius-lg);overflow:hidden}
.left-dock{opacity:1!important;transform:none!important}
.nav{display:flex;align-items:center;gap:8px;padding:0 18px}
.nav__brand{display:flex;align-items:center;gap:9px;font-weight:600;color:var(--text);text-decoration:none}
.nav__mark{width:20px;height:20px}
.nav__spacer{flex:1}
.nav__download{display:inline-flex;align-items:center;gap:7px;height:30px;padding:0 12px;border-radius:var(--radius-sm);font-weight:550;color:var(--text);background:#fff;box-shadow:var(--shadow-control);text-decoration:none;transition:background .15s,transform .1s}
.nav__download:hover{background:#fafafb}
.nav__download:active{transform:scale(.97)}
.nav__download svg{width:14px;height:14px;fill:currentColor}
.loader{position:fixed;inset:0;z-index:50;display:grid;place-items:center;background:#ecedf0;transition:opacity .4s var(--ease),visibility .4s}
.loader.is-done{opacity:0;visibility:hidden}
.loader__mark{width:34px;height:34px;animation:breathe 1.1s ease-in-out infinite}
@keyframes breathe{50%{transform:scale(.9);opacity:.65}}
.seg__thumb{transition:transform .18s var(--ease)}
`;

const siteScript = `
document.querySelectorAll("[data-tab]").forEach((tab) => {
  tab.addEventListener("click", () => {
    document.querySelectorAll("[data-tab]").forEach((other) => {
      const active = other === tab;
      other.classList.toggle("is-active", active);
      other.setAttribute("aria-selected", active ? "true" : "false");
    });
    document.querySelectorAll("[data-pane]").forEach((pane) => {
      pane.hidden = pane.dataset.pane !== tab.dataset.tab;
    });
    const thumb = document.querySelector(".seg__thumb");
    if (thumb) tab.insertBefore(thumb, tab.firstChild);
  });
});

const input = document.querySelector(".composer__input");
const send = document.querySelector(".composer__send");
const column = document.querySelector("[data-pane='chat'] .chat__col");
const logo = document.querySelector(".ws-btn__mark img");
const check = '<span class="node"><svg class="icon" viewBox="0 0 16 16"><path d="m3.8 8.4 2.7 2.7 5.7-6"/></svg></span>';
const esc = (value) => value.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));
const scroll = () => {
  const target = document.querySelector("[data-pane='chat'] .chat__scroll");
  if (target) target.scrollTop = target.scrollHeight;
};
const row = (tool, target, time) => '<li class="step"><button type="button" class="step__row">' + check +
  '<span class="step__main"><code class="step__tool">' + tool + '</code><span class="step__note">' + target +
  '</span></span><time class="step__time">' + time + "</time></button></li>";
const appendTurn = (text) => {
  if (!column) return;
  const user = document.createElement("div");
  user.className = "message message--user";
  user.innerHTML = '<div class="message__bubble">' + esc(text) + "</div>";
  column.appendChild(user);
  const turn = document.createElement("article");
  turn.className = "message message--agent";
  turn.innerHTML = '<span class="tile tile--lg message__avatar">' + (logo ? logo.outerHTML : "") + "</span>" +
    '<div class="message__body"><ol class="steps step-list">' + row("grep", "inviteLimit", "31ms") + row("read", "src/middleware/rateLimit.ts", "7ms") +
    '</ol><div class="md"><p class="demo-answer"></p></div></div>';
  column.appendChild(turn);
  scroll();
  const answer = turn.querySelector(".demo-answer");
  const reply = "Found the limiter and the single call site. The window is enforced per workspace, and the new test covers the 429 response.";
  let shown = 0;
  const timer = setInterval(() => {
    shown = Math.min(reply.length, shown + 2);
    answer.textContent = reply.slice(0, shown);
    scroll();
    if (shown >= reply.length) clearInterval(timer);
  }, 20);
};
const submit = () => {
  if (!input) return;
  const value = input.value.trim();
  if (!value) return;
  input.value = "";
  input.style.height = "auto";
  appendTurn(value);
};
if (input) {
  input.addEventListener("input", () => {
    input.style.height = "auto";
    input.style.height = Math.min(input.scrollHeight, 160) + "px";
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      submit();
    }
  });
}
if (send) {
  send.removeAttribute("disabled");
  send.addEventListener("click", submit);
}
`;

const mark = (size: number, className: string): string => `
  <svg class="${className}" width="${size}" height="${size}" viewBox="84.81 85.57 429.39 429.4" aria-hidden="true">
    <rect x="227.94" y="228.7" width="143.13" height="143.13" fill="#888"/>
    <rect x="84.81" y="85.57" width="143.13" height="143.13" fill="#fee235"/>
    <rect x="371.07" y="85.57" width="143.13" height="143.13" fill="#2f499e"/>
    <rect x="371.07" y="371.84" width="143.13" height="143.13" fill="#3f7d3c"/>
    <rect x="84.81" y="371.84" width="143.13" height="143.13" fill="#ea5324"/>
  </svg>`;

const page = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>SubQ Harness</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="icon" href="../web/public/brand/subq-favicon.svg">
<style>${appCss}${siteCss}</style>
</head>
<body>
<div class="loader" id="loader" aria-hidden="true">${mark(34, "loader__mark")}</div>
<header class="nav">
  <a class="nav__brand" href="#">${mark(20, "nav__mark")}<span>SubQ Harness</span></a>
  <span class="nav__spacer"></span>
  <a class="nav__download" href="../release/win-unpacked/SubQ Harness.exe" download>
    <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M0 2.3 6.6 1.4v6.2H0V2.3Zm7.6-1L16 0v7.6H7.6V1.3ZM0 8.4h6.6v6.2L0 13.7V8.4Zm7.6 0H16V16l-8.4-1.2V8.4Z"/></svg>
    <span>Download</span>
  </a>
</header>
<div class="site-body">${markup}</div>
<script>
window.addEventListener("load", () => {
  setTimeout(() => {
    const loader = document.getElementById("loader");
    if (!loader) return;
    loader.classList.add("is-done");
    setTimeout(() => loader.remove(), 600);
  }, 500);
});
${siteScript}
</script>
</body>
</html>
`;

mkdirSync("site", { recursive: true });
writeFileSync(path.join("site", "index.html"), page);
writeFileSync("main-site.html", page.replaceAll("../web/", "web/"));
console.log(`wrote site/index.html and main-site.html (${page.length} chars)`);
