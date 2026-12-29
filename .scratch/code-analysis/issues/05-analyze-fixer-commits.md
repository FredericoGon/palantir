# 05: Analyze fixes before pushing them to their pull request

**What to build:** In `engine/src/adapters/fix-run.ts`, when the fixer leaves commits, analyze the exact tip after its check succeeds (or when no check is configured) and before `adapters/fix.ts` pushes. Use the shared `adapters/analysis.ts` sandbox and the fixer notice from ticket 03. Reuse the two-attempt analysis fix-up policy and prompt from ticket 04 with the fixer as the role. A fix-up with commits reruns the check and then analysis, a fix-up without commits keeps the refusal, and the second attempt can be spent on a check broken by the first. Keep the existing fixer Question flow if a finding needs a decision, with the used budget on continuation. Mark the analysis fix-up runs and store redacted attempts in the ticket record.

On pass or `not-analyzed`, use the existing push and summary path. On continued refusal, push the fix, post the summary comment for the pushed commit and then convert the pull request to a draft, ending `check-failed`. Give the public disposition for that revision in the summary, using the short SHA for a pass and the local ticket record pointer for a refusal. Keep analysis commands, output, reasons and values out of the comment.

Extend `latestFailingCheck` in `engine/src/adapters/fix-check.ts` to supply the most recent applicable refused analysis to the next fixer under the existing label `K`. Preserve the existing treatment of unsuccessful fixes whose work was put back, and stop presenting an old refusal once a newer applicable analysis passes. Covers stories 7–11 and 15 for fixes.

**Blocked by:** 04

**Status:** done

- [x] Only fixes with committed work and a successful or absent check reach analysis. The check and analysis order, commit selection and two-attempt budget match ticket runs.
- [x] A refusal that persists pushes the commit, posts its safe summary, then makes the pull request a draft and writes `check-failed`. Passing after a fix-up and `not-analyzed` use the corresponding summary on the existing push path.
- [x] The next fixer gets refused findings under `K` from the local ticket record. Old findings do not reappear after a newer applicable pass. Without `analysis`, the existing summary and fixer behavior stay byte-for-byte identical.
- [x] Extend `engine/test/fix-work.test.ts` and `engine/test/fix-check.test.ts` with the fake fixer, fake publisher and local analysis script. Cover committed work and no-commit work, refused push/comment/draft ordering, successful fix-up, later `K` findings and a subsequent pass clearing the refusal. Cover a Question in an analysis fix-up and an answer that continues the same fix with the used budget intact. Assert that the public comment omits analysis commands, output, reason and the dummy token.

## Comments

After an answer, the fixer restores the ticket status before checking the revision that analysis will see. An analysis fix-up Question keeps the original fix report, which already covers the comments and note, along with the used budget and redacted attempts. The analysis tests run a local shell script on real commits and use a fake publisher to observe publication order.

A follow-up fix that leaves the same refused commit keeps the pull request in draft without repeating Analysis. Removing the `analysis` setting restores the usual fixer behavior and excludes historical analysis findings from `K`.
