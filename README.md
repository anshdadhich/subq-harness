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

## Highlights

- **Event-sourced sessions.** Every model-visible fact is a durable event in an append-only JSONL log. History, diffs, traces, tasks and the UI are derived; nothing is stored twice. Fork and rewind branch a session instead of rewriting it.
- **A real tool pipeline.** Scoped registry, per-step pinning, JSON-schema validation, pre/post hooks, permission gates, one-shot approvals, output truncation with spill files, and parallel execution of concurrency-safe calls.
- **Files, shell, search, web, MCP, subagents.** Read/write/edit/multi-edit with read-before-write and blob backups, background shell jobs, dependency-free glob/grep, web fetch/search, stdio MCP servers with progressive tool disclosure, and isolated subagents that run in the background.
- **Programmatic tool calling (PTC).** `run_code` executes a JavaScript program in a sandboxed worker: the model batches tool calls, filters large outputs inside the sandbox, and only the return value re-enters context.
- **Context engineering.** Prefix-stable prompt assembly, provider-usage-anchored token accounting, checkpoint compaction with a fixed handoff schema, recent-tail retention, and tool-result pruning.
- **Extensibility.** `SKILL.md` skills with a budgeted catalog, lifecycle hooks (JSON stdin/stdout shell commands), plugins (declarative manifests plus JS activation), project memory, and MCP.
- **Permissions that fail closed.** allow/ask/deny rules with deny > ask > allow, `ask`/`auto`/`full` modes, an autonomy dial, hard-danger detection, and scoped approvals.
- **Three surfaces.** Interactive terminal REPL, headless `exec` (text/JSON/stream-JSON), and a full web workspace: a project/session sidebar across workspaces, resizable panes, chat with tool cards, tasks, artifacts & diffs, traces, a run inspector with an execution timeline, tools, memory, and a command palette.

## Workspace shell

The web workspace is organized like a real IDE shell:

- **Projects sidebar** - the official SubQ mark, then a folder tree of every workspace you have worked in, each expandable into its sessions. The Projects heading has a menu (sort, show archived, collapse or expand all), the list scrolls at the far right, and hovering a row reveals a delete action for that session or workspace. Sessions from another project open read-only; the harness refuses to run their tools in the wrong directory.
- **Resizable panes** - drag the handles between the sidebar, the sheet and the inspector; widths persist per browser and reset on double-click.
- **Inspector** - run status and clock, a three-stop access slider (Ask, Auto edits, Full access), context breakdown against the model's real 4M window, outputs, changed files with inline diffs, pending approvals, and a clickable execution timeline. Toggle it with the panel button or `Ctrl/Cmd+B`.
- **Composer** - a compact model panel with the reasoning-effort slider, a project-memory popover over the actual `.md` files, file attachments, plan/build mode and steer/queue control while a turn runs.
- **Motion** - panels, menus, toasts and messages animate with `motion`, and every transition respects `prefers-reduced-motion`. Fonts are self-hosted (Inter and JetBrains Mono).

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
```

Useful flags: `--cwd <dir>`, `--model <name>`, `--permission ask|auto|full`, `--autonomy 0-4`, `--mode build|plan`, `--session <id>`, `--continue`, `--output-format text|json|stream-json`, `--port`, `--open`.

`subq sessions` lists every workspace, and `subq resume <id>` runs in the session's own project directory.

Inside the REPL: `/help`, `/model`, `/mode`, `/permission`, `/autonomy`, `/status`, `/context`, `/compact`, `/fork`, `/rewind`, `/sessions`, `/resume`, `/memory`, `/tools`, `/skills`, `/mcp`, `/tasks`, `/jobs`, `/queue`, `/steer`, `/stop`, `/verbose`, `/cost`, `/export`, `/init`, `/quit`. `!command` runs a shell command; `@path` attaches files to your message.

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

Project config (`subq.json`) additionally accepts `mcpServers`, `hooks`, `permissions`, `tools`, `skills`, `pricing`, `web` and `theme` - see `.env.example` and `src/core/config.ts`.

Sessions, blobs, spills and memory live under `~/.subq` (override with `SUBQ_HOME`).

## Extending

- **Skills:** drop `SKILL.md` files in `.subq/skills/<name>/`, `.agents/skills/<name>/`, or `~/.subq/skills/<name>/`. The agent sees a budgeted catalog and loads a skill with the `skill` tool.
- **Hooks:** configure `hooks` in `subq.json` for `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, `PermissionRequest`, `SubagentStart`, `SubagentStop`, `Stop`, `PreCompact`, `PostCompact`, `SessionEnd`. Each command receives a JSON payload on stdin; exit code `2` blocks with stderr as the reason; stdout JSON may return `additionalContext`, `updatedInput`, or `updatedResult`.
- **Plugins:** `.subq/plugins/<name>/plugin.json` can bundle skills, hooks, MCP servers and commands; an optional `index.mjs` exporting `activate(api)` registers tools and commands at runtime.
- **MCP:** add stdio servers under `mcpServers` in `subq.json`. Tool schemas stay inline while small, and switch to progressive disclosure (`tool_search` + `mcp_invoke`) past 64 tools or the token budget.
- **Memory:** `SUBQ.md`, `AGENTS.md`, `CLAUDE.md` and `.subq/memory/*.md` are injected into the prompt; the `memory` tool manages entries.

## Architecture

```
src/
  core/        event log, session, store, projections, config, contracts, hub
  shared/      pure utilities (diff, text, deferred, errors)
  llm/         provider seam, OpenAI-compatible adapter, token estimation
  agent/       loop, stream assembly, prompt, compaction, subagents, runner
  tools/       registry, execution pipeline, built-in tools
  permissions/ allow/ask/deny policy and approval plumbing
  hooks/       lifecycle hook runner
  skills/      SKILL.md discovery and catalog
  memory/      project instructions and memory entries
  mcp/         MCP stdio client and manager
  jobs/        background shell jobs
  plugins/     plugin host
  server/      HTTP API, SSE stream, static web serving
  cli/         REPL, headless exec, commands
web/           React 19 + Vite workspace UI
```

The session log is the source of truth. `deriveModelContext` folds it into the model's history; `projectSession` folds it into the UI's run state; `compaction` shadows an earlier range with a handoff summary. Tool calls are logged before execution and results after, exactly once, including denials and aborts. See [AGENTS.md](AGENTS.md) for the invariants every contributor must preserve.

## Development

```sh
npm run dev        # terminal client from source
npm run dev:web    # Vite dev server (proxies /api to :3080)
npm run typecheck  # tsc for runtime and web
npm run lint       # eslint
npm test           # invariant tests
npm run smoke:web  # render the whole web app tree without a browser
npm run build      # runtime + web bundle
```

## License

The repository is public for the Contextmaxxing Competition entry. Reference designs were studied from MIT-licensed open-source repositories; no code was copied.
