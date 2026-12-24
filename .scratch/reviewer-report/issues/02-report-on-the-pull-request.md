# 02: The reviewer writes its report, and the pull request starts with it

**What to build:** the reviewer ends every ticket with a `<review-report>`, Isengard reads it after the reviewer's run, keeps it in the run record, and puts it at the top of the ticket's pull request description. Without a usable report, the description says so. This ticket reads the report once: the second try is ticket 03, and the check fix-up and pauses are ticket 04. See the spec's "The reviewer's instructions", "Asking and keeping", "The pull request" and "Records", and ADR 0025.

**The reviewer's instructions (`engine/roles/reviewer.md`):**

- "Done when" gains the report, for a ticket only: written last, when nothing is left to commit, as JSON in a `<review-report>` tag at the end of the final reply, with the format of ticket 01 and an example. `criterion` is the item's position in the ticket's checklist, counted from 1, ticked or not; a ticket with no checklist gets entries for what it asks for, at least one.
- An entry says in a few words how the criterion was checked: ran it, a test covers it, read the code. It never says a thing was run when it was only read. A criterion that is not met is still fixed, asked about, or left with the status the role already prescribes; the report doesn't replace any of these.
- The report never holds a private detail or pasted command output, because it is published.
- "Reviewing a plan" says a plan has no report.
- Keep the sections `npm run check`'s role-file test expects (`engine/src/roles.ts`, `engine/test/role-files.test.ts`).

**Reading and keeping (new `engine/src/adapters/review-report-run.ts`, `engine/src/session.ts`, `engine/src/records.ts`):**

- After each run of the role `reviewer` on a ticket (not a plan), and before its retro, Isengard reads the report from the run's reply (`result.stdout`, as the fixer's `<fix-report>` is read in `engine/src/adapters/fix-run.ts`). It is not read when the run failed, paused or asked a Question.
- It counts the checklist in the ticket file as it is on the branch (`git show <branch>:<ticket path>`) and accepts the report only when it is complete (ticket 01). Isengard, not the agent, notes the commit the branch is at when the report is accepted.
- The reviewer's run record gains `report`: the parsed report and `commit`, or `null` when there was none. Other roles' run records have no `report`.
- `RECORD_SCHEMA_VERSION` in `engine/src/records.ts` goes up by one (10 to 11 today). Older lines stay valid. Before bumping, run `grep -rnE "schemaVersion[: ]+[0-9]|toBe\(10\)|, 10\]" engine/test` and update the hard-coded numbers, keeping real old-version fixtures as they are (see `docs/agents/lessons.md`).
- `session.ts` and `answer.ts` carry lint baselines that must not grow: in `runTicket`'s role loop, only add brace-less one-line calls into the new adapter, no new nesting, and no seventh parameter to `runClaimed` (see `docs/agents/lessons.md`).

**The pull request description (`engine/src/session.ts`):**

- The report's Markdown (ticket 01) goes above "Implements …", in the normal description and in the draft one for a `ready-for-human` ticket. The rest of the description stays as it is. The first line follows ticket 01's rules, given the ticket's status and the check record.
- Its last line names the commit it covers. If the branch has commits after that one, such as a retro's lesson, another line lists them by short hash and subject and says they came after the review.
- When the pipeline (`config.pipeline`) has a `reviewer` and there is no report, the description starts with "**The reviewer gave no report.** Nothing below says what was checked." This includes a reviewer that was skipped because the implementer committed nothing.
- The pull request gets the latest report of this pipeline. "Look at this first" never makes a pull request a draft: drafts open for the same reasons as today.
- A pipeline without a reviewer gets no report, no "no report" line and no warning. A plan's pull request (`planPullRequestBody`) stays as it is, and a plan's reviewer is not asked for a report.

**Documents:** in `engine/README.md`, a section on the report after "## Check", and the run record's `report` field and the new schema version under "## Records and live status". Run `npx prettier --write README.md` in `engine/` afterwards.

Covers stories 1 to 8, 11 and 12, 14 (for retro commits), 27 and 28; in part story 9 (the `ready-for-human` draft).

**Blocked by:** 01

**Status:** done

- [x] `engine/roles/reviewer.md` asks for the report last, for a ticket only, with the format, the "how" wording rule and the ban on private details and pasted output; "Reviewing a plan" says a plan has no report
- [x] After a reviewer run on a ticket that committed or committed nothing, the run record has `report` with the parsed report and the branch's commit, or `null` when the reply had none or it was incomplete
- [x] A failed, paused or asking reviewer run is not read for a report
- [x] `RECORD_SCHEMA_VERSION` is one higher, and records of older versions still read
- [x] The description of a done ticket, and of a `ready-for-human` draft, starts with the report, above "Implements …", with the rest unchanged
- [x] The report's last line names its commit, and a retro's lesson committed after the review is listed as a later commit
- [x] A `ready-for-human` ticket, or one with an unchecked criterion, never starts with "Ready for you"; and no pull request becomes a draft because of the report
- [x] With a reviewer in the pipeline and no report, including a skipped reviewer, the description starts with the "no report" line
- [x] A pipeline without a reviewer and a plan's pull request have the descriptions they have today
- [x] `engine/README.md` describes the report after "Check" and the `report` field
- [x] Tests through `run()` in `engine/test/run.test.ts` with a fake agent and fake publisher cover the description with a report, with none, with a reviewer that committed nothing, with a skipped reviewer, for a `ready-for-human` ticket and for a pipeline with no reviewer; `engine/test/retro.test.ts` covers a lesson listed as later; `engine/test/plan.test.ts` shows a plan has no report and is not asked for one; `npm run check` passes in `engine/` and `npm test` passes at the root

## Comments

- Decision: the record field is added and the schema bumped here, in the first ticket that writes a new field. Ticket 05's `review` field on the ticket record uses the same new version and does not bump again, since the spec asks for one bump for the whole feature.
- Decision: the spec says the report is read "after each run of the reviewer on a ticket"; this ticket takes the reviewer to be the role named `reviewer` in the pipeline, the same role whose presence turns on the "no report" line.
- Fake agents need an `{"type":"assistant",...}` stream line for `result.stdout` to hold the report (see `docs/agents/lessons.md`); copy the stream helper from `engine/test/questions.test.ts` or `engine/test/fix.test.ts`.
- Isengard resolves the ticket branch to a commit before reading the checklist. The checklist and the recorded commit refer to the same snapshot, even if the retro adds a commit later.
- The run record keeps the full commit hash and the description uses Git's short hash. The later-commits lookup uses the ticket's local branch ref so a tag of the same name cannot hide a retro commit.
- The integration tests use real Git branches and Sandcastle's Claude Code stream parser with scripted replies and a fake publisher. In the feature trial, compare the live reviewer's report with its activity and check on GitHub that the report renders above “Implements …” with the reviewed commit and any later commits visible.
