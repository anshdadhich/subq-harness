import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildFixCiPrompt,
  cleanLogTail,
  collectPrContext,
  formatPrContext,
  type GhResult,
  type GhRunner,
  type PrContext,
} from "../src/agent/pr-context.js";

function fakeRunner(responses: Record<string, GhResult>): GhRunner {
  return async (args) => responses[args.join(" ")] ?? { ok: false, stdout: "", stderr: "unknown command" };
}

const VIEW_JSON = JSON.stringify({
  number: 12,
  title: "Fix login",
  url: "https://github.com/o/r/pull/12",
  author: { login: "alice" },
  state: "OPEN",
  isDraft: false,
  headRefName: "fix-login",
  baseRefName: "main",
  headRefOid: "abcdef1234567890",
  mergeable: "CONFLICTING",
  reviews: [
    {
      id: "r1",
      author: { login: "bob" },
      authorAssociation: "MEMBER",
      state: "CHANGES_REQUESTED",
      body: "please fix",
      submittedAt: "2026-02-01T00:00:00Z",
    },
  ],
  comments: [
    {
      id: "c1",
      author: { login: "carol" },
      authorAssociation: "NONE",
      body: "hi",
      createdAt: "2026-02-02T00:00:00Z",
      path: "src/a.ts",
      line: 3,
    },
  ],
});

const CHECKS_JSON = JSON.stringify([
  { name: "build", bucket: "fail", description: "failure", link: "https://ci/build" },
  { name: "test", bucket: "pass" },
  { name: "lint", bucket: "pending" },
]);

const CONTEXT: PrContext = {
  number: 12,
  title: "Fix login",
  url: "https://github.com/o/r/pull/12",
  state: "open",
  draft: false,
  headRef: "fix-login",
  baseRef: "main",
  headSha: "abcdef1234567890",
  mergeConflicts: true,
  checks: { total: 3, passed: 1, failed: 2, pending: 0 },
  failures: [{ name: "build", description: "failure", url: "https://ci/build", logTail: "error: boom\n  at x" }],
};

test("cleanLogTail strips ANSI and timestamps and keeps the tail", () => {
  const raw = [
    "2026-01-01T00:00:00Z first line",
    "2026-01-01T00:00:01Z \u001b[31msecond line\u001b[0m",
    "2026-01-01T00:00:02Z third line",
    "",
  ].join("\n");
  const tail = cleanLogTail(raw, 20);
  assert.ok(tail !== undefined);
  assert.doesNotMatch(tail, /\u001b/);
  assert.doesNotMatch(tail, /2026-01-01T/);
  assert.match(tail, /third line/);
  assert.ok(tail.length <= 20);
  assert.equal(cleanLogTail("  \n\n"), undefined);
});

test("formatPrContext includes the PR header, checks and failing details", () => {
  const text = formatPrContext(CONTEXT);
  assert.match(text, /# Pull request context/);
  assert.match(text, /PR #12 \(open\) - Fix login/);
  assert.match(text, /Branch: fix-login -> main \(head SHA: abcdef123456\)/);
  assert.match(text, /Merge status: conflicts with main/);
  assert.match(text, /CI checks: 1 passed, 2 failed/);
  assert.match(text, /- build \(failure\) - https:\/\/ci\/build/);
  assert.match(text, /    error: boom/);
});

test("formatPrContext truncates in the middle and keeps the cap", () => {
  const text = formatPrContext(CONTEXT, 120);
  assert.ok(text.length <= 120);
  assert.match(text, /\[PR context truncated\]/);
});

test("buildFixCiPrompt handles zero, one and many check names", () => {
  assert.equal(buildFixCiPrompt(7, []), "Investigate and fix the failing CI checks on PR #7.");
  assert.equal(buildFixCiPrompt(7, ["build"]), 'Investigate and fix the failing CI check "build" on PR #7.');
  assert.equal(
    buildFixCiPrompt(7, ["build", "build", "test"]),
    "Investigate and fix the failing CI checks on PR #7: build, test.",
  );
});

test("collectPrContext parses the PR, its checks and failing run log tails", async () => {
  const run = fakeRunner({
    "pr view --json number,title,url,author,state,isDraft,headRefName,baseRefName,headRefOid,mergeable,reviews,comments": {
      ok: true,
      stdout: VIEW_JSON,
      stderr: "",
    },
    "pr checks --json name,bucket,description,link": { ok: true, stdout: CHECKS_JSON, stderr: "" },
    "run list --branch fix-login --limit 10 --json databaseId,conclusion,headSha": {
      ok: true,
      stdout: JSON.stringify([
        { databaseId: 42, conclusion: "failure", headSha: "abcdef1234567890" },
        { databaseId: 43, conclusion: "failure", headSha: "stale-sha" },
      ]),
      stderr: "",
    },
    "run view 42 --log-failed": {
      ok: true,
      stdout: "2026-01-01T00:00:00Z \u001b[31merror: boom\u001b[0m\n",
      stderr: "",
    },
  });
  const context = await collectPrContext({ cwd: process.cwd(), run });
  assert.ok(context !== undefined);
  assert.equal(context.number, 12);
  assert.equal(context.draft, false);
  assert.equal(context.mergeConflicts, true);
  assert.equal(context.author, "alice");
  assert.equal(context.feedback?.length, 2);
  assert.deepEqual(context.feedback?.[0], {
    id: "r1",
    kind: "review",
    author: "bob",
    association: "MEMBER",
    createdAt: "2026-02-01T00:00:00Z",
    state: "CHANGES_REQUESTED",
    body: "please fix",
  });
  assert.equal(context.feedback?.[1]?.kind, "comment");
  assert.equal(context.feedback?.[1]?.path, "src/a.ts");
  assert.equal(context.feedback?.[1]?.line, 3);
  assert.deepEqual(context.checks, { total: 3, passed: 1, failed: 1, pending: 1 });
  assert.equal(context.failures.length, 1);
  assert.equal(context.failures[0]?.name, "build");
  assert.equal(context.failures[0]?.logTail, "error: boom");
});

test("collectPrContext returns undefined when there is no pull request", async () => {
  const run = fakeRunner({});
  assert.equal(await collectPrContext({ cwd: process.cwd(), run }), undefined);
});

test("collectPrContext keeps the context when checks cannot be read", async () => {
  const run = fakeRunner({
    "pr view --json number,title,url,author,state,isDraft,headRefName,baseRefName,headRefOid,mergeable,reviews,comments": {
      ok: true,
      stdout: VIEW_JSON,
      stderr: "",
    },
  });
  const context = await collectPrContext({ cwd: process.cwd(), run });
  assert.ok(context !== undefined);
  assert.deepEqual(context.checks, { total: 0, passed: 0, failed: 0, pending: 0 });
  assert.deepEqual(context.failures, []);
});

test("collectPrContext passes an explicit PR selector to gh", async () => {
  const seen: string[] = [];
  const run: GhRunner = async (args) => {
    seen.push(args.join(" "));
    return args[0] === "pr" && args[1] === "view" ? { ok: true, stdout: VIEW_JSON, stderr: "" } : { ok: false, stdout: "", stderr: "" };
  };
  await collectPrContext({ cwd: process.cwd(), pr: "12", run });
  assert.ok(seen[0]?.startsWith("pr view 12 --json"));
  assert.ok(seen[1]?.startsWith("pr checks 12 --json"));
});

test("collectPrContext survives invalid JSON and a throwing runner", async () => {
  const invalid = fakeRunner({
    "pr view --json number,title,url,author,state,isDraft,headRefName,baseRefName,headRefOid,mergeable,reviews,comments": {
      ok: true,
      stdout: "not json",
      stderr: "",
    },
  });
  assert.equal(await collectPrContext({ cwd: process.cwd(), run: invalid }), undefined);
  const throwing: GhRunner = async () => {
    throw new Error("boom");
  };
  assert.equal(await collectPrContext({ cwd: process.cwd(), run: throwing }), undefined);
});
