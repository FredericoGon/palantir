# Spec: Merge an accepted pull request without a session

**Status:** ready-for-planner

Idea #230. Decisions behind it: ADR 0026 (Isengard brings an accepted branch up to date itself), ADR 0011 (a click on Merge accepts a pull request), ADR 0016 (the project's check), ADR 0007 (Questions), and the terms Merger, Look again and Check in `CONTEXT.md`.

The merger's provider has a spec of its own, `.scratch/merger-provider/spec.md`, because it has to wait for the Codex feature. Nothing here depends on it: until it is built, the merger stays on the primary provider.

Ticket 04 of `.scratch/codex-provider/` also changes `engine/src/merge.ts`. Don't work on both at the same time: merge one before the other starts.

## Problem Statement

A developer accepts a pull request once, but the merge often still needs them, or an interactive session, to finish it.

- An agent starts whenever the branch is behind the base, even when Git alone would do.
- Nobody but that agent runs the project's check on the result, so Isengard merges on its word.
- When the pull request has GitHub checks, Isengard pushes the update and stops. The developer has to come back and click again.
- When a merge fails, the developer gets one line and no output to act on.

## Solution

After the developer accepts, Isengard does the rest. If the branch is behind, Git merges the base into it and Isengard runs the project's check in a sandbox, with no agent. If both succeed, it pushes, waits for any GitHub checks, merges and cleans up.

The merger starts only on a conflict or when the merge broke the check. Isengard runs the check again after it. The developer is called back only when there is code they haven't seen, a Question, or something that couldn't be solved.

## User Stories

### Accepting

1. As a developer, I want one click on Merge, or one `isengard merge`, to take an accepted pull request to the end, so that I don't need a session to finish it.
2. As a developer, I want an interactive session to run `isengard merge` for me after I accept, with the commit I looked at, so that I can accept from a conversation too.
3. As a developer, I want a branch that is already up to date to merge straight away, so that nothing is checked twice.

### Without an agent

4. As a developer, I want a branch that is behind to be updated by Git and checked by Isengard, so that no tokens are spent when nothing is wrong.
5. As a developer, I want Isengard to run the check itself, so that a merge doesn't rest on an agent's word.
6. As a developer, I want Isengard to wait for the pull request's GitHub checks after it pushes, so that I don't have to click Merge again.
7. As a developer, I want Isengard to start over once when the base moves meanwhile, so that what reaches the base is what was checked.
8. As a developer, I want a plan that merges cleanly to need no check and no agent, since it holds only ticket files.

### With the merger

9. As a developer, I want the merger to start only on a conflict or a failed check, so that it has a real problem to solve.
10. As a developer, I want Isengard to stop and say so when the base itself fails the check, so that no agent repairs it inside the wrong pull request.
11. As a developer, I want the check to run after the merger too, with one more try after a conflict, so that a wrong resolution is caught before I look.
12. As a developer, I want to look again whenever the merger changed code, so that nothing I haven't seen is merged.
13. As a developer, I want the comment on the pull request to give the check's result, so that I know what was verified.
14. As a developer of a project with no `check`, I want merges to work as they do today, and to be told that setting `check` avoids the agent.

### When it can't finish

15. As a developer, I want nothing pushed when the check still fails, so that an accepted pull request is never left worse.
16. As a developer, I want the failed commands named and their output kept on my machine, so that I can act on it or give it to a session.
17. As a developer, I want a merge that needs an agent to stop when the provider's quota is low, with the reset time, and never to go on by itself later.
18. As a developer, I want Palantír to show which step a merge is at, so that a long one doesn't look stuck.

## Implementation Decisions

### The flow (`engine/src/merge.ts`)

The refusals stay as they are and come first. Then:

| The branch | What Isengard does |
|---|---|
| Up to date | Merges, with no check and no agent, as today. |
| Behind, a plan, no conflict | Updates it with Git, pushes and merges. |
| Behind, `check` set, no conflict | Updates it with Git and runs the check. If it passes, pushes and merges. If it fails, see "A failed check". |
| Behind, conflict | Runs the merger. For a ticket with `check` set, then runs the check. |
| Behind, a ticket, no `check` | Runs the merger as today, and merges if the result is exactly Git's own merge. Prints that setting `check` avoids the agent. |
| A merger's answered Question | Runs the merger as today, then the check. Always ends `look-again` or `asked`, or fails. |

- `merge.ts` is already long. The new steps go in modules of their own, with the decisions that need no input or output in `core/`, as the coding standards ask.

### Updating with Git

- Isengard makes the merge commit from `git merge-tree --write-tree` and `git commit-tree`, with the old branch head as the first parent and the fetched base commit as the second. No checkout and no agent is needed, and a conflict is known at once.
- Its message is `Merge <base> into <branch>`, with the `ticketKey` match in front when the project sets one.
- Isengard pushes that exact commit, by its id. Anything the check commands commit or change is never pushed.

### The check without an agent

- It uses the existing `runProjectCheck`, in a sandbox on the ticket branch with the project's `setup` and `copyToWorktree`, and the same 20-minute limit for each command. It never runs on the host.
- No provider is needed: Isengard mounts no sign-in, checks no quota and doesn't look at the shared glossary. With `docker`, it does check that the engine answers and the image exists.
- The sandbox's worktree is Isengard's own and was clean before. Whatever the check leaves in it is discarded, so it can't block the next merge.
- There is no run record, because no agent ran.
- If the sandbox or `setup` fails, the merge ends `not-merged` with that reason. The merger doesn't start, since there is no failed check to fix.

### A failed check

- First, Isengard runs the whole check on the base commit alone, in another sandbox on a temporary branch, removed afterwards. All commands run, because one may need what an earlier one built. Only the commands that failed on the ticket branch count.
- If any of those also fails on the base, the merge ends `not-merged`, saying that the base itself is broken and naming the commands. The merger doesn't start, or doesn't get its second try.
- If the base passes and Git had merged cleanly, the merger gets one attempt. The merge is already committed, and its prompt lists the failed commands with the end of their output.
- If the base passes and the merger had resolved a conflict, it gets one more try: the same agent session is resumed with the failed commands, as the check fix-up does for a ticket. If the session can't be resumed, it starts fresh and says why.
- The check then runs once more. If it still fails, the merge ends `not-merged`.
- The base is tested at most once for each base commit in one merge.

### After the merger

- If the check passes and the merger changed anything beyond Git's own merge, Isengard pushes, comments and ends `look-again`. This covers a project lesson its retro committed, as today.
- If the check passes and the branch is still exactly Git's merge, for example because a test had failed by chance, Isengard merges. The developer has seen everything in it.
- The comparison is the existing `isPlainMerge`, and the test that both the old head and the base commit are contained stays.
- The merger can ask a Question in both cases. After a conflict it abandons the merge first, as today. After a failed check the merge is already committed, so the Question goes on top of it. Both stay on the local branch only. When it is resumed it merges the latest base, if that has moved, and carries on.
- After a conflict the retro runs as today. The one more try has its own run record, with `checkFixUp: true`, and its own retro.

### Quota and refusals

- What the merger needs (the provider's program and sign-in, its quota, the glossary, Docker with that provider) is checked only when the merger is about to start. A merge that needs no agent is no longer refused because the primary provider can't run.
- For a conflict, a behind ticket with no `check`, or an answered Question, that is known before anything starts. The merge is then refused as today, with no record.
- After a failed check, it ends `not-merged` with the reason and any reset time. Nothing is pushed.
- `--ignore-quota` works in both places. Isengard never finishes a merge by itself after a reset.

### GitHub checks

- When Isengard pushed and the pull request had checks before, it waits instead of ending `not-merged`. This includes the push that marks a `ready-for-human` ticket `done`.
- It asks every 15 seconds, through `findOpenPullRequest`, for up to 20 minutes. It goes on when the pull request's head is the pushed commit, every check that was there before is reported again, and all checks passed. An empty or partial list right after the push counts as still running.
- It ends `not-merged`, naming the check, when one fails or the 20 minutes pass. It also stops when the pull request was closed or its head changed. The pushed update stays, and a later Merge finds the branch up to date.
- One failed request to GitHub doesn't end the wait.
- A check that was already failed or running before the merge started is refused, as today.
- The project's claim is held during the wait. `isengard stop --now` and Ctrl-C end it, as `not-merged`.

### When the base moves

- Isengard fetches the base again before it pushes an update it checked, and again after waiting for GitHub. If the base moved, it starts over once from the branch as it is on `origin`.
- If it moves again, the merge ends `not-merged` and says so. What was already pushed stays.
- A merge that ends `look-again` doesn't do this. The next Merge brings the branch up to date.

### Failures

- Until something is pushed, every failure or stop puts the local branch back where it was. After a push, it goes back to the last commit pushed. A Question and its answer are kept, as today.
- The ticket's record gains an optional `merge` object: `check` (the existing check record, with the output of failed commands), `baseCheck` (the attempt on the base) and `agent` (whether the merger ran). It is not the record's existing `check`, which says how the ticket's own check went.
- `reason` names the failed commands and says that the output is in `.isengard/runs.jsonl`.
- Output never reaches the pull request, a commit, the live status or `reason`.

### The comment

- The `look-again` comment gains the check's result: each command and whether it passed, and that it ran in Isengard's sandbox. With no `check`, it says that Isengard didn't check the update.
- If the pull request holds a reviewer's report (ADR 0025), the comment says that the report is from before this update. That feature isn't built yet, so whichever ships second adds the line.

### The role (`engine/roles/merger.md`)

- It describes both starts: resolving a conflict, and fixing a check that a clean merge broke.
- It says that Isengard runs the project's check afterwards, and that the merger should still run it itself.
- It must never loosen the project's standards or repair what was already broken on the base.

### Starting a merge

- Only a human's yes starts a merge: by clicking in Palantír, by typing the command, or by telling an interactive session to run it. The watch still never does.
- The README gets a rule for sessions: run `isengard merge` only after the developer accepts that pull request, and pass `--head` with the commit they looked at. Isengard doesn't try to detect who typed the command.

### Live status and Palantír (`engine/src/status.ts`, `server.mjs`, `index.html`)

- The live status gains an optional `mergeStep`: `updating`, `checking`, `checking-base`, `resolving` or `waiting-for-github`. The status version stays the same.
- Palantír shows the step in words. Without the field, it shows what it shows today.
- For a `not-merged` ticket, Palantír shows the reason, with the failed commands. It doesn't send the output to the page, and says where it is.
- The question before a merge says that an agent starts only on a conflict or a failed check.
- Merge can be clicked again after a failure, as today.

### Documents

- `engine/README.md`: the "Merge" and "Check" sections and the note on quotas, the records and the live status.

## Testing Decisions

- Tests go through `merge()` in `engine/test/merge.test.ts`, with its real Git repositories, fake agent, fake sandbox and fake publisher. The waits take an injected clock, so no test really waits.
- Without an agent: behind and clean with a passing check merges, and no agent starts even when the primary provider can't run. The pushed commit has both parents and Git's own tree, and what the check wrote is not in it.
- Up to date runs no check. A clean plan runs neither a check nor an agent.
- A failed check: broken base; the merger fixes it (`look-again`); the merger changes nothing and the check passes (`merged`); it still fails (nothing pushed, branch restored, commands in the record and no output in the reason).
- A conflict: resolved and passing; failing, then fixed on the second try; failing twice; and a base that is broken.
- No `check`: today's tests stay, with the new line.
- Quota: low before a conflict (refused, no record), low after a failed check (`not-merged`), and `--ignore-quota`.
- GitHub checks: passing, failing, never reported, reported late, a pull request closed or changed meanwhile, one failed request, and a stop during the wait.
- The base moves once, twice, and during the wait.
- Questions after a conflict and after a failed check, each answered and resumed.
- The comment with and without `check`, and never with output.
- Palantír in `test/merge-records.test.mjs` and `test/state.test.mjs`: each step, a status without one, and a failed merge.
- Trial before the release, in a throwaway project: a clean merge, a conflict, a check the merge breaks, and a repository with GitHub checks.

## Out of Scope

- A queue for accepting several pull requests at once. It gets an idea of its own.
- Finishing a merge by itself after a quota resets.
- Detecting whether a person or a session typed the command.
- Running the check on a branch that is already up to date.
- Which provider the merger runs on: `.scratch/merger-provider/spec.md`.
- Bringing the base branch into a feature branch.

## Release and Upgrades

- It ships in a minor release, and needs no change to any project's configuration.
- The release notes say that a branch that is behind is now checked by Isengard and merged without an agent when the check passes, and that a merge can take as long as the project's check plus up to 20 minutes for GitHub.
- Palantír can be updated before or after the projects.
