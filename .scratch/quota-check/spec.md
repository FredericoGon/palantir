# Spec: Check the quota before a run, and say why a run failed

**Status:** ready-for-agent

The decision behind it is ADR 0014 (low quota pauses work). It builds on ADR 0007 (Questions), ADR 0008 (the watch), ADR 0009 (Palantír's actions), ADR 0012 (providers) and ADR 0013 (the claim), and uses the terms Limit, Quota, Paused, Awaiting review, Run record, Ticket record and Watch in `CONTEXT.md`.

## Problem Statement

Isengard starts runs without looking at what is left on the provider. A run that uses up a limit halfway dies, and the developer pays for it several times:

- The tokens and the time spent so far are lost. When the implementer fails, its branch is deleted, including anything it had committed.
- When the reviewer fails, the implementer's finished work stays on a branch with no pull request. `isengard run` then skips the ticket as "awaiting review", so the work is stuck until a human notices.
- The session goes on and starts the next ticket on the limit that has just run out.
- The records only say `failed`. Nothing says whether it was a limit, a broken setup or a silent agent, so the developer has to dig through logs to know whether waiting will fix it.

## Solution

Before each run, Isengard reads what is left on the limits that apply to that role's model. Below a minimum, the run doesn't start, and Isengard says which limit is low and when it resets. Finished work is kept: the ticket is paused and goes on from the next role after the reset.

When a run does fail, its record says what kind of failure it was and gives the message. Palantír shows it on the ticket.

## What was checked

**Seven failed Antigravity runs in Project A, on 2026-12-12.** Five hit a limit: an implementer on the 5-hour limit and a reviewer on the weekly limit of the Claude models, and a reviewer and two runs of an implementer on the 5-hour limit of the Gemini models. One failed while setting up its sandbox, before its agent started. One was ended after 600 seconds without output. None of the records gives a reason.

- After a ticket hit the weekly limit, the same session started the next one.
- One ticket was started with 1% left.
- The messages, shortened: `5-hour third-party usage limit reached. … Resets in 43m33s.`, and `antigravity exited with code 3:` followed by `error: Individual quota reached. … Resets in 4h3m32s.` and a line starting `AGY_ERROR:` with `"status":"RESOURCE_EXHAUSTED"` and `"error_code":429`.

**Two failing tickets in a throwaway project, on 2026-12-15**, with Isengard 0.14.0 and fake agents:

- The implementer commits, then exits with an error. Its run record has no commits, the branch is gone, and the next `isengard run` starts over.
- The implementer commits, then the reviewer edits a file and exits with an error. The branch stays, along with a worktree holding the uncommitted edit. The next `isengard run` skips the ticket: "already exists, awaiting review".

**Reading Antigravity's quota** took 2.5 to 3.3 seconds in three tries on 2026-12-15. Palantír waits 2 seconds for a refusal after Run or Plan.

**Not seen yet:** a Claude Code run that ended on a limit. Only its limit events from runs that were still allowed have been captured.

## User Stories

1. As a developer, I want a run not to start when its provider is nearly used up, so that I don't pay for work that dies halfway.
2. As a developer, I want to be told which limit is low and when it resets, so that I know how long to wait.
3. As a developer, I want the reviewer checked separately from the implementer, so that a ticket doesn't lose its review to a limit the implementer used up.
4. As a developer, I want only the limits of the model a role uses to count, so that a spent Claude limit on Antigravity doesn't hold back a Gemini run.
5. As a developer, I want finished implementer work kept when the reviewer can't run, so that I don't pay for it twice.
6. As a developer, I want the same command to continue a paused ticket or plan after the reset, so that there is nothing new to remember.
7. As a developer, I want a paused ticket to stay on its provider, so that the limit I'm saving isn't spent without asking me.
8. As a developer, I want my own commits on a paused branch to be included when it continues.
9. As a developer, I want Isengard to leave a paused ticket alone once its branch has an open pull request.
10. As a developer, I want the session to carry on with tickets that can still run.
11. As a developer, I want to start anyway with one option, for when I know better.
12. As a developer, I want to set the minimum for a project, or turn the check off.
13. As a developer, I want an unknown quota never to hold back a run.
14. As a developer running a watch, I want paused and skipped tickets to start by themselves after the reset.
15. As a developer running a watch, I want an implementer that ran into a limit retried once and no more, so that the watch can't use up window after window.
16. As a developer running a watch, I want tickets that never started not to count towards the daily maximum.
17. As a developer, I want each failed run to record what kind of failure it was and its message.
18. As a Palantír user, I want to see on the ticket why it failed or what it's waiting for, such as "Limit reached, resets 20:57".
19. As a Palantír user, I want Run, Plan and Merge to show why nothing started.
20. As a developer, I want my answer to a Question kept even when the quota is too low to resume.

## Implementation Decisions

### Which limits count

- The check is for one provider and one model: the model the role is configured with on the ticket's provider.
- **Claude Code:** all the limits it reports.
- **Antigravity:** only the limits of the model's group. A `gemini-*` model belongs to the Gemini group. A `claude-*` or `gpt-*` model belongs to the group of Claude and GPT models. The quota reading has to keep the group as a field of its own, so that nobody has to take a label apart.
- The quota is low when any limit that counts has less than the minimum left. Exactly the minimum is enough. When several are low, the one that resets last is reported, because the work has to wait for that one. If one of them has no known reset time, the reset time is unknown.
- A limit with no known figure never makes the quota low. The same goes for a provider that can't be read, a model with no known group, and a figure from before the limit's last reset.
- **A limit a run has just hit counts as used up**, for every model it applies to, until it resets, or until the end of the session when the reset time is unknown. This is needed because Claude Code's figure can be out of date. A newer reading of that limit takes precedence.

### When it checks

- Before each run of each role, in `run`, `plan`, `merge`, `watch` and the resume that `answer` starts. The first role is checked before the sandbox is created, so a ticket that can't start leaves no branch, worktree or record.
- The quota is read again for each check, because the previous run has used some of it.
- A merge is only checked when it needs the merger. Without an agent there is nothing to check. The check comes before anything is changed, committed or pushed.
- `isengard run --dry-run` doesn't check. `isengard quota` shows what is left.
- A retro isn't checked: it is part of its run.

### What happens when the quota is low

| Where | Result |
| --- | --- |
| First role of a ticket | Skipped with the reason. No record. |
| A later role of a ticket | Paused. Branch kept, nothing pushed, no pull request. |
| `run <ticket>`, first role | Refuses with the reason, exits 1. |
| First role of a plan | Refuses with the reason, exits 1. |
| A later role of a plan | Paused, like a ticket. |
| The merger | Refuses with the reason, exits 1. Nothing changed. |
| Resume after an answer | The answer is recorded, the resume doesn't start. The next `isengard run`, or the watch, resumes it. |

- The reason reads: `<provider>'s <limit> is at <n>% (minimum <m>%), resets <time>`, with the local date and time, or `reset time unknown`.
- An answer on a spec is recorded too. The developer is told to run the same `isengard plan <feature>` after the reset, and that command resumes the plan from the role that asked. Today `plan` refuses because the branch exists.
- The session goes on and checks each remaining ticket. A skipped ticket isn't replaced by another one when the session has a maximum.
- Skipped tickets appear in the summary and the live status with their reason, as other skipped tickets do. Paused tickets get their own section in the summary.

### When a run hits a limit

- **A role after the first** (normally the reviewer): the run is recorded as `failed` with kind `limit-reached`, and the ticket or plan is paused at that role. Commits that role already made are kept. Its uncommitted changes are discarded with its worktree, so that the role starts clean next time.
- **The first role:** the ticket fails, as today. Its branch is removed, including commits it made, and the next attempt starts over.
- **A run that resumes after an answer:** the ticket is paused at that role when it hits the limit, because its branch already holds work and the answer. It continues as a resume after that answer.
- **The merger:** the merge ends `not-merged`, as today, with the reason recorded.
- The run's retro is skipped with the reason `limit reached`, for every role.

### Continuing a paused ticket

- A paused ticket or plan continues from the role it paused at, with that role's normal instructions, in a new agent session, on the same provider. If the project no longer lists that provider, it uses the primary, as a resume after an answer does today.
- The developer isn't asked which provider to use.
- The pause takes precedence over an older answered Question on the same branch. Otherwise the ticket would go back to the role that asked.
- The branch is used as it is, including commits a human added.
- **If the branch has an open pull request**, the ticket is awaiting review and is left alone. If that can't be looked up, the ticket is skipped with that reason. Only the commands that start work look it up. `isengard tickets` stays offline.
- If the branch is gone, the ticket starts from the first role.
- Every other rule for a ready ticket still applies, such as its status on the base branch and its blockers.
- `isengard run` before the reset skips the ticket again, with the reason.

### The watch

- It starts a skipped ticket at the first check at which its quota is no longer low.
- It continues a paused ticket at the first check after the recorded reset time.
- It retries a ticket whose first role hit a limit at the first check after the reset, once. If that attempt also hits a limit, the ticket waits for a human, as other failures do. A change to the ticket or `isengard retry` starts the count again.
- It leaves paused plans alone, because only a human starts a plan.
- With no known reset time, a paused or failed ticket waits for `isengard retry` or the next `isengard run`. The watch doesn't guess.
- A ticket counts towards the daily maximum when its first run starts, not when it is picked. A continued or retried ticket counts again.

### Why a run failed

- A failed run record gets a failure: its kind, its message, and for a limit also the limit's name and reset time when known.

| Kind | When |
| --- | --- |
| `limit-reached` | The provider said a limit or quota was used up. |
| `went-silent` | Sandcastle ended the agent because it printed nothing for too long. |
| `did-not-start` | The sandbox or its setup failed before the agent started. |
| `stopped` | The developer ended the run at once. |
| `other` | Anything else. |

- A failure Isengard doesn't recognise is `other`. It never guesses.
- The provider's own signal decides first: Antigravity's error line, or Claude Code's last limit event in that run saying it was refused. The messages under "What was checked" come second. Text the agent itself wrote never counts, because an agent can write about limits.
- A reset given as a duration, such as `4h3m32s`, is turned into a time, counted from when the run ended. If the message has none, the reset time comes from the quota reading for that limit, when there is one.
- The message keeps its first lines, up to 500 characters. The records stay on the developer's machine.
- The ticket record of a failed or paused ticket carries the same failure. A paused one also says which role it continues from and on which provider. When the role never started, it holds the low limit instead of a failure.
- A merge's run record gets the failure too.
- The record schema version goes up by one. Older records have no failure and are read as today.

### Settings and options

- `minQuotaPercent` in the project's configuration: a number from 0 to 100, 10 by default. 0 turns the check off. Failures are still recorded and finished work is still paused.
- `--ignore-quota` on `run`, `plan`, `merge` and `answer` turns the check off for that command, including for limits a run has just hit. `watch` doesn't have it.

### `isengard tickets` and Palantír

- `isengard tickets` gets a `paused` state for tickets and for plans, with the role, the limit and the reset time. `--json` carries them as fields, and its schema version goes up by one. It reads the records and the branches only, so a paused branch with a pull request the developer opened by hand still shows as paused there.
- Palantír shows one short line on a failed or paused ticket:
  - Failed or paused on a limit: "Limit reached, resets 20:57", with the date when it isn't today.
  - Paused before the role started: "Quota low, resets 20:57".
  - Other kinds: "Went silent", "Didn't start", "Stopped". For `other`, the first line of the message.
  - The full message is available in the ticket's details.
- A paused ticket has its own chip, different from failed and from awaiting review.
- Run, Plan and Merge show Isengard's reason when nothing started, as they do for other refusals. For Run and Plan, Palantír must wait longer for that answer than it does now, because reading the quota takes longer than its current wait.
- There is no button to ignore the quota.
- Palantír still works with projects on an older Isengard, whose records have no failure and whose tickets are never paused.

### Documentation

- The engine README describes the check, the setting, the option, pausing, what the watch does, the failure kinds and the new record version.
- ADR 0008 gets one line pointing to ADR 0014 for the change to "never retries on its own".

## Testing Decisions

- **The main seam is the commands**, as in the existing tests: a throwaway git repo with a bare remote, fake agents, a fake publisher, and now a fake quota reading and a fake clock. Tests check what a developer can see: which roles ran, which branches and records are left, and what was printed.
- **The rules for which limits count** are tested on their own: model groups, the minimum exactly met, unknown figures, several low limits, and a limit a run has just hit.
- **Recognising failures** is tested with the real messages above, stripped of anything personal. One test has an agent that writes about a usage limit and then fails for another reason, which must give `other`.
- **The two failing tickets from "What was checked"** become tests. With a limit as the cause, the second ticket is paused, its worktree is gone, and the next run starts only the reviewer.
- **Pausing** is also tested with an older answered Question on the branch, with a commit added by a human, with an open pull request, with a removed branch, and for a plan.
- **The watch** is tested across a reset: continued once the time has passed, retried only once, left alone without a reset time, and not counted when nothing started.
- **Claude Code's refusal on a limit** can't be tested with real output yet. The test uses a limit event built in the captured shape and says so. The first real one replaces it.
- Palantír's tests cover the paused state, the line for each kind, records without a failure, and a refusal that takes 4 seconds to arrive.

## Out of Scope

- Switching to another provider or model when a limit is low.
- Keeping the agent's session after a failure, so that it can go on where it stopped.
- Keeping an implementer's commits when it fails halfway.
- Predicting whether a run will fit in what is left.
- Changing how long an agent may stay silent.
- Retrying failures other than limits.
- A button in Palantír to ignore the quota.
- Repairing tickets that got stuck before this feature.
