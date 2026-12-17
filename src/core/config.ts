import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { AutonomyLevel, PermissionMode } from "./events.js";
import { SessionStore } from "./store.js";

export interface ProviderConfig {
  baseUrl?: string;
  apiKey?: string;
  name?: string;
  contextWindow?: number;
}

export interface McpServerConfig {
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  enabled?: boolean;
}

export interface HookHandlerConfig {
  type?: "command";
  command: string;
  timeout?: number;
}

export interface HookMatcherConfig {
  matcher?: string;
  hooks: HookHandlerConfig[];
}

export type HooksConfig = Record<string, HookMatcherConfig[]>;

export interface PermissionRules {
  allow?: string[];
  ask?: string[];
  deny?: string[];
}

export interface HarnessConfig {
  model: string;
  baseUrl: string;
  apiKey: string;
  compactionModel?: string;
  subagentModel?: string;
  contextWindow: number;
  maxOutputTokens: number;
  compactionTrigger: number;
  permission: PermissionMode;
  autonomy: AutonomyLevel;
  maxSteps: number;
  temperature?: number;
  reasoningEffort?: string;
  maxRetries: number;
  mcpServers: Record<string, McpServerConfig>;
  hooks: HooksConfig;
  permissions: PermissionRules;
  tools: { enabled?: string[]; disabled?: string[] };
  skills: { enabled: boolean; dirs?: string[] };
  prContext: { enabled: boolean; maxChars: number };
  web: { port: number; open: boolean };
  theme: "light" | "dark";
  dataDir: string;
  providers?: Record<string, ProviderConfig>;
  pricing: { inputPerM: number; cachedInputPerM: number; outputPerM: number };
}

interface RawConfig {
  model?: string;
  baseUrl?: string;
  apiKey?: string;
  compactionModel?: string;
  subagentModel?: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  compactionTrigger?: number;
  permission?: PermissionMode;
  autonomy?: AutonomyLevel;
  maxSteps?: number;
  temperature?: number;
  reasoningEffort?: string;
  maxRetries?: number;
  mcpServers?: Record<string, McpServerConfig>;
  hooks?: HooksConfig;
  permissions?: PermissionRules;
  tools?: { enabled?: string[]; disabled?: string[] };
  skills?: { enabled?: boolean; dirs?: string[] };
  prContext?: { enabled?: boolean; maxChars?: number };
  web?: { port?: number; open?: boolean };
  theme?: "light" | "dark";
  providers?: Record<string, ProviderConfig>;
  pricing?: { inputPerM?: number; cachedInputPerM?: number; outputPerM?: number };
}

export function loadConfig(cwd: string, overrides: Partial<HarnessConfig> = {}): HarnessConfig {
  const dataDir = process.env.SUBQ_HOME ?? path.join(homedir(), ".subq");
  const env = {
    ...readEnvFile(path.join(dataDir, ".env")),
    ...readEnvFile(path.join(cwd, ".env")),
  };
  const merged: Record<string, string | undefined> = { ...env, ...definedEnv(process.env) };

  const homeConfig = readJson<RawConfig>(path.join(dataDir, "config.json")) ?? {};
  const projectSources = [
    readJson<RawConfig>(path.join(cwd, ".subq", "config.json")) ?? {},
    readJson<RawConfig>(path.join(cwd, "subq.json")) ?? {},
  ];
  const projectConfig = { ...projectSources[0], ...projectSources[1] };
  const raw: RawConfig = { ...homeConfig, ...projectConfig };
  const providers: Record<string, ProviderConfig> = {};
  for (const source of [homeConfig, ...projectSources]) {
    for (const [name, provider] of Object.entries(source.providers ?? {})) {
      providers[name] = { ...(providers[name] ?? {}), ...provider };
    }
  }

  const apiKey = merged.SUBQ_API_KEY ?? merged.api_key ?? merged.OPENAI_API_KEY ?? raw.apiKey ?? "";
  const baseUrl = trimSlash(merged.SUBQ_BASE_URL ?? merged.base_url ?? raw.baseUrl ?? "https://api.subq.ai/v1");
  const model = merged.SUBQ_MODEL ?? raw.model ?? "subq-savant-latest";
  const contextWindow = numberOr(merged.SUBQ_CONTEXT_WINDOW, raw.contextWindow, 4_194_304);
  const maxOutputTokens = numberOr(merged.SUBQ_MAX_OUTPUT_TOKENS, raw.maxOutputTokens, 32_000);
  const webPort = numberOr(merged.SUBQ_PORT, raw.web?.port, 3080);

  const config: HarnessConfig = {
    model,
    baseUrl,
    apiKey,
    contextWindow,
    maxOutputTokens,
    compactionTrigger: clamp(numberOr(merged.SUBQ_COMPACTION_TRIGGER, raw.compactionTrigger, 0.8), 0.2, 0.95),
    permission: (merged.SUBQ_PERMISSION as PermissionMode | undefined) ?? raw.permission ?? "auto",
    autonomy: (Number(merged.SUBQ_AUTONOMY ?? raw.autonomy ?? 2) as AutonomyLevel),
    maxSteps: numberOr(merged.SUBQ_MAX_STEPS, raw.maxSteps, 80),
    maxRetries: numberOr(merged.SUBQ_MAX_RETRIES, raw.maxRetries, 5),
    mcpServers: raw.mcpServers ?? {},
    hooks: normalizeHooks(raw.hooks ?? {}),
    permissions: raw.permissions ?? {},
    tools: raw.tools ?? {},
    skills: { enabled: raw.skills?.enabled ?? true, ...(raw.skills?.dirs ? { dirs: raw.skills.dirs } : {}) },
    prContext: {
      enabled: raw.prContext?.enabled ?? true,
      maxChars: numberOr(merged.SUBQ_PR_CONTEXT_MAX_CHARS, raw.prContext?.maxChars, 16_000),
    },
    web: { port: webPort, open: raw.web?.open ?? false },
    theme: raw.theme ?? "light",
    dataDir,
    providers,
    pricing: {
      inputPerM: raw.pricing?.inputPerM ?? 0,
      cachedInputPerM: raw.pricing?.cachedInputPerM ?? 0,
      outputPerM: raw.pricing?.outputPerM ?? 0,
    },
    ...(merged.SUBQ_MODEL_COMPACT ?? raw.compactionModel ? { compactionModel: merged.SUBQ_MODEL_COMPACT ?? raw.compactionModel } : {}),
    ...(merged.SUBQ_MODEL_SUBAGENT ?? raw.subagentModel ? { subagentModel: merged.SUBQ_MODEL_SUBAGENT ?? raw.subagentModel } : {}),
    ...(raw.temperature !== undefined ? { temperature: raw.temperature } : {}),
    ...((merged.SUBQ_REASONING_EFFORT ?? raw.reasoningEffort) ? { reasoningEffort: String(merged.SUBQ_REASONING_EFFORT ?? raw.reasoningEffort) } : {}),
  };
  return { ...config, ...overrides };
}

export function defaultStore(config: HarnessConfig): SessionStore {
  return new SessionStore(config.dataDir);
}

export function saveProviderConfig(dataDir: string, model: string, provider: ProviderConfig): void {
  const file = path.join(dataDir, "config.json");
  let current: RawConfig = {};
  if (existsSync(file)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(file, "utf8"));
    } catch {
      throw new Error(`Cannot update ${file}: the existing file is not valid JSON`);
    }
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error(`Cannot update ${file}: expected a JSON object`);
    }
    current = parsed as RawConfig;
  }
  const next = { ...current, providers: { ...(current.providers ?? {}), [model]: provider } };
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  mkdirSync(dataDir, { recursive: true });
  try {
    writeFileSync(temp, JSON.stringify(next, null, 2));
    renameSync(temp, file);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

function normalizeHooks(hooks: HooksConfig): HooksConfig {
  const normalized: HooksConfig = {};
  for (const [event, matchers] of Object.entries(hooks)) {
    normalized[event] = matchers
      .map((matcher) => ({
        ...matcher,
        hooks: (matcher.hooks ?? []).filter((handler) => (handler.type ?? "command") === "command"),
      }))
      .filter((matcher) => matcher.hooks.length > 0);
  }
  return normalized;
}

function readJson<T>(file: string): T | undefined {
  if (!existsSync(file)) return undefined;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return undefined;
  }
}

export function readEnvFile(file: string): Record<string, string> {
  if (!existsSync(file)) return {};
  const out: Record<string, string> = {};
  for (const rawLine of readFileSync(file, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

function definedEnv(env: NodeJS.ProcessEnv): Record<string, string | undefined> {
  const out: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined && (key.startsWith("SUBQ_") || key === "OPENAI_API_KEY")) out[key] = value;
  }
  return out;
}

function numberOr(envValue: string | undefined, configValue: number | undefined, fallback: number): number {
  if (envValue !== undefined && envValue !== "" && Number.isFinite(Number(envValue))) return Number(envValue);
  if (configValue !== undefined && Number.isFinite(configValue)) return configValue;
  return fallback;
}

function trimSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}
