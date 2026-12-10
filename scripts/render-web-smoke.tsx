import { registerHooks } from "node:module";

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
const { ToastProvider } = await import("../web/src/components/Toasts");
const { AppProvider } = await import("../web/src/lib/store");
const { default: App } = await import("../web/src/App");

const html = renderToString(
  createElement(ToastProvider, null, createElement(AppProvider, null, createElement(App))),
);

const checks: [string, boolean][] = [
  ["renders the app shell", html.includes("app-shell")],
  ["renders the project rail", html.includes("left-dock")],
  ["renders the sheet", html.includes("Workspace sheet")],
  ["renders the composer", html.includes("composer")],
];
let failed = false;
for (const [label, ok] of checks) {
  console.log(`${ok ? "ok" : "FAIL"}  ${label}`);
  if (!ok) failed = true;
}
console.log(`rendered ${html.length} characters`);
const tags = html.match(/<(aside|main|section|header)[^>]*class="[^"]*"/g) ?? [];
for (const tag of tags) console.log(tag.slice(0, 140));
if (failed) process.exitCode = 1;
