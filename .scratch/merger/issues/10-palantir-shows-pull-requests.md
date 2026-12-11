# 10: Palantír shows each open pull request and whether it merges

**What to build:** A new endpoint `GET /pulls?project=<name>` in `server.mjs` reads the project's open pull requests with `gh pr list --state open` (number, URL, branch, head commit, draft, mergeable), cached for 60 seconds, with `refresh=1` to skip the cache, in the same way as `/ideas` and with the same failure reasons (no `gh`, signed out, no GitHub remote). Palantír never writes to GitHub.

The page asks for it when a shown project has a ticket or plan awaiting review, at most once a minute. On the ticket and plan cards, matching on `branch` and `planBranch` from `isengard tickets --json` (ticket 07):

- a chip for the open pull request, with its number as the link to GitHub, and "merges cleanly", "conflicts", "draft: a check is left", or "checking" while GitHub hasn't worked it out;
- "look again" instead, when the last outcome is `look-again` and the pull request is still open;
- when no open pull request matches, a note saying so;
- when `gh` can't be used, the link from the records and "state unknown".

The fixtures are the real `gh-pr-list.json` and `tickets.json` from ticket 08; tests use a stub `gh`.

**Blocked by:** 09

**Status:** ready-for-human

- [x] `/pulls` returns the open pull requests, caches them for 60 seconds, and `refresh=1` skips the cache
- [x] `/pulls` gives a reason when `gh` is missing, signed out, or there is no GitHub remote
- [x] Each chip shows for its state, "look again" replaces it after a `look-again` outcome, and a card with no open pull request says so
- [x] Without a usable `gh`, cards keep the records' link with "state unknown"
- [x] The page asks for `/pulls` only when a project has something awaiting review, at most once a minute
- [x] Checked by eye on `PORT=4399`: each chip, "look again", no open pull request and "state unknown"
- [x] Covered by tests built on the real fixtures, with a stub `gh` (prior art: `test/ideas.test.mjs`)


## Comments

- `/pulls` reuses `ideasFailure` for its reasons. Cards only show pull request information for tickets/plans in state `awaiting-review` (which includes a `look-again` ticket). While `/pulls` is still loading, nothing is shown.
- The Merge button and the refresh after a merge ends belong to the next ticket; not done here.
- Still for a human: check by eye on `PORT=4399` each chip, "look again", "no open pull request" and "state unknown". The demo project has no `/pulls` data, so use a real project with a stub or real `gh`.
- Review: checked by eye on `PORT=4399` with a stub `gh` (every chip, "look again", no open pull request, "state unknown") and with the real `gh` on real projects. Fixed in review: the plan's row is laid out like a ticket's, `gh pr list` asks for up to 200 pull requests (the default is 30), and "state unknown" says why.
