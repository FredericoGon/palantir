# 01: Split the two slowest engine test files

**What to build:** Split `engine/test/merge.test.ts` and `engine/test/fix.test.ts` into smaller test files, so Vitest can run them at the same time. No test is dropped, skipped or weakened, and nothing in `engine/src` changes.

Vitest runs test files in parallel but the tests inside one file one after another, so the slowest file decides how long the suite takes. Measured on 2026-12-25 on an idle 12-core machine: the suite took 175 s (1,514 tests passed, 1 skipped, 77 files). `merge.test.ts` took 173 s (190 tests), `fix.test.ts` 110 s (103 tests), and the next slowest, `run.test.ts`, 62 s. The full suite runs about five times per ticket.

- Split `merge.test.ts` into about four files and `fix.test.ts` into two or three, by subject, keeping each `describe` block whole. Name them after the subject, such as `merge-questions.test.ts`. Balance them by measured time, not by number of lines: "the merger's Questions" and "isengard merge with the merger" are the slowest blocks of `merge.test.ts`, at about 22 s each.
- Move the helpers that several of the new files need into fixture modules next to the tests, as `engine/test/codex-hold-fixture.ts` does. The helpers share `dir` and `remote`, which `beforeEach` sets: every test must still get its own temporary folders and be cleaned up after.
- Don't make tests inside a file run concurrently, and don't change `testTimeout` or the number of Vitest workers.
- `merge.test.ts` has entries in `engine/eslint-suppressions.json`, `engine/.numenor-baseline/types.json` and `engine/.prettierignore`. Those entries must not move to the new files, because that would grow a baseline. Fix the lint, type and format errors in the code you move, then run `npx numenor baseline --shrink` in `engine/`.
- Update the lines in `docs/agents/lessons.md` that name the two files or say how long the full check takes.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] The full suite passes, with the same test names as before the split and no fewer tests. Compare the names in `npx vitest run --reporter=json` reports from before and after, ignoring file names (`npx vitest list` leaves some tests out)
- [ ] In a full run, no file split from `merge.test.ts` or `fix.test.ts` takes longer than `run.test.ts`, or 70 s if that is higher
- [ ] The suite's time before and after, measured on the same machine, is written under `## Comments`
- [ ] The full suite passes three times in a row, so the split added no flaky test
- [ ] No baseline or suppression entry was added for any file, and the entries for `merge.test.ts` shrank or are gone
- [ ] `docs/agents/lessons.md` names the new files and the new check time
