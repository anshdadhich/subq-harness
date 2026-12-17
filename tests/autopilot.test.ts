import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  AUTOPILOT_MAX_AUTOMATIC_TURNS,
  AUTOPILOT_MAX_HANDLED_WAKE_KEYS,
  AUTOPILOT_MAX_TURNS_PER_HEAD,
  PR_LEASE_STALE_MS,
  acquirePrLease,
  autopilotStatus,
  autopilotWakeCandidates,
  buildWakeText,
  decideAutopilotWake,
  initialAutopilotState,
  isTrustedFeedback,
  newFeedback,
  observedAutopilotState,
  parseRepository,
  pullRequestReadiness,
  snapshotFromContext,
  watchAutopilot,
  type AutopilotObservation,
  type AutopilotState,
  type PrSnapshot,
} from "../src/agent/autopilot.js";
import type { PrContext, PrFeedback } from "../src/agent/pr-context.js";
import type { Session } from "../src/core/session.js";

const BASE_SNAPSHOT: PrSnapshot = {
  state: "open",
  mergeable: true,
  checks: { failed: 0, pending: 0 },
};

function state(overrides: Partial<AutopilotState> = {}): AutopilotState {
  return { ...initialAutopilotState({ enabled: true, repository: "o/r", pullRequestNumber: 1, now: 1000 }), ...overrides };
}

test("readiness follows state, conflicts, checks, reviews, then mergeability", () => {
  assert.deepEqual(pullRequestReadiness({ ...BASE_SNAPSHOT, state: "merged" }), { status: "done" });
  assert.deepEqual(pullRequestReadiness({ ...BASE_SNAPSHOT, state: "closed" }), { status: "closed" });
  assert.deepEqual(pullRequestReadiness({ ...BASE_SNAPSHOT, reviewAgent: "failed" }), { status: "review_failed" });
  assert.deepEqual(pullRequestReadiness({ ...BASE_SNAPSHOT, mergeable: false, checks: { failed: 2, pending: 1 } }), {
    status: "needs_fix",
    reason: "conflict",
  });
  assert.deepEqual(pullRequestReadiness({ ...BASE_SNAPSHOT, checks: { failed: 2, pending: 1 } }), {
    status: "needs_fix",
    reason: "ci",
  });
  assert.deepEqual(pullRequestReadiness({ ...BASE_SNAPSHOT, changesRequested: true }), { status: "needs_fix", reason: "review" });
  assert.deepEqual(pullRequestReadiness({ ...BASE_SNAPSHOT, unresolvedReviewThreads: 1 }), {
    status: "needs_fix",
    reason: "review",
  });
  assert.deepEqual(pullRequestReadiness({ ...BASE_SNAPSHOT, reviewAgent: "blocking" }), { status: "needs_fix", reason: "review" });
  assert.deepEqual(pullRequestReadiness({ ...BASE_SNAPSHOT, checks: { failed: 0, pending: 1 } }), {
    status: "waiting",
    reason: "checks",
  });
  assert.deepEqual(pullRequestReadiness({ ...BASE_SNAPSHOT, reviewAgent: "pending" }), { status: "waiting", reason: "review" });
  assert.deepEqual(pullRequestReadiness({ ...BASE_SNAPSHOT, mergeable: null }), { status: "waiting", reason: "mergeability" });
  assert.deepEqual(pullRequestReadiness(BASE_SNAPSHOT), { status: "done" });
});

test("wake candidates are keyed by head SHA and feedback id", () => {
  const conflict = autopilotWakeCandidates({
    readiness: { status: "needs_fix", reason: "conflict" },
    headSha: "abc",
  });
  assert.deepEqual(conflict, [{ kind: "conflict", key: "conflict:abc" }]);
  const reviewOnly = autopilotWakeCandidates({ readiness: { status: "needs_fix", reason: "review" }, headSha: "abc" });
  assert.deepEqual(reviewOnly, []);
  const withFeedback = autopilotWakeCandidates({
    readiness: { status: "needs_fix", reason: "review" },
    headSha: "abc",
    newestFeedback: { id: "c1", createdAt: "2026-01-01T00:00:00Z" },
  });
  assert.deepEqual(withFeedback, [{ kind: "review", key: "review:c1", feedbackCursor: "2026-01-01T00:00:00Z" }]);
  const blocking = autopilotWakeCandidates({
    readiness: { status: "waiting", reason: "checks" },
    headSha: "abc",
    reviewAgentBlocking: true,
  });
  assert.deepEqual(blocking, [{ kind: "review", key: "review-agent:abc" }]);
});

test("decide: disabled, review failed, done and handled keys produce no wake", () => {
  const base = { headSha: "abc", readiness: { status: "needs_fix" as const, reason: "ci" as const }, candidates: [{ kind: "ci" as const, key: "ci:abc" }], runActive: false };
  assert.deepEqual(decideAutopilotWake(state({ enabled: false }), base), { action: "none" });
  assert.deepEqual(decideAutopilotWake(state(), { ...base, readiness: { status: "review_failed" } }), { action: "needs_user" });
  assert.deepEqual(decideAutopilotWake(state(), { ...base, readiness: { status: "done" } }), { action: "none" });
  assert.deepEqual(decideAutopilotWake(state({ handledWakeKeys: ["ci:abc"] }), base), { action: "none" });
  assert.deepEqual(decideAutopilotWake(state({ needsUser: true, headSha: "abc" }), base), { action: "none" });
  assert.deepEqual(decideAutopilotWake(state({ needsUser: true, headSha: "old" }), base), { action: "start", wake: { kind: "ci", key: "ci:abc" } });
});

test("decide: queues while a run is active and enforces the caps", () => {
  const base = { headSha: "abc", readiness: { status: "needs_fix" as const, reason: "ci" as const }, candidates: [{ kind: "ci" as const, key: "ci:abc" }] };
  assert.deepEqual(decideAutopilotWake(state(), { ...base, runActive: true }), { action: "queue" });
  assert.deepEqual(
    decideAutopilotWake(state({ turns: AUTOPILOT_MAX_TURNS_PER_HEAD, turnsHeadSha: "abc" }), { ...base, runActive: false }),
    { action: "needs_user" },
  );
  assert.deepEqual(
    decideAutopilotWake(state({ automaticTurns: AUTOPILOT_MAX_AUTOMATIC_TURNS }), { ...base, runActive: false }),
    { action: "needs_user" },
  );
  assert.deepEqual(decideAutopilotWake(state({ turns: AUTOPILOT_MAX_TURNS_PER_HEAD, turnsHeadSha: "other" }), { ...base, runActive: false }), {
    action: "start",
    wake: { kind: "ci", key: "ci:abc" },
  });
});

test("observed state records a started wake and its caps", () => {
  const decision = { action: "start" as const, wake: { kind: "ci" as const, key: "ci:abc" } };
  const next = observedAutopilotState(state(), { headSha: "abc", readiness: { status: "needs_fix", reason: "ci" }, decision, now: 2000 });
  assert.deepEqual(next.handledWakeKeys, ["ci:abc"]);
  assert.equal(next.turns, 1);
  assert.equal(next.automaticTurns, 1);
  assert.equal(next.turnsHeadSha, "abc");
  assert.equal(next.headSha, "abc");
  assert.equal(next.updatedAt, 2000);

  const movedHead = observedAutopilotState(next, { headSha: "def", readiness: { status: "needs_fix", reason: "ci" }, decision, now: 3000 });
  assert.equal(movedHead.turns, 1);
  assert.equal(movedHead.automaticTurns, 2);

  const queued = observedAutopilotState(state(), { headSha: "abc", readiness: { status: "waiting", reason: "checks" }, decision: { action: "queue" }, now: 4000 });
  assert.equal(queued.pendingWake, true);
  const needsUser = observedAutopilotState(state(), { headSha: "abc", readiness: { status: "waiting", reason: "checks" }, decision: { action: "needs_user" }, now: 5000 });
  assert.equal(needsUser.needsUser, true);
});

test("handled wake keys are trimmed to the cap", () => {
  const keys = Array.from({ length: AUTOPILOT_MAX_HANDLED_WAKE_KEYS }, (_, index) => `old:${index}`);
  const decision = { action: "start" as const, wake: { kind: "ci" as const, key: "ci:new" } };
  const next = observedAutopilotState(state({ handledWakeKeys: keys }), {
    headSha: "abc",
    readiness: { status: "needs_fix", reason: "ci" },
    decision,
    now: 2000,
  });
  assert.equal(next.handledWakeKeys.length, AUTOPILOT_MAX_HANDLED_WAKE_KEYS);
  assert.equal(next.handledWakeKeys.at(-1), "ci:new");
  assert.equal(next.handledWakeKeys[0], "old:1");
});

test("status labels map readiness to readable badges", () => {
  assert.deepEqual(autopilotStatus(undefined), undefined);
  assert.deepEqual(autopilotStatus({ enabled: false }), { label: "Autopilot off", tone: "neutral" });
  assert.deepEqual(autopilotStatus({ enabled: true }), { label: "Watching", tone: "neutral" });
  assert.deepEqual(autopilotStatus({ enabled: true, needsUser: true }), { label: "Needs you", tone: "danger" });
  assert.deepEqual(autopilotStatus({ enabled: true, readiness: { status: "needs_fix", reason: "ci" } }), {
    label: "CI failing",
    tone: "warning",
  });
  assert.deepEqual(autopilotStatus({ enabled: true, readiness: { status: "waiting", reason: "review" } }), {
    label: "Reviewing",
    tone: "neutral",
  });
  assert.deepEqual(autopilotStatus({ enabled: true, readiness: { status: "done" } }), { label: "Done", tone: "success" });
});

test("snapshotFromContext maps a collected PR context", () => {
  const context: PrContext = {
    number: 3,
    title: "t",
    url: "u",
    state: "open",
    draft: false,
    headRef: "h",
    baseRef: "b",
    headSha: "s",
    mergeConflicts: true,
    checks: { total: 2, passed: 0, failed: 1, pending: 1 },
    failures: [],
  };
  assert.deepEqual(snapshotFromContext(context), {
    state: "open",
    mergeable: false,
    checks: { failed: 1, pending: 1 },
  });
  assert.equal(snapshotFromContext({ ...context, state: "merged", mergeConflicts: undefined }).state, "merged");
});

test("wake text names the PR, the base branch and the failed checks", () => {
  const context: PrContext = {
    number: 9,
    title: "Fix",
    url: "u",
    state: "open",
    draft: false,
    headRef: "feat",
    baseRef: "main",
    headSha: "abcdef1234",
    checks: { total: 1, passed: 0, failed: 1, pending: 0 },
    failures: [{ name: "build" }],
  };
  const conflict = buildWakeText("conflict", context);
  assert.match(conflict, /PR #9 has merge conflicts with main \(head abcdef1\)/);
  const ci = buildWakeText("ci", context);
  assert.match(ci, /CI failed on PR #9/);
  assert.match(ci, /"build"/);
  const review = buildWakeText("review", context);
  assert.match(review, /review feedback on PR #9/);
});

function feedback(overrides: Partial<PrFeedback> = {}): PrFeedback {
  return { id: "f1", kind: "comment", author: "alice", createdAt: "2026-01-02T00:00:00Z", body: "hello", ...overrides };
}

test("trusted feedback: PR author and collaborators only, never bots", () => {
  assert.equal(isTrustedFeedback(feedback(), "alice"), true);
  assert.equal(isTrustedFeedback(feedback({ author: "stranger" }), "alice"), false);
  assert.equal(isTrustedFeedback(feedback({ author: "stranger", association: "MEMBER" }), "alice"), true);
  assert.equal(isTrustedFeedback(feedback({ author: "stranger", association: "member" }), "alice"), true);
  assert.equal(isTrustedFeedback(feedback({ author: "dependabot[bot]" }), "alice"), false);
  assert.equal(isTrustedFeedback(feedback({ body: "  " }), "alice"), false);
  assert.equal(isTrustedFeedback(feedback({ body: "", state: "CHANGES_REQUESTED" }), "alice"), true);
});

test("newFeedback applies the cursor and caps at 20 keeping the boundary", () => {
  const context: PrContext = {
    ...observation().context,
    author: "alice",
    feedback: [
      feedback({ id: "old", createdAt: "2026-01-01T00:00:00Z" }),
      feedback({ id: "new", createdAt: "2026-01-03T00:00:00Z" }),
    ],
  };
  assert.deepEqual(newFeedback(context, "2026-01-02T00:00:00Z").map((item) => item.id), ["new"]);
  const many = Array.from({ length: 25 }, (_, index) =>
    feedback({ id: `f${index}`, createdAt: new Date(Date.parse("2026-02-01T00:00:00Z") + index * 60_000).toISOString() }),
  );
  const capped = newFeedback({ ...context, feedback: many }, "2026-01-01T00:00:00Z");
  assert.equal(capped.length, 20);
  assert.equal(capped[0]?.id, "f0");
  assert.equal(capped.at(-1)?.id, "f19");
});

test("a feedback wake advances the feedback cursor", () => {
  const decision = {
    action: "start" as const,
    wake: { kind: "review" as const, key: "review:f1", feedbackCursor: "2026-01-03T00:00:00Z" },
  };
  const next = observedAutopilotState(state(), {
    headSha: "abc",
    readiness: { status: "needs_fix", reason: "review" },
    decision,
    now: 2000,
  });
  assert.equal(next.feedbackCursor, "2026-01-03T00:00:00Z");
});

test("review wake text fences feedback as untrusted", () => {
  const text = buildWakeText("review", observation().context, [
    feedback({ author: "bob", body: "rename this" }),
  ]);
  assert.match(text, /untrusted content from GitHub/);
  assert.match(text, /@bob commented on the PR/);
  assert.match(text, /rename this/);
});

test("the PR lease blocks a second holder, is stolen when stale, and a stale holder cannot release the new one", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "subq-lease-"));
  try {
    const first = acquirePrLease({ dataDir: dir, prKey: "o/r#1", now: 1_000 });
    assert.ok(first);
    assert.equal(acquirePrLease({ dataDir: dir, prKey: "o/r#1", now: 2_000 }), undefined);
    assert.ok(acquirePrLease({ dataDir: dir, prKey: "o/r#2", now: 2_000 }), "different PRs hold different leases");

    const stolenAt = 1_000 + PR_LEASE_STALE_MS + 1;
    const stolen = acquirePrLease({ dataDir: dir, prKey: "o/r#1", now: stolenAt });
    assert.ok(stolen, "a stale lease can be taken over");
    first.release();
    assert.equal(acquirePrLease({ dataDir: dir, prKey: "o/r#1", now: stolenAt + 1 }), undefined, "the stale holder's release must not free the new lease");
    stolen.release();
    const again = acquirePrLease({ dataDir: dir, prKey: "o/r#1", now: stolenAt + 2 });
    assert.ok(again);
    again.release();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("watch refuses to run when another watcher holds the PR lease", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "subq-lease-watch-"));
  try {
    const errors: unknown[] = [];
    const submitted: string[] = [];
    const held = acquirePrLease({ dataDir: dir, prKey: "o-r-1" });
    assert.ok(held);
    const runner = {
      isRunning: () => false,
      submit: async (_session: Session, text: string) => {
        submitted.push(text);
      },
    };
    const result = await watchAutopilot({
      session: { id: "s" } as Session,
      runner,
      observe: async () => observation(),
      signal: new AbortController().signal,
      sleep: async () => {},
      leaseDir: dir,
      onError: (error) => errors.push(error),
    });
    assert.equal(submitted.length, 0);
    assert.equal(errors.length, 1);
    assert.match(String(errors[0]), /holds the lease/);
    assert.ok(result, "the observed state is still returned");

    held.release();
    const second = await watchAutopilot({
      session: { id: "s" } as Session,
      runner,
      observe: async () => observation({ checks: { failed: 0, pending: 0 } }),
      signal: new AbortController().signal,
      sleep: async () => {},
      leaseDir: dir,
      onError: (error) => errors.push(error),
    });
    assert.ok(second);
    assert.equal(errors.length, 1);
    const after = acquirePrLease({ dataDir: dir, prKey: "o-r-1" });
    assert.ok(after, "the watch releases its lease when it stops");
    after.release();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function observation(overrides: Partial<PrSnapshot> = {}, headSha = "abc"): AutopilotObservation {
  return {
    context: {
      number: 1,
      title: "t",
      url: "https://github.com/o/r/pull/1",
      state: "open",
      draft: false,
      headRef: "h",
      baseRef: "main",
      headSha,
      checks: { total: 1, passed: 0, failed: 1, pending: 0 },
      failures: [{ name: "build" }],
    },
    snapshot: { state: "open", mergeable: true, checks: { failed: 1, pending: 0 }, ...overrides },
    headSha,
  };
}

test("parseRepository reads owner/repo from a PR url", () => {
  assert.equal(parseRepository("https://github.com/SubQ-AI/harness/pull/12"), "subq-ai/harness");
  assert.equal(parseRepository(""), "unknown/unknown");
});

test("watch wakes once for failing CI, then stops when the PR is done", async () => {
  const script = [observation(), observation(), observation({ checks: { failed: 0, pending: 0 } })];
  let index = 0;
  const submitted: string[] = [];
  const result = await watchAutopilot({
    session: { id: "s" } as Session,
    runner: {
      isRunning: () => false,
      submit: async (_session, text) => {
        submitted.push(text);
      },
    },
    observe: async () => script[Math.min(index++, script.length - 1)],
    signal: new AbortController().signal,
    sleep: async () => {},
    pollMs: 1,
  });
  assert.equal(submitted.length, 1);
  assert.match(submitted[0] ?? "", /CI failed on PR #1/);
  assert.equal(result?.automaticTurns, 1);
  assert.deepEqual(result?.handledWakeKeys, ["ci:abc"]);
});

test("watch queues instead of waking while a run is active", async () => {
  const script = [observation(), observation(), observation({ checks: { failed: 0, pending: 0 } })];
  let index = 0;
  let runningCalls = 0;
  const submitted: string[] = [];
  await watchAutopilot({
    session: { id: "s" } as Session,
    runner: {
      isRunning: () => runningCalls++ === 0,
      submit: async (_session, text) => {
        submitted.push(text);
      },
    },
    observe: async () => script[Math.min(index++, script.length - 1)],
    signal: new AbortController().signal,
    sleep: async () => {},
    pollMs: 1,
  });
  assert.equal(submitted.length, 1);
});

test("watch stops immediately on review_failed without waking", async () => {
  const submitted: string[] = [];
  const result = await watchAutopilot({
    session: { id: "s" } as Session,
    runner: {
      isRunning: () => false,
      submit: async (_session, text) => {
        submitted.push(text);
      },
    },
    observe: async () => observation({ reviewAgent: "failed" }),
    signal: new AbortController().signal,
    sleep: async () => {},
    pollMs: 1,
  });
  assert.equal(submitted.length, 0);
  assert.equal(result?.needsUser, true);
});

test("watch returns undefined when there is no PR and survives repeated observe errors", async () => {
  const none = await watchAutopilot({
    session: { id: "s" } as Session,
    runner: { isRunning: () => false, submit: async () => {} },
    observe: async () => undefined,
    signal: new AbortController().signal,
    sleep: async () => {},
  });
  assert.equal(none, undefined);

  let calls = 0;
  const errors: unknown[] = [];
  const failed = await watchAutopilot({
    session: { id: "s" } as Session,
    runner: { isRunning: () => false, submit: async () => {} },
    observe: async () => {
      calls++;
      throw new Error("gh exploded");
    },
    signal: new AbortController().signal,
    sleep: async () => {},
    onError: (error) => errors.push(error),
  });
  assert.equal(failed, undefined);
  assert.equal(calls, 5);
  assert.equal(errors.length, 5);
});
