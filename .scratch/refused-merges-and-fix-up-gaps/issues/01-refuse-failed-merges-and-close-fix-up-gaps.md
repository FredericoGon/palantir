# 01: A merge accepts a failed check or analysis, and analysis fix-ups lose their place

**Type:** bug

**What to fix:** `isengard merge` merges a pull request that Isengard itself recorded as failed, and three cases around an analysis fix-up lose an answered Question or an attempt. All were found while reviewing the `code-analysis` feature (`.scratch/code-analysis/spec.md`, ADR 0028). One of its tests is also too weak. The parts are independent: do them one at a time, each with its tests first.

## 1. `isengard merge` refuses a commit whose check or analysis failed

- **Reproduce:** a ticket ends `check-failed` because its check failed or its analysis was refused after the last fix-up. Its pull request is a draft, its file says `done`, and its branch is up to date with the base. Run `isengard merge <ticket>`.
- **Expected:** it refuses, starting nothing, changing nothing and writing no record.
- **Actual:** it takes the pull request out of draft and merges it, without running the check or analysis again.
- **Where:** `refusal` and its caller in `engine/src/merge.ts`; the records in `engine/src/records.ts`; where `engine/src/session.ts` and `engine/src/adapters/fix.ts` write ticket records.

The fix, already decided:

- **Know which commit failed.** A check record doesn't say which commit it ran on. Add an optional `commit` to the ticket record: the ticket branch's head when the record is written, for the outcomes `done`, `check-failed` and `fixed`. The field is optional, so the schema version stays.
- **When to refuse.** Take the latest ticket record whose `commit` is the pull request's head. If its outcome is `check-failed`, refuse when:
  - its analysis outcome is `refused`, whatever state the branch is in; or
  - its check failed and this merge would not run the project's check itself: the branch is up to date, or the project no longer sets `check`. A branch that is behind or in conflict in a project with `check` goes on as today, since the merge runs the check again before it pushes.
- **Not refused:** a head that no record names (somebody pushed since, or the record predates the field), a later `done` or `fixed` record for the same commit, analysis that ended `not-analyzed`, a plan, and a merge that carries on after the merger's answered Question.
- **The message** names what failed (the check or analysis) and both ways on: `isengard fix <ticket>`, or `isengard merge <ticket> --accept-failure`. It contains no findings or command output.
- **The override** is a new flag, `--accept-failure`. It lifts only this refusal: not `--checked`, an open Question, a failed GitHub check or any other. Without a recorded failure it does nothing. The merge's ticket record gets `acceptedFailure: true` when the flag lifted a refusal. `isengard run`, `answer` and `watch` never pass it, and Palantír shows the refusal as it shows any other, without a button for the flag.

## 2. A provider limit just after an answered Question loses the answer

- **Reproduce:** an agent asks a Question during an analysis fix-up of a ticket's run. Answer it. The resumed agent hits its provider's limit before it finishes, so the ticket is `paused`. Run the ticket again after the reset.
- **Expected:** the asking role resumes its analysis fix-up with the answer, as a limit after an ordinary Question does. The number of fix-ups used and the ticket's ready status (`done` or `ready-for-human`) stay as they were.
- **Actual:** the pause keeps no Question number, so the next run starts at the check and the agent never gets the answer.
- **Where:** `pauseForLimitFailure`, `pauseAt` and `initialSteps` in `engine/src/session.ts`; `resumeForPausedAnswer` in `engine/src/tickets.ts`.
- **Unchanged:** a pause in an analysis fix-up that did not follow an answered Question continues with the check, as today. A Question that was already answered in an earlier fix-up is not sent again.

## 3. A crash just after an answered Question needs `isengard retry`

- **Reproduce:** as in part 2, but the resumed agent fails for another reason than a limit (for example, it exits 1 after a commit). Run the ticket again.
- **Expected:** the next run resumes the fix-up with the answer, as it does after the same crash following an ordinary Question.
- **Actual:** the ticket is skipped as `branch-kept` and asks for `isengard retry`, which starts it over.
- **Suspected cause:** the crash writes a `failed` ticket record, so `summaryAfter` in `engine/src/records.ts` drops `analysisQuestion`. `resumeFor` in `engine/src/tickets.ts` then expects `ready-for-agent`, while the answer had restored `done` or `ready-for-human`.
- **Unchanged:** a ticket that later finished, or was retried, never resumes an old Question.

## 4. `isengard fix` gives up after a fix-up without commits

- **Reproduce:** in a project with `analysis`, run `isengard fix` on a ticket. Analysis refuses the fixer's commits, and the first analysis fix-up makes no commit.
- **Expected:** that fix-up counts as one of the two, and the fixer gets the second one. Neither the check nor analysis runs again on the unchanged commit. This is what a ticket's run does.
- **Actual:** the fix ends `check-failed` with one fix-up unused.
- **Where:** `analysisFixStep` in `engine/src/adapters/fix-run.ts`, the early return when the branch head hasn't moved.

## 5. A `finish` test can pass without the base moving

- **Where:** "publishes when a moved base still passes the ticket and merge checks" in `engine/test/finish.test.ts`.
- **Problem:** the base moves only from a log callback. If that line is never logged, `main` stays put and the test still passes.
- **Fix:** also assert that the base advanced beyond the commit it had before `finish`.

## Docs

Update `engine/README.md`: the refusals, flag and record fields of `isengard merge`; the sentences in its analysis paragraph that say a refused change can be merged; the pause and Question rules of analysis fix-ups; and what a fix does after a fix-up without commits. Add the flag to the usage texts in `engine/src/cli.ts`.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] Part 1: tests cover the refusal after a failed check and after refused analysis, each on an up-to-date branch. They check that the pull request stays a draft and no record is written, and they fail on the old code
- [x] Part 1: a test covers that refused analysis also stops the merge of a branch that is behind, and one that a failed check on a behind branch still goes on to the merge's own check
- [x] Part 1: tests cover every case under "Not refused"
- [x] Part 1: tests cover that `--accept-failure` merges and is recorded, and that it lifts no other refusal
- [x] Part 2: a test covers a limit just after the answer: the next run sends the answer to the asking role, with the same fix-up count and ready status. It fails on the old code
- [x] Part 3: a test covers a crash just after the answer in the same way, for a `done` and a `ready-for-human` ticket. It fails on the old code
- [x] Part 4: tests cover a fix whose first analysis fix-up makes no commit and whose second one passes, and one where neither makes a commit, with the number of agent, check and analysis runs. They fail on the old code
- [x] Part 5: the `finish` test fails when the base doesn't move
- [x] `engine/README.md` and the usage texts describe the new behaviour
- [x] The project's checks pass

## Comments

- An unchanged fix carries the earlier refused Analysis forward on the same head. The merge regression reads the ticket record produced by that fix.
- The failed ticket record carries the analysis Question only when its answer was being used by the interrupted run. An explicit retry still starts the kept work over and saves its commits in a failed-branch ref.
- The strengthened `finish` assertion failed with the callback's base update disabled and passed with the update restored.
- When a newer commit fails the check after an analysis fix-up, the recorded analysis refusal still blocks the merge. With `--accept-failure`, a behind branch can continue to the merge's check.
