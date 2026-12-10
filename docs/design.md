# Design notes

SubQ Harness is a from-scratch TypeScript harness. It was designed after a complete read of two open-source reference harnesses and their technical reports:

- **DeepSeek Harness** (`deepseek-ai/deepseek-harness`) - a Cordis-based, everything-is-a-plugin harness with an append-only session log, capability seams, profiles/bundles, subagent activations, a Web/Desktop/SDK/ACP surface family, and a Python SDK.
- **MiniMax Code** (`MiniMax-AI/minimax-code`) - an agentic coding runtime whose technical report, *Harness Engineering for Agent Efficiency*, formalizes whole-system efficiency across token, human-attention, and reusable-capability layers, with Tool Search, programmatic tool calling (PTC), prefix-cache freezing, checkpoint compaction, a coordinator ("Bunny") runtime, and a plugin/skill ecosystem.

No code was copied. The goal was to keep their invariants and drop their compatibility tail.

## What the references agree on

1. **The log is the truth.** DeepSeek derives model history from a durable append-only event log (`deriveMessages`, surface events, projections). MiniMax keeps canonical history separate from display messages and rewrites it only at compaction checkpoints. SubQ keeps one JSONL event log per session; model context, UI state, traces, diffs and usage are all folds over it.
2. **Model-visible means logged.** Anything the model sees must be reconstructable from the log. SubQ enforces this for user messages, assistant messages, tool calls and results; ephemeral stream deltas are presentation only.
3. **Tools are a pipeline, not a function call.** Both references validate arguments, run policy hooks, gate on approvals, execute with cancellation, and normalize failures. SubQ implements the same pipeline in `src/tools/execute.ts`.
4. **Context is the cost center.** The MiniMax report decomposes per-request input into system prompt, tool declarations, history and turn input, and shows history grows quadratically. SubQ attacks every term: a stable prompt, deferred MCP schemas, PTC, checkpoint compaction, and truncated/spilled tool output.

## Adopted from DeepSeek Harness

- **Event-sourced sessions with projections.** Dense sequence numbers, an append-only log, `deriveModelContext` for the model surface and `projectSession` for the UI projection. Compaction is additive: a `compaction` event shadows an earlier range instead of rewriting it.
- **Turn/step bracketing.** Every turn opens `turn/start` and closes `turn/end` exactly once, including aborts and errors; interrupted turns are repaired on reopen by appending closers.
- **Capability seams.** `src/core/contracts.ts` declares the LLM, permission, jobs, subagents, MCP, skills, memory, todos and hooks services. One implementation each, wired in `src/runtime.ts`.
- **Tool pipeline with pre/post waterfalls.** Hooks can block, rewrite input or rewrite results; approvals are one-shot or scoped; every call settles exactly one result.
- **Subagents as child agents with their own sessions**, not nested loops. Depth and concurrency are capped; the parent receives only the final report.
- **A per-step tool snapshot**, so a tool added or swapped mid-step cannot be called until the next step.
- **Fail-closed vocabulary.** Unknown tools, invalid arguments and missing approvals produce explicit errors.

## Adopted from MiniMax Code

- **Tool Search / progressive disclosure.** MCP tool schemas stay inline while small, then switch to a `tool_search` + `mcp_invoke` pair past 64 tools or the token budget. This bounds the declaration term of every request.
- **PTC (`run_code`).** The model writes a program that calls tools in a sandbox; only the return value enters history. Every child call still traverses the normal pipeline (validation, hooks, permissions, logging), and nested child records are excluded from the model surface.
- **Checkpoint compaction.** Whole-history handoff summaries with a fixed section schema (Goal, Constraints, Completed Work, Current State, Blockers, Key Decisions, Pending User Asks, Critical Context), tool-group-safe cuts, recent-tail retention, verbatim recent user asks, and a trigger derived from the window minus an output reserve.
- **Prefix-cache discipline.** Stable system prompt ordering, frozen tool list per request, mid-window changes as trailing notices, and no mutation of the request after assembly.
- **Retry and recovery.** One retry budget per logical call, exponential backoff with jitter, `Retry-After` support, durable retry attempts, and a stream idle watchdog.
- **Loop guard.** Repeated identical tool calls are warned at three and stopped at five.
- **Coordinator/worker split, simplified.** Background subagents plus a task board give the same isolation benefit (bounded parent context, worker-owned detail) without the full Bunny ledger.
- **The efficiency mindset.** Every feature is judged by accepted work per unit of token, attention and reusable capability - which is why the harness favors compaction, deferral, PTC, skills and bounded reports over "just add more context".

## SubQ-specific decisions

- **Opaque reasoning.** The SubQ API streams `delta.reasoning`, but it is an encoded payload rather than prose. The harness stores it for replay fidelity but never renders it as human-readable reasoning; UIs show durations instead.
- **OpenAI-compatible wire.** One adapter (`src/llm/openai.ts`) with strict SSE parsing, disjoint usage accounting (prompt minus cached), raw JSON tool arguments, and a guaranteed terminal event.
- **No vendor compatibility matrix.** One config format, one hook contract, one plugin manifest.
- **Local-first.** The server binds `127.0.0.1`, sessions and blobs live in `~/.subq`, and no telemetry is sent anywhere.

## Deliberately skipped (for now)

- OS-level sandboxing (the permission gate and hard-danger detection are the boundary; shell runs with user privileges).
- Remote MCP transports and OAuth.
- ACP/SDK transports and a desktop app.
- Full multi-session coordinator ledgers, spaces and assignment verdicts.
- Image, audio and video inputs.
- Marketplace distribution for plugins.

## Invariants to preserve when extending

See [AGENTS.md](../AGENTS.md). The short version: append-only dense log, model-visible means logged, exactly one result per call, approvals fail closed, tools never throw, and no stale comments.
