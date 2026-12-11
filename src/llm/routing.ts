import { OpenAiCompatibleProvider } from "./openai.js";
import type { ChatRequest, LlmProvider, LlmStreamEvent, ModelListing } from "./types.js";

export interface ModelProviderConfig {
  baseUrl: string;
  apiKey: string;
}

export interface RoutingProviderOptions {
  baseUrl: string;
  apiKey: string;
  providers?: Record<string, { baseUrl?: string; apiKey?: string }>;
}

export class RoutingProvider implements LlmProvider {
  readonly name = "subq";
  private readonly defaultProvider: OpenAiCompatibleProvider;
  private readonly providers = new Map<string, OpenAiCompatibleProvider>();

  constructor(options: RoutingProviderOptions) {
    this.defaultProvider = new OpenAiCompatibleProvider({ baseUrl: options.baseUrl, apiKey: options.apiKey });
    for (const [model, provider] of Object.entries(options.providers ?? {})) {
      if (!provider.baseUrl) continue;
      this.providers.set(
        model,
        new OpenAiCompatibleProvider({
          baseUrl: provider.baseUrl.trim().replace(/\/+$/, ""),
          apiKey: provider.apiKey ?? options.apiKey,
        }),
      );
    }
  }

  stream(request: ChatRequest, signal?: AbortSignal): AsyncGenerator<LlmStreamEvent, void, void> {
    return this.providerFor(request.model).stream(request, signal);
  }

  async listModels(): Promise<ModelListing[]> {
    const models = new Map<string, ModelListing>();
    for (const id of this.providers.keys()) models.set(id, { id });
    try {
      for (const model of await this.defaultProvider.listModels()) {
        if (!models.has(model.id)) models.set(model.id, model);
      }
    } catch (error) {
      if (models.size === 0) throw error;
    }
    return [...models.values()];
  }

  setModelProvider(model: string, provider: ModelProviderConfig): void {
    this.providers.set(
      model,
      new OpenAiCompatibleProvider({
        baseUrl: provider.baseUrl.trim().replace(/\/+$/, ""),
        apiKey: provider.apiKey,
      }),
    );
  }

  models(): string[] {
    return [...this.providers.keys()];
  }

  providerFor(model: string): LlmProvider {
    return this.providers.get(model) ?? this.defaultProvider;
  }
}

export function normalizeBaseUrl(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, "");
  if (!trimmed) throw new Error("Base URL is required");
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error(`Invalid base URL: ${value}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Base URL must start with http:// or https://");
  }
  url.search = "";
  url.hash = "";
  if (!url.pathname || url.pathname === "/") url.pathname = "/v1";
  return url.toString().replace(/\/+$/, "");
}
