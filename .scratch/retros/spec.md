# Spec: Retros and lessons

**Status:** ready-for-agent

Idea #13. Decisions behind it: ADR 0006 (every role does its own retro), ADR 0002 (roles belong to Isengard), ADR 0003 (Isengard is the only writer of project state), ADR 0005 (records), and the terms Retro, Lesson, Project lesson, Role lesson, Setup issue, Lesson inbox and Lesson review in `CONTEXT.md`.

## Problem Statement

When an agent's run goes badly, nothing learns from it. A command fails because the agent guessed the wrong test runner, a run spends half its tokens exploring a project that a line in its guidance would have explained, a tool the sandbox lacks makes a role give up: the next run on the next ticket makes the same mistakes. The only feedback loop today is a developer noticing a pattern across pull requests and editing a role description or a project's guidance by hand.

Each run's agent is the one that knows best what went wrong: it saw every command it ran and every error. But it finishes and its session is thrown away, and nobody asks it.

## Solution

At the end of every run, Isengard resumes that run's agent session with a **retro** prompt. The role looks back at its own work: what went wrong, how efficiently it got there, and why each failed command failed. It reports its findings as structured output. Each finding is one of:

- a **project lesson**, which the retro writes into the project's own guidance on the ticket branch, so the developer reviews it in the ticket's pull request;
- a **role lesson**, which Isengard puts in the developer's **lesson inbox** on their own machine;
- a **setup issue**, something only the developer can fix (a missing tool, a credential, sandbox access), which Isengard keeps on the developer's machine and shows in the session summary and in Palantír.

A **lesson review**, a skill the developer starts in an interactive session in this repo, gathers the role lessons in the inbox, rewords them generically and proposes one change to Isengard's role descriptions as a pull request.

Run records gain the retro's outcome, tokens and finding summaries, and Palantír shows them. The change ships as Isengard 0.3.0, on by default. Palantír, Project A and Project B upgrade to it.

## User Stories

### The retro

1. As a developer, I want every role to look back at its own run when the run ends, so that the agent that saw what went wrong is the one that reports it.
2. As a developer, I want the retro to happen in the same agent session as the run, so that it remembers every command it ran and every error, without rebuilding the run from logs.
3. As a developer, I want a retro to happen however the run ended (committed, no commits, or failed), so that the runs that went worst are not the ones that are skipped.
4. As a developer, I want the retro to give every failed command a cause and a verdict (expected, project lesson, role lesson or setup issue), so that no error goes unexplained and a test written to fail first is not reported as a problem.
5. As a developer, I want the retro to look at efficiency as well as errors, so that wasted exploration that better guidance would have saved becomes a lesson.
6. As a developer, I want "nothing worth changing" to be a valid retro, so that agents are not pushed to invent findings.
7. As a developer, I want the retro instructions to be one text owned by Isengard and shared by every role, so that improving the retro improves it for every role in every project.
8. As a developer, I want a retro that fails or produces invalid output never to change the ticket's outcome or stop the pipeline, so that a retro can never cost me finished work.
9. As a developer, I want the retro skipped, with the reason recorded, when the agent provider cannot resume a session, so that projects on such providers still run.
10. As a developer, I want to turn retros off for a project with one setting, so that I can avoid their cost where I don't want them.

### Project lessons

11. As a developer, I want a project lesson written into the guidance file it belongs in (such as `CLAUDE.md`, `CONTEXT.md` or the README), so that the next run reads it where it already looks.
12. As a developer, I want project lessons with no fitting file to go to `docs/agents/lessons.md`, so that they still have a home.
13. As a developer, I want project lessons committed on the ticket branch, so that I review them in the ticket's pull request with the code.
14. As a developer, I want the retro's commits not to count as the role's work, so that a retro never makes the next role run or a pull request open when the work itself committed nothing.
15. As a developer, I want a project lesson from a run whose work committed nothing to go to my lesson inbox instead, so that it isn't lost when the empty branch is removed.
16. As a developer, I want the implementer's retro edits on the branch before the reviewer starts, so that the reviewer checks them too.

### Role lessons and the lesson inbox

17. As a developer, I want each role lesson saved as its own markdown file in a lesson inbox on my own machine, so that I can read, edit or delete it by hand.
18. As a developer, I want each inbox file to say the role, project folder, ticket and session it came from, so that I can trace it back.
19. As a developer, I want the inbox never to enter any project's repository, so that lessons naming my projects stay private.
20. As a developer, I want "the role description should say more about X" to count as a role lesson, so that gaps in a role's description are reported like any other lesson.

### Setup issues

21. As a developer, I want things only I can fix reported as setup issues, apart from lessons, so that they reach me instead of waiting for a lesson review.
22. As a developer, I want each setup issue saved as its own file on my own machine, so that I can dismiss it by deleting it once fixed.
23. As a developer, I want the session summary at the end of `isengard run` to list the setup issues the session found, so that I see them in the terminal.
24. As a developer, I want Palantír's Realms to show a project's open setup issues, so that I see them without opening a terminal.

### Lesson review

25. As a developer, I want to start a lesson review in an interactive session in this repo, so that I decide what changes in Isengard's role descriptions.
26. As a developer, I want the review to group the inbox's role lessons, reword them generically and propose one change to the role descriptions, so that I approve one coherent change at a time.
27. As a developer, I want the review to scan its proposed wording for project names, paths and other private details before anything is committed, so that nothing private reaches this public repo.
28. As a developer, I want an approved change opened as a pull request on this repo, and the lessons it handled moved out of the inbox, so that the inbox only holds what is still waiting.

### Records and Palantír

29. As a developer, I want each run record to carry its retro's outcome, tokens, commits and finding summaries, so that Palantír can show what each retro found and cost.
30. As a developer, I want the retro's tokens kept apart from the run's, so that I can see what retros cost.
31. As a developer, I want Council to show each run's retro (outcome, tokens and finding summaries), so that I can review how a ticket went and what it taught.
32. As a developer, I want Palantír's header to show how many lessons are waiting in the inbox, so that I know when a lesson review is due.
33. As a developer, I want Palantír to keep reading version 2 records, so that history from before retros stays visible.
34. As a developer, I want Palantír to stay read-only, so that dismissing a setup issue or reviewing lessons is always something I do myself (ADR 0003).

### Demo and release

35. As a developer, I want demo mode to fake retros, findings, setup issues and a lesson inbox, so that I can check every view without running real agents.
36. As a developer, I want the change released as Isengard 0.3.0, so that each project picks it up only when I upgrade it.
37. As a developer, I want palantir, Project A and Project B upgraded to 0.3.0, so that every project runs retros.

## Implementation Decisions

- **When and how.** After each run's `sandbox.run()` ends, and before the next role starts or the sandbox closes, Isengard resumes the same agent session with the retro prompt: through the run result's `resume()` when the run returned, or through the session id carried by Sandcastle's error when the run threw. The retro runs in the same sandbox and on the same branch. If the provider cannot resume (no session storage, or no session id), the retro is `skipped`.
- **The retro prompt.** One text in Isengard's roles module, shared by every role and not part of any role's description (ADR 0002, ADR 0006). It tells the agent to:
  - look back at its own run on this ticket;
  - list every command that exited with an error, with its cause and a verdict: `expected`, or the finding it led to;
  - look for wasted effort that better guidance would have saved;
  - write each project lesson into the project guidance file it belongs in, falling back to `docs/agents/lessons.md`, and commit those edits in one commit;
  - report findings as JSON inside a `<retro>` tag, with an empty list allowed;
  - word role lessons and setup issues so they make sense without the project, and not retry or fix the failed commands itself.
- **Structured output.** Isengard reads the retro through Sandcastle's `Output.object({ tag: "retro", schema, maxRetries: 1 })`. The output holds:
  - `findings`: each with `kind` (`project-lesson`, `role-lesson` or `setup-issue`), a one-line `summary`, a `detail`, and optionally the `command` and `cause` it came from;
  - `failedCommands`: each with `command`, `cause` and `verdict` (`expected`, `project-lesson`, `role-lesson` or `setup-issue`).

  After a failed retry the retro is `failed`. A retro never changes the run's outcome or the ticket's outcome.
- **Commits.** The retro's commits are recorded apart from the run's. Only the run's own commits decide whether the next role runs, whether the branch is kept, and whether a pull request opens. If the ticket's work committed nothing, the branch is removed as today, and any project lesson from its retros is written to the lesson inbox instead, marked as a project lesson with its project.
- **Isengard's home.** Lessons and setup issues live under `~/.isengard/`, or under the folder named by the `ISENGARD_HOME` environment variable when it is set (tests always set it):
  - `lessons/inbox/`: role lessons, and project lessons from runs whose branch was removed;
  - `lessons/done/`: lessons a lesson review has handled;
  - `setup-issues/`: open setup issues.

  Each is one markdown file named `<date>-<role>-<slug>.md`, with front matter (`kind`, `role`, `project`, `ticket`, `session`, `run started at`) and the finding's summary, detail and command as its body. A project folder's name appears only in these local files, never in a project's repository.
- **Session summary.** The summary printed at the end of `isengard run` gains a "Setup issues" section listing each one found in the session, with its file.
- **Configuration.** `.isengard/config.json` gains `"retro"` (boolean, default `true`). With `false`, no retro runs and run records say `skipped`.
- **Record schema version 3.** Run records gain a `retro` object: `outcome` (`done`, `skipped` or `failed`), an optional `reason` for skipped or failed, `tokens` (same shape as the run's, counted the same way), `commits`, and `findings` (each finding's `kind` and `summary`). Ticket records are unchanged apart from the version. Version 1 and 2 lines stay valid to read.
- **Palantír.**
  - `/state` gains each run's retro from its record, each project's open setup issues (read from Isengard's home and matched to the project by its folder name), and the number of lessons in the inbox.
  - Council: under each run, its retro's outcome, tokens and finding summaries. A ticket's totals stay the work's tokens, with retro tokens shown beside them.
  - Realms: a project's open setup issues.
  - The header: the number of lessons waiting in the inbox, shown whenever it isn't empty.
  - Palantír reads Isengard's home through `ISENGARD_HOME` the same way, and stays read-only.
- **Lesson review.** A skill committed to this repo at `.claude/skills/lesson-review/SKILL.md`. It reads the lesson inbox, groups related role lessons, rewords them generically, scans the proposed change for project names, local paths and other private details, and proposes one change to Isengard's role descriptions (the role texts or the shared retro text) for the developer to approve. On approval it makes a branch, commits, opens a pull request on this repo and moves the lessons it handled to `lessons/done/`. Project lessons found in the inbox are shown to the developer to apply by hand in their project. The skill never runs unattended.
- **Demo mode** generates retros with each outcome, findings of each kind, setup issues and a lesson inbox.
- **Release.** Isengard 0.3.0 is published following `docs/releasing.md`. palantir upgrades in the release ticket. Project A and Project B each get a `ready-for-human` upgrade ticket.

## Testing Decisions

- Tests check behaviour through the highest entry point available, not internal functions.
- **Fixtures come from real output.** Idea #12 showed that tests built on hand-made logs and records passed while the code broke on real data. Fake agent output, retro JSON, records and inbox files used in tests are copied from, or checked against, what a real run writes. A ticket that parses real files is not done until it has been run against real data.
- **Isengard**: tested through the top-level `run()` with a fake agent that supports resume, a fake publisher and a temporary `ISENGARD_HOME`, like `engine/test/run.test.ts`. The tests check:
  - every run gets a retro, after its work and before the next role, including a run that threw;
  - findings land where they belong: project-lesson commits on the branch, role lessons and setup issues as files in `ISENGARD_HOME`, nothing private on the branch;
  - retro commits don't make the next role run or a pull request open, and a project lesson from an empty branch goes to the inbox;
  - invalid retro output is retried once, then recorded `failed`, with the ticket's outcome unchanged;
  - a provider that can't resume, and `"retro": false`, record `skipped`;
  - version 3 run records carry the retro's outcome, tokens, commits and findings;
  - the session summary lists setup issues.
- **Palantír**: tested through `/state` with Node's built-in test runner, a temporary `PROJECTS_DIR` and a temporary `ISENGARD_HOME`, using records and inbox files copied from a real 0.3.0 run. The tests check retros on runs, setup issues per project, the inbox count, and version 2 records still read.
- **The page** has no automated tests. Council, Realms and the header are reviewed by eye, in demo mode and against a real project's data (Palantír on a spare port, `PORT=4399`).
- **The lesson review skill** is checked by running it once on a real inbox. That inbox holds at least the first role lesson, added by hand: tests built on hand-made data that differs from real output pass while the code breaks; copy fixtures from real output and run against real data before calling a ticket done.
- Prior art: `engine/test/run.test.ts`, `engine/test/project-config.test.ts`, and the `/state` tests in `test/`.

## Out of Scope

- A retro after the human's review of the pull request, reading review comments and fix-up commits (a separate idea).
- A retro of a whole pipeline or session, as opposed to each run.
- Isengard applying role lessons by itself. Every change to role descriptions goes through a lesson review the developer approves.
- Any action from Palantír, including dismissing setup issues or starting a lesson review (idea #15).
- New roles or deeper role descriptions (idea #20).
- The quality kit (idea #21).
- Costs in dollars.

## Further Notes

- The retro's tokens are counted the same way as the run's (Claude Code's final result line), so the two figures are comparable.
- `ISENGARD_HOME` holds the developer's private lessons and setup issues. It is never inside a project, never committed, and never sent anywhere.
