import type { McpServerConfig } from "../core/config.js";
import type { McpManager, McpServerStatus, McpToolInfo } from "../core/contracts.js";
import type { JsonSchema } from "../llm/types.js";
import { safeJson, truncateMiddle } from "../shared/text.js";
import { McpClient, type McpToolDescriptor } from "./client.js";

interface ServerState {
  name: string;
  config: McpServerConfig;
  status: "idle" | "connecting" | "connected" | "error" | "disabled";
  error?: string;
  client?: McpClient;
  tools: McpToolDescriptor[];
  connecting?: Promise<void>;
}

interface PreparedArguments {
  ok: boolean;
  value: Record<string, unknown>;
  issues: string[];
  preview: string;
}

export class McpManagerImpl implements McpManager {
  private readonly config: Record<string, McpServerConfig>;
  private readonly cwd: string;
  private states = new Map<string, ServerState>();
  private startPromise: Promise<void> | null = null;
  private reloadChain: Promise<void> = Promise.resolve();
  private disposed = false;

  constructor(config: Record<string, McpServerConfig>, cwd: string) {
    this.config = config;
    this.cwd = cwd;
    this.resetStates();
  }

  listTools(): McpToolInfo[] {
    void this.ensureStarted();
    const tools: McpToolInfo[] = [];
    for (const state of this.states.values()) {
      for (const tool of state.tools) tools.push(toInfo(state.name, tool));
    }
    return tools;
  }

  search(query: string, limit = 5): McpToolInfo[] {
    const tools = this.listTools();
    if (tools.length === 0) return [];
    const capped = Math.max(1, Math.floor(limit));
    const terms = [...new Set(tokenize(query))];
    if (terms.length === 0) return tools.slice(0, capped);
    const docs = tools.map((tool) => {
      const nameTokens = tokenize(tool.name);
      const tokens = [...nameTokens, ...nameTokens, ...nameTokens, ...tokenize(tool.description), ...tokenize(tool.server)];
      return { tool, tokens, length: tokens.length };
    });
    const averageLength = docs.reduce((sum, doc) => sum + doc.length, 0) / docs.length || 1;
    const documentFrequency = new Map<string, number>();
    for (const term of terms) {
      let count = 0;
      for (const doc of docs) if (doc.tokens.includes(term)) count++;
      documentFrequency.set(term, count);
    }
    const k1 = 1.2;
    const b = 0.75;
    return docs
      .map((doc) => {
        let score = 0;
        for (const term of terms) {
          const frequency = doc.tokens.filter((token) => token === term).length;
          if (frequency === 0) continue;
          const matched = documentFrequency.get(term) ?? 0;
          const idf = Math.log(1 + (docs.length - matched + 0.5) / (matched + 0.5));
          const normalization = 1 - b + (b * doc.length) / averageLength;
          score += idf * ((frequency * (k1 + 1)) / (frequency + k1 * normalization));
        }
        return { tool: doc.tool, score };
      })
      .filter((entry) => entry.score > 0)
      .sort((left, right) => right.score - left.score || left.tool.qualifiedName.localeCompare(right.tool.qualifiedName))
      .slice(0, capped)
      .map((entry) => entry.tool);
  }

  async invoke(qualifiedName: string, args: unknown, signal?: AbortSignal): Promise<{ output: string; isError?: boolean }> {
    await this.ensureStarted();
    const found = this.findTool(qualifiedName);
    if (!found) return { output: this.unknownToolMessage(qualifiedName), isError: true };
    const { state, tool } = found;
    if (!state.client || state.status !== "connected") {
      const reason = state.error ? `: ${state.error}` : "";
      return { output: `MCP server "${state.name}" is not connected${reason}.`, isError: true };
    }
    const prepared = prepareArguments(args, tool.inputSchema);
    if (!prepared.ok) {
      const issues = prepared.issues.map((issue) => `- ${issue}`).join("\n");
      return {
        output: `Invalid arguments for ${qualifiedName}:\n${issues}\nReceived: ${prepared.preview}`,
        isError: true,
      };
    }
    try {
      const result = await state.client.callTool(tool.name, prepared.value, signal);
      return result.isError ? { output: result.output, isError: true } : { output: result.output };
    } catch (error) {
      return { output: `MCP call to ${qualifiedName} failed: ${errorMessage(error)}`, isError: true };
    }
  }

  servers(): McpServerStatus[] {
    void this.ensureStarted();
    return [...this.states.values()].map((state) => this.statusOf(state));
  }

  reload(): Promise<void> {
    const task = this.reloadChain.then(() => this.performReload());
    this.reloadChain = task.catch(() => undefined);
    return task;
  }

  async close(): Promise<void> {
    this.disposed = true;
    this.startPromise = null;
    const clients: McpClient[] = [];
    for (const state of this.states.values()) {
      if (state.client) clients.push(state.client);
    }
    this.states.clear();
    await Promise.allSettled(clients.map((client) => client.close()));
  }

  private async performReload(): Promise<void> {
    const previous = this.startPromise;
    if (previous) await previous.catch(() => undefined);
    const clients: McpClient[] = [];
    for (const state of this.states.values()) {
      if (state.client) clients.push(state.client);
      state.client = undefined;
      state.tools = [];
      state.connecting = undefined;
    }
    await Promise.allSettled(clients.map((client) => client.close()));
    this.disposed = false;
    this.resetStates();
    this.startPromise = this.connectAll();
    await this.startPromise;
  }

  private resetStates(): void {
    this.states = new Map();
    for (const [name, config] of Object.entries(this.config)) {
      const state: ServerState = { name, config, status: "idle", tools: [] };
      if (config.enabled === false) {
        state.status = "disabled";
      } else if (!config.command) {
        state.status = "error";
        state.error = config.url ? "remote MCP not supported" : "no command configured";
      }
      this.states.set(name, state);
    }
  }

  private ensureStarted(): Promise<void> {
    if (this.disposed) return Promise.resolve();
    this.startPromise ??= this.connectAll();
    return this.startPromise;
  }

  private async connectAll(): Promise<void> {
    const tasks: Promise<void>[] = [];
    for (const state of this.states.values()) {
      if (state.status === "disabled" || state.status === "error") continue;
      tasks.push(this.connectServer(state));
    }
    await Promise.all(tasks);
  }

  private connectServer(state: ServerState): Promise<void> {
    if (state.connecting) return state.connecting;
    if (state.client) return Promise.resolve();
    state.status = "connecting";
    const task = this.openServer(state).finally(() => {
      state.connecting = undefined;
      if (state.status === "connecting") state.status = state.client ? "connected" : "error";
    });
    state.connecting = task;
    return task;
  }

  private async openServer(state: ServerState): Promise<void> {
    const { command, args, env } = state.config;
    if (!command) {
      state.status = "error";
      state.error = state.config.url ? "remote MCP not supported" : "no command configured";
      return;
    }
    const client = new McpClient({ command, args: args ?? [], env: env ?? {}, cwd: this.cwd, name: state.name });
    state.client = client;
    try {
      await client.initialize();
      const tools = await client.listTools();
      if (this.disposed) return;
      state.tools = tools;
      state.status = "connected";
      state.error = undefined;
    } catch (error) {
      state.client = undefined;
      state.tools = [];
      state.status = "error";
      state.error = errorMessage(error);
      await client.close();
    }
  }

  private findTool(qualifiedName: string): { state: ServerState; tool: McpToolDescriptor } | undefined {
    for (const state of this.states.values()) {
      for (const tool of state.tools) {
        if (qualify(state.name, tool.name) === qualifiedName) return { state, tool };
      }
    }
    return undefined;
  }

  private unknownToolMessage(qualifiedName: string): string {
    if (!qualifiedName.startsWith("mcp__")) {
      return `Expected a qualified MCP tool name like "mcp__<server>__<tool>", received "${qualifiedName}".`;
    }
    const available = this.listTools().map((tool) => tool.qualifiedName);
    const preview = available.slice(0, 20).join(", ");
    const suffix = available.length > 20 ? `, … (${available.length - 20} more)` : "";
    return `Unknown MCP tool "${qualifiedName}".${available.length > 0 ? ` Available: ${preview}${suffix}` : " No MCP tools are available."}`;
  }

  private statusOf(state: ServerState): McpServerStatus {
    const base = { name: state.name, toolCount: state.tools.length };
    switch (state.status) {
      case "disabled":
        return { ...base, status: "disabled" };
      case "error":
        return { ...base, status: "error", ...(state.error ? { error: state.error } : {}) };
      case "idle":
      case "connecting":
      case "connected":
        return { ...base, status: "connected" };
    }
  }
}

function qualify(server: string, tool: string): string {
  return `mcp__${normalizeSegment(server)}__${normalizeSegment(tool)}`;
}

function normalizeSegment(value: string): string {
  const normalized = value.replace(/[^A-Za-z0-9_-]/g, "_");
  return normalized.length > 0 ? normalized : "_";
}

function toInfo(server: string, tool: McpToolDescriptor): McpToolInfo {
  return {
    server,
    name: tool.name,
    qualifiedName: qualify(server, tool.name),
    description: tool.description,
    inputSchema: tool.inputSchema,
  };
}

function tokenize(text: string): string[] {
  return text
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length > 0);
}

function prepareArguments(raw: unknown, schema: JsonSchema): PreparedArguments {
  const normalized = normalizeArguments(raw);
  if (!normalized.ok) {
    return { ok: false, value: {}, issues: [normalized.error], preview: previewValue(raw) };
  }
  const repaired = repairValue(normalized.value, schema, "$");
  const issues = validateValue(repaired, schema, "$");
  if (issues.length > 0) {
    return { ok: false, value: {}, issues: [...new Set(issues)].slice(0, 12), preview: previewValue(raw) };
  }
  return { ok: true, value: repaired as Record<string, unknown>, issues: [], preview: "" };
}

function normalizeArguments(raw: unknown): { ok: true; value: Record<string, unknown> } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, value: {} };
  let value = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return { ok: false, error: "arguments is a string but not valid JSON" };
    }
  }
  if (!isRecord(value)) {
    return { ok: false, error: `arguments must be a JSON object, received ${describeType(value)}` };
  }
  return { ok: true, value };
}

function repairValue(value: unknown, schema: JsonSchema, path: string): unknown {
  const branches = schemaBranches(schema);
  if (branches) {
    let best: { value: unknown; issues: string[] } | undefined;
    for (const branch of branches) {
      if (!isRecord(branch)) continue;
      const candidate = repairValue(value, branch, path);
      const issues = validateValue(candidate, branch, path);
      if (issues.length === 0) return candidate;
      if (!best || issues.length < best.issues.length) best = { value: candidate, issues };
    }
    return best?.value ?? value;
  }
  let current = value;
  const types = schemaTypes(schema);
  if (types.length > 0 && !matchesAnyType(current, types)) {
    if (types.some((type) => type === "number" || type === "integer") && isNumericString(current)) {
      const numeric = Number(current);
      if (!types.includes("integer") || Number.isInteger(numeric)) current = numeric;
    } else if (types.includes("boolean") && typeof current === "string") {
      const lower = current.trim().toLowerCase();
      if (lower === "true") current = true;
      else if (lower === "false") current = false;
    } else if (types.includes("object") && typeof current === "string") {
      const parsed = tryParseJson(current);
      if (isRecord(parsed)) current = parsed;
    } else if (types.includes("array")) {
      if (typeof current === "string") {
        const parsed = tryParseJson(current);
        current = Array.isArray(parsed) ? parsed : wrapArrayItem(current);
      } else {
        current = wrapArrayItem(current);
      }
    }
  }
  if (isRecord(current)) {
    const properties = isRecord(schema.properties) ? schema.properties : undefined;
    const entries = Object.entries(current);
    const repaired: Record<string, unknown> = {};
    for (const [key, entry] of entries) {
      const propertySchema = properties?.[key];
      if (isRecord(propertySchema)) {
        repaired[key] = repairValue(entry, propertySchema, `${path}.${key}`);
      } else if (isRecord(schema.additionalProperties)) {
        repaired[key] = repairValue(entry, schema.additionalProperties, `${path}.${key}`);
      } else {
        repaired[key] = entry;
      }
    }
    current = repaired;
  } else if (Array.isArray(current) && isRecord(schema.items)) {
    const items = schema.items;
    current = current.map((entry, index) => repairValue(entry, items, `${path}[${index}]`));
  }
  return current;
}

function validateValue(value: unknown, schema: JsonSchema, path: string): string[] {
  const issues: string[] = [];
  if (Array.isArray(schema.allOf)) {
    for (const branch of schema.allOf) {
      if (isRecord(branch)) issues.push(...validateValue(value, branch, path));
    }
  }
  const branches = schemaBranches(schema);
  if (branches) {
    const results = branches.filter(isRecord).map((branch) => validateValue(value, branch, path));
    if (!results.some((result) => result.length === 0)) {
      const details = results.map((result) => result[0]).filter((detail): detail is string => Boolean(detail));
      issues.push(`${path}: value does not match any allowed schema${details.length > 0 ? ` (${details.join("; ")})` : ""}`);
    }
    return issues;
  }
  const types = schemaTypes(schema);
  if (types.length > 0 && !matchesAnyType(value, types)) {
    issues.push(`${path}: expected ${types.join(" | ")}, received ${describeType(value)}`);
    return issues;
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((option) => jsonEqual(option, value))) {
    issues.push(`${path}: expected one of ${safeJson(schema.enum)}`);
  }
  if ("const" in schema && !jsonEqual(schema.const, value)) {
    issues.push(`${path}: expected ${safeJson(schema.const)}`);
  }
  if (isRecord(value)) {
    const properties = isRecord(schema.properties) ? schema.properties : {};
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (typeof key === "string" && !(key in value)) issues.push(`${path}.${key}: required property is missing`);
      }
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!(key in properties)) issues.push(`${path}.${key}: unexpected property`);
      }
    }
    for (const [key, propertySchema] of Object.entries(properties)) {
      if (!(key in value) || !isRecord(propertySchema)) continue;
      issues.push(...validateValue(value[key], propertySchema, `${path}.${key}`));
    }
  }
  if (Array.isArray(value)) {
    if (isRecord(schema.items)) {
      const items = schema.items;
      value.forEach((entry, index) => issues.push(...validateValue(entry, items, `${path}[${index}]`)));
    }
    if (typeof schema.minItems === "number" && value.length < schema.minItems) {
      issues.push(`${path}: expected at least ${schema.minItems} items`);
    }
  }
  if (typeof value === "string" && typeof schema.minLength === "number" && value.length < schema.minLength) {
    issues.push(`${path}: expected at least ${schema.minLength} characters`);
  }
  return issues;
}

function wrapArrayItem(value: unknown): unknown {
  if (Array.isArray(value)) return value;
  if (isRecord(value) && Object.keys(value).length === 1 && "item" in value) {
    const item = value.item;
    return Array.isArray(item) ? item : [item];
  }
  if (isRecord(value)) return value;
  return [value];
}

function schemaBranches(schema: JsonSchema): unknown[] | undefined {
  if (Array.isArray(schema.anyOf)) return schema.anyOf;
  if (Array.isArray(schema.oneOf)) return schema.oneOf;
  return undefined;
}

function schemaTypes(schema: JsonSchema): string[] {
  const type = schema.type;
  if (typeof type === "string") return [type];
  if (Array.isArray(type)) return type.filter((entry): entry is string => typeof entry === "string");
  return [];
}

function matchesAnyType(value: unknown, types: string[]): boolean {
  return types.some((type) => matchesType(value, type));
}

function matchesType(value: unknown, type: string): boolean {
  switch (type) {
    case "object":
      return isRecord(value);
    case "array":
      return Array.isArray(value);
    case "string":
      return typeof value === "string";
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "boolean":
      return typeof value === "boolean";
    case "null":
      return value === null;
    default:
      return true;
  }
}

function isNumericString(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value));
}

function tryParseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function jsonEqual(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((entry, index) => jsonEqual(entry, right[index]));
  }
  if (isRecord(left) && isRecord(right)) {
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    return leftKeys.length === rightKeys.length && leftKeys.every((key) => key in right && jsonEqual(left[key], right[key]));
  }
  return false;
}

function describeType(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

function previewValue(value: unknown): string {
  const text = typeof value === "string" ? value : safeJson(value);
  return `${describeType(value)} ${truncateMiddle(text, 400).text}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
