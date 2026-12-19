# Fixer fixtures

`fix-list.json` is the engine's own output of `isengard fix f/01 --list --json` (the engine in `engine/`, run from its source with `node engine/src/cli.ts`), not written by hand.

How it was made: a throwaway git project with a bare `origin`, a ticket `f/01` with its branch pushed, and a fake `gh` that answers `gh pr list` with one open pull request (number 7, at the branch's head) and `gh api graphql` from the real, anonymised responses in `engine/test/fixtures/review-comments/` (the same pages the engine's own reader tests use). Nothing was edited afterwards.

It holds six comments to send (a whole-file thread, a review summary, a thread with its reply, an outdated thread, a plain comment) and two skipped ones: `resolved` and `isengard`. The skip reasons `other-author` and `handled` are not in it; a test that needs them changes a copy.
