# Spec: Kept branches say what happened, and a retry starts them over

**Status:** planned

Idea #61. The decision behind it is ADR 0017. It builds on ADR 0003 (Isengard is the only writer), ADR 0009 (Palantír actions call Isengard commands) and ADR 0015 (failed-branch refs). It uses the terms Kept branch, Awaiting review, Failed-branch ref, Session, Claim, Watch and Ticket record in `CONTEXT.md`.

## Problem Statement

Two gaps make Isengard and Palantír misreport where work stands.

**A kept branch looks awaiting review.** When a ticket's attempt fails after committing (a later role crashes, the push fails, or git cannot read the run's commits), or stops without finishing or asking (`blocked`), Isengard keeps its branch and opens no pull request. `isengard tickets` then reports the ticket by its branch alone:

- after `failed`, as `awaiting-review` ("branch … already exists, awaiting review"), so Palantír shows it with a done chip and looks for a pull request that isn't there;
- after `blocked`, with no kind, so Palantír shows it as `skipped`, with a Retry button.

Either way, `isengard retry` only adds a record. `isengard run` and the watch skip any ticket whose branch exists, so the ticket stays stuck until the developer removes the branch by hand.

**A project that has never run is invisible.** Palantír lists a project only once it has Sandcastle logs, Isengard records, a live session, a live watch or a setup issue. A project with Isengard installed and ready tickets, but no run yet, isn't listed, so its first run can't be started from Palantír.

## Solution

`isengard tickets` reports a kept branch as its own state, `branch-kept`, with a reason that says whether the attempt failed or stopped and how many commits the branch holds. `isengard retry` on a kept branch starts the ticket over: it moves the branch's commits to a failed-branch ref, removes the branch, its worktrees and any pushed remote branch, then records the retry, so the next run or watch check runs the ticket from its first role. Palantír shows a **branch kept** chip with the reason, the branch, its commit count and a Retry button that says where the commits will be kept.

Palantír lists every project with Isengard installed, even before its first run.

## User Stories

- As a developer, when a ticket's attempt failed after committing, `isengard tickets` and Palantír say "branch kept" and that it failed, never "awaiting review".
- As a developer, when a ticket stopped without finishing or asking, they say "branch kept" and that it stopped, with the status it ended with.
- As a developer, I see the kept branch's name and how many commits it holds beyond the base, so I know whether there is work worth looking at before I retry.
- As a developer, `isengard retry <ticket>` on a kept branch starts the ticket over, and tells me which failed-branch ref keeps its commits.
- As a developer, a kept branch that was pushed is also removed from the remote on retry, so the fresh attempt can push.
- As a developer, `isengard retry` never removes the branch of a ticket that is awaiting review, waiting for an answer, paused or whose check failed.
- As a developer, `isengard retry` refuses to move a branch while a session or watch is working on that ticket, and says why.
- As a developer running a watch, a retried kept branch is picked up at the watch's next check, from the first role.
- As a developer in Palantír, the Retry button on a kept branch confirms first: "Start over: the branch's N commits are kept in a failed-branch ref."
- As a developer, a project where I just installed Isengard appears in Palantír with "No runs yet" and its tickets, and I can start its first run there.
- As a developer, a project without Isengard installed, even with a `.scratch/` folder, still doesn't appear unless it has runs.

## Implementation Decisions

### The kept-branch state in `isengard tickets`

- `existingBranchReason` in `tickets.ts` decides a ticket whose branch exists. A last ticket record with outcome `failed` or `blocked` now gives `kind: "branch-kept"`. Every other case keeps its current kind; only a branch with no such record stays `awaiting-review`.
- The reason says which happened:
  - `failed`: "failed after committing; branch `<branch>` kept with N commits, no pull request. Run `isengard retry <ticket>` to start over."
  - `blocked`: "stopped without finishing or asking (status `<status>`); branch `<branch>` kept with N commits, no pull request. Run `isengard retry <ticket>` to start over."
- N is the count of commits on the branch beyond the base, asked of git. If git cannot count them, the reason leaves the count out.
- `TICKET_STATES` gains `branch-kept`. The JSON entry for such a ticket carries `branch` and `commitsAhead` (a number, or `null` when git could not count). Bump `TICKETS_SCHEMA_VERSION` to 6.
- `isengard run` and the watch keep skipping a kept branch, now with this reason. The watch's handling of `failed` and `blocked` (they need a human) doesn't change.

### `isengard retry` on a kept branch

- `retry` reads the ticket's state as `isengard tickets` does. Only for `branch-kept` does it touch the branch; for every other state it works as today (a `retry` record and nothing else).
- Before moving the branch, it reads the live status (`.isengard/status.json`). If a live session or watch is working on that ticket, it refuses with "<ticket> is being worked on by a running session; stop it first or wait." It does not need the project's claim: a watch may hold the claim and work on other tickets meanwhile.
- Starting over:
  1. Copy the branch's commits beyond the base to a failed-branch ref and remove the branch and its worktrees, with the same function the session uses today (`dropBranch` in `session.ts`, moved where both can use it).
  2. If the remote has the ticket branch, delete it there (`git push <remote> --delete <branch>`). A failure to delete is reported and stops the retry before its record is written, with the local branch already safe in its ref.
  3. Append the `retry` record last, so a watch never sees the retry before the branch is gone.
- It prints what it did: "Started <ticket> over: its N commits are kept in `refs/isengard/failed/…`; removed the remote branch too." (the last part only when there was one).
- The ticket's text and status on the base branch don't change. The fresh attempt starts from the first role with no resumed sessions.

### Palantír: the kept branch

- `STATE_WORDS` and `STATE_CHIP` gain `branch-kept`: the words "branch kept" and the failed chip colour.
- The ticket row shows the reason from `isengard tickets`, the branch name and "N commits" when `commitsAhead` is a number.
- It has a Retry button (the existing `retry` action). Its confirmation says: "Start over: the branch's N commits are kept in a failed-branch ref." without the count when it is unknown.
- `awaitingReview` and the pull-request lookup ignore `branch-kept` tickets.
- An Isengard older than this release never reports `branch-kept`, and Palantír shows what it does report.

### Palantír: a project that has never run

- `scan()` in `server.mjs` also keeps a project whose `node_modules/.bin/isengard` exists, even with no logs, records, session, watch or setup issues.
- Such a project is shown on its place like any other project. Where its runs would be, it says "No runs yet". Its tickets and Run button come from `isengard tickets`, as for any project.
- A project without Isengard installed is listed only as today.

### Documentation

- The engine README: the `branch-kept` state in `isengard tickets`, and what `isengard retry` does to a kept branch.
- `docs/agents/working-on-palantir.md` needs nothing new.

### Rollout

- Trial the merged engine build in a throwaway project before publishing: a ticket whose later role fails after committing, then `isengard retry` from a terminal and from Palantír; a ticket that ends `blocked`; a project with Isengard installed and no runs.
- Then release as Isengard 0.16.0 (a new ticket state and new retry behaviour), with the developer's 2FA.
- Upgrade the developer's projects that use Isengard.

## Testing Decisions

- **The main seam is the commands**, as in the existing tests: a throwaway git repo with a bare remote, fake agents, a fake publisher and `noSandbox()`.
- `isengard tickets` cases: `failed` with a kept branch; `blocked` with a kept branch; the commit count; a branch with no record (still `awaiting-review`); `check-failed`, `look-again` and `needs-info` unchanged.
- `isengard retry` cases: a kept branch (failed-branch ref written, branch and worktrees gone, record appended, the next `isengard run` runs the first role); a kept branch also on the remote (remote branch deleted); a remote delete that fails (no record, local commits safe in the ref); a ticket awaiting review, waiting for an answer, paused or check-failed (branch untouched, record appended as today); a live status working on that ticket (refused, nothing changed); a live watch working on another ticket (allowed).
- Palantír's tests: the `branch-kept` chip, reason, branch, commit count and Retry confirmation; a project with Isengard installed and no runs is listed with "No runs yet"; a project with only `.scratch/` is not.

## Out of Scope

- Continuing a kept branch from the role that failed (ADR 0017).
- A separate "delete branch" action: Retry covers it.
- Showing failed-branch refs in Palantír, or removing them.
- Listing projects that have a `.scratch/` folder but no Isengard.
- The root cause of the Docker `.git/commondir` directory (#120, closed: the fallback shipped).
- Upgrading Sandcastle.
