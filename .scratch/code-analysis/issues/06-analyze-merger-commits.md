# 06: Analyze work the merger commits before pushing it

**What to build:** Wire the shared `adapters/analysis.ts` into the merger route in `engine/src/merge.ts` and the pre-push boundary in `adapters/merge-check.ts`. If the merger leaves commits, analyze the final tip after its check passes and before pushing it. This includes the path with no configured check and the result of a check fix-up. Use the real ticket branch and the feature branch or base branch its pull request goes to. Preserve the merger's prompt notice from ticket 03, and use the optional analysis ticket record and live status fields for the result.

On refusal follow the existing failed-merger-check path, with no push or merge and no analysis fix-up. A `not-analyzed` result warns locally and carries on. Where the existing merger path posts a public summary, report the analysis disposition of the pushed revision without commands, output or reasons. A Git-only update still follows the check and GitHub checks path without analysis. Plans, no-commit results and final failed checks also skip analysis. Covers stories 4, 5 and 12 and the merger's analysis disposition.

**Blocked by:** 03

**Status:** done

- [x] Analysis runs on the actual tip to be pushed after a merger's check succeeds, including when there is no configured check. An analysis refusal leaves origin and the pull request unchanged and starts no analysis fix-up.
- [x] `not-analyzed` leaves a local warning, and success or an unavailable analyzer preserves the existing subsequent merge or look-again behavior.
- [x] Git-only updates continue waiting for the pull request's own checks. Plans and merger paths with no successful result do not analyze anything.
- [x] Extend `engine/test/merge-check.test.ts` and `engine/test/merge-merger.test.ts` using the local analysis script and existing fixtures. Assert that a Git-only update skips the script and waits, a refused merger result is neither pushed nor merged, and `not-analyzed` warns and follows the original publication route. Check the no-check route and absence of private analysis details from any public comment.

## Comments

Cover three pre-push paths in `adapters/merge-check.ts`: `checkAndPushMergerUpdate`, `pushUncheckedMergerUpdate`, and the successful `fixWithMerger` path reached after a Git-only update fails its check. A successful Git-only update reaches the same publishing infrastructure without analysis. Exercise the late merger path in the merge-check tests.

Decision: `adapters/fix-check.ts` skips the analysis of a `not-merged` ticket record unless `merge.pushed` is true and the analysis passed, so an unpublished refusal does not leak into a later `isengard fix` while a pushed passing merger update whose merge GitHub refused clears an older refusal.
