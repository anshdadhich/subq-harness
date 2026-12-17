import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { SessionStore } from "../src/core/store.js";
import { PermissionServiceImpl, shellRisk } from "../src/permissions/service.js";
import type { HarnessConfig } from "../src/core/config.js";

test("read-only git archaeology commands run without prompting", () => {
  for (const command of [
    'git log -S "jump to latest" --oneline',
    'git log -G "virtualizer" -- web',
    "git log --follow --oneline -- src/core/session.ts",
    "git blame -w -C -L 1,20 src/core/session.ts",
    "git show f6f9dd6:src/core/session.ts",
    "git show --stat f6f9dd6",
    "git tag",
    "git tag -l",
    'git tag -l "v0.*"',
    "git rev-list --count HEAD",
    "git describe --tags",
    "git merge-base HEAD c8233c2",
    "git shortlog -sn",
    "git cat-file -p HEAD",
    "git archive -o old.zip c8233c2",
    "git worktree list",
    "git bisect log",
  ]) {
    assert.equal(shellRisk(command), "safe", command);
  }
});

test("read-only issue lookups run without prompting", () => {
  for (const command of ["gh issue view 42", "gh pr diff 42", "gh search issues virtualizer", "gh repo view"]) {
    assert.equal(shellRisk(command), "safe", command);
  }
  assert.equal(shellRisk("gh api -X POST repos/o/r/issues"), "risky");
});

test("materializing an old tree is a dev command, not a free pass", () => {
  assert.equal(shellRisk("git worktree add C:/tmp/old c8233c2"), "test");
  assert.equal(shellRisk("git bisect start"), "test");
  assert.equal(shellRisk("git bisect good c8233c2"), "test");
  assert.equal(shellRisk("git bisect reset"), "test");
});

test("commands that run arbitrary code or rewrite the checkout stay risky", () => {
  for (const command of ["git bisect run npm test", "git checkout c8233c2", "git reset --hard", "git tag -d v1", "git push origin main"]) {
    assert.equal(shellRisk(command), "risky", command);
  }
});

test("the existing dev loop classification is preserved", () => {
  assert.equal(shellRisk("npm test"), "test");
  assert.equal(shellRisk("npm run build"), "test");
  assert.equal(shellRisk("npx tsc --noEmit"), "test");
  assert.equal(shellRisk("ls -la"), "safe");
  assert.equal(shellRisk("rm -rf /"), "risky");
});

test("plan mode keeps shell read-only even with full permission", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "subq-perm-"));
  try {
    const store = new SessionStore(path.join(dir, ".subq"));
    const session = store.createSession({ cwd: dir, model: "m" });
    session.append("session/mode", { mode: "plan" });
    const permissions = new PermissionServiceImpl({
      config: { autonomy: 2, permission: "full", permissions: {}, dataDir: dir } as HarnessConfig,
    });
    const decide = (command: string): string =>
      permissions.authorize({ approvalId: "a", session, toolName: "shell", input: { command } });
    assert.equal(decide("git log --oneline -5"), "allow");
    assert.equal(decide("git show f6f9dd6 --stat"), "allow");
    assert.equal(decide("git bisect start"), "deny");
    assert.equal(decide("npm test"), "deny");
    assert.equal(decide("rm -rf /"), "deny");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("build mode still allows dev commands under full permission", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "subq-perm-"));
  try {
    const store = new SessionStore(path.join(dir, ".subq"));
    const session = store.createSession({ cwd: dir, model: "m" });
    const permissions = new PermissionServiceImpl({
      config: { autonomy: 2, permission: "full", permissions: {}, dataDir: dir } as HarnessConfig,
    });
    const decide = (command: string): string =>
      permissions.authorize({ approvalId: "a", session, toolName: "shell", input: { command } });
    assert.equal(decide("git bisect start"), "allow");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
