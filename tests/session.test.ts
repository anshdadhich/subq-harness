import { test } from "node:test";
import assert from "node:assert/strict";
import { appendFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { SessionStore } from "../src/core/store.js";
import { verifyChain } from "../src/core/receipts.js";

function withStore(fn: (store: SessionStore, root: string) => void): void {
  const root = mkdtempSync(path.join(tmpdir(), "subq-test-"));
  try {
    fn(new SessionStore(root), root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

test("events round-trip through the JSONL log with dense sequence numbers", () => {
  withStore((store) => {
    const session = store.createSession({ cwd: process.cwd(), model: "m" });
    session.append("user/message", { text: "hello" });
    session.append("system/notice", { text: "note" });
    const reopened = store.openSession(session.id);
    assert.ok(reopened);
    assert.equal(reopened.all.length, 2);
    assert.deepEqual(reopened.all.map((event) => event.seq), [1, 2]);
    assert.equal(reopened.all[0]?.type, "user/message");
  });
});

test("the event chain detects tampering", () => {
  withStore((store) => {
    const session = store.createSession({ cwd: process.cwd(), model: "m" });
    session.append("user/message", { text: "hello" });
    session.append("system/notice", { text: "note" });
    assert.deepEqual(verifyChain(session.all), { ok: true });
    const tampered = session.all.map((event) =>
      event.type === "system/notice" ? { ...event, data: { text: "changed" } } : event,
    );
    assert.deepEqual(verifyChain(tampered), { ok: false, brokenAt: 2 });
  });
});

test("a torn tail line is truncated on open", () => {
  withStore((store, root) => {
    const session = store.createSession({ cwd: process.cwd(), model: "m" });
    session.append("user/message", { text: "kept" });
    const log = path.join(root, "sessions", store.projectSlug(process.cwd()), session.id, "session.jsonl");
    appendFileSync(log, '{"id":"evt_broken","seq":2,"ts":1,"type":"user/mes');
    const reopened = store.openSession(session.id);
    assert.ok(reopened);
    assert.equal(reopened.all.length, 1);
    const raw = readFileSync(log, "utf8");
    assert.ok(!raw.includes("evt_broken"));
  });
});

test("fork copies the prefix and keeps the parent unchanged", () => {
  withStore((store) => {
    const parent = store.createSession({ cwd: process.cwd(), model: "m" });
    parent.append("user/message", { text: "one" });
    parent.append("assistant/message", { text: "two", toolCalls: [], model: "m", stopReason: "stop" });
    parent.append("user/message", { text: "three" });
    const child = store.forkSession(parent, 2);
    assert.notEqual(child.id, parent.id);
    assert.equal(child.all.filter((event) => event.type === "user/message" || event.type === "assistant/message").length, 2);
    assert.equal(parent.all.length, 3);
    const reopened = store.openSession(child.id);
    assert.ok(reopened);
    assert.equal(reopened.all.length >= 2, true);
  });
});

test("blobs are content addressed and deduplicated", () => {
  withStore((store) => {
    const first = store.writeBlob("same content");
    const second = store.writeBlob("same content");
    assert.equal(first, second);
    assert.equal(store.readBlob(first)?.toString("utf8"), "same content");
    assert.equal(store.readBlob("missing"), undefined);
  });
});
