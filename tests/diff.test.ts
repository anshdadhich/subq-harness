import { test } from "node:test";
import assert from "node:assert/strict";
import { diffLines, unifiedDiff } from "../src/shared/diff.js";

test("identical files produce no changes", () => {
  const result = unifiedDiff("a\nb\nc\n", "a\nb\nc\n", "x.txt");
  assert.equal(result.additions, 0);
  assert.equal(result.deletions, 0);
  assert.equal(result.hunks.length, 0);
});

test("counts additions and deletions across a mixed edit", () => {
  const before = "one\ntwo\nthree\nfour\n";
  const after = "one\n2\nthree\nfour\nfive\n";
  const result = unifiedDiff(before, after, "x.txt");
  assert.equal(result.additions, 2);
  assert.equal(result.deletions, 1);
  assert.ok(result.unified.includes("-two"));
  assert.ok(result.unified.includes("+2"));
  assert.ok(result.unified.includes("+five"));
});

test("hunks keep surrounding context and correct line numbers", () => {
  const before = Array.from({ length: 30 }, (_, index) => `line ${index + 1}`).join("\n") + "\n";
  const after = before.replace("line 15", "line fifteen");
  const result = unifiedDiff(before, after, "big.txt", 3);
  assert.equal(result.hunks.length, 1);
  const hunk = result.hunks[0];
  assert.ok(hunk);
  assert.equal(hunk.lines.filter((line) => line.kind === "context").length, 6);
  assert.equal(hunk.lines.filter((line) => line.kind === "add").length, 1);
  assert.equal(hunk.lines.filter((line) => line.kind === "del").length, 1);
  const removed = hunk.lines.find((line) => line.kind === "del");
  assert.equal(removed?.oldLine, 15);
});

test("pure additions at the start", () => {
  const result = unifiedDiff("", "a\nb\n", "new.txt");
  assert.equal(result.additions, 2);
  assert.equal(result.deletions, 0);
});

test("diffLines preserves common prefix and suffix", () => {
  const { ops } = diffLines("a\nb\nc\n", "a\nx\nc\n");
  assert.deepEqual(ops.map((op) => op.kind), ["context", "del", "add", "context"]);
});
