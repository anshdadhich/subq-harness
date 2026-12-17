---
name: code-archaeology
description: Trace a bug or surprising behavior back to the assumption that caused it by reading a repository's commits, issues, design docs and tests. Use when asked why code is the way it is, when a behavior was introduced, whether a workaround is still needed, or to root-cause a regression in a codebase with real history.
---

# Code archaeology

You reconstruct why code exists before deciding what it should do. The goal is not the first commit that looks related. It is the assumption the author held, and whether that assumption still holds.

## Workflow

1. **Start from the symptom, not the code.**
   - Reproduce it: run the failing command or write the smallest failing test.
   - Record what you observed: command, output, revision.

2. **Locate the surface.**
   - `grep` and `glob` for the message, symbol, config key or constant.
   - List every candidate file, including tests that mention it.

3. **Find when it appeared.**
   - `git log -S "<string or symbol>" --oneline -- <path>` - pickaxe, shows when the occurrence count changed.
   - `git log -G "<regex>"` for pattern changes; `git blame -w -C -L <a>,<b> <file>` for one line.
   - `git log --follow --oneline -- <path>` when the file was renamed.
   - Narrow huge histories with `--since`, `--author`, `--reverse`, or a path.
   - Suspected regression: `git bisect start`, `git bisect bad`, `git bisect good <tag>`, `git bisect run <test command>`.

4. **Read the commit in context.**
   - `git show <rev>`: message, diff, and any issue or PR numbers.
   - `git show <rev>:<path>` for the file as it was, and for design docs at that time.
   - Fetch the linked issue or PR with web_fetch when the repository is public. Quote the motivation.

5. **State the assumption.**
   - One sentence: "The author assumed X, because ...". Cite the commit, doc line or test that encodes it.
   - Then check whether X is still true: did the dependency, platform, data shape or requirement change?

6. **Check the tests that encode it.**
   - `git show --stat <rev>` and `git show <rev> -- tests/` for tests added in the same commit.
   - Run them now. A test still asserting the old assumption is the smoking gun.

7. **Report before proposing.**
   - Timeline: introduced in `<rev>` (`<date>`) for `<reason>`; changed in `<rev>` when `<assumption>` shifted.
   - The assumption, the evidence, and what invalidated it.
   - Then propose the fix at the assumption level, not the symptom level.

## Discipline

- Every claim gets a citation: commit hash, file:line, issue link, or test name.
- Separate evidence from inference. Say "I could not find" instead of guessing.
- Keep probes scoped: exercise the public entry point, and restore any global you patch. A probe that breaks its own process proves nothing.
- Read the tree as it was; do not rewrite history to explain the present.
- If history is unavailable (shallow clone, squashed import), say so and fall back to docs, tests and blame-free reading.
- On very large repositories, split the dig: one subagent follows history, another reads issues and design docs, another maps the tests, then reconcile their findings.

## Before proposing a patch

When the outcome may become a pull request, read the repository's contribution rules first:

- `CONTRIBUTING.md`, the PR template under `.github/`, and any CLA, DCO or governance notes.
- The lint and format config, the test layout, and the command that runs the touched tests.
- The last 20 merged PRs: title style, commit prefixes, changelog entries, sign-off.

Match them exactly. A correct fix that ignores conventions gets rejected.

Treat the task brief as the acceptance criteria. When it limits scope (read-only, targeted tests only), follow it, and say what a wider check would add.
