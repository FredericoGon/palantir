# Merger fixtures

Real output from Isengard built from `main` after tickets 01 to 07 of `merger`, for Palantír's tests. Don't hand-edit these to fit a test; copy new real output instead.

They come from a throwaway project (a tiny shopping cart) on a private GitHub repository, where `isengard merge` ran with real Claude Code (merger on Opus) and the real `gh`. The sessions, in order:

1. `cart/01`: up to date with the base. `merged`, with no agent.
2. `cart/02`: behind, no conflict. The merger ran, then `merged`.
3. `cart/06`: the base had set the same threshold to another amount, which the spec leaves to the owner. The merger asked Question 1: `asked`, nothing pushed.
4. `cart/03`: a conflict (a discount on the branch, shipping on the base). The merger resolved it: `look-again`, with its comment. **`projects/demo-look-again/` was taken here.**
5. `cart/03` again: `merged`, with no agent.
6. `cart/06` answered with `isengard answer`: the merger resumed its session: `look-again`, `startedBy: "answer"`. Merged again: `merged`, with no agent.
7. `cart/04`: a draft whose ticket is `ready-for-human`. Refused without `--checked` (a refusal writes no record). With it, behind the base: the merger ran, then `merged`.
8. `gift/plan`: a plan, behind. The merger ran, then `merged`.
9. `cart/05`: a pull request with a check, behind. The merger ran and the update was pushed: `not-merged`, because the check was running again. Refused while it ran; `merged` once it passed.

Files:

- `projects/demo/`: after all of the above.
  - `.isengard/runs.jsonl`: every record (version 7).
  - `.sandcastle/logs/`: the Sandcastle logs of the merger's runs and their retros. `cart/06`'s log holds both of its runs.
- `projects/demo-look-again/`: the same project after step 4.
  - `.isengard/runs.jsonl`: the records so far.
  - `tickets.json`: `isengard tickets --json`. `cart/03` is `awaiting-review` to look again, `cart/04`, `cart/05` and the plan of `gift` are awaiting review, and `cart/06` is `waiting-for-answer`.
  - `gh-pr-list.json`: `gh pr list --state open --json number,url,headRefName,headRefOid,isDraft,mergeable`, run right after the push: one `UNKNOWN` (`cart/03`), one `CONFLICTING` (`cart/06`), one draft (`cart/04`) and two that merge cleanly.
- `projects/demo-merge-failed/`: schema version 11 records and schema version 8 `tickets.json` from this repository's engine build on a throwaway project with `check: ["node check.mjs"]` and a scripted merger agent:
  - `cart/01`: behind, Git updated cleanly, `node check.mjs` failed on the updated branch and also failed on `main` alone (`outcome: "not-merged"`, `merge.agent: false`, `merge.check` and `merge.baseCheck` both hold the failing output).
  - `cart/02`: behind, Git updated cleanly, `node check.mjs` failed on the updated branch while `main` passed, the merger ran, and `node check.mjs` still failed afterwards (`outcome: "not-merged"`, `merge.agent: true`, `merge.check` holds both failed attempts' output and `merge.baseCheck` passed).
  - `tickets.json`: `isengard tickets --json` showing both tickets still `awaiting-review`.
  - `gh-pr-list.json`: the open pull requests for both branches.

The only change from the originals: the repository's name was replaced with `example/demo`. There were no local paths to replace.
