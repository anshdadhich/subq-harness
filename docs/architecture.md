# Architecture

Design notes for SubQ Harness: the module map, the dependency direction and the lineage of the design. AGENTS.md holds the rules an agent must follow; this file holds the shape of the codebase.

## Module map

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

## Dependency direction

The dependency direction is one-way: `core` and `shared` know nothing about `agent`, `tools`, or `server`. `agent` depends on `core`, `llm`, and `tools/types`. `server` and `cli` compose the runtime. Cross-cutting service contracts live in `src/core/contracts.ts`; concrete implementations live in their own directories and are wired in `src/runtime.ts`.

## Lineage

Two open-source harnesses were studied as references: DeepSeek Harness (event-sourced sessions, capability seams, plugin composition) and MiniMax Code (token/attention/leverage efficiency, PTC, tool search, prefix-cache discipline). The project adopts their invariants, not their code.
