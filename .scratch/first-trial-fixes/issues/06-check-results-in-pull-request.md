# 06: Check results in the pull request body

**What to build:** when a ticket's check ran, its pull request body lists each command of the last attempt with its result, and says these ran in Isengard's sandbox and are not the project's CI. See part 4 of `.scratch/first-trial-fixes/spec.md`.

- **The list:** a helper in `engine/src/core/` (next to `checkFailedPullRequestBody` in `engine/src/core/check.ts`) takes the ticket's `CheckRecord` and gives a short list: each command of the last attempt and its result, `passed`, `failed` or `timed out`. When the outcome is `fixed`, it says the check passed only after a fix-up.
- **The sentence:** one sentence says that these commands ran in Isengard's sandbox before the pull request opened, and are not the project's CI.
- **Normal and `ready-for-human` pull requests:** the body built in `runTicket` (`engine/src/session.ts`) gains the list and the sentence when there is a check record.
- **`check-failed` pull request:** `checkFailedPullRequestBody` uses the same list in place of its "Failing commands" list. It keeps its explanation and its pointer to the local ticket record in `.isengard/runs.jsonl`.
- **Never:** command output in the body (ADR 0016). Without a `check`, and for plans, the body doesn't change.
- **Docs:** `engine/README.md` describes the list in the pull request.

Covers story 5.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] A check that passed lists every command as passed, with the sentence about the sandbox and CI
- [x] A check that passed after a fix-up lists the last attempt's commands as passed and says it passed only after a fix-up
- [x] A failed check's draft body lists each command of the last attempt as passed, failed or timed out, keeps its explanation and its pointer to the ticket record
- [x] A command that timed out shows `timed out`
- [x] Without a `check`, and for a plan, the body is unchanged
- [x] No body contains any command output
- [x] `engine/README.md` describes the list
- [x] Tests cover passed, fixed, failed, timed out and no `check` through `run` with a fake agent and a fake publisher (as in `engine/test/check-with-fixup.test.ts`), each asserting that the failing command's output is absent, plus unit tests of the helper; `npm run check` in `engine/` passes

## Comments

- Read `docs/agents/lessons.md` first: keep the change inside `runTicket` to one-line calls.
- Decision: the list is the last attempt only, as the spec says; earlier attempts are summed up by the "only after a fix-up" line.
- Decision: the list sits under a "Check commands:" line, one `- \`<command>\`: <result>` line per command; `fixed` adds "The check passed only after a fix-up."; the sandbox sentence comes last. The helpers are `checkResultLines` and `withCheckResults` in `engine/src/core/check.ts`; `checkFailedPullRequestBody` now takes the `CheckRecord` instead of a list of failing command names.
- The `run`-level tests live in `engine/test/check.test.ts` (it already has a fake agent and a fake publisher). The fixed case uses a check command that fails once (a flag file in `.git/`), so the fix-up runs with the ordinary fake reviewer. The commands print their output with `printf 'x%s' -secret`, so the output string never shows up in the command text, and each test also checks that the output really reached the record.
- A plan's body is unchanged: `planPullRequestBody` is untouched, and the existing plan test now asserts that its body has no check list.
- In `runTicket` the change is a `withCheckResults(...)` wrap around the existing body, and removing the two lines that worked out the failing command names.
