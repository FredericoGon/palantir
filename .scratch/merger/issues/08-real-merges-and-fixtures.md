# 08: Real merges on a throwaway repository, and fixtures for Palantír

**What to build:** With Isengard built from `main` after tickets 01 to 07, a human runs real `isengard merge` sessions with real Claude Code on a throwaway GitHub repository, and copies their real output into `test/fixtures/merger/` for Palantír's tests (spec, "Testing Decisions"). Needs a human: it needs a GitHub repository, a signed-in `gh` and real agent runs.

The sessions to run: an up-to-date branch (`merged`, no agent); a branch behind with no conflict (`merged`, a merger run); a conflict (`look-again` with its comment, then a second merge, `merged`); a draft merged with `--checked`; a plan merged with `isengard merge <feature>/plan`; one `not-merged` (for example a pull request with a check still running); and, if one can be provoked, a merger's Question. Judge the quality of the conflict's resolution and of its comment.

Copy, with the home folder replaced by `/home/dev` and the repository name by `example/demo`, as earlier fixtures do (see `test/fixtures/planner/README.md`):

- `.isengard/runs.jsonl` with the version 7 records of those sessions;
- the Sandcastle logs of the merger's runs and retros;
- `tickets.json`: `isengard tickets --json`, with `branch` and `planBranch`, taken while at least one ticket is `look-again` and one plan or ticket is awaiting review;
- `gh-pr-list.json`: real output of the `gh pr list --state open --json ...` call `/pulls` will make (number, URL, branch, head commit, draft, mergeable), taken with an open, a conflicting, a draft and an `UNKNOWN`-mergeable pull request if they can be had;
- a `README.md` saying what each session was.

**Blocked by:** 03, 05, 06, 07

**Status:** done

- [x] Each session above was run for real, and the conflict's resolution and comment were judged sound
- [x] `test/fixtures/merger/` holds the records, logs, `tickets.json`, `gh-pr-list.json` and a README, with `/home/dev` and `example/demo` in place of real names
- [x] What the real runs showed wrong in the engine is filed as an idea or fixed before Palantír's tickets start

## Comments

- The spec places "the real merges on a throwaway repository" before the release, after the Palantír tickets, and also asks for Palantír's fixtures to come from real engine output. One set of real merges serves both if it happens here, before Palantír's tickets; ticket 12 then checks them again from Palantír's Merge button. If the reviewer wants the real merges only once, ticket 12's first criterion can point back here.
- Run on a private GitHub repository with the real `gh` and real Claude Code. Every session in the list was run, the Question included; `test/fixtures/merger/README.md` says what each was. The conflict was resolved as the spec asks (the discount before shipping, shipping never discounted), with one added test, and the comment said so. Claude ran the sessions and judged them sound; the developer confirms that by merging this pull request.
- The real runs showed nothing wrong in the engine. The problems found while reviewing tickets 01 to 06 were fixed in their own pull requests.
- The fixtures sit in two project folders, as the planner's do, because the last state has nothing left to look at again.
