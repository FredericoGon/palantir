# 01: "Look at this first" doesn't show when only Isengard's own check was pending

**Type:** bug

**What to fix:** a pull request can open with "Look at this first" only because Isengard's check hadn't run yet when the reviewer wrote its report, although the check then passed. A false alarm there makes the real ones easier to ignore. It comes from idea #314.

- **Reproduce:** run a ticket with a criterion such as "The project's checks pass", in a project that sets `check`, where the reviewer changes no files. The Context tells the reviewer to skip the full check in that case, because Isengard runs it after the review. So the reviewer reports that criterion with `"checked": false`.
- **Expected:** when Isengard's check passes and nothing else is open, the first line is "Ready for you" and the criterion counts as met.
- **Actual:** the first line is "Look at this first" with "1 unchecked criterion" or the reviewer's reason, and the criterion shows ⚠️.
- **Where:** `reviewFirstLine`, `renderReviewReport` and `requirementOf` in `engine/src/core/review-report.ts`; `describe` in `engine/src/adapters/review-report-run.ts`, which passes on only whether the check failed; the reviewer's text in `engine/roles/reviewer.md` and `checkLine` in `engine/src/roles.ts`.
- **Unchanged:** the report never makes a pull request a draft and never stops a merge (ADR 0025). Isengard still decides the first line. The rule for when the reviewer skips the full check stays.

The fix, already decided:

- **The reviewer marks it.** A requirement in the report gets an optional field, `"waitsForCheck": true`, used with `"checked": false`. It means "the only thing missing is the result of the check commands Isengard runs after me". Isengard never guesses this from the criterion's text. A value other than `true`, or the field on a requirement with `"checked": true`, is ignored without rejecting the report.
- **Isengard settles it.** When its check record says `passed` or `fixed` (it passed after a fix-up), a waiting requirement counts as met: ✅, with `Isengard's check passed` after the reviewer's own words. It no longer counts as unchecked for the first line.
- **Everything else still asks for attention:** another unchecked criterion, a `look-first` verdict, a `ready-for-human` ticket, a failed check, or no check record. A waiting requirement that isn't settled is shown and counted as an unchecked one, as today.
- **Reviewer's instructions:** say when to use the field, only when the Context lists check commands that Isengard runs and the reviewer skipped them by that rule. A criterion that also asks for something else is marked only when that other part was checked. When waiting criteria are the only open ones, the verdict is `ready` and the ticket stays `done`. Add such an entry to the example report.
- **Records:** the reviewer's report in the run record keeps the field as the reviewer gave it, so that a ticket that was paused and resumed is settled too. Reports stored without the field work as before. The field is optional, so the record's schema version stays 11.
- **Docs:** update the sections of `engine/README.md` that describe the report on the pull request and in the run record.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] A test covers a `ready` report whose only unchecked criterion waits for the check, with a passed check: the first line is "Ready for you", the criterion shows ✅ and says that Isengard's check passed. It fails on the old code
- [x] A test covers the same report when the check passed after a fix-up
- [x] Tests cover that the first line is still "Look at this first" with: a second unchecked criterion, a `look-first` verdict, a `ready-for-human` ticket, a failed check, and no check record
- [x] A test covers that an unchecked criterion without the field still asks for attention when the check passed
- [x] A test covers that a report read back from the run records keeps the field, and that one without it still reads
- [x] The reviewer's role text and its Context line explain the field, and the example report shows it
- [x] `engine/README.md` describes the field and how Isengard settles it
- [x] The cause is written under `## Comments`
- [x] The project's checks pass

## Comments

The report treated every `checked: false` entry as open, and the pull request description received only a flag for check failure. A passing check therefore left the criterion open when the reviewer had skipped the configured commands. The report now records where only Isengard's check result is needed, and the description uses the check outcome to settle those criteria.
