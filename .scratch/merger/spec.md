# Spec: Merger

**Status:** ready-for-planner

Idea #63, widened while grilling it: the merger doesn't only update a ticket branch, it finishes a pull request the developer has accepted. Decisions behind it: ADR 0011 (a click on Merge accepts the pull request), ADR 0002 (roles belong to Isengard), ADR 0003 (Isengard is the only writer), ADR 0007 (Questions and answers), ADR 0008 (the watch), ADR 0009 (Palantír's actions are Isengard commands), ADR 0010 (role files), and the terms Merger, Look again, Awaiting review, Question and Answer in `CONTEXT.md`.

## Problem Statement

When agents finish tickets, their pull requests wait for the developer. Palantír links to each one, but only from Isengard's records: it can't say whether the pull request is still open or conflicts with the base. Pull requests can sit for days without anything showing they need attention.

Meanwhile the base branch moves. Four agent pull requests once sat while the base moved 32 to 38 commits ahead, and two of them ended up in conflict. The developer had to update those by hand: merge the base in, resolve the conflicts, run the tests, push, merge. In one, a stale line of state in a screen file had to be dropped. In the other, an automatic "keep one side" fix picked the wrong rows of a table, because the merge ran in the other direction from what the fix assumed.

After merging there is still cleanup. Branches of merged pull requests stay behind on GitHub and locally, and the local base branch has to be pulled before the next run.

## Solution

Palantír shows clearly which tickets have an open pull request, with a link to it on GitHub and whether it conflicts. The developer reviews it on GitHub, and accepts it in one of two ways: by merging it on GitHub as today, or by clicking Merge in Palantír, which runs `isengard merge <ticket>`.

Isengard then finishes the job. If the branch is up to date with the base, it merges the pull request straight away, with no agent. If the branch is behind, a new role, the merger, merges the base into it, resolves any conflicts and runs the tests. When the result is exactly what Git's own merge gives, Isengard pushes it and merges the pull request. When the merger had to resolve conflicts or change anything, the branch now holds code the developer hasn't seen, so Isengard pushes it, comments on the pull request with what it resolved and how, and stops. Palantír shows "look again", and a second click on Merge finishes it.

After merging, Isengard deletes the ticket's branch and brings the local base branch up to date when that is safe. The ticket is already marked done on its branch, so merging makes it done and unblocks the tickets waiting on it.

The change ships as Isengard 0.10.0. Palantír, Project A and Project B upgrade to it, and each project merges one real pull request with it as its trial.

## User Stories

### Seeing what is open

1. As a developer, I want each ticket and plan with an open pull request to say so in Palantír, with a link to it on GitHub, so that I see at a glance what waits for my review.
2. As a developer, I want to see whether an open pull request merges cleanly, conflicts, or is a draft, so that I know what accepting it involves.
3. As a developer, I want a ticket whose pull request is no longer open to say that instead of offering Merge, so that I don't act on something already merged or closed.
4. As a developer without a signed-in `gh`, I want to keep the link from Isengard's records with a note that its state is unknown, so that Palantír still works.

### Accepting a pull request

5. As a developer, I want a Merge button next to an open pull request, so that I can accept it without going back to GitHub.
6. As a developer, I want Merge to ask for confirmation and say what will happen, so that I don't merge by accident.
7. As a developer, I want `isengard merge <feature>/<NN>` in a terminal to do the same, so that I don't need Palantír.
8. As a developer, I want to merge a plan's pull request the same way (`isengard merge <feature>/plan`), so that there is one way to accept agents' work.
9. As a developer, I want to still be able to merge on GitHub with nothing in Isengard breaking, so that I can choose.
10. As a developer, I want only the version I accepted to be merged, so that commits pushed after I looked never slip in.
11. As a developer, I want a draft pull request whose ticket is `ready-for-human` to ask me to confirm I did the remaining check, and then be marked done, taken out of draft and merged, so that I don't do that by hand.
12. As a developer, I want `isengard merge` to refuse, saying why, when there is no open pull request, the ticket waits for an answer, my local branch holds commits the pull request doesn't, or a session or watch is running, so that nothing is merged in a wrong state.

### Bringing the branch up to date

13. As a developer, I want a branch already up to date to be merged without an agent, so that no tokens are spent.
14. As a developer, I want a branch that is behind to have the base merged in and the project's tests run before it is merged, so that two changes that break each other are caught.
15. As a developer, I want the base merged into the branch rather than the branch rebased, so that my review comments stay in place and nothing is force-pushed.
16. As a developer, I want the latest base from the remote used, not my local copy, so that the result is what GitHub will merge.
17. As a developer, I want the merger to understand what both sides meant before resolving a conflict, and to compare the ticket's changes before and after, so that it doesn't drop lines or keep the wrong side.
18. As a developer, I want it to run on Opus with medium effort by default, with my project's `agents` settings still able to override it, so that conflicts get the judgement they need.

### Looking again

19. As a developer, I want Isengard to stop before merging whenever the result isn't exactly what Git's own merge gives, so that no code reaches the base branch that I haven't seen.
20. As a developer, I want a comment on the pull request listing each conflicted file, how it was resolved and why, any other change, and the test result, so that I only read what is new.
21. As a developer, I want the same explanation in the merge commit's message, so that it stays in the history.
22. As a developer, I want Palantír to show "look again" on that ticket with the link, and a second Merge to finish it, so that I know it waits for me.

### When it can't go on

23. As a developer, I want the merger to ask a Question when a conflict needs a decision only I can make or the tests can't be fixed, so that it never guesses on something costly.
24. As a developer, I want to answer it as I answer any Question, and the merger to redo the merge with my answer, so that there is one way to answer.
25. As a developer, I want the pull request on GitHub untouched while a Question is open, so that it doesn't show half-finished work.
26. As a developer, I want a merge that fails to push nothing and put my local branch back exactly as it was, so that finished work is never lost.
27. As a developer, I want Isengard never to bypass GitHub's checks or required reviews, and to say which one is in the way, so that my project's rules hold.

### After merging

28. As a developer, I want the ticket's branch deleted on GitHub and locally once merged, so that old branches don't pile up.
29. As a developer, I want my local base branch brought up to date when that is safe, and a message when it isn't, so that the next run starts from the merged code.
30. As a developer, I want `isengard run` never to start a ticket again that is already done on the remote base, so that deleting its branch can't cause the work to be repeated.
31. As a developer, I want a merge's run, retro, tokens and outcome recorded like any other, and shown live in Palantír and stoppable, so that it is part of the same history.

### Release

32. As a developer, I want the change released as Isengard 0.10.0 after real merges on a throwaway project (an up-to-date branch, a clean merge, a conflict), so that each project picks it up only when I upgrade it.
33. As a developer, I want Palantír, Project A and Project B upgraded to 0.10.0, each merging one real pull request from Palantír as its trial.

## Implementation Decisions

### Isengard (`engine/`)

- **The merger role file.** `engine/roles/merger.md`, in the shape of ADR 0010: front matter `provider: claude-code`, `model: opus`, `effort: medium`, then the six sections, with `{{include guidance}}` in Inputs and `{{include question}}` in When to ask a Question. It is never part of a project's `pipeline`.
  - Steps: merge the given base commit into the ticket branch (`git merge`, never a rebase). For each conflict, read what each side meant to do (its commits, its ticket) before resolving. State which side is which: during this merge "ours" is the ticket branch and "theirs" is the base. Don't resolve a file by keeping one whole side without checking what the other side loses. Compare the ticket's changes before and after (the diff of the branch against its old merge base, and against the new base) and explain any difference. Run the project's checks and tests, and fix what the merge broke, with the smallest change.
  - Done when: the merge is committed. With conflicts or other changes, the merge commit's message has a section listing each conflicted file, how it was resolved and why, any other change, and the test result.
  - Must never: rebase, amend or rewrite existing commits, change behaviour beyond what the merge needs, change the ticket's status except to ask a Question or restore it after an answer, push, comment on or merge the pull request, or switch branches.
  - Asking a Question: first abandon the merge (`git merge --abort`), since a Question can't be committed in the middle of one, then ask as every role does.
- **`isengard merge <ticket> [--checked] [--head <sha>]`.** A new command in `engine/src/merge.ts`, called from `engine/src/cli.ts`, taking `<feature>/<NN>` or `<feature>/plan`. One session for one pull request, with a live status, so `isengard stop` and `--now` work on it. In order:
  1. Fetch the base and the ticket branch from `origin`. Find the open pull request for the branch.
  2. Refuse, starting nothing and changing nothing, with the reason: no open pull request; a session or a watch is running; the ticket has an open Question; the local branch has commits that `origin`'s doesn't (unless they are an answered Question of the merger's, which is a resume); the branch is checked out in a worktree that isn't Sandcastle's, or in a Sandcastle worktree with uncommitted changes; `--head` was given and isn't the pull request's head commit; the ticket's status on the branch is `ready-for-human` and `--checked` wasn't given; the status is anything other than `done` or `ready-for-human` (for a plan, the spec's status must be `planned`); a check on the pull request failed or is still running.
  3. Bring the local branch to `origin`'s, creating it when missing. The developer's own checkout needn't be on the base branch or clean.
  4. If `origin/<base>` is already contained in the branch, skip to step 7.
  5. Run the merger in a Sandcastle sandbox on the ticket branch, with the project's usual `setup` and `copyToWorktree`. Its prompt names the base commit to merge, the ticket with its text as on the branch, and the spec. Its retro runs as for every role.
  6. Check the result (below). If there is something the developer hasn't seen, push, comment, and end with `look-again`.
  7. For a `ready-for-human` ticket with `--checked`, commit its status as `done` on the branch, from a temporary worktree as `isengard answer` does. Push, take the pull request out of draft.
  8. Merge the pull request with a merge commit, only if its head is the commit Isengard expects. Then clean up.
- **What counts as unseen.** Isengard runs `git merge-tree --write-tree <branch before> <base commit>`. The merge is clean only when that succeeds and its tree equals the tree of the branch after the merger and its retro. Anything else (conflicts, a fix, a project lesson the retro committed) is `look-again`. Isengard also checks that the old branch head and the base commit are both contained in the result; if not, the run failed. This needs Git 2.38 or newer; an older Git is refused with that message.
- **The comment.** Posted only for `look-again`, as one new comment, with the text of the merge commit's message, any later commits listed, and a line saying to look again and merge once more. It's posted from the host after the push.
- **GitHub, through the publisher.** The `Publisher` interface in `engine/src/publisher.ts` gains: finding a branch's open pull request (number, URL, head commit, draft, checks), commenting, taking out of draft, and merging. `ghPublisher` uses `gh pr list`, `gh pr comment`, `gh pr ready` and `gh pr merge --merge --match-head-commit <sha>`, never `--admin` or `--auto`. All pushes are ordinary pushes; a rejected one ends the merge as not merged.
- **Checks on GitHub.** Isengard doesn't wait for them. If the pull request had checks and Isengard has just pushed, it stops as not merged, saying the checks are running and to merge again once they pass. Without checks it merges straight after the push, retrying for up to 30 seconds while GitHub is still working out whether the pull request can be merged.
- **Failure.** If the run fails, is stopped, or commits nothing, Isengard pushes nothing, removes the Sandcastle worktree, and puts the local branch back on the commit it had at the start. It never deletes the branch. If GitHub refuses the merge after a push, the pushed update stays and the reason is reported.
- **Questions.** The merger's Question is committed on the local ticket branch only. `isengard answer` already records the answer and sets `ready-for-agent` (or `ready-for-planner` for a spec). Resuming must continue as a merge, never as the project's pipeline: when the role that asked is the merger, `isengard answer`, `isengard run` and the watch hand the ticket to the merge code. The merger then redoes the merge, resuming its agent session where it can, and restores the status the ticket has on `origin`'s copy of the branch. A resumed merge always ends in `look-again` or another Question; it never merges the pull request.
- **Cleanup.** After the merge: delete the branch on `origin`, remove its Sandcastle worktree if it has no uncommitted changes, fetch the base, and fast-forward the local base (in place when it's checked out with no changes to tracked files; by updating the ref when it isn't checked out anywhere). When it can't be fast-forwarded, leave it and say to pull. Delete the local branch only once the local base contains the merge. A cleanup step that fails is a warning; the ticket is still merged.
- **`isengard run` and done tickets.** Before starting tickets, `isengard run` fetches the base and skips any ready ticket that is already `done` on `origin/<base>`, with the reason "done on origin/<base>; pull first". If the fetch fails it warns and carries on with what it knows.
- **Records** (`engine/src/records.ts`). `RECORD_SCHEMA_VERSION` goes to 7. The merger's run has a normal run record, with role `merger`; its `commits` leave out the commits that came from the base. A merge ends with a ticket record: `startedBy: "merge"` (or `answer` / `watch` for a resume), the pull request's URL, and an outcome, which gains three values: `merged`, `look-again`, and `not-merged` with a new `reason` field. Asking stays `asked`. A merge with no agent has a ticket record and no run record. Refusals write nothing. `not-merged` is separate from `failed`, so a failed merge never makes finished work look failed or changes what the watch skips.
- **`isengard tickets --json`.** Each ticket gains `branch`, and each feature gains `planBranch`. Both are additions, so its `schemaVersion` stays 2. A ticket whose last outcome is `look-again` keeps the state `awaiting-review`, with a reason saying to look again.
- **README** (`engine/README.md`). Documents `isengard merge`, its options and refusals, the merger role, `look-again`, record version 7, and the new skip in `isengard run`.

### Palantír (`server.mjs`, `index.html`)

- **`GET /pulls?project=<name>`.** Reads the project's open pull requests with `gh pr list --state open` (number, URL, branch, head commit, draft, mergeable), cached for 60 seconds, with `refresh=1` to skip the cache, in the same way as `/ideas` and with the same failure reasons. Palantír never writes to GitHub.
- The page asks for it when a shown project has a ticket or plan awaiting review, at most once a minute, and again after a merge ends.
- **On the ticket and plan cards**, matching on the branch: a chip for the open pull request with its number as the link, and "merges cleanly", "conflicts", "draft: a check is left", or "checking" while GitHub hasn't worked it out. "Look again" is shown instead when the last outcome is `look-again` and the pull request is still open. When no open pull request matches, it says so and offers no Merge. When `gh` can't be used, it shows the link from the records and "state unknown", and Merge stays available, since Isengard checks for itself.
- **The Merge button** posts the new action `merge` (`POST /action` with `ticket`, plus `head` and `checked` when they apply), which needs Isengard 0.10.0 and runs detached. `ticket` accepts `<feature>/plan` for this action. It's offered only while nothing is alive in the project, like Run. The confirmation says that this accepts the pull request, that an agent may start and spend tokens if the branch is behind, and that it stops for another look if conflicts are resolved. For a draft, it also asks the developer to confirm they did the check the ticket leaves to them.
- Palantír reads record version 7, shows the merger's runs under their ticket with their own character, and shows the outcomes in words: "merged", "look again", "not merged" with the reason.

## Testing Decisions

- Tests check behaviour through the highest entry point available, not internal functions. No new seams: the engine tests keep using fake agents, a fake publisher and local bare remotes, and Palantír's keep using stub `gh` and `isengard` programs.
- **Isengard** (`engine/test/merge.test.ts`, and the existing files for what they cover):
  - An up-to-date branch is merged with no agent run, and the branch is deleted on both sides.
  - A branch that is behind with no conflict runs the merger, is pushed and merged; the run record leaves out the base's commits.
  - A conflict the fake merger resolves ends in `look-again`: pushed, one comment, not merged. A second `merge` merges it with no agent.
  - A clean merge where the agent also changes a file ends in `look-again`; so does one where the retro commits a lesson.
  - Each refusal in step 2 gives its reason and changes nothing.
  - A failing or stopped run, and one that commits nothing, leave the local and remote branches on their old commits.
  - A merger's Question pushes nothing; `isengard answer` resumes the merger and not the project's pipeline, the ticket's earlier status comes back, and it ends in `look-again`. The same through `isengard run`, and for a plan.
  - `--checked` marks a `ready-for-human` ticket done and takes the pull request out of draft.
  - A pull request with checks isn't merged right after a push; a head that moved isn't merged.
  - The local base is fast-forwarded when checked out and clean, and when not checked out; otherwise it's left alone and the local branch is kept.
  - `isengard run` skips a ticket that is done only on `origin/<base>`.
  - The merger role file loads and passes the shape check; a project's `agents.merger` settings win; the package test finds `roles/merger.md`.
- **Palantír** (Node's built-in test runner), with fixtures copied from real output of the engine built from `main` after the engine tickets, and from real `gh pr list` output, with the home folder replaced by `/home/dev` and repository names by `example/demo`:
  - `/pulls` returns open pull requests, caches them, and gives a reason when `gh` is missing, signed out, or there is no GitHub remote.
  - `POST /action` with `merge` starts the project's Isengard with the right arguments for a ticket, a plan, a head and a check; it refuses a bad ticket id and an Isengard older than 0.10.0.
  - `/state` and `/tickets` show a merger's runs and the three new outcomes.
- **Checked by a human**: real merges on a throwaway GitHub repository before release (an up-to-date branch, a clean merge, a conflict with its comment and second merge), judging the quality of the resolution; and the page by eye for each chip, the button and both confirmations (Palantír with `PORT=4399`).
- Prior art: `engine/test/plan.test.ts`, `engine/test/answer.test.ts`, `engine/test/questions.test.ts`, `engine/test/stop.test.ts`, `engine/test/run.test.ts`, and `test/ideas.test.mjs`, `test/action.test.mjs`, `test/tickets.test.mjs`.

## Out of Scope

- Merging from the watch or on a schedule, and merging several pull requests with one command.
- Squash or rebase merging, and a setting to choose.
- Addressing review comments: that is the fixer (#62).
- A reviewer run after the merger.
- Waiting for GitHub's checks to finish.
- Deleting branches of pull requests merged before this, or merged on GitHub.
- Updating a branch without merging its pull request.
- Merging on hosts other than GitHub.
- The wrong "awaiting review" on failed tickets and projects that never ran (#61).

## Release and Upgrades

1. After the engine and Palantír tickets are merged: the real merges on a throwaway repository (above), then release Isengard 0.10.0 following `docs/releasing.md`. Publishing needs a human at a terminal for the two-factor step.
2. Upgrade Project A and Project B to the exact version 0.10.0, each in its own pull request, and merge one real ticket's pull request from Palantír in each as the trial.

These are for a human: the release and the work in other repositories can't be done by an agent in this one.
