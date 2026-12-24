# 12: Document the new merge in the engine's README

**What to build:** `engine/README.md` describes the merge as tickets 01–11 built it. See the spec's "Documents", "Starting a merge" and ADR 0026.

- **"Merge"** and its subsections ("The merger, `look-again` and checks", "The merger's Questions"): the routes (up to date, a plan, `check` set, a conflict, no `check`, an answered Question); the Git update and its message; the check in Isengard's sandbox with no provider; the base check and when the merger starts; the one more try after a conflict; when the result is merged and when it ends `look-again`; Questions after a failed check; the wait for GitHub's checks (15 seconds, 20 minutes, what ends it); starting over once when the base moves; what is put back on a failure; and the line printed for a project with no `check`. Step 2's list of refusals no longer refuses a merge that needs no agent for the provider, the glossary, Docker or the quota.
- **A rule for sessions**: run `isengard merge` only after the developer accepts that pull request, and pass `--head` with the commit they looked at. Isengard doesn't try to detect who typed the command; only a human's yes starts a merge, and the watch never does.
- **"Check"**: Isengard also runs the check when it brings an accepted branch up to date.
- **"Quota"**: a merge that needs no agent checks no quota; one that needs the merger after a failed check ends `not-merged` with the reset time, and never finishes by itself.
- **"Records and live status"**: the ticket record's optional `merge` object (`check`, `baseCheck`, `agent`), the merge's `reason` naming the failed commands and `.isengard/runs.jsonl`, the one more try's run record with `checkFixUp: true`, and the live status's optional `mergeStep` with its values.

Run `npx prettier --write README.md` in `engine/` after editing (see `docs/agents/lessons.md`).

Covers story 2, and the documents for stories 1–18.

**Blocked by:** 05, 07, 08, 09, 11

**Status:** ready-for-agent

- [ ] Every section named above matches the code as built, with nothing left from the old "merge again once they pass" behaviour
- [ ] The README has the rule for sessions, with `--head`
- [ ] The records and live status sections describe `merge` and `mergeStep`
- [ ] `npm run check` passes in `engine/` (its Prettier step covers the README)
