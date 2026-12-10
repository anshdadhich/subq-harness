import { loadConfig } from "../src/core/config.js";
import { OpenAiCompatibleProvider } from "../src/llm/openai.js";
import { StreamAssembler } from "../src/agent/stream.js";

const config = loadConfig(process.cwd());
const provider = new OpenAiCompatibleProvider({ baseUrl: config.baseUrl, apiKey: config.apiKey });
const model = process.argv[2] ?? config.model;

const assembler = new StreamAssembler();
const started = Date.now();
for await (const event of provider.stream(
  {
    model,
    maxTokens: 400,
    messages: [
      { role: "system", content: "You are a terse test assistant." },
      { role: "user", content: "Say hello in five words, then call the read tool on package.json." },
    ],
    tools: [
      {
        name: "read",
        description: "Read a file from disk",
        parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
      },
    ],
  },
  AbortSignal.timeout(60_000),
)) {
  if (event.type === "error") console.error("stream error:", event);
  assembler.push(event);
}

console.log(JSON.stringify({ model, durationMs: Date.now() - started, ...assembler.assemble() }, null, 2));
