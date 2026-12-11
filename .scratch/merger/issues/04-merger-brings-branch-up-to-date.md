# 04: The merger brings a branch that is behind up to date, and Isengard checks what it did

**What to build:** `isengard merge` handles a ticket branch that is behind `origin/<base>` (spec, steps 5 and 6, "What counts as unseen", "The comment", "Checks on GitHub", "Failure"):

- Run the merger (ticket 01) in a Sandcastle sandbox on the ticket branch, with the project's `setup` and `copyToWorktree`. Its prompt names the base commit to merge (`origin/<base>` as just fetched in step 1, never the local base), the ticket with its text as on the branch, and the spec. Its retro runs as for every role. The live status shows the merger at work, and `isengard stop` / `--now` stop it.
- Then Isengard runs `git merge-tree --write-tree <branch before> <base commit>`. The merge is clean only when that succeeds and its tree equals the tree of the branch after the merger and its retro. It also checks that the old branch head and the base commit are both contained in the result; if not, the run failed. Git older than 2.38 is refused up front with that message.
- Clean: push (an ordinary push) and merge the pull request. If the pull request had checks, don't merge after the push: end `not-merged`, saying the checks are running and to merge again once they pass. Without checks, merge straight after the push, retrying for up to 30 seconds while GitHub is still working out whether it can be merged.
- Anything else (conflicts, a fix, a project lesson the retro committed): push, post one new comment on the pull request from the host with the merge commit's message, any later commits listed, and a line saying to look again and merge once more, and end `look-again`. The `Publisher` gains commenting (`gh pr comment`).
- A run that fails, is stopped, or commits nothing: push nothing, remove the Sandcastle worktree, and put the local branch back on the commit it had at the start. Never delete the branch. If GitHub refuses the merge after a push, the pushed update stays and the reason is reported.
- Records: the merger's run has a normal run record with role `merger` and its role hash; its `commits` leave out the commits that came from the base. The ticket record ends `merged`, `look-again` or `not-merged`.

A second `isengard merge` on a `look-again` ticket finds the branch up to date and merges it with no agent (ticket 02's path). The engine README documents the merger's part of `isengard merge`, `look-again` and the checks rule.

**Blocked by:** 01, 03

**Status:** done

- [x] The merger is given `origin/<base>`'s commit even when the local base differs
- [x] A branch behind with no conflict runs the merger, is pushed and merged, and the run record leaves out the base's commits
- [x] A conflict the fake merger resolves ends `look-again`: pushed, one comment with the merge commit's message, not merged; a second `merge` merges it with no agent
- [x] A clean merge where the agent also changes a file ends `look-again`; so does one where the retro commits a lesson
- [x] A result that doesn't contain the old head or the base commit is a failed run
- [x] A failing run, a stopped run and one that commits nothing leave the local and remote branches on their old commits and push nothing
- [x] A pull request with checks isn't merged right after a push, and says why
- [x] Git older than 2.38 is refused with that message
- [x] The engine README describes the merger's part, `look-again` and the checks rule
- [x] Covered by tests in `merge.test.ts` with fake agents, a fake publisher and a local bare remote (prior art: `run.test.ts`, `stop.test.ts`, `retro.test.ts`)

## Comments

- Blocked by 03 as well as 01 only so that `merge.ts` is changed by one ticket at a time; nothing here needs the cleanup itself.
- How to test the Git version refusal (a stub `git` on the `PATH`, or a function given the version) is left to the implementer, as long as no new seam is added for it beyond what the tests already use.

- The Git version refusal is tested with a stub `git` on the `PATH` that reports 2.30.2 and otherwise runs the real one; no new seam.
- `merge()` takes `agent`, `sandbox` and `rolesDir` options like `run()` does, for the fake agents.
- The retry while GitHub works out mergeability only matches messages that say so (not mergeable, try again, being computed, ...); any other refusal is reported at once.
- The merger isn't in `config.agents` unless a project configures it, so its settings come from `agents.merger` or else the role file's defaults.
- A merger that commits only a Question isn't handled here (ticket 05): its result lacks the base commit, so it is a failed run and the branch is put back.
- Not run against real Claude Code or `gh` output: the fake agent uses Sandcastle's real `claudeCode` stream parser with stream lines shaped like Claude Code's, and `gh pr comment` is untested against a real GitHub. A human should check one real conflict merge.
