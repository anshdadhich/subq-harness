# AGENTS.md

Operating notes for agents working on SubQ Harness. Read this before changing code.

## What this project is

SubQ Harness is a local agentic coding harness for SubQ models: a TypeScript runtime, a terminal client, and a web workspace. It speaks the OpenAI-compatible SubQ API (`SUBQ_BASE_URL`, default `https://api.subq.ai/v1`) and runs against a user's project directory with real filesystem, shell, MCP, and subagent access.

Two open-source harnesses were studied as references: DeepSeek Harness (event-sourced sessions, capability seams, plugin composition) and MiniMax Code (token/attention/leverage efficiency, PTC, tool search, prefix-cache discipline). We adopt their invariants, not their code.

## Architecture map

```
src/
  core/        event log, session, store, projections, config, contracts, hub, lifecycle
  shared/      pure utilities used by server and web (diff, text, deferred, errors)
  llm/         provider seam, OpenAI-compatible adapter, token estimation
  agent/       loop, stream assembly, prompt assembly, compaction, subagents, runner
  tools/       tool registry, execution pipeline, built-in tools
  permissions/ allow/ask/deny policy and approval plumbing
  hooks/       lifecycle hook runner
  skills/      SKILL.md discovery and catalog
  memory/      project instructions and memory entries
  mcp/         MCP stdio client and manager
  jobs/        background shell jobs
  plugins/     plugin host
  protocol.ts  pure wire/DTO contract shared by server, CLI, and web
  server/      HTTP API, SSE stream, static web serving
  cli/         REPL, headless exec, commands
web/           React 19 + Vite workspace UI
docs/          design notes and rationale
tests/         invariant tests (log replay, projection, diff, tool safety)
scripts/       developer probes
```

The dependency direction is one-way: `core` and `shared` know nothing about `agent`, `tools`, or `server`. `agent` depends on `core`, `llm`, and `tools/types`. `server` and `cli` compose the runtime. Cross-cutting service contracts live in `src/core/contracts.ts`; concrete implementations live in their own directories and are wired in `src/runtime.ts`.

## Non-negotiable invariants

1. **The session log is the source of truth.** Every model-visible fact must be a durable `SessionEvent`. History is derived (`deriveModelContext`), never stored twice. Compaction is additive: a `compaction` event shadows an earlier range; nothing is rewritten.
2. **Append-only with dense sequence numbers.** Never mutate or delete a committed event. Fork and rewind create a new session; they do not edit history.
3. **Fail closed.** Unknown tools, invalid arguments, missing approvals, and torn log tails must produce explicit errors, not silent success.
4. **Arguments are immutable once logged.** A tool call is logged before it runs; results are logged after. Every call gets exactly one result, including aborted and denied calls.
5. **Approvals are one-shot unless scoped.** Only an explicit "approved" decision with `once`, `session`, or `always` scope lets a gated call run.
6. **The model sees only committed context.** No hidden nudges, no unlogged messages, no mutation of the request after it is assembled.

## Code conventions

- TypeScript strict, ESM, `verbatimModuleSyntax`. No `any` when a precise type is possible. Type-only imports use `import type`.
- **No comments.** Do not write comments in code: no explanations, no section banners, no TODO/FIXME placeholders, no commented-out code. When an existing comment goes stale, delete it instead of updating it.
- **No em dashes.** Never use the em dash character in code, docs, commit messages, or replies. Use a period, comma, colon, or parentheses.
- **Be direct and complete.** State what changed, what was verified, what failed, and what is still open. Do not hide details behind vague summaries.
- No unnecessary unit tests. Tests exist only for real invariants (event replay, diff correctness, tool safety) and live in `tests/`. When in doubt, skip the test and verify with a probe or by running the app.
- **Ask when it matters.** If a request is ambiguous, two requirements conflict, or a change could destroy user work, ask the user a focused question instead of guessing.
- Errors in tools become `ToolExecutionResult` with `isError: true`, never thrown exceptions. Errors in the runtime carry a stable `code`.
- File changes go through the tools pipeline so they are logged, diffed, and backed up as blobs.
- Every new capability gets a seam: a contract in `core/contracts.ts` (or `tools/types.ts`), one implementation, and a consumer. No hidden globals.
- Respect the user's code before rewriting it: read a file before editing, and never delete a feature you have not understood.

## Verification before claiming done

Run, in order, and fix everything you introduced:

```sh
npm run typecheck   # tsc for the runtime and the web app
npm run lint        # eslint
npm run build       # runtime + web bundle
```

If a check cannot run in this environment, say so explicitly instead of claiming success.

## Working with the harness itself

- Dev server: `npm run web` (after build) or `npx tsx src/cli/main.ts web --port 3080`.
- Web dev: `npm run dev:web` (Vite proxies `/api` to `127.0.0.1:3080`).
- Interactive CLI: `npx tsx src/cli/main.ts`.
- Headless: `npx tsx src/cli/main.ts exec "prompt" --output-format stream-json`.
- Credentials: `.env` in the project (git-ignored) or `SUBQ_API_KEY` in the environment. Never print or commit secrets.

## Multi-agent work

When a task spans many independent files, split it across subagents with explicit file ownership. Each subagent gets: the exact files it owns, the interfaces to read first, conventions, and a verification command. Never let two agents write the same file. The integrator (the main agent) owns the spine (`core`, `agent/loop`, `runtime`, `server`) and reviews every contribution before wiring it in.
