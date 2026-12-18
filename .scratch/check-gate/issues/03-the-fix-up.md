# 03: A failing check gets one fix-up by the last role

**What to build:** when the check fails (ticket 02), the last role of the pipeline (normally the reviewer) runs once more to fix it, and the check runs a second time. See the spec's "The fix-up" and "Results".

In `runTicket` (`engine/src/session.ts`), inside the same sandbox, before it closes:

- The fix-up is a run of `config.pipeline.at(-1)` on the ticket's provider. It resumes that role's agent session from this pipeline (the session id its last run reported) with a prompt that lists every failing command with the end of its output (the same tail the record keeps) and asks it to make the check pass without loosening the project's standards. Build the prompt in `engine/src/roles.ts` beside `buildAnswerPrompt`, or in `core`.
- When the provider cannot resume (`agent.sessionStorage` is missing), no session id was captured, or the resume is refused, it starts fresh with the role's normal prompt (`buildPrompt` with the ticket text from the branch) followed by the fix-up prompt, recorded as `start: "fresh"` with a `startReason`, as a resumed Question does today.
- It has its own run record with the role's name and `checkFixUp: true` (a new optional field on `RunRecord`), and its own retro, skipped or run under the same rules as any run's.
- After the fix-up, Isengard reads the ticket's status on the branch again. An open Question ends the ticket `asked`, as any Question does; the check runs again when it resumes, because the resumed role is the last one. Any status other than `done` or `ready-for-human` ends it `blocked`. Otherwise the check runs a second time.
- A fix-up run that fails ends the ticket `failed` with its branch kept, as a failed later role does today. One that hits a limit pauses the ticket at that role, as a later role does today; ticket 04 makes continuing it run the check first.
- Only one fix-up per pipeline. A pipeline that resumes after an answer or a pause gets a fresh one.

Results:

- The second check passes: the pull request opens as today, a draft for `ready-for-human`, and the ticket record's `check.outcome` is `fixed`, with two attempts.
- The second check fails: the draft pull request from ticket 02 opens, and its body now says the check failed after one fix-up. The outcome is `check-failed`, with `check.outcome: "failed"` and two attempts.

The console and the live status say the fix-up is running, as for any role.

The engine README describes the fix-up and `checkFixUp`.

**Blocked by:** 02

**Status:** done

- [x] A check that fails and passes after the fix-up opens a normal pull request; the ticket record has `check.outcome: "fixed"` and two attempts
- [x] A check that still fails after the fix-up opens a draft pull request whose body says it failed after one fix-up and names the failing commands, with no output; the ticket ends `check-failed`
- [x] The fix-up resumes the last role's agent session, with a prompt that names every failing command with the end of its output and asks to make the check pass without loosening the standards
- [x] On a provider that cannot resume, or without a captured session id, the fix-up starts fresh with the role's prompt, the ticket text and the fix-up prompt, recorded as `start: "fresh"` with a `startReason`
- [x] The fix-up's run record has the role's name and `checkFixUp: true`, and it has its own retro
- [x] A fix-up that asks a Question ends the ticket `asked` with no pull request; answering it resumes that role, and the check runs again afterwards
- [x] A fix-up that leaves the ticket at another status ends it `blocked`, with no pull request
- [x] A fix-up that leaves the ticket `ready-for-human` with a passing check opens a draft pull request, as today
- [x] A fix-up run that fails ends the ticket `failed` with its branch kept
- [x] The fix-up runs at most once per pipeline
- [x] The engine README describes the fix-up
- [x] Tests go through `run()` as in ticket 02, with a `check` that passes only once a file the fake fix-up agent writes exists, and cover every case above, including a fake provider without `sessionStorage`; `npm run check`, `npm run typecheck` and `npm test` pass in `engine/`, and `npm test` passes at the root

## Comments

- The pipeline in `runTicket` is a list of steps with a check step at the end; a failing first check appends the fix-up step and a second check step (`fixUpSteps` in `engine/src/session.ts`), so the fix-up shares the normal run, retro, record and quota code. The resume-or-fresh decision shared with a resumed Question is in `followUpFor`.
- The fix-up prompt is `buildCheckFixUpPrompt` in `engine/src/roles.ts`. The draft pull request body from ticket 02 now always says the check failed after one fix-up, since every failure goes through it.
- A pipeline that resumes after an answer starts with a new allowance, so its check can end `passed` with one attempt.
- Not run against a real provider; the tests use fake agents with a fake `sessionStorage`, so a human should check one real fix-up resume in the trial from the spec's rollout.
