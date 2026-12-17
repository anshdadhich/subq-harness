import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { SessionStore } from "../src/core/store.js";
import { editTool, multiEditTool, readTool, writeTool } from "../src/tools/fs.js";
import { taskTool } from "../src/tools/task.js";
import type { ToolContext } from "../src/tools/types.js";
import type { ToolServices } from "../src/core/contracts.js";
import type { HarnessConfig } from "../src/core/config.js";

function setup(): { dir: string; ctx: ToolContext; cleanup: () => void } {
  const dir = mkdtempSync(path.join(tmpdir(), "subq-tools-"));
  const store = new SessionStore(path.join(dir, ".subq"));
  const session = store.createSession({ cwd: dir, model: "m" });
  const ctx: ToolContext = {
    cwd: dir,
    session,
    signal: new AbortController().signal,
    config: { permission: "full" } as HarnessConfig,
    callId: "call_1",
    services: { store } as unknown as ToolServices,
    toolStep: new Map(),
  };
  return { dir, ctx, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

test("write then read round-trips and records a file change", async () => {
  const { dir, ctx, cleanup } = setup();
  try {
    const written = await writeTool.execute({ path: "src/a.ts", content: "one\ntwo\n" }, ctx);
    assert.equal(written.isError, undefined);
    assert.equal(readFileSync(path.join(dir, "src/a.ts"), "utf8"), "one\ntwo\n");
    assert.ok(ctx.session.all.some((event) => event.type === "file/change"));
    const read = await readTool.execute({ path: "src/a.ts" }, ctx);
    assert.ok(read.output.includes("1| one") || read.output.includes("one"));
  } finally {
    cleanup();
  }
});

test("edit requires a prior read and unique match", async () => {
  const { dir, ctx, cleanup } = setup();
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "b.ts"), "const x = 1;\nconst x = 1;\n");
    const beforeRead = await editTool.execute({ path: "b.ts", old_string: "const x = 1;", new_string: "const x = 2;" }, ctx);
    assert.equal(beforeRead.isError, true);
    await readTool.execute({ path: "b.ts" }, ctx);
    const ambiguous = await editTool.execute({ path: "b.ts", old_string: "const x = 1;", new_string: "const x = 2;" }, ctx);
    assert.equal(ambiguous.isError, true);
    assert.ok(ambiguous.output.includes("2 times"));
    const replaced = await editTool.execute({ path: "b.ts", old_string: "const x = 1;", new_string: "const x = 2;", replace_all: true }, ctx);
    assert.equal(replaced.isError, undefined);
    assert.equal(readFileSync(path.join(dir, "b.ts"), "utf8"), "const x = 2;\nconst x = 2;\n");
  } finally {
    cleanup();
  }
});

test("multi_edit is atomic: a failing edit writes nothing", async () => {
  const { dir, ctx, cleanup } = setup();
  try {
    writeFileSync(path.join(dir, "c.ts"), "alpha\nbeta\n");
    await readTool.execute({ path: "c.ts" }, ctx);
    const result = await multiEditTool.execute(
      {
        path: "c.ts",
        edits: [
          { old_string: "alpha", new_string: "ALPHA" },
          { old_string: "missing", new_string: "nope" },
        ],
      },
      ctx,
    );
    assert.equal(result.isError, true);
    assert.equal(readFileSync(path.join(dir, "c.ts"), "utf8"), "alpha\nbeta\n");
  } finally {
    cleanup();
  }
});

test("read returns images as image parts", async () => {
  const { dir, ctx, cleanup } = setup();
  try {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    writeFileSync(path.join(dir, "shot.png"), png);
    const result = await readTool.execute({ path: "shot.png" }, ctx);
    assert.equal(result.isError, undefined);
    const part = result.parts?.[0];
    assert.equal(part?.type, "image_url");
    if (part?.type === "image_url") {
      assert.equal(part.image_url.url, `data:image/png;base64,${png.toString("base64")}`);
    }
    assert.ok(result.output.includes("shot.png"));
  } finally {
    cleanup();
  }
});

test("editing a file that changed on disk after read is refused", async () => {
  const { dir, ctx, cleanup } = setup();
  try {
    writeFileSync(path.join(dir, "d.ts"), "before\n");
    await readTool.execute({ path: "d.ts" }, ctx);
    writeFileSync(path.join(dir, "d.ts"), "changed externally\n");
    const result = await editTool.execute({ path: "d.ts", old_string: "changed externally", new_string: "after" }, ctx);
    assert.equal(result.isError, true);
    assert.ok(result.output.includes("changed on disk"));
  } finally {
    cleanup();
  }
});

test("the task tool accepts the reviewer subagent type and rejects unknown ones", () => {
  assert.equal(taskTool.schema.safeParse({ description: "review", prompt: "review the diff", type: "reviewer" }).success, true);
  assert.equal(taskTool.schema.safeParse({ description: "review", prompt: "review the diff", type: "nope" }).success, false);
});
