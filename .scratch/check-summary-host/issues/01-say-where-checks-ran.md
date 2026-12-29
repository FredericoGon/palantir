# 01: Say when Isengard ran the check on the host

**Type:** bug

**What to fix:** Isengard's pull request check summary can claim that the commands ran in its sandbox when the project selected `no-sandbox`. A reviewer can read that sentence as a claim about how the commands were isolated. Source idea [#371](https://github.com/FredericoGon/palantir/issues/371).

- **Reproduce:** In a throwaway project, set `"sandbox": "no-sandbox"` and give Isengard a passing check such as `"check": ["true"]`. Run a ready ticket and read the check section of its pull request description. The merge path that asks the developer to look again can also publish this wording in its update comment.
- **Expected:** When Isengard runs the check under `no-sandbox`, its summary says the commands ran on the host. A check run in a sandbox is described as sandboxed. The summary distinguishes the Isengard check from the project's CI.
- **Actual:** The pull request description says "These commands ran in Isengard's sandbox before this pull request opened, and are not the project's CI." The merge update uses the same sandbox claim with "on this update".
- **Where:** The check description in `engine/src/core/check.ts` serves ordinary and draft ticket pull requests, including drafts opened after an Analysis refusal. The look-again merge comment uses a separate sentence in `engine/src/core/merge-check.ts`. Check the fixer's summary in `engine/src/core/fix-report.ts` while tracing the update paths. It currently reports the check outcome without naming an execution environment.
- **Scope:** Limit the change to how Isengard describes the check's execution environment in public pull request text. Use a throwaway project or a fake publisher for verification.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] A regression test fails on the old code and verifies that a `no-sandbox` ticket pull request says the check ran on the host.
- [x] The wording matches the execution environment for ordinary and draft pull requests and for merge comments that describe a check. A sandboxed run still reports sandbox execution.
- [x] A fix summary accurately describes the check and its result.
- [x] The cause is recorded under `## Comments`.
- [x] The project's checks pass, including `npm run check` in `engine/`.

## Comments

Ticket descriptions and merge comments used hard-coded sandbox wording. The fixer's summary reported only the result. All three now use the selected sandbox to describe where Isengard ran the check, separately from the project's CI. The fixer adds that wording when a check ran and keeps the existing result text.

The ticket and update tests run real check commands in throwaway repositories and capture the public text with fake publishers. The formatter tests cover sandbox wording.
