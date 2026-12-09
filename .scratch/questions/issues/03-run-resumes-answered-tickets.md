# 03: `isengard run` resumes an answered ticket from the role that asked

**What to build:** Readiness reads a ready ticket's status on its existing branch (spec, "Readiness"): `needs-info` is skipped as waiting for an answer; `ready-for-agent` with an answered Question and no newer open one is ready to resume; anything else is skipped as awaiting review, as today. A ticket to resume keeps its branch. The pipeline restarts at the role named in the ticket's last `asked` run record. Isengard resumes that run's agent session (`resumeSession`) in a new sandbox on the existing branch, with a prompt that points at the answer and says to continue the ticket. If the provider can't resume, no session id was captured, or Sandcastle's resume precheck fails, the same role starts fresh with that prompt. Run records say `start: resumed` with the session id, or `start: fresh` with the reason. The roles after it run as usual. A resumed run can ask again. The retro runs when the resumed run really ends, and the pull request opens when the pipeline finishes. Answered tickets for this ticket's tests are made by committing an answer on the branch directly, so it doesn't depend on ticket 02.

**Blocked by:** 01

**Status:** done

- [x] An answered ticket is picked up by `isengard run` and continues from the role that asked; roles before it don't run again
- [x] The resumed run continues the asking run's agent session, and its record says `resumed` with the session id
- [x] When the session can't be resumed, the same role starts fresh, and its record says `fresh` and why
- [x] A resumed run that asks again ends `asked`, and the ticket waits for a new answer
- [x] The retro runs when the resumed run ends, and the pull request opens when the pipeline finishes
- [x] Tickets with `needs-info` and tickets awaiting review are still skipped, with their reasons
- [x] Tickets blocked by a ticket with an open Question stay blocked
- [x] Tested through the top-level `run()` with a fake agent that supports resume

## Comments

- Fixtures: the agent stream lines and ticket files in `engine/test/questions.test.ts` are the same shapes ticket 01 used; no real Claude Code resume was run here (no real agent available in this sandbox), so a human should check a real resume in the end-to-end run the spec plans.
- A fresh start sends the role's normal prompt (with the ticket read from the branch, so the Question and answer show) followed by the "continue the ticket" prompt.
- The resume precheck failure is detected by Sandcastle's error message mentioning `resumeSession`; other errors still fail the run.
- Blockers are unchanged (only `done` on the base branch unblocks), so tickets blocked by a ticket with an open Question stay blocked.
