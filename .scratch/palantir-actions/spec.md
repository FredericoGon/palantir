# Spec: Palantír actions

**Status:** ready-for-agent

Idea #15. Decisions behind it: ADR 0009 (Palantír's actions are new Isengard commands, and Palantír only reads tickets and ideas), ADR 0003 (Isengard is the only writer of project state), ADR 0005 (records and live status), ADR 0007 (Questions), ADR 0008 (watch), and the terms Idea, Feature, Ticket, Ready ticket, Session, Watch, Live status and Question in `CONTEXT.md`.

## Problem Statement

Palantír shows runs, but acting on them means switching to a terminal in the right project folder: `isengard run` to start, Ctrl-C in the right tab to stop, `isengard watch` and `isengard retry` from memory. Some things can't be done from anywhere but the session's own terminal: there is no way to stop a session or a watch from another shell, and no way to run one chosen ticket.

Palantír also shows only tickets that have already run, because it learns about tickets from records. A ticket that is ready, blocked or waiting is invisible until something runs it, and the spec behind a feature and the ideas in a project's backlog are not shown at all. To see what can run next, and why the rest can't, the developer reads `.scratch/` folders and GitHub issues by hand.

## Solution

Isengard gains three commands, so a terminal can do everything Palantír will: `isengard run <ticket>` runs one ready ticket, `isengard stop [--now]` stops whichever session or watch is alive in the project, and `isengard tickets --json` lists every feature and ticket with its status and readiness, and why a ticket isn't ready.

Palantír gains a project view with three parts:
- **Features and tickets**: every ticket, grouped by feature, with its status and readiness from `isengard tickets --json` and its run history from records. Each feature opens its spec, and each ticket opens its file.
- **Actions**: Run on a ready ticket, Run ready tickets, Start watch, Stop (after this ticket, or now) and Retry, each a call to the project's own installed Isengard, started detached so it outlives Palantír.
- **Ideas**: the project's open GitHub issues labelled `idea`, read with `gh`, each with a Copy button that puts a short prompt on the clipboard for starting a grilling session on it.

The Isengard changes ship as Isengard 0.6.0, after an end-to-end check with real Claude Code. Palantír, Project A and Project B upgrade to it.

## User Stories

### Seeing tickets and specs

1. As a developer, I want Palantír to list every ticket of a project, grouped by feature, including tickets that have never run, so that I see the whole plan in one place.
2. As a developer, I want each ticket shown with its status and whether it's ready, so that I know what can run next.
3. As a developer, I want a ticket that isn't ready to say why (blocked by which ticket, waiting for an answer, answered and waiting to resume, awaiting review, done, not for an agent, or skipped until a retry), so that I know what it is waiting on.
4. As a developer, I want a ticket's run history, tokens, retros, pull request and open Question shown with it as today, so that one list replaces the TICKETS section.
5. As a developer, I want to open a feature's spec and a ticket's file in Palantír, so that I can read them without leaving it.
6. As a developer, I want readiness worked out by Isengard, so that Palantír and `isengard run` never disagree about what's ready.

### Starting work

7. As a developer, I want a Run button on each ready ticket, so that I can start just that ticket.
8. As a developer, I want a Run ready tickets button per project, so that I can start a session as `isengard run` does.
9. As a developer, I want a Start watch button per project, so that I can start a watch without a terminal.
10. As a developer, I want every action that starts agents to ask me to confirm, naming the tickets that will run or the watch's interval and daily cap, so that I never spend tokens by a stray click.
11. As a developer, I want those actions to use the project's configuration, with no fields in Palantír to override it, so that there is one place where a project's limits live.
12. As a developer, I want a run or watch started from Palantír to keep going if Palantír stops or restarts, so that restarting the viewer never kills work.
13. As a developer, I want the output of a run or watch started from Palantír kept in a log file in the project, so that I can read what it printed.
14. As a developer, I want `isengard run <ticket>` in a terminal too, refusing with the reason when the ticket isn't ready, so that Palantír adds no action a terminal can't do.

### Stopping and retrying

15. As a developer, I want a Stop button while a session or watch is alive in a project, with a choice of after this ticket or now, so that I can stop gently or quickly.
16. As a developer, I want `isengard stop` and `isengard stop --now` in a terminal, so that I can stop a session or watch from any shell.
17. As a developer, I want the first Ctrl-C in an `isengard run` session to stop after the current ticket and a second to stop at once, as a watch does, so that stopping behaves the same everywhere.
18. As a developer, I want a Retry button on a ticket whose last attempt needs a human, so that I can lift the skip without a terminal.
19. As a developer, I want Retry available while a watch is alive, so that the watch can pick the ticket up at its next check.

### Staying within Isengard's rules

20. As a developer, I want Run, Run ready tickets and Start watch hidden while a session or watch is alive in the project, and Stop shown instead, so that Palantír never offers what Isengard would refuse.
21. As a developer, I want Isengard to refuse on its own when two requests race, and Palantír to show its message, so that the rules hold whatever Palantír shows.
22. As a developer, I want a project with no Isengard installed, or one too old for an action, to show that action greyed out with the reason and the version it needs, so that I know to install or upgrade it.
23. As a developer, I want Palantír to accept actions only from its own page, as answering does today, so that no other site can start agents.

### Ideas

24. As a developer, I want Palantír to show a project's open ideas (number, title, age), so that I see the backlog next to the work.
25. As a developer, I want to expand an idea's body and open it on GitHub, so that I can read it in full.
26. As a developer, I want ideas fetched only when I open them, cached for 5 minutes, with a refresh button, so that Palantír doesn't call GitHub on every poll.
27. As a developer, I want a Copy button on each idea that puts a short prompt on the clipboard, so that I can paste it into a Claude session I open in the project and start grilling it.
28. As a developer, I want a project with no GitHub remote, or no signed-in `gh`, to show a short note instead of ideas, so that I know why they are missing.
29. As a developer, I want Palantír never to write to GitHub, so that nothing gets published from the viewer.

### Demo and release

30. As a developer, I want demo mode to fake tickets in every state, a spec, ideas, and projects with and without a live session, so that I can check every view without running agents.
31. As a developer, I want the Isengard changes released as 0.6.0 after an end-to-end check with real Claude Code, so that each project picks them up only when I upgrade it.
32. As a developer, I want Palantír, Project A and Project B upgraded to 0.6.0.

## Implementation Decisions

### Isengard

- **`isengard run <ticket>`.** The ticket is `<feature>/<NN>`, as in records. Readiness is worked out as for `isengard run`, including the skips; the session runs only that ticket. When it isn't ready, it exits non-zero and prints why (the same reason `isengard tickets` gives). It refuses while a session or watch is alive, as `isengard run` does today. `--max-tickets` and `--dry-run` keep their meaning for the form without a ticket.
- **Ctrl-C in `isengard run`.** As in a watch: the first SIGINT stops after the current ticket and prints so, the second stops at once, and the current ticket then ends as a failed session does today.
- **`isengard stop [--now]`.** Reads the live status. If a watch is alive it signals the watch's pid, otherwise the session's. Without `--now` it sends one SIGINT (stop after the current ticket); with `--now` it sends two. It prints what it signalled and returns without waiting. With nothing alive it says so and exits 0.
- **`isengard tickets --json`.** Prints one JSON object: `schemaVersion`, `base`, `source` (`local` or `origin`), and `features`, each with `slug`, `specPath` (relative to the project, or null) and `tickets`. Each ticket has `id`, `path`, `title`, `status` (the `Status:` line), `blockedBy` (ids), `ready` (boolean) and `state`, one of `ready`, `blocked`, `waiting-for-answer`, `answered`, `awaiting-review`, `done`, `not-for-agent`, `skipped`, with `reason` (text, or null when ready). Readiness reads the same checkout and base as the next session would: `.isengard/base/` and `origin/<base>` while a watch is alive, otherwise the project folder and the local base. It changes nothing. Without `--json` it prints a readable list.
- **Version.** These ship in Isengard 0.6.0. Record and live status schemas don't change.

### Palantír server

- **Calling Isengard.** As for answers: `node_modules/.bin/isengard` in the project's folder, `shell: false`, only for requests from Palantír's own page. Actions that start or keep agents running (`run`, `run <ticket>`, `watch`) are spawned detached and unref'd, with standard output and error written to `.isengard/console/<UTC time>-<command>.log`. The reply comes back once the process has started, or with its error if it exits within a couple of seconds (a refusal). `stop`, `retry` and `tickets` run attached and reply with their output.
- **Endpoints.**
  - `POST /action` with `{ project, action, ticket? }`, `action` being `run`, `run-ticket`, `watch`, `stop`, `stop-now` or `retry`.
  - `GET /tickets?project=<name>` returns `isengard tickets --json` merged with the record-based ticket data by ticket id.
  - `GET /file?project=<name>&path=<relative path>` returns a spec or ticket file. The path must be under the project's `.scratch/`, with no `..` and no absolute path, and end in `.md`.
  - `GET /ideas?project=<name>[&refresh=1]` returns open ideas from `gh issue list --label idea --state open --json number,title,body,createdAt,url`, run in the project's folder, cached per project for 5 minutes. Failures (no GitHub remote, `gh` missing or not signed in) return a short reason instead.
- **Versions.** The installed version is read from the `package.json` of the package `node_modules/.bin/isengard` points to (published as `@fredericogon/isengard`). `run-ticket`, `stop`, `stop-now` and the tickets list need 0.6.0; `watch` and `retry` need 0.5.0; `run` needs any version. A project too old gets the action refused with the version it needs.
- **`/state`** stays as it is: it never calls Isengard or GitHub.

### Palantír page

- **The project view** gains the features and tickets list, the actions and the ideas, in Council and Realms. The TICKETS section is replaced by the merged list.
- **Which actions show.** While a session or watch is alive: Stop (after this ticket / now) and Retry. Otherwise: Run on ready tickets, Run ready tickets, Start watch and Retry. Retry shows on tickets in state `skipped` for needing a human. Unavailable actions are greyed out with their reason.
- **Confirmation.** Run, Run ready tickets and Start watch ask first. Run names the ticket; Run ready tickets names the ready tickets and the `--max-tickets` limit if the project sets one; Start watch names the interval and the daily cap, read from `.isengard/config.json` with Isengard's defaults.
- **Specs and tickets** open in a reading pane, rendered as minimal Markdown (headings, paragraphs, lists, code, links), with all HTML escaped.
- **Ideas** load when the ideas part is opened. The Copy button writes this to the clipboard:
  `/grill-with-docs idea #<number> in <project>: <title> (gh issue view <number>)`

### Demo mode

Fakes the tickets list with a ticket in every state, a spec, a few ideas (and a project whose ideas fail), a project with a live session and one with a watch, and actions that reply as if they worked without running anything.

### Release

Isengard 0.6.0 is published following `docs/releasing.md`, after the end-to-end check below. Palantír upgrades in the release ticket. Project A and Project B each get a `ready-for-human` upgrade ticket.

## Testing Decisions

- Tests check behaviour through the highest entry point available, not internal functions.
- **Fixtures come from real output.** The `isengard tickets --json` output and records used in Palantír's tests are copied from the engine built from `main` run against a real project, with the home folder replaced by `/home/dev`. A ticket that parses real output is not done until it has been run against real data.
- **Isengard**, with a fake agent, a fake publisher, a temporary `ISENGARD_HOME` and a local bare remote where needed:
  - `run <ticket>` runs only that ticket, and refuses a blocked, waiting, done or skipped ticket with its reason, and while a session or watch is alive;
  - one SIGINT stops an `isengard run` session after the current ticket, two stop it at once;
  - `stop` and `stop --now` signal a live session or watch once or twice, and say so when nothing is alive;
  - `tickets --json` gives every state and reason, the spec path, and reads `origin/<base>` while a watch is alive.
- **Palantír**, through its HTTP endpoints with Node's built-in test runner and a temporary `PROJECTS_DIR`, with a stub `isengard` and a stub `gh` on the path:
  - `/action` runs the right command with the right arguments, refuses requests not from its own page, refuses actions too new for the installed version, and returns Isengard's refusal;
  - detached actions write their log under `.isengard/console/`;
  - `/tickets` merges Isengard's list with records;
  - `/file` serves `.scratch/` Markdown and refuses anything else;
  - `/ideas` returns ideas, caches them, refreshes on request, and returns the reason when `gh` fails.
- **The page** has no automated tests. The new views are reviewed by eye in Council and Realms, in demo mode and against real projects (Palantír on a spare port, `PORT=4399`).
- **End to end**, once, before release: real Claude Code on a throwaway repo with a local bare remote and a stub `gh`. From Palantír: Run a single ready ticket, Stop it now and see it fail, Retry it, Run ready tickets, Start a watch and Stop it after the current ticket. The tickets list shows each state change.
- Prior art: `engine/test/run.test.ts`, `engine/test/watch.test.ts`, `engine/test/answer.test.ts`, and `test/answer.test.mjs` for Palantír calling Isengard.

## Out of Scope

- Dismissing a Question without answering it (idea #53).
- Opening a Claude session from Palantír directly (noted on idea #52).
- Creating, editing or closing ideas, or anything else written to GitHub.
- Editing specs or tickets from Palantír.
- Overriding a project's interval, daily cap or `--max-tickets` from Palantír.
- Running several tickets at once (idea #17).
- Listening anywhere but localhost.

## Further Notes

- Every action stays a call to Isengard (ADR 0003): Palantír reads files, records, the live status and GitHub, and changes nothing itself.
- `.isengard/` is already gitignored by Isengard, so the console logs never show as a change in a project.
