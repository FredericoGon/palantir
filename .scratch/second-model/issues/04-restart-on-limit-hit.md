# 04: Restart a role once on the other model after a limit hit

**What to build:** When an Antigravity agent hits a limit (`runFailure.kind === "limit-reached"`) during a role run, record the cut-off run as today and automatically start that same role once more in a new agent session on the other model when that model can run.

1. **Shared restart rule** (using `checkRestartQuota` from ticket 01):
   - Applies only on `antigravity` when the role has a `secondModel` (the other model is `secondModel` if the cut-off run ran on the usual model, or the usual model if the cut-off run ran on `secondModel`).
   - Record the cut-off run as `failed` with `limit-reached` (retro skipped with `"limit reached"`), as today, before checking whether to restart (so the recorded hit is already in `.isengard/runs.jsonl`).
   - Check the other model using `checkRestartQuota` with a fresh quota reading and `readLimitHits(cwd)`. With `--ignore-quota` or `minQuotaPercent: 0`, skip reading live quota and allow the restart unless an active recorded limit hit shows the other model's group is also used up.
   - Restart at most **once** per role run, always in a **new** agent session (never resuming the cut-off session). Log the switch notice before the second attempt starts, build the agent with the other model, and record `model` and `switchedFrom` (when running on the second model, with the usual model and the cut-off limit reason).
   - If the other model cannot run, or if the second attempt also hits a limit, end the ticket/plan/merge/fix as today (`failed`, `paused`, `not-merged`, `not-fixed`). When pausing after a limit hit because both models are exhausted/low, record the first known reset across the two models on the ticket record's pause failure (`pausedFailure.resetsAt` as well as any `pausedLowLimit.resetsAt`, while keeping the cut-off `RunRecord`'s own `failure.resetsAt`) so both the watch and Palantír's `pausedLine` wait only until either model can run.
   - Never restart a retro (`runRetro`), a reviewer's report follow-up (`ticketReviewReports.capture`), or a fixer's report follow-up (`reportFrom`) when it hits a limit.

2. **First role, later roles, and fix-ups in `engine/src/session.ts`** (`runTicket`):
   - **First role** (`runCount === 1` with `ticket.resume === undefined && ticket.pause === undefined`, for both tickets and plans): close the sandbox, call `dropBranch(cwd, ticket.branch, baseBranch, clock())` so any commits from the cut-off run are kept in a failed-branch ref (`refs/isengard/failed/...`), open a fresh ready sandbox from `baseBranch`, reset first-role commit tracking (`anyCommits`, `lastCommits`, and the cut-off run's commits from `pipelineCommits`), and run the first role once more on the other model in a new session (`start: "new"`).
   - **Later role, resumed-after-answer run, continued-from-pause run, check fix-up, or analysis fix-up**: keep the commits already on `ticket.branch` and drop uncommitted changes (close the current sandbox, call `removeBranchWorktrees(cwd, ticket.branch)` to remove any dirty Sandcastle worktree `sandbox.close()` kept, and open a fresh ready sandbox on `ticket.branch` so uncommitted edits are discarded while `copyToWorktree`, `setup`, and the Antigravity sign-in link are ready). Run the role once more on the other model in a new session (using the full fresh prompt when restarting an answer resume or fix-up, without passing `resumeSession`). Do not double-count `analysisFixUpsUsed` for the restarted attempt of the same analysis fix-up.

3. **Merger in `engine/src/merge.ts`** (`runMergerRoute` and `fixCheckWithMerger`):
   - When `runMerger` returns a `limit-reached` failure on its first attempt (expose `runFailure` on `MergerRun`), check the other model via `checkRestartQuota`.
   - If available, call `restoreBranch(cwd, ticket.branch, before)` so the merger starts from where its own run started (`before`), and call `runMerger` once more on the other model in a new agent session (without passing the cut-off `agentSession`, and passing the fresh prompt for a resumed Question or check fix-up).
   - If the other model cannot run or hits a limit too, end `not-merged` with `restoreBranch(cwd, ticket.branch, before)` as today.

4. **Fixer in `engine/src/adapters/fix-run.ts`** (`runMainAndRetro`, `checkFixerCommits`, `analysisFixStep`):
   - Capture the branch head where `runFixer` actually starts (`runStartHead = branchHead(params)` — note that on a resumed fixer Question, `params.before` is `resume.saved.startCommit` before the Question and answer commits, whereas `runStartHead` keeps them), and hold the active `Sandbox` in a replaceable reference (forwarding `CheckSandbox` into `runCheckWithFixUp`) so replacing the sandbox on restart flows through to the second check, analysis, and final close.
   - When the main fixer run hits `limit-reached` on its first attempt and `checkRestartQuota` allows the other model: close the sandbox, restore `ticket.branch` to `runStartHead` (keeping any commits from the cut-off run beyond `runStartHead` in a failed-branch ref via `backUpCommits` if needed, then `restoreBranch(cwd, ticket.branch, runStartHead)`), open a fresh ready sandbox, and run the fixer once more on the other model in a fresh session (for a resumed Question, with its fresh prompt and without `resumeSession`).
   - When a fixer check fix-up or analysis fix-up hits `limit-reached` on its first attempt and `checkRestartQuota` allows the other model: close the sandbox, restore `ticket.branch` to the commit right before that fix-up (`restoreBranch`, discarding uncommitted edits and any partial fix-up commits), open a fresh ready sandbox, and run that fix-up once more on the other model in a fresh session (without double-counting `state.used` on analysis fix-ups).
   - If the other model cannot run or hits a limit too, end as today (`not-fixed`).

5. **Docs** in `engine/README.md`:
   - Document automatic once-per-role restart on the other model after a mid-run limit hit (including branch/commit rules, `--ignore-quota`/`minQuotaPercent: 0`, and that retros and review-report follow-ups are not restarted).

Covers user stories 4, 5, and 6.

**Blocked by:** 02, 03

**Status:** done

**Size:** medium (~450 lines)

- [x] A limit hit during a first role (ticket or plan) records the cut-off run as `failed` (`limit-reached`), keeps its commits in a failed-branch ref, starts the role once more from the base on the other model in a new session, and finishes the ticket/plan when the second attempt succeeds; a second limit hit ends `failed`.
- [x] A limit hit during a later role (such as reviewer), a check fix-up, or an analysis fix-up keeps commits already on the branch, drops uncommitted changes, restarts that role once on the other model in a new session, and pauses with the first known reset if the other model is also low or hits a limit too.
- [x] A limit hit during `isengard merge` (conflict resolution or post-check fix-up) or `isengard fix` (main run or fix-up) restores to where that run started and restarts once on the other model in a new session; a second limit hit ends `not-merged` / `not-fixed`.
- [x] With `--ignore-quota` or `minQuotaPercent: 0`, a mid-run limit hit still restarts on the other model unless an active recorded limit hit shows the other model's group is also used up; a limit hit in a retro, review-report follow-up, or fixer-report follow-up is never restarted.
- [x] Engine tests cover every scenario above with fake agents (asserting both the built model on each attempt and the preserved commits/refs), and `npm run check` in `engine/` and `npm test` at the root pass.

## Comments

- Two cut-off attempts can leave commits in the same second. Failed-branch refs use the next available timestamp when that happens, keeping both histories.
- The engine tests used fake agents and real Git repositories. The live Antigravity trial is tracked in ticket 07.
