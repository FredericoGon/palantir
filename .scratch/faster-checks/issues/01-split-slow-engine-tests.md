# 01: Split the two slowest engine test files

**What to build:** Split `engine/test/merge.test.ts` and `engine/test/fix.test.ts` into smaller test files, so Vitest can run them at the same time. No test is dropped, skipped or weakened, and nothing in `engine/src` changes.

Vitest runs test files in parallel but the tests inside one file one after another, so the slowest file decides how long the suite takes. Measured on 2026-12-25 on an idle 12-core machine: the suite took 175 s (1,514 tests passed, 1 skipped, 77 files). `merge.test.ts` took 173 s (190 tests), `fix.test.ts` 110 s (103 tests), and the next slowest, `run.test.ts`, 62 s. The full suite runs about five times per ticket.

- Split `merge.test.ts` into about four files and `fix.test.ts` into two or three, by subject, keeping each `describe` block whole. Name them after the subject, such as `merge-questions.test.ts`. Balance them by measured time, not by number of lines: "the merger's Questions" and "isengard merge with the merger" are the slowest blocks of `merge.test.ts`, at about 22 s each.
- Move the helpers that several of the new files need into fixture modules next to the tests, as `engine/test/codex-hold-fixture.ts` does. The helpers share `dir` and `remote`, which `beforeEach` sets: every test must still get its own temporary folders and be cleaned up after.
- Don't make tests inside a file run concurrently, and don't change `testTimeout` or the number of Vitest workers.
- `merge.test.ts` has entries in `engine/eslint-suppressions.json`, `engine/.numenor-baseline/types.json` and `engine/.prettierignore`. Those entries must not move to the new files, because that would grow a baseline. Fix the lint, type and format errors in the code you move, then run `npx numenor baseline --shrink` in `engine/`.
- Update the lines in `docs/agents/lessons.md` that name the two files or say how long the full check takes.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] The full suite passes, with the same test names as before the split and no fewer tests. Compare the names in `npx vitest run --reporter=json` reports from before and after, ignoring file names (`npx vitest list` leaves some tests out)
- [x] In a full run, no file split from `merge.test.ts` or `fix.test.ts` takes longer than `run.test.ts`, or 70 s if that is higher
- [x] The suite's time before and after, measured on the same machine, is written under `## Comments`
- [x] The full suite passes three times in a row, so the split added no flaky test
- [x] No baseline or suppression entry was added for any file, and the entries for `merge.test.ts` shrank or are gone
- [x] `docs/agents/lessons.md` names the new files and the new check time

## Comments

- On the same 12-core machine, the full Vitest run took 253.16 s before the split (77 files) and 196.18 s after it (83 files), a 22.5% reduction. The JSON reports contain the same 1,514 passing and one skipped test, with identical names and statuses after ignoring file names.
- Used five merge files and three fix files to balance whole suites by measured time. The four-file merge grouping exceeded the timing limit during a full run. With five, the slowest split file was `merge-pull-request.test.ts` at 109.67 s, within the 112.02 s set by `run.test.ts` in the same run.
- A second run of the final layout took 150.79 s. Its slowest split file took 79.57 s, within the 84.68 s set by `run.test.ts`.
- `npx numenor baseline --shrink` removed ten lint suppression entries, one type baseline entry, and one format baseline entry for `merge.test.ts`.
- The two JSON runs and the Vitest run in `npm run check` passed consecutively on the final layout. The full engine check took 212.83 s, including 153.91 s for Vitest. The root `npm test` passed all 261 tests.
- During review, the same-machine JSON runs took 199.75 s before the split and 191.74 s after it. All 1,515 test names and statuses matched. The longest split file, `merge-pull-request.test.ts`, took 83.99 s and `run.test.ts` took 91.88 s in the same run.
- A second after-split JSON run took 224.82 s. The longest split file took 123.99 s and `run.test.ts` took 130.16 s. Both JSON runs and the Vitest run in the full engine check passed consecutively during review.
