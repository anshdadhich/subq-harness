import { test } from "node:test";
import assert from "node:assert/strict";
import type { SessionEvent } from "../src/core/events.js";
import { deriveModelContext, projectSession } from "../src/core/projection.js";

let seq = 0;
function ev<T extends SessionEvent["type"]>(type: T, data: Extract<SessionEvent, { type: T }>["data"]): SessionEvent {
  seq++;
  return { id: `evt_${seq}`, seq, ts: 1000 + seq, type, data } as SessionEvent;
}

function baseEvents(): SessionEvent[] {
  seq = 0;
  return [
    ev("session/created", { sessionId: "ses_test", title: "Test", cwd: ".", model: "m", permission: "ask", mode: "build" }),
    ev("turn/start", { turnId: "t1" }),
    ev("user/message", { text: "Do the thing" }),
  ];
}

test("model context orders tool results by the assistant's call order", () => {
  const events = baseEvents();
  events.push(
    ev("assistant/message", {
      text: "Working",
      toolCalls: [
        { id: "call_a", name: "read", arguments: "{}" },
        { id: "call_b", name: "grep", arguments: "{}" },
      ],
      model: "m",
      stopReason: "tool-calls",
    }),
    ev("tool/result", { callId: "call_b", name: "grep", output: "B", isError: false, durationMs: 1 }),
    ev("tool/result", { callId: "call_a", name: "read", output: "A", isError: false, durationMs: 1 }),
    ev("turn/end", { turnId: "t1", reason: { kind: "completed" } }),
  );
  const { messages } = deriveModelContext(events);
  assert.deepEqual(messages.map((message) => message.role), ["user", "assistant", "tool", "tool"]);
  assert.equal(messages[2]?.toolCallId, "call_a");
  assert.equal(messages[3]?.toolCallId, "call_b");
});

test("PR watch state is projected without entering the model context", () => {
  const events = baseEvents();
  events.push(
    ev("pr-watch/state", {
      prKey: "o/r#1",
      label: "CI failing",
      tone: "warning",
      status: "needs_fix",
      reason: "ci",
      turns: 2,
      automaticTurns: 2,
      updatedAt: 123,
    }),
  );
  const projection = projectSession(events);
  assert.equal(projection.prWatch?.label, "CI failing");
  assert.equal(projection.prWatch?.tone, "warning");
  assert.equal(projection.prWatch?.turns, 2);
  const { messages } = deriveModelContext(events);
  assert.equal(messages.length, 1);
  assert.equal(messages[0]?.role, "user");
});

test("compaction shadows an earlier range and keeps a summary", () => {
  const events = baseEvents();
  events.push(
    ev("assistant/message", { text: "First answer", toolCalls: [], model: "m", stopReason: "stop" }),
    ev("user/message", { text: "Second question" }),
    ev("assistant/message", { text: "Second answer", toolCalls: [], model: "m", stopReason: "stop" }),
  );
  const replacedThroughSeq = events[3]?.seq ?? 0;
  events.push(
    ev("compaction", { summary: "Earlier: did the thing.", replacedThroughSeq, beforeTokens: 100, afterTokens: 20 }),
    ev("user/message", { text: "Third question" }),
    ev("assistant/message", { text: "Third answer", toolCalls: [], model: "m", stopReason: "stop" }),
  );
  const { messages, summary } = deriveModelContext(events);
  assert.equal(summary, "Earlier: did the thing.");
  const texts = messages.map((message) => message.content);
  assert.ok(!texts.includes("Do the thing"));
  assert.ok(texts.includes("Second answer"));
  assert.ok(texts.includes("Third question"));
});

test("image attachments become wire parts, not prompt text", () => {
  const events = baseEvents();
  const dataUrl = "data:image/png;base64,iVBORw0KGgo=";
  events.push(ev("user/message", { text: "What is in this screenshot?", attachments: [{ name: "shot.png", mime: "image/png", content: dataUrl }] }));
  const { messages } = deriveModelContext(events);
  const user = messages.filter((message) => message.role === "user").at(-1);
  assert.ok(user);
  assert.ok(!user.content.includes("iVBORw0KGgo"));
  assert.deepEqual(user.parts, [{ type: "image_url", image_url: { url: dataUrl } }]);
});

test("image attachments are summarized in the UI projection", () => {
  const events = baseEvents();
  events.push(
    ev("user/message", {
      text: "Look at this",
      attachments: [{ name: "shot.png", mime: "image/png", content: "data:image/png;base64,AAAA" }],
    }),
  );
  const projection = projectSession(events);
  const last = projection.messages.at(-1);
  assert.deepEqual(last?.attachments, [{ name: "shot.png", mime: "image/png" }]);
  assert.ok(!JSON.stringify(projection).includes("base64"));
});

test("image output from a tool reaches the model as a user image part", () => {
  const events = baseEvents();
  const dataUrl = "data:image/png;base64,iVBORw0KGgo=";
  events.push(
    ev("assistant/message", {
      text: "",
      toolCalls: [{ id: "call_img", name: "read", arguments: '{"path":"shot.png"}' }],
      model: "m",
      stopReason: "tool-calls",
    }),
    ev("tool/result", {
      callId: "call_img",
      name: "read",
      output: "[image · shot.png]",
      isError: false,
      durationMs: 3,
      meta: { path: "shot.png" },
      parts: [{ type: "image_url", image_url: { url: dataUrl } }],
    }),
  );
  const { messages } = deriveModelContext(events);
  const tool = messages.find((message) => message.role === "tool");
  assert.equal(tool?.toolCallId, "call_img");
  const image = messages.find((message) => (message.parts?.length ?? 0) > 0);
  assert.deepEqual(image?.parts, [{ type: "image_url", image_url: { url: dataUrl } }]);
  assert.ok(image?.content.includes("shot.png"));
});

test("nested PTC tool results stay out of the model surface", () => {
  const events = baseEvents();
  events.push(
    ev("assistant/message", {
      text: "",
      toolCalls: [{ id: "call_run", name: "run_code", arguments: "{}" }],
      model: "m",
      stopReason: "tool-calls",
    }),
    ev("tool/call", { callId: "ptc_1", name: "read", input: {}, parentCallId: "call_run" }),
    ev("tool/result", { callId: "ptc_1", name: "read", output: "child", isError: false, durationMs: 1, parentCallId: "call_run" }),
    ev("tool/result", { callId: "call_run", name: "run_code", output: "program result", isError: false, durationMs: 5 }),
  );
  const { messages } = deriveModelContext(events);
  const toolMessages = messages.filter((message) => message.role === "tool");
  assert.equal(toolMessages.length, 1);
  assert.equal(toolMessages[0]?.toolCallId, "call_run");
});

test("session projection settles step status and pairs tool results", () => {
  const events = baseEvents();
  events.push(
    ev("assistant/message", {
      text: "",
      toolCalls: [{ id: "call_x", name: "shell", arguments: '{"command":"ls"}' }],
      model: "m",
      stopReason: "tool-calls",
      usage: { inputTokens: 10, cachedTokens: 2, outputTokens: 3 },
    }),
    ev("tool/call", { callId: "call_x", name: "shell", input: { command: "ls" } }),
    ev("tool/result", { callId: "call_x", name: "shell", output: "file.txt", isError: false, durationMs: 12 }),
    ev("turn/end", { turnId: "t1", reason: { kind: "completed" } }),
  );
  const projection = projectSession(events);
  assert.equal(projection.id, "ses_test");
  assert.equal(projection.status, "idle");
  assert.equal(projection.messages.length, 2);
  const assistant = projection.messages[1];
  assert.equal(assistant?.toolCalls[0]?.status, "done");
  assert.equal(assistant?.toolCalls[0]?.output, "file.txt");
  assert.equal(projection.steps[0]?.status, "done");
  assert.equal(projection.usage.inputTokens, 10);
  assert.ok(projection.traces.some((trace) => trace.lane === "tools"));
});

test("pending approvals surface as waiting", () => {
  const events = baseEvents();
  events.push(
    ev("turn/start", { turnId: "t2" }),
    ev("approval/request", { approvalId: "apr_1", callId: "call_1", toolName: "shell", summary: "shell npm test" }),
  );
  const projection = projectSession(events);
  assert.equal(projection.status, "waiting");
  assert.equal(projection.approvals.length, 1);
});

test("the latest turn's file changes are tracked separately from the aggregate", () => {
  const events = baseEvents();
  events.push(
    ev("file/change", { path: "a.ts", kind: "modify", additions: 1, deletions: 0, diff: "d1" }),
    ev("turn/end", { turnId: "t1", reason: { kind: "completed" } }),
    ev("turn/start", { turnId: "t2" }),
    ev("file/change", { path: "b.ts", kind: "add", additions: 2, deletions: 0, diff: "d2" }),
  );
  const projection = projectSession(events);
  assert.equal(projection.latestTurnId, "t2");
  assert.deepEqual(projection.latestTurnFiles?.map((entry) => entry.path), ["b.ts"]);
  assert.deepEqual(projection.files.map((entry) => entry.path).sort(), ["a.ts", "b.ts"]);
});
