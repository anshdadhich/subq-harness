# Development

How to verify and run SubQ Harness while developing it.

## Verification before claiming done

Run, in order, and fix everything you introduced:

```sh
npm run typecheck   # tsc for the runtime and the web app
npm run lint        # eslint
npm run build       # runtime + web bundle
```

If a check cannot run in this environment, say so explicitly instead of claiming success.

## Working rules

- Reproduce before fixing: for a reported UI or layout bug, measure it first, fix the cause, then measure again and report the numbers.
- Never imply a check that did not happen. State what was verified and what was not.
- Fix the reported thing first, and keep adjacent redesigns as separate, clearly labeled changes.

## Layout invariants

- Never let content widen a layout pane. Scroll containers own their overflow: keep `minmax(0, 1fr)` grid tracks and `min-width: 0` on flex and grid children.
- Long tool output stays inside its own scrollable card. It must never stretch the chat past the sheet or paint under the right inspector.
- Do not remove the `grid-template-columns: minmax(0, 1fr)` and `min-width: 0` constraints from `web/src/styles/chat.css`.

## Working with the harness itself

- Dev server: `npm run web` (after build) or `npx tsx src/cli/main.ts web --port 3080`.
- Web dev: `npm run dev:web` (Vite proxies `/api` to `127.0.0.1:3080`).
- Interactive CLI: `npx tsx src/cli/main.ts`.
- Headless: `npx tsx src/cli/main.ts exec "prompt" --output-format stream-json`.
- Credentials: `.env` in the project (git-ignored) or `SUBQ_API_KEY` in the environment. Never print or commit secrets.
