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

## Working with the harness itself

- Dev server: `npm run web` (after build) or `npx tsx src/cli/main.ts web --port 3080`.
- Web dev: `npm run dev:web` (Vite proxies `/api` to `127.0.0.1:3080`).
- Interactive CLI: `npx tsx src/cli/main.ts`.
- Headless: `npx tsx src/cli/main.ts exec "prompt" --output-format stream-json`.
- Credentials: `.env` in the project (git-ignored) or `SUBQ_API_KEY` in the environment. Never print or commit secrets.
