# Spec: Palantír shows Isengard's own account

**Status:** ready-for-agent

Idea #12. Decisions behind it: ADR 0005, and the terms Run record, Ticket record, Session and Live status in `CONTEXT.md`.

## Problem Statement

Palantír works everything out from Sandcastle's log text. A run's role comes from its name, its outcome from how its log is worded, and whether it's still going from how recently the log changed. That text isn't a stable interface, so a Sandcastle release can break Palantír without warning. Palantír also only sees individual agent runs. It can't tell a developer what Isengard is doing in a session: which ticket out of how many, which role in the pipeline, what's queued next, or which tickets were skipped and why.

Isengard already writes a run record for every run, but Palantír ignores them. The records have problems of their own:
- Every record for a ticket is written only after the ticket's whole pipeline ends, so the implementer's result stays invisible while the reviewer works.
- The token counts are far too low, because the usage Sandcastle reports for Claude Code is that of the last assistant message, not the whole run.

So a developer can't follow a session as it happens, and has no trustworthy figures for what a run or a ticket cost.

## Solution

Isengard reports its own work in two forms:
- a **live status** for the session in progress, kept up to date as the session runs;
- **records**: a run record as each run ends, then a ticket record once the ticket's pipeline ends, with correct token totals.

Palantír reads these instead of guessing:
- For what's happening now, it reads the live status: session, current ticket and role, pipeline progress, queue and skipped tickets.
- For what happened, it reads the records: role, model, outcome, duration, tokens and pull request.
- It still reads Sandcastle's logs, but only for an agent's latest actions while it works, and for projects that use Sandcastle without Isengard. Those projects keep today's view.

The change ships as Isengard 0.2.0. Palantír, Project A and Project B upgrade to it.

## User Stories

### Live session

1. As a developer, I want Palantír to show that an Isengard session is running in a project, so that I know agents are at work without opening a terminal.
2. As a developer, I want to see which ticket is being worked on and where it stands in the session (for example "ticket 2 of 3"), so that I know how far the session has got.
3. As a developer, I want to see which role is working on the current ticket and the pipeline's progress (implementer done, reviewer working), so that I know which stage it's at.
4. As a developer, I want to see the tickets queued after the current one, in order, so that I know what comes next.
5. As a developer, I want to see the tickets the session skipped, each with its reason (awaiting review, blocked, blocker missing), so that I know why a ticket I expected isn't being worked on.
6. As a developer, I want to see the tickets this session has already finished, with their outcomes and pull requests, so that I can start reviewing while the session continues.
7. As a developer, I want the agent's latest actions shown under the current ticket, so that I can see what it's doing right now.
8. As a developer, I want a session whose Isengard process has died or stopped updating to show as lost, not running, so that a crashed session doesn't look busy forever.
9. As a developer, I want a finished session to stay visible as the last session (tickets worked, pull requests opened), so that I can see what happened while I was away.
10. As a developer, I want the session to show which Isengard version ran it, so that I can tell which projects still need upgrading.

### Records

11. As a developer, I want each run's record written as soon as that run ends, so that the implementer's result is visible while the reviewer works.
12. As a developer, I want a ticket record written once a ticket's pipeline ends, with the outcome and the pull request link, so that the run records never need rewriting.
13. As a developer, I want each run record's tokens to be the total for the whole run, so that the figures can be trusted.
14. As a developer, I want tokens recorded as unknown, not zero, when the provider reports none, so that missing figures aren't mistaken for free runs.
15. As a developer, I want records to carry a new schema version, so that Palantír can tell records written before the token fix from those written after.
16. As a developer, I want records to stay append-only, so that a crash can never corrupt the history.

### Palantír views

17. As a developer, I want Realms to show the session headline (ticket position, role, ticket name) in the dialog box, so that the default view tells me what Isengard is doing.
18. As a developer, I want Realms to show a banner with the queued and skipped tickets, so that I see the whole session at a glance.
19. As a developer, I want Council to start each project's column with its session summary (running, ended or lost, and tickets done out of total), so that I can compare projects quickly.
20. As a developer, I want Council to list each ticket's runs with role, model, outcome, duration and tokens, so that I can review how a ticket went.
21. As a developer, I want Council to show each ticket's token total and number of attempts, counting every attempt ever made, so that I know what getting a ticket done really cost.
22. As a developer, I want a ticket's pull request to be a link that opens on GitHub in a new tab, so that I can go from Palantír to the review in one click.
23. As a developer, I want Chronicle to colour each run's bar by its outcome, so that failures stand out on the timeline.
24. As a developer, I want Chronicle to show a run's figures when I hover over its bar, so that I can check a run without leaving the timeline.
25. As a developer, I want a lost session drawn as a broken bar in Chronicle, so that it doesn't look like a finished one.
26. As a developer, I want tokens shown as a total plus output, with the full breakdown (input, output, cache read, cache write) in a run's details, so that the main views stay readable.
27. As a developer, I want no cost in dollars, so that I'm never misled by an estimate built on prices that change.
28. As a developer, I want records written before the token fix to show their tokens as "—", so that wrong figures aren't presented as facts.

### Fallback and history

29. As a developer, I want projects that use Sandcastle without Isengard to look as they do today, so that nothing I already use stops working.
30. As a developer, I want a project's older runs, from before it used Isengard, to stay visible next to the new ones, just without the extra figures, so that history doesn't disappear on upgrade.
31. As a developer, I want a run's record to win over its log for role, outcome and duration, so that Palantír shows Isengard's account rather than a guess.
32. As a developer, I want Palantír to stay read-only and listen on my own machine only, so that the new views add no new way to change or publish anything (ADR 0003).

### Demo and release

33. As a developer, I want demo mode to fake Isengard sessions (running, ended and lost, with queued and skipped tickets, and records with tokens), so that I can check every view without running real agents.
34. As a developer, I want the change released as Isengard 0.2.0, so that each project picks it up only when I upgrade it.
35. As a developer, I want palantir, Project A and Project B upgraded to 0.2.0, so that every project shows the new views.

## Implementation Decisions

- **Token totals.** Sandcastle's Claude Code provider reports only the last assistant message's usage, so Isengard wraps that provider. It takes the run's totals from the final result line that Claude Code prints at the end of its stream-json output. If that line is missing, the tokens are unknown. Isengard's own figures replace Sandcastle's for providers it wraps. For other providers it still adds up what Sandcastle reports.
- **Record schema version 2.** `.isengard/runs.jsonl` stays one JSON object per line, append-only, and every line gets a `kind`:
  - `run`: one per run, written when that run ends. The fields are those of version 1 minus the pull request link, plus the session it belongs to. Its outcome is how the run itself ended: `committed`, `no-commits` or `failed`. The words `done` and `blocked` describe tickets only, so a reviewer that changes nothing reads `no-commits`, not as a failure.
  - `ticket`: one per ticket per session, written when the ticket's pipeline ends. It holds the ticket, the session, the outcome (`done`, `blocked`, `no-commits` or `failed`) and the pull request link (null when none was opened).

  Version 1 lines stay valid to read.
- **Session identity.** Each session gets an id when it starts. Run records, ticket records and the live status all carry it, so Palantír can group them.
- **Live status.** Isengard keeps `.isengard/status.json` during a session. The folder already ignores its own contents, so the file stays out of git. It carries a schema version and holds:
  - the session id, start time, Isengard version and process id;
  - the state: `running` or `ended`;
  - the queue of ready tickets in order;
  - the skipped tickets with their reasons;
  - the ticket at work, with its role, its start time and each pipeline role's progress (waiting, working, done or failed);
  - the tickets finished this session, with outcome and pull request;
  - an `updatedAt` timestamp.

  The file is written atomically (a temporary file, then a rename), every time something changes and at least every 15 seconds while the session runs. It's marked `ended` when the session ends and stays in place until the next session replaces it. A dry run writes no status.
- **Lost sessions.** Palantír treats a `running` status as lost when its `updatedAt` is more than 90 seconds old, or when its process id is no longer alive on this machine.
- **Palantír's sources** (ADR 0005):
  - Live status: the session view.
  - Run records and ticket records: finished runs and tickets.
  - Sandcastle logs: the current agent's latest actions, found by the run name `<role>-<feature>-<NN>`, which is also in the log's file name.
  - A run that has a record takes its role, model, outcome, duration and tokens from it.
  - A run with only a log is parsed as today. A project with no `.isengard/` folder is shown exactly as today.
- **Ticket totals.** Palantír adds up tokens across every run record of a ticket in that project, across all sessions, and counts the ticket records as attempts. Version 1 records count as attempts but add no tokens. Their tokens are shown as unknown.
- **The state endpoint.** Palantír's `/state` response gains, per project: the session (from the live status, with running, ended or lost), tickets with their runs, totals and pull requests (from records), and the existing log-based runs. Palantír re-reads a records file only when it has changed, and keeps polling every 1.5 seconds.
- **Views.**
  - Realms: the session headline and the latest actions in the dialog box, plus a queue-and-skipped banner.
  - Council: the session summary at the top of each project's column, then tickets with their runs, totals, attempts and a pull request link.
  - Chronicle: bars coloured by the run's outcome, figures on hover, and a broken bar for a lost session. A reviewer's `no-commits` shows as "no changes", not as a problem.
  - Tokens show as a total plus output, with the breakdown in a run's details, and never in dollars.
- **Read-only.** Palantír changes nothing in projects. Pull request links open GitHub in a new tab. The server keeps listening on localhost only (ADR 0003).
- **Demo mode** generates fake sessions in every state, along with records and tokens.
- **Release.** Isengard 0.2.0 is published following `docs/releasing.md`. palantir upgrades in the release ticket. Project A and Project B each get a `ready-for-human` upgrade ticket.

## Testing Decisions

- Tests check behaviour through the highest entry point available, not internal functions. A good test sets up a project, runs the real entry point, and checks what a developer or Palantír would see: files written and JSON returned.
- **Isengard**: everything is tested through the existing top-level `run()` with a fake agent and a fake publisher, like the existing run and project-config tests.
  - The fake agent prints stream lines like Claude Code's, with a final result line, to check token totals, including when the result line is missing.
  - To check the live status mid-run, the fake agent's script copies `status.json` while the run is going. The test then checks what it said during the implementer and during the reviewer, and that it's `ended` afterwards.
  - The tests check that each run record lands as its run ends, before the next role starts. They also check that the ticket record follows with the pull request link, and that skipped tickets appear in the status with their reasons.
- **Palantír**: tested through its `/state` HTTP endpoint, using Node's built-in test runner so Palantír stays dependency-free. Each test starts the server on a spare port with `PROJECTS_DIR` pointing at a temporary folder of hand-made logs, records and status files, and checks:
  - running, ended and lost sessions, both stale-timestamp and dead-process;
  - records winning over logs;
  - version 1 tokens shown as unknown;
  - ticket totals and attempt counts;
  - plain-Sandcastle projects unchanged.
- **The page** has no automated tests. Realms, Council and Chronicle are reviewed by eye in demo mode.
- Prior art: `engine/test/run.test.ts` and `engine/test/project-config.test.ts`, which use the fake agent, the fake publisher and throwaway git repos.

## Out of Scope

- Any action from Palantír: start, stop or resume (idea #15).
- Questions answered from Palantír (idea #14).
- Retros and lessons built on the records (idea #13).
- Running several tickets at once (idea #17), and `isengard watch` (idea #16). The live status only describes one ticket at a time.
- Costs in dollars.
- Rewriting or correcting version 1 records already on disk.
- Blockers in another feature.
- Reporting the token issue to Sandcastle upstream.

## Further Notes

- Version 0.1.0's token figures are the last assistant message's usage (about the context size of the final turn), not a total. Records already written with 0.1.0 are kept and shown without tokens.
- The live status is the only file Isengard rewrites. Everything else it writes is append-only.
