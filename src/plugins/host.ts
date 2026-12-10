import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { HooksConfig, McpServerConfig } from "../core/config.js";
import type { ToolDefinition } from "../tools/types.js";
import type { ToolRegistry } from "../tools/types.js";

export interface PluginManifest {
  name?: string;
  version?: string;
  description?: string;
  skills?: string[];
  hooks?: HooksConfig;
  mcpServers?: Record<string, McpServerConfig>;
  commands?: { name: string; description?: string; prompt: string }[];
}

export interface PluginRecord {
  name: string;
  version: string;
  description: string;
  dir: string;
  source: "project" | "user";
  hasCode: boolean;
  skills: number;
  mcpServers: number;
  hooks: number;
  commands: number;
}

export interface PluginCommand {
  name: string;
  description: string;
  prompt: string;
  plugin: string;
}

export interface DeclarativePluginConfig {
  skillsDirs: string[];
  mcpServers: Record<string, McpServerConfig>;
  hooks: HooksConfig;
}

export interface PluginActivationContext {
  tools: ToolRegistry;
  commands: Map<string, PluginCommand>;
}

export interface PluginApi {
  registerTool(tool: ToolDefinition): () => void;
  registerCommand(command: { name: string; description?: string; prompt: string }): () => void;
  config: Record<string, unknown>;
}

interface LoadedPlugin {
  record: PluginRecord;
  manifest: PluginManifest;
  dir: string;
}

export class PluginHost {
  readonly records: PluginRecord[] = [];
  readonly commands = new Map<string, PluginCommand>();
  private readonly loaded: LoadedPlugin[] = [];
  private readonly disposers: (() => void)[] = [];

  constructor(options: { cwd: string; dataDir: string }) {
    this.discover(path.join(options.cwd, ".subq", "plugins"), "project");
    this.discover(path.join(options.dataDir, "plugins"), "user");
    for (const plugin of this.loaded) {
      for (const command of plugin.manifest.commands ?? []) {
        const name = command.name.replace(/^\//, "");
        this.commands.set(name, {
          name,
          description: command.description ?? "",
          prompt: command.prompt,
          plugin: plugin.record.name,
        });
      }
    }
  }

  declarativeConfig(): DeclarativePluginConfig {
    const config: DeclarativePluginConfig = { skillsDirs: [], mcpServers: {}, hooks: {} };
    for (const plugin of this.loaded) {
      for (const skill of plugin.manifest.skills ?? []) {
        const dir = path.resolve(plugin.dir, skill);
        if (existsSync(dir)) config.skillsDirs.push(dir);
      }
      Object.assign(config.mcpServers, plugin.manifest.mcpServers ?? {});
      for (const [event, matchers] of Object.entries(plugin.manifest.hooks ?? {})) {
        config.hooks[event] = [...(config.hooks[event] ?? []), ...matchers];
      }
    }
    return config;
  }

  async activate(context: PluginActivationContext): Promise<void> {
    for (const plugin of this.loaded) {
      const entry = ["index.mjs", "index.js", "plugin.mjs", "plugin.js"]
        .map((name) => path.join(plugin.dir, name))
        .find((file) => existsSync(file));
      if (!entry) continue;
      try {
        const module = (await import(pathToFileURL(entry).href)) as {
          activate?: (api: PluginApi) => void | (() => void) | Promise<void | (() => void)>;
          default?: (api: PluginApi) => void | (() => void) | Promise<void | (() => void)>;
        };
        const activate = module.activate ?? module.default;
        if (typeof activate !== "function") continue;
        const api: PluginApi = {
          registerTool: (tool) => {
            const dispose = context.tools.register(tool);
            this.disposers.push(dispose);
            return dispose;
          },
          registerCommand: (command) => {
            const name = command.name.replace(/^\//, "");
            context.commands.set(name, {
              name,
              description: command.description ?? "",
              prompt: command.prompt,
              plugin: plugin.record.name,
            });
            const dispose = () => context.commands.delete(name);
            this.disposers.push(dispose);
            return dispose;
          },
          config: readPluginConfig(plugin.dir),
        };
        const cleanup = await activate(api);
        if (typeof cleanup === "function") this.disposers.push(cleanup);
      } catch (error) {
        plugin.record.hasCode = false;
        console.error(`plugin ${plugin.record.name} failed to activate: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  dispose(): void {
    for (const dispose of this.disposers.reverse()) {
      try {
        dispose();
      } catch {
        // A plugin's cleanup failure must not stop the rest from unwinding.
      }
    }
    this.disposers.length = 0;
  }

  private discover(root: string, source: "project" | "user"): void {
    if (!existsSync(root)) return;
    for (const name of safeReaddir(root)) {
      const dir = path.join(root, name);
      try {
        if (!statSync(dir).isDirectory()) continue;
      } catch {
        continue;
      }
      const manifestPath = ["plugin.json", "subq.plugin.json", "package.json"]
        .map((file) => path.join(dir, file))
        .find((file) => existsSync(file));
      if (!manifestPath) continue;
      let manifest: PluginManifest;
      try {
        manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as PluginManifest;
      } catch {
        continue;
      }
      const record: PluginRecord = {
        name: manifest.name ?? name,
        version: manifest.version ?? "0.0.0",
        description: manifest.description ?? "",
        dir,
        source,
        hasCode: ["index.mjs", "index.js", "plugin.mjs", "plugin.js"].some((file) => existsSync(path.join(dir, file))),
        skills: (manifest.skills ?? []).length,
        mcpServers: Object.keys(manifest.mcpServers ?? {}).length,
        hooks: Object.values(manifest.hooks ?? {}).reduce((total, matchers) => total + matchers.length, 0),
        commands: (manifest.commands ?? []).length,
      };
      this.loaded.push({ record, manifest, dir });
      this.records.push(record);
    }
  }
}

function readPluginConfig(dir: string): Record<string, unknown> {
  for (const file of ["config.json", "subq.config.json"]) {
    const target = path.join(dir, file);
    if (!existsSync(target)) continue;
    try {
      return JSON.parse(readFileSync(target, "utf8")) as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  return {};
}

function safeReaddir(dir: string): string[] {
  try {
    return readdirSync(dir).sort();
  } catch {
    return [];
  }
}
