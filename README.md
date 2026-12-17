# SubQ Harness

An agentic coding harness for SubQ models: a local runtime, a terminal client, and a web workspace that plan, edit, run, and verify real work in your repository.

Built for the SubQ API (`https://api.subq.ai/v1`, OpenAI-compatible) and engineered around the lessons of two open-source harnesses studied in depth: **DeepSeek Harness** (event-sourced sessions, capability seams, plugin composition) and **MiniMax Code** (token/attention/leverage efficiency, programmatic tool calling, tool search, prefix-cache discipline).

This harness was built using SubQ Savant 1.4: nearly all of it was written for this project. We studied the reference harnesses above, read their reports, and took UI references from the web. No code was copied.

![The SubQ Harness web workspace](docs/app.png)

## Built with SubQ Savant

This harness is an entry in the [Contextmaxxing Competition](https://subq.ai/contextmax) (`#BuiltWithSavant`, `#contest`), and **SubQ Savant 1.4** is the model it runs on.

- Every model call goes through the SubQ API (OpenAI-compatible). Configure it with `SUBQ_API_KEY`, `SUBQ_BASE_URL` (default `https://api.subq.ai/v1`) and `SUBQ_MODEL` (default `subq-savant-latest`).
- Savant runs the main agent loop, compaction, subagent tasks and session titles.
- Long context is the core design constraint, not an add-on: prefix-stable prompt assembly, checkpoint compaction with a fixed handoff schema, recent-tail retention, tool-result pruning, and programmatic tool calling so large tool outputs are filtered inside the sandbox instead of re-entering the model context.

### Competition entry

Submitted to [The Contextmaxxing Competition](https://subq.ai/contextmax) (`#BuiltWithSavant`, `#contest`); entries close Tuesday, December 15, 11:59 p.m. PT. The judges score every entry on four things:

- **Use of long context**: the harness is built around a multi-million-token window (4M by default): prefix-stable prompt assembly, checkpoint compaction with a fixed handoff schema, recent-tail retention, tool-result pruning, and programmatic tool calling that filters large outputs inside the sandbox instead of re-entering context.
- **Technical execution**: an append-only, hash-chained event log as the single source of truth, with model context and UI state derived from it; a tool pipeline that logs every call and exactly one result; invariant tests for replay, tampering, torn logs, fork isolation and diffs.
- **Usefulness**: three surfaces (terminal REPL, headless `exec`, web workspace) plus a desktop app, with background shell jobs, subagents, MCP, skills, hooks, and project memory.
- **Originality**: branchable runs (branch a session, branch from a single timeline step, rewind files), steerable turns, and a sandboxed PTC bridge whose child calls still go through permissions, hooks and logging.

## Highlights

- **Event-sourced sessions.** Every model-visible fact is a durable event in an append-only JSONL log. History, diffs, traces, tasks and the UI are derived; nothing is stored twice. Fork and rewind branch a session instead of rewriting it.
- **A real tool pipeline.** Scoped registry, per-step pinning, JSON-schema validation, pre/post hooks, permission gates, one-shot approvals, output truncation with spill files, and parallel execution of concurrency-safe calls.
- **Files, shell, search, web, MCP, subagents.** Read/write/edit/multi-edit with read-before-write and blob backups, background shell jobs, dependency-free glob/grep, web fetch/search, stdio MCP servers with progressive tool disclosure, and isolated subagents that run in the background.
- **Programmatic tool calling (PTC).** `run_code` executes a JavaScript program in a sandboxed worker: the model batches tool calls, filters large outputs inside the sandbox, and only the return value re-enters context.
- **Context engineering.** Prefix-stable prompt assembly, provider-usage-anchored token accounting, checkpoint compaction with a fixed handoff schema, recent-tail retention, and tool-result pruning.
- **Extensibility.** `SKILL.md` skills with a budgeted catalog, lifecycle hooks (JSON stdin/stdout shell commands), plugins (declarative manifests plus JS activation), project memory, and MCP.
- **Permissions that fail closed.** allow/ask/deny rules with deny > ask > allow, `ask`/`auto`/`full` modes, an autonomy dial, hard-danger detection, and scoped approvals.
- **Three surfaces.** Interactive terminal REPL, headless `exec` (text/JSON/stream-JSON), and a full web workspace: a project/session sidebar across workspaces, resizable panes, chat with tool cards, tasks, artifacts & diffs, traces, a run inspector with an execution timeline, tools, memory, and a command palette.
- **Branchable runs.** Fork a session at any point, branch from a single step in the timeline, or rewind a point and restore the files it touched.
- **PR watch.** `subq watch` keeps a session on a pull request: it reads the PR through `gh`, wakes the agent on failing CI, merge conflicts or trusted review feedback, and caps itself at 3 turns per head SHA and 6 per PR, with a per-PR lease so two watchers never push at once.
- **Git and PR tools.** `git_status`, `git_diff`, `git_commit`, `git_push`, `git_worktree` and `create_pr` go through the same validation, permission and logging pipeline as every other tool.
- **Steerable turns.** Messages queue while a turn runs, and a steer message interrupts the model so it can be guided without stopping the session.
- **Modes.** Build, Plan (read-only tool set until the plan is submitted), Research (multi-source, cited answer) and Orchestrator (splits the goal, runs worker subagents, reviews every report and keeps a `DIGEST.md` of what needs you) are per-session and follow the same event log.
- **Desktop app.** The same workspace runs inside Electron, with native folder picking, theme sync and auto-updates.

## Pull requests

`subq watch [pr]` keeps a session on a pull request until it is done. Each poll reads the PR through `gh` and computes a readiness: done, closed, waiting (checks, review, mergeability) or needs fix (conflict, CI, review). When work is needed it wakes the session with a message naming the failed checks or the conflicting base branch, and lets the turn fix it.

- Automatic turns are capped at 3 per head SHA and 6 per pull request, then it tells you it needs you.
- A per-PR lease stops two watchers from pushing at once; a stale lease is taken over after 30 minutes.
- Only feedback from the PR author or a collaborator wakes it, never bots, and each comment wakes it once.
- State is recorded as `pr-watch/state` events, so the run inspector shows a "PR watch" badge.
- Flags: `--interval <seconds>` (default 30), `--session <id>`, `--continue`. It needs `gh` installed and authenticated.

Every turn in a session whose branch has a pull request also sees the PR context: header, check counts, failing check names, annotations and log tails (ANSI-stripped, tail-capped, 16k total). Turn it off with `prContext.enabled` or raise the cap with `prContext.maxChars`.

## Workspace setup

Commit `.subq/setup.sh` (Unix) or `.subq/setup.ps1`, `.subq/setup.cmd`, `.subq/setup.bat` (Windows) and the harness runs it once per content hash before the first turn in that workspace, for `pnpm install` and anything else the repo needs.

- It is lock-guarded, has a 15-minute timeout, and logs to `~/.subq/setup/<project>/setup.log`.
- A failure is shown as a session notice and the turn continues.
- Change the script and it runs again; leave it alone and it is skipped.

## Workspace shell

The web workspace is organized like a real IDE shell:

- **Projects sidebar** - the official SubQ mark, then a folder tree of every workspace you have worked in, each expandable into its sessions. The Projects heading has a menu (sort, show archived, collapse or expand all), the list scrolls at the far right, and hovering a row reveals a delete action for that session or workspace. Sessions from another project open read-only; the harness refuses to run their tools in the wrong directory.
- **Resizable panes** - drag the handles between the sidebar, the sheet and the inspector; widths persist per browser and reset on double-click.
- **Inspector** - run status and clock, a three-stop access slider (Ask, Auto edits, Full access), context breakdown against the model's real 4M window, outputs, changed files with inline diffs, pending approvals, a PR watch badge when a watcher has run in this session, and a clickable execution timeline. Toggle it with the panel button or `Ctrl/Cmd+B`.
- **Sounds** - an approval chime, a question chime and a softer completion chime. They are primed by the first click or keypress, so they still play while the window is minimized.
- **Composer** - a compact model panel with the reasoning-effort slider, a project-memory popover over the actual `.md` files, file attachments, plan/build mode and steer/queue control while a turn runs.
- **Motion** - panels, menus, toasts and messages animate with `motion`, and every transition respects `prefers-reduced-motion`. Fonts are self-hosted (Inter and JetBrains Mono).

### Sheet and views

- **Chat, Tasks, Artifacts, Traces** tabs with live count badges and a sliding segmented indicator.
- **Chat**: markdown with Mermaid diagrams, collapsible reasoning, grouped agent turns, tool cards with expandable output and diffs, step lists that group repeated calls and auto-fold after settling, subagent windows you can inspect inline, approval and question cards, streamed text with a sticky-scroll, a message rail that spotlights the nearest dot under the cursor, a circular jump-to-latest arrow that appears only when you are far from the bottom, and a run banner with fork and copy actions.
- **Tasks**: the run checklist with a progress meter, a form to add a task by messaging the agent, and background subagents and shell jobs with status, duration and output.
- **Artifacts**: every changed file as a tab with add/modify/delete badges, dual line-number diffs, the raw file, and copy patch. Per-file viewed tracking (persisted per session, with a hide-viewed filter and mark all), a Latest turn scope, line selection that quotes the diff into the prompt, and keyboard `[` `]` to switch files, `v` to mark viewed and `u` to jump to the next unviewed one.
- **Traces**: model, tool, file and human events with lane filters, a text filter, expandable detail rows and a 500-row display cap.

### Execution timeline

The inspector timeline plots the run on a time axis with three lanes (Model, Tools, Files) and one segment per step.

- Hover a segment to preview it, click to pin its popover, `Escape` to close, arrow keys to move between steps.
- The popover lists the step's tool calls with status and duration, and offers **Open in chat**, **Branch session from here**, **Open changed file**, and previous/next navigation.
- The timeline re-measures only after pane resizing ends, and the collapsed state persists.

### Command palette and shortcuts

`Ctrl/Cmd+K` opens a palette that can create, fork or archive a session, refresh the workspace, switch sessions or models, change permission or mode, open tabs and pages, approve or deny a pending approval, interrupt the run, toggle the inspector and toggle the theme.

| Shortcut | Action |
| --- | --- |
| `Ctrl/Cmd+K` | Command palette |
| `Ctrl/Cmd+B` | Toggle inspector |
| `Ctrl/Cmd+S` | Toggle sidebar |
| `Ctrl/Cmd+N` | New project folder |
| `Ctrl/Cmd+Shift+M` | Cycle build, plan, research |
| `Ctrl/Cmd+Enter` | Steer instead of queue while running |
| `Escape` | Close palette, inspector, popovers and dialogs |

### Composer details

- Slash menu for skills, `@file` completion, attachments (5 files, 200 KB each), Enter to queue and `Ctrl/Cmd+Enter` to steer.
- A model panel that lists the catalog with family tabs and context badges, adds or edits models (name, base URL, API key) and sets reasoning effort.
- Access and Instructions panels, plus a queue dock where queued messages can be steered, removed, reordered, or taken back into the composer for editing.

### Workspace pages

- **Runs**: every session across every workspace, searchable by title, model, id or folder, with status badges and subagent markers.
- **Tools**: the tool registry with enable switches, source badges, JSON schemas, MCP server status with reload, and the skill list.
- **Memory**: project instructions and memory entries grouped by source file, with add and remove.

## Quick start

Requirements: Node.js 22+ (24 recommended), npm.

```sh
npm install
npm run build
```

Create `.env` in the project (or export the variables):

```sh
SUBQ_API_KEY=sk-...
SUBQ_BASE_URL=https://api.subq.ai/v1
SUBQ_MODEL=subq-savant-latest
```

Then:

```sh
npm run web        # opens the web workspace at http://127.0.0.1:3080
npm start          # interactive terminal session
npx tsx src/cli/main.ts exec "Fix the failing tests" --permission auto
```

## Desktop app

`npm run desktop` builds and launches the Electron shell; `npm run desktop:run` launches an existing build.

- The desktop process boots the same HTTP server and loads the same web workspace, or attaches to one already listening on `SUBQ_DESKTOP_PORT` (default 3080). `SUBQ_DESKTOP_URL` attaches to an external server, and `SUBQ_DESKTOP_CWD` sets the workspace folder.
- Native folder dialog, theme sync with the OS window, a single-instance lock that focuses the existing window, and external links opened in the browser.
- Auto-updates use `electron-updater` against the GitHub release configured in `package.json` (`publish`): check, download with progress, then install on restart. The renderer is sandboxed with `contextIsolation` and talks through `desktop-preload.cjs`.
- Windows artifacts (NSIS installer and an unpacked directory) land in `release/`.

## CLI

```
subq [prompt]                 Interactive session (optionally seeded with a prompt)
subq exec [prompt]            Headless run; reads stdin when no prompt is given
subq web [--port 3080]        Serve the web workspace
subq sessions                List sessions in this workspace
subq resume [id]             Continue a session in the terminal
subq fork [id] [--seq N]      Branch a session
subq rewind <id> <seq>        Restore files and branch from an earlier point
subq init                    Generate SUBQ.md for this project
subq models                  List models from the API
subq mcp [tools|reload]       Inspect MCP servers
subq doctor                  Check the local setup
subq config [set k v]        Show or persist configuration
subq watch [pr]              Watch a pull request and fix it until it is done
```

Useful flags: `--cwd <dir>`, `--model <name>`, `--permission ask|auto|full`, `--autonomy 0-4`, `--mode build|plan|research|orchestrator`, `--session <id>`, `--continue`, `--output-format text|json|stream-json`, `--port`, `--open`, `--interval <seconds>` (watch).

More flags: `--max-steps <n>`, `--effort <low|medium|high>`, `--context-window <tokens>`, `--seq <n>` (fork), `--help`, `--version`.

`subq sessions` lists every workspace, and `subq resume <id>` runs in the session's own project directory.

Inside the REPL: `/help`, `/model`, `/mode`, `/permission`, `/autonomy`, `/status`, `/context`, `/compact`, `/fork`, `/rewind`, `/sessions`, `/resume`, `/memory`, `/tools`, `/skills`, `/mcp`, `/tasks`, `/jobs`, `/queue`, `/steer`, `/stop`, `/verbose`, `/cost`, `/export`, `/init`, `/quit`. `!command` runs a shell command; `@path` attaches files to your message.

Also available: `/effort [low|medium|high]`, `/new` (fresh session), and `/verify` (check the event hash chain). `/mode` accepts `build`, `plan`, `research` or `orchestrator`.

## Session model

- A session is a directory under `~/.subq/sessions/<project-slug>/<session-id>/` holding `session.jsonl` (the event log) and `meta.json`. The project slug is the folder name plus a short hash of its absolute path.
- Every event has a dense sequence number and a chained SHA-256 hash, so a session can be verified end to end (`/verify`).
- **Fork** copies the prefix of a log into a new session. **Branch from here** in the timeline does the same at a step's sequence number. **Rewind** restores the files changed after a point from content-addressed blobs (created files are deleted, unrestorable ones are skipped) and then forks.
- **Compaction** is additive: a `compaction` event shadows an earlier range with a handoff summary (Goal, Constraints, Completed Work, Current State, Blockers, Key Decisions, Pending Asks, Critical Context) and nothing is rewritten.
- **Queue and steer** are logged too: queued messages persist across restarts, and a steer records a receipt before interrupting the model.
- A torn log tail is truncated on open, and an interrupted turn is repaired by recording an aborted result for every unanswered tool call.
- Subagents are ordinary child sessions with a `parentSessionId`, so their full transcripts are inspectable and resume like any other run.
- PR watch state is recorded as `pr-watch/state` events, so the inspector can show what the watcher saw and decided.
- The projection keeps the latest turn's file changes separately from the aggregate, which is what the web diff's "Latest turn" scope reads.

## Built-in tools

| Tool | What it does |
| --- | --- |
| `read` | Read a text file with numbered lines, paging, PDF extraction, binary refusal |
| `write` | Create or overwrite a file, recording a diff and a blob backup |
| `edit` | Exact-string replace, requires a prior read, detects stale files |
| `multi_edit` | Up to 30 ordered edits, atomic: nothing is written if any fails |
| `glob` | Find files by glob (`**`, `*`, `?`, `[abc]`, `{a,b}`), dependency-free |
| `grep` | Regex or literal content search, accelerated by `bgrep` when installed |
| `shell` | Run a command with a timeout, or start a background job |
| `web_fetch` | Fetch a URL, convert HTML to text, extract PDFs |
| `web_search` | DuckDuckGo search with titles, URLs and snippets |
| `run_code` | Programmatic tool calling in a sandboxed worker |
| `task`, `task_output`, `task_message`, `task_cancel`, `task_list` | Spawn, await, message, cancel and list subagents (explore, worker, verifier, reviewer, general) |
| `todo_write` | Maintain the session todo list |
| `skill` | Load a `SKILL.md` by name |
| `memory` | Add, remove or list memory entries |
| `submit_plan` | Submit a plan in plan mode |
| `question` | Ask the user a multiple-choice question |
| `git_status`, `git_diff` | Check the branch and review changes (read-only) |
| `git_commit`, `git_push` | Stage and commit, push a branch |
| `git_worktree` | Create, list or remove an isolated worktree |
| `create_pr` | Open a GitHub pull request with `gh` |
| `tool_search`, `mcp_invoke`, `mcp__server__tool` | Find and call MCP tools |

Execution rules: every call is logged before it runs and gets exactly one result, including unknown tools, invalid arguments, denials and aborts. Concurrency-safe calls run in parallel (up to 10). Outputs over 40,000 characters are truncated with the full text spilled to `~/.subq/spills/<session>/`.

## HTTP API

`subq web` serves the workspace and a JSON API on the same port:

- `GET /api/state`, `GET /api/models`, `POST /api/models`, `PATCH /api/models/:model`, `GET /api/providers`
- `GET|POST /api/sessions`, `GET|PATCH|DELETE /api/sessions/:id`
- `GET /api/sessions/:id/events?after=`, `GET /api/sessions/:id/stream?after=` (SSE: replayed events, then live frames and queue updates)
- `POST /api/sessions/:id/messages`, `/interrupt`, `/fork`, `/rewind`, `/archive`
- `POST /api/sessions/:id/approvals/:approvalId`, `/questions/:questionId`
- `POST|DELETE /api/sessions/:id/queue/:messageId/...` (steer, move, remove)
- `GET /api/sessions/:id/file?path=`, `GET /api/tools`, `PATCH /api/tools/:name`
- `GET /api/mcp`, `POST /api/mcp/reload`, `GET /api/skills`
- `GET|POST /api/memory`, `DELETE /api/memory/:id`
- `GET /api/fs?path=`, `POST /api/fs/pick`, `GET /api/files?q=`, `DELETE /api/workspaces?path=`

## Configuration

Precedence: CLI flags > environment variables > `subq.json` / `.subq/config.json` in the project > `~/.subq/config.json` > defaults. `.env` files are read from the project and `~/.subq`.

| Key | Meaning | Default |
| --- | --- | --- |
| `SUBQ_API_KEY` (or `api_key`) | API key | - |
| `SUBQ_BASE_URL` | OpenAI-compatible base URL | `https://api.subq.ai/v1` |
| `SUBQ_MODEL` | Main model | `subq-savant-latest` |
| `SUBQ_MODEL_COMPACT` | Model used for compaction | main model |
| `SUBQ_MODEL_SUBAGENT` | Model used by subagents | main model |
| `SUBQ_CONTEXT_WINDOW` | Context window | `200000` |
| `SUBQ_MAX_OUTPUT_TOKENS` | Output cap | `32000` |
| `SUBQ_COMPACTION_TRIGGER` | Fraction of usable window that triggers compaction | `0.6` |
| `SUBQ_PERMISSION` | `ask`, `auto`, `full` | `ask` |
| `SUBQ_AUTONOMY` | 0 ask first … 4 deploy | `2` |
| `SUBQ_MAX_STEPS` | Steps per turn | `80` |
| `SUBQ_HOME` | Data directory | `~/.subq` |
| `prContext.enabled` | Inject pull request and CI context into turns | `true` |
| `prContext.maxChars` (`SUBQ_PR_CONTEXT_MAX_CHARS`) | Cap on that injected context | `16000` |

Additional keys: `SUBQ_MAX_RETRIES` (model retries, default 5), `SUBQ_REASONING_EFFORT` (sent as `reasoning_effort`), `SUBQ_PORT` (web port, default 3080).

Current runtime defaults in `src/core/config.ts` differ from the table above for a few keys: context window `4194304`, compaction trigger `0.8`, permission `auto`. Set a key explicitly to pin a different value.

Project config (`subq.json`) additionally accepts `mcpServers`, `hooks`, `permissions`, `tools`, `skills`, `pricing`, `web` and `theme` - see `.env.example` and `src/core/config.ts`.

Sessions, blobs, spills and memory live under `~/.subq` (override with `SUBQ_HOME`).

## Extending

- **Skills:** drop `SKILL.md` files in `.subq/skills/<name>/`, `.agents/skills/<name>/`, or `~/.subq/skills/<name>/`. The agent sees a budgeted catalog and loads a skill with the `skill` tool. The repo ships `code-archaeology` in `.agents/skills/` (bundled into packaged builds), so the agent can trace a bug back to the assumption that caused it across commits, design docs and tests. Issue context comes from `web_fetch`, a GitHub MCP server, or read-only `gh` commands. Set `skills.enabled` to `false` in `subq.json` to turn skills off.
- **Hooks:** configure `hooks` in `subq.json` for `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PermissionRequest`, `SubagentStart`, `SubagentStop`, `Stop`, `PreCompact`, `PostCompact`, `SessionEnd`. Each command receives a JSON payload on stdin; exit code `2` blocks with stderr as the reason; stdout JSON may return `additionalContext`, `updatedInput`, or `updatedResult`.
- **Plugins:** `.subq/plugins/<name>/plugin.json` can bundle skills, hooks, MCP servers and commands; an optional `index.mjs` exporting `activate(api)` registers tools and commands at runtime.
- **MCP:** add stdio servers under `mcpServers` in `subq.json`. Tool schemas stay inline while small, and switch to progressive disclosure (`tool_search` + `mcp_invoke`) past 64 tools or the token budget.
- **Memory:** `SUBQ.md`, `AGENTS.md`, `CLAUDE.md` and `.subq/memory/*.md` are injected into the prompt; the `memory` tool manages entries.
- **Models:** point a single model at another OpenAI-compatible endpoint with the model panel in the composer, or with `providers` in the config; `~/.subq/config.json` stores the base URL, key and display name per model.

## Architecture

```
src/
  core/        event log, session, store, projections, config, contracts, hub
  shared/      pure utilities (diff, text, deferred, errors)
  llm/         provider seam, OpenAI-compatible adapter, token estimation
  agent/       loop, stream assembly, prompt, compaction, subagents, runner, PR context and watch, workspace setup
  tools/       registry, execution pipeline, built-in tools
  permissions/ allow/ask/deny policy and approval plumbing
  hooks/       lifecycle hook runner
  skills/      SKILL.md discovery and catalog
  memory/      project instructions and memory entries
  mcp/         MCP stdio client and manager
  jobs/        background shell jobs
  plugins/     plugin host
  questions/   pending user questions
  documents/   PDF text extraction
  server/      HTTP API, SSE stream, static web serving
  cli/         REPL, headless exec, commands, rendering
  desktop/     Electron main process
web/           React 19 + Vite workspace UI
```

The session log is the source of truth. `deriveModelContext` folds it into the model's history; `projectSession` folds it into the UI's run state; `compaction` shadows an earlier range with a handoff summary. Tool calls are logged before execution and results after, exactly once, including denials and aborts. See [AGENTS.md](AGENTS.md) for the invariants every contributor must preserve.

## Checked against real projects

Beyond the invariant tests, the harness has been exercised on real work:

- The full express test suite (1290 tests) plus lint in a live session on a fresh clone.
- A real public-repo issue implemented end to end (BalanceKit #48: summary output, tests, docs, changelog - its suite went from 88 to 91 passing).
- Live pull request watching against real pull requests on GitHub.

## Development

```sh
npm run dev        # terminal client from source
npm run dev:web    # Vite dev server (proxies /api to :3080)
npm run typecheck  # tsc for runtime and web
npm run lint       # eslint
npm test           # invariant tests (94)
npm run smoke:web  # render the whole web app tree without a browser
npm run build      # runtime + web bundle
```

Extra scripts:

```sh
npm run build:server   # tsc only
npm run build:web      # vite build only
npm run probe:llm      # probe the configured model endpoint
npm run site           # build the web bundle and render the site pages
npm run desktop        # build and launch the Electron app
npm run desktop:run    # launch an existing desktop build
```

Tests live in `tests/` and cover the invariants that matter: JSONL round-trips, hash-chain tamper detection, torn tails, fork isolation, projection replay, diff correctness and tool safety, plus one test that runs the git tools through the real execution pipeline (validation, permission decisions, exactly one logged result per call).

## License

The repository is public for the Contextmaxxing Competition entry. Reference designs were studied from MIT-licensed open-source repositories; no code was copied.
