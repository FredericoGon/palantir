# Spec: isengard watch

**Status:** ready-for-agent

Idea #16. Decisions behind it: ADR 0008 (a watch runs ready tickets from its own checkout of the remote, one at a time, and never retries on its own), ADR 0003 (Isengard is the only writer of project state), ADR 0005 (records and live status), ADR 0007 (Questions), and the terms Watch, Ready ticket, Done ticket, Session, Live status and Question in `CONTEXT.md`.

## Problem Statement

Tickets only move when someone types `isengard run`. A ticket blocked by another becomes ready once its blocker's pull request is merged, but nothing notices: the developer has to pull the base branch, remember which tickets were waiting, and start a session. Work that could continue overnight or while the developer is busy elsewhere sits still, and the small, reviewed pull requests the workflow is built on arrive in bursts instead of as soon as each one can.

Starting tickets automatically has its own risks. A loop that retries a failing ticket burns tokens with nobody watching. A loop that pulls the developer's checkout interferes with their own work. And two sessions in one project would race for the same ticket.

## Solution

`isengard watch`, started in a project's folder, runs until it is stopped. Every few minutes it fetches the remote and works out which tickets are ready, counting a blocker done when it is done on `origin/<base>`. It runs each ready ticket as an ordinary session, one at a time, from a worktree it owns at `.isengard/base/`, kept at `origin/<base>`, so the developer's checkout is never touched. Ticket branches, pushes and pull requests follow Isengard's usual rules, and records, logs and the live status go where `isengard run` writes them.

The watch never starts a ticket again on its own when that ticket's last attempt failed, committed nothing or stopped without finishing. That block lifts when the ticket's file changes on `origin/<base>`, or when the developer runs `isengard retry <ticket>`. The watch starts at most a set number of tickets a day. While a watch is alive, `isengard run` refuses and `isengard answer` leaves the resume to the watch. The live status gains a `watch` section that Palantír shows.

The change ships as Isengard 0.5.0, after an end-to-end check with real Claude Code. Palantír, Project A and Project B upgrade to it; neither project starts a watch until the developer decides to.

## User Stories

### Watching

1. As a developer, I want to start `isengard watch` in a project and have it run tickets as they become ready, so that work continues without me typing `isengard run`.
2. As a developer, I want the watch to fetch the remote every few minutes, so that a pull request I merge on the host makes its dependent tickets ready without me pulling anything.
3. As a developer, I want a blocker to count as done when it is done on `origin/<base>`, so that "its pull request is merged" is what unblocks a ticket.
4. As a developer, I want the watch to check once as soon as it starts, so that tickets already ready don't wait for the first interval.
5. As a developer, I want the watch to run one ticket at a time, in the same order `isengard run` uses, so that its sessions behave exactly like the ones I start.
6. As a developer, I want a check that finds nothing ready to cost nothing but a fetch, so that leaving a watch running is cheap.
7. As a developer, I want the interval configurable per project, so that I can check more or less often.

### Its own checkout

8. As a developer, I want the watch to work from its own worktree at `.isengard/base/`, so that my checkout can be on any branch, with any changes, while it runs.
9. As a developer, I want that worktree reset to `origin/<base>` after every fetch, so that tickets, specs and new ticket branches always come from the merged state.
10. As a developer, I want the worktree created on first use and re-created when it is missing or broken, so that I never have to set it up or repair it.
11. As a developer, I want ticket branches created by the watch to be ordinary branches of my repository, so that I see, review and check them out as I do today.
12. As a developer, I want records, logs and the live status written in the project folder, as `isengard run` writes them, so that Palantír and `isengard answer` find them in the usual place.

### Not burning tokens

13. As a developer, I want the watch never to start a ticket again on its own when its last attempt failed, committed nothing or stopped without finishing, so that a failing ticket can't loop unattended.
14. As a developer, I want that block to lift when the ticket's file changes on `origin/<base>`, so that clarifying a ticket and merging the change is enough to let the watch try again.
15. As a developer, I want `isengard retry <ticket>` to lift the block without changing the ticket, so that a failure that needed no change (a provider outage, for example) can be retried while the watch runs.
16. As a developer, I want the watch to start at most a set number of tickets a day, resumes after an answer included, so that one bad day can't cost more than I agreed to.
17. As a developer, I want the daily cap configurable per project, with a small default, so that I choose the budget.
18. As a developer, I want reaching the cap shown in the terminal and in Palantír, so that I know why nothing is starting.

### Living with sessions, answers and failures

19. As a developer, I want `isengard run` to refuse while a watch is alive in the project, and say so, so that two sessions never race for the same ticket.
20. As a developer, I want `isengard answer` to record the answer and leave the resume to the watch while one is alive, and say so, so that answering never starts a second session.
21. As a developer, I want the watch to resume an answered ticket at its next check, from the role that asked, so that answers given while it runs lead somewhere.
22. As a developer, I want a ticket that asks a Question to wait while the watch carries on with other ready tickets, so that one Question doesn't stall the project.
23. As a developer, I want a failed fetch (offline, expired credentials, the remote down) to start nothing and be retried at the next check, so that the watch never acts on a state it couldn't refresh.
24. As a developer, I want a failed fetch shown, with its reason and since when, so that I notice a watch that has gone blind.

### Starting and stopping

25. As a developer, I want the watch to run in the foreground of a terminal and print what it does, so that I can follow it in a Terminal panel tab.
26. As a developer, I want the first Ctrl-C to stop the watch after the current ticket, and a second Ctrl-C to stop it at once, so that I can stop it gently or quickly.
27. As a developer, I want a watch that is stopped at once to leave the ticket as a failed session does today, so that nothing is left half-written.
28. As a developer, I want only one watch per project, so that starting a second one says a watch is already running.

### Palantír

29. As a developer, I want Palantír to show that a project is being watched, with its last and next check and how many tickets it has started today out of the cap, so that I see it at a glance.
30. As a developer, I want Palantír to show what the watch is skipping and why (waiting for an answer, needs a human after a failure, the daily cap), so that I know what needs me.
31. As a developer, I want Palantír to show a failed fetch, so that I notice a blind watch.
32. As a developer, I want a watch that ended, or whose process is gone, shown as not watching, so that Palantír never claims a dead watch is alive.
33. As a developer, I want Palantír to stay unable to start or stop a watch for now, so that that waits for Palantír actions.

### Demo and release

34. As a developer, I want demo mode to fake a watching project, one at its cap, one with a failed fetch and one with skipped tickets, so that I can check every view without running real agents.
35. As a developer, I want the change released as Isengard 0.5.0 after an end-to-end check with real Claude Code, so that each project picks it up only when I upgrade it.
36. As a developer, I want Palantír, Project A and Project B upgraded to 0.5.0, with no watch started in either project until I decide to, so that unattended runs stay my choice.

## Implementation Decisions

- **The command.** `isengard watch [--interval <minutes>] [--max-tickets-per-day <n>]`, run in the project's folder. The flags override the configuration for that watch. It refuses to start when a watch or a session is already alive in the project.
- **Configuration.** `.isengard/config.json` gains an optional `"watch": { "intervalMinutes": 5, "maxTicketsPerDay": 10 }`. Both values are optional, with those defaults, and must be positive integers.
- **A check.** At start, then every interval after the previous check ends:
  1. `git fetch` the base branch's remote. If it fails, record the failure (reason and since when) in the live status, print it, and start nothing until the next check.
  2. Bring `.isengard/base/` to `origin/<base>`: create it as a detached worktree if it is missing, re-create it if it is broken, otherwise `git reset --hard origin/<base>` and `git clean` it. Nobody edits it.
  3. Work out readiness from that worktree, with blockers counted done on `origin/<base>`, and with the skips below.
  4. Run ready tickets one at a time as ordinary sessions while the daily cap allows, then wait for the next check.
- **Sessions from the base worktree.** A session gains a split between the project folder (records, live status, `.sandcastle/logs/`, Isengard's home as today) and the checkout it reads tickets, specs and prompts from and cuts ticket branches from. For `isengard run` both stay the project folder, unchanged. For the watch, the checkout is `.isengard/base/`, and ticket branches are cut from `origin/<base>`. Ticket branches are branches of the same repository.
- **Skips.** On top of today's readiness, the watch skips a ready ticket when:
  - its latest ticket record is `failed`, `no-commits` or `blocked`, and no `retry` record for it is later, and its file on `origin/<base>` is unchanged since that record's session. The record carries the ticket file's blob id at the start of the session so the change can be detected. The reason is "needs a human after <outcome>; change the ticket or run `isengard retry <ticket>`".
  - the daily cap is reached. The reason is "daily cap of <n> reached".
- **`isengard retry <ticket>`.** Appends a `retry` record (ticket, when) and prints that the next check, or the next `isengard run`, may start it. It works whether or not a watch is running, and changes nothing else.
- **The daily cap.** Counts ticket sessions the watch started, resumes after an answer included, on the developer's local calendar day, from the records of that day's watch sessions. Records of sessions started by `isengard run` don't count.
- **Live status.** `.isengard/status.json` gains a `watch` section while a watch is alive: `pid`, `startedAt`, `lastCheckAt`, `nextCheckAt`, `intervalMinutes`, `startedToday`, `maxTicketsPerDay`, `fetchFailure` (reason and `since`, or null), and `skipped` (ticket and reason). Between sessions the session part says no session is running, but the watch section stays, so `runningSession` reports a watch as alive. The live status schema version goes up.
- **Run and answer while watching.** `isengard run` refuses with "A watch is running in this project (pid <n>). Stop it with Ctrl-C in its terminal first." `isengard answer` records the answer, starts nothing, and prints "A watch is running in this project; it will resume <ticket> at its next check."
- **Stopping.** The first SIGINT sets the watch to stop after the current ticket (or at once when idle) and prints so. A second SIGINT stops it at once, and the current ticket ends as a failed session does today. On exit the watch section is removed from the live status.
- **Records.** Schema version 5: a new `retry` record kind; ticket records gain `ticketBlob` (the ticket file's blob id at the start of the session) and `startedBy` (`run`, `answer` or `watch`). Versions 1 to 4 stay valid to read.
- **Palantír.** `/state` gains each project's `watch` from the live status, with `alive` worked out from the pid as for sessions. Council and Realms show a "watching · next check in N min · S of M today" line, the skips with their reasons, and a failed fetch. A project whose watch is gone shows no watch line. Palantír still never starts or stops a watch.
- **Demo mode** fakes a watching project, one at its cap, one with a failed fetch, and one with skipped tickets.
- **Release.** Isengard 0.5.0 is published following `docs/releasing.md`, after the end-to-end check below. Palantír upgrades in the release ticket. Project A and Project B each get a `ready-for-human` upgrade ticket. Neither starts a watch.

## Testing Decisions

- Tests check behaviour through the highest entry point available, not internal functions.
- **Fixtures come from real output.** Records and live status files used in Palantír's tests are copied from a real watch run of the engine built from `main`, with the home folder replaced by `/home/dev`. A ticket that parses real files is not done until it has been run against real data.
- **Isengard**: tested through a new `watch()` entry point with a fake agent, a fake publisher, a temporary `ISENGARD_HOME`, a local bare remote, and a way to run one check at a time without waiting (an injected clock or a single-check option). The tests check:
  - the first check runs at once, a ticket ready on `origin/<base>` is started, and the developer's checkout (another branch, uncommitted changes) is untouched;
  - merging a blocker on the bare remote makes its dependent ticket start at the next check, cut from the merged base;
  - `.isengard/base/` is created, reset after each fetch, and re-created when broken;
  - a failed, no-commits or stopped ticket is skipped with its reason, and starts again after its file changes on the remote or after `isengard retry`;
  - the daily cap stops new tickets, counts resumes, and resets on the next local day;
  - a failed fetch starts nothing and shows in the live status;
  - `isengard run` refuses and `isengard answer` defers while a watch is alive, and the watch resumes an answered ticket;
  - a second watch refuses to start;
  - one SIGINT stops after the current ticket, two stop at once;
  - version 5 records and the live status `watch` section.
- **Palantír**: tested through `/state` with Node's built-in test runner, a temporary `PROJECTS_DIR` and the copied real records and live status: the watch line, skips with reasons, a failed fetch, and a dead watch shown as not watching. Version 4 and older records read as before.
- **The page** has no automated tests. The watch line and skips are reviewed by eye in Council and Realms, in demo mode and against a real watch (Palantír on a spare port, `PORT=4399`).
- **End to end**, once, before release: real Claude Code on a throwaway repo with a local bare remote, a stub `gh` and a 1-minute interval. It holds two tickets, 02 blocked by 01. The watch starts 01 and pushes its branch. Merging 01 on the bare remote makes the watch start 02 at the next check, cut from the merged base. A ticket that fails is skipped until `isengard retry`, and the daily cap holds.
- Prior art: `engine/test/run.test.ts`, `engine/test/questions.test.ts`, `engine/test/answer.test.ts`, the bare-remote tests in `engine/test/dry-run.test.ts`, and the `/state` tests in `test/`.

## Out of Scope

- Running several tickets at once (idea #17).
- Starting, stopping or retrying from Palantír (idea #15).
- A background service (systemd, launchd) or starting a watch at login.
- One watch covering several projects.
- Webhooks, or polling a host's API instead of `git fetch`.
- Notifications about Questions, setup issues, failures or the cap.
- Pulling or otherwise changing the developer's own checkout.

## Further Notes

- The watch only removes the need to type `isengard run`: everything it does to a project, a ticket branch or the remote is what a session already does.
- `.isengard/` is already gitignored by Isengard, so the base worktree never shows as a change in the project.
