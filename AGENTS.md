# AGENTS.md

Rules for agents working in this repository.

## Removing or changing code

- Never delete code you have not read. Before removing anything, read the code itself, what it imports and calls, and every caller: direct calls, type references, string literals, dynamic imports, re-exports, tests and mocks.
- Prove nothing is lost: after a removal the full behavior of the old code must still exist somewhere. If you cannot prove it, keep the code.
- Prefer additive changes. When replacing code, keep the old behavior as the default path until the new path is verified.
- When you widen or narrow a condition, list every value the old condition excluded or included and decide each one.

## Adding code

- Before adding anything, check that it is actually good: it must not duplicate an existing mechanism, it must fit the surrounding architecture and style, and its value must justify its complexity. State why it is worth adding before building it.
- Search for existing patterns and reuse them instead of introducing a second way to do the same thing.

## Verification

- Every change is verified: run the typecheck, the linter and the tests, and fix every failure you caused. Report what passed and what could not run, and why.
- Work in phases: no multi-file refactor without an explicit plan, and a phase is never reported complete before its verification passes.
