# Spec: Questions answered from Palantír

**Status:** ready-for-agent

Idea #14. Decisions behind it: ADR 0007 (Questions replace draft pull requests), ADR 0003 (Isengard is the only writer of project state), ADR 0005 (records), ADR 0006 (retros), and the terms Question, Answer, Run, Run record and Ticket record in `CONTEXT.md`.

## Problem Statement

When an agent can't finish a ticket today, it sets the ticket to `ready-for-human`, explains why under `## Comments`, and Isengard opens a draft pull request. The work then stalls. The agent may need a decision the spec doesn't settle, have found a contradiction, or be missing a credential. Either way its session is thrown away, so continuing means the developer finishes the work by hand or a fresh agent rebuilds the whole context. The draft pull request also publishes work that isn't ready for review. Nothing in Palantír shows that an agent is waiting on the developer, and there's no way to just answer and let the agent carry on.

## Solution

An agent that needs a human ends its run with a **Question**. It sets the ticket's status to `needs-info` on the ticket branch, writes the Question into the ticket's `## Questions` section, and commits. Isengard opens no pull request and pushes nothing. It records the run with outcome `asked`, and the ticket record with outcome `asked` and the Question's text.

The developer **answers** with `isengard answer`, from a terminal or from Palantír. Isengard commits the answer under the Question on the ticket branch, sets the status back to `ready-for-agent` there, appends an answer record, and resumes the ticket. The pipeline continues from the role that asked, in a new run that resumes the asking run's agent session. If the session can't be resumed, the role starts fresh on the branch. When the pipeline ends normally, the pull request opens as usual.

Palantír shows open Questions in Council, in Realms and as a count on Isengard's map. An Answer box calls the project's own Isengard. The change ships as Isengard 0.4.0, and Palantír, Project A and Project B upgrade to it.

## User Stories

### Asking

1. As a developer, I want an agent that can't go on without me to stop and ask a Question instead of opening a draft pull request, so that its work can continue once I answer.
2. As a developer, I want any role to be able to ask, implementer or reviewer, so that every role has the same way to get help.
3. As a developer, I want every reason to stop for a human to be a Question (a decision, a contradiction, a missing credential, a test it can't fix), so that there is one way to stop and one way to carry on.
4. As a developer, I want agents to ask only when the spec, `CONTEXT.md` and the ADRs don't settle the point and a wrong guess would be costly to undo, or when only a human can fix it, so that I am not asked about things the agent should decide.
5. As a developer, I want an agent that decides something itself to note the decision in `## Comments`, so that the reviewer sees it.
6. As a developer, I want each Question to say what is needed, why the agent stopped (what it found and tried), and the options it sees with its recommendation, so that I can answer without digging.
7. As a developer, I want several things asked in the same stop to be one Question with numbered parts, so that I answer them together.
8. As a developer, I want the Question committed in the ticket file on the ticket branch, so that the history ends up in the ticket's pull request.
9. As a developer, I want no pull request opened and nothing pushed while a Question is open, so that unfinished work is never published.

### Records

10. As a developer, I want a run that asked to be recorded with outcome `asked`, so that I can tell it apart from a run that failed or finished.
11. As a developer, I want the ticket record to carry outcome `asked` and the Question's text, so that Palantír can show it from records alone.
12. As a developer, I want each answer to append an answer record, so that a Question counts as open until a record says it was answered.
13. As a developer, I want the session summary at the end of `isengard run` to list the Questions asked in the session, so that I see them in the terminal.

### Answering

14. As a developer, I want to answer with `isengard answer <ticket> "<text>"`, so that I can answer from a terminal without Palantír.
15. As a developer, I want answering to write the answer under the Question in the ticket file and set the status back to `ready-for-agent` on the ticket branch, so that the ticket shows its full history.
16. As a developer, I want answering never to touch my checkout, so that I can answer whatever branch I'm on and whatever changes I have.
17. As a developer, I want answering to resume the ticket straight away by default, so that the agent carries on as soon as I answer.
18. As a developer, I want a flag that records the answer without resuming, so that I can answer several Questions before starting anything.
19. As a developer, I want answering to only record the answer when a session is already running in that project, and to say the next `isengard run` will pick it up, so that two sessions never work in one checkout.
20. As a developer, I want answering to still record the answer when resuming can't start (for example the checkout isn't on the base branch), and to tell me what to fix, so that my answer is never lost.
21. As a developer, I want answering a ticket that has no open Question to fail with a clear message, so that I don't answer the wrong ticket.

### Resuming

22. As a developer, I want the pipeline to continue from the role that asked, with the roles after it running as usual, so that no finished role runs again.
23. As a developer, I want the resumed run to continue the asking run's agent session, so that the agent keeps everything it knew when it stopped.
24. As a developer, I want a fresh run of the same role on the existing branch when the session can't be resumed, with the run record saying so and why, so that an answer always leads somewhere.
25. As a developer, I want the resumed work to be a new run with its own record, linked to the Question, so that each run's tokens and outcome stay clear.
26. As a developer, I want the retro skipped when a run asks and done when the resumed run really ends, so that one retro covers the work from before and after the answer and the retro doesn't fill the context the answer is resumed into.
27. As a developer, I want a resumed agent that still can't finish to be able to ask again, so that one answer is not its only chance.
28. As a developer, I want the real pull request to open when the resumed pipeline ends, so that the ticket reaches review the usual way.

### Readiness and `isengard run`

29. As a developer, I want `isengard run` to skip a ticket whose branch has an open Question, with the reason "waiting for an answer", so that it isn't run again before I answer.
30. As a developer, I want `isengard run` to pick up a ticket whose Question has been answered and resume it from the role that asked, so that answers given with the no-resume flag still lead somewhere.
31. As a developer, I want tickets blocked by a ticket with an open Question to stay blocked, so that nothing builds on unfinished work.

### Palantír

32. As a developer, I want open Questions marked on their project in Council, in the project's Realm and as a count on Isengard's map, so that I see when an agent is waiting on me.
33. As a developer, I want opening a Question to show the ticket's title, the Question with the agent's options and recommendation, and the ticket file and branch, so that I can answer from Palantír.
34. As a developer, I want an "Answer and resume" button (the default) and an "Answer only" button, so that I choose as I would in a terminal.
35. As a developer, I want Palantír to answer by running the project's own installed Isengard, never a global copy or `npx`, so that the project's Isengard version and rules apply (ADR 0003).
36. As a developer, I want Palantír to start the resume detached and follow it through the live status and records, so that the page never waits on a long run.
37. As a developer, I want the Answer box to explain why it can't answer when the project has no Isengard installed, so that I know what to do.
38. As a developer, I want Palantír's server to keep listening on localhost only, so that answering adds no way to act on my projects from elsewhere.
39. As a developer, I want Palantír to keep reading version 3 records, so that history from before Questions stays visible.

### Demo and release

40. As a developer, I want demo mode to fake open and answered Questions, so that I can check every view without running real agents.
41. As a developer, I want the change released as Isengard 0.4.0, so that each project picks it up only when I upgrade it.
42. As a developer, I want palantir, Project A and Project B upgraded to 0.4.0, so that every project asks Questions instead of opening draft pull requests.

## Implementation Decisions

- **The role instructions.** The "if you are blocked" paragraph in Isengard's roles module, which today tells the agent to set `ready-for-human` and write `## Comments`, is replaced by one shared Question text that every role gets (ADR 0002). It tells the agent:
  - when to ask and when to decide (stories 4 and 5);
  - to set the status line to `needs-info`;
  - to add, under a `## Questions` heading at the bottom of the ticket, a `### Question <n>` entry with **What**, **Why** and **Options** (each option with a one-line trade-off, its recommendation marked), numbering parts when there are several;
  - to commit that, and stop.

  A resumed or fresh run after an answer gets a prompt that points at the answer and says to continue the ticket.
- **Detecting a Question.** After each run's `sandbox.run()` ends, Isengard reads the ticket's status on the branch. `needs-info` with an unanswered `### Question <n>` makes the run's outcome `asked`. The retro is skipped with reason "the run asked a Question; the retro runs when the work ends", the pipeline stops, the sandbox closes, and no pull request opens. The branch is kept even if the only commit is the Question.
- **Answer format.** `isengard answer` adds `**Answer** (<date>):` and the text under the Question's entry, sets the status line to `ready-for-agent`, and commits as `Answer question <n> on <ticket>` on the ticket branch. It works in a temporary git worktree outside the project folder and removes it afterwards, so the developer's checkout is never touched.
- **The command.** `isengard answer <ticket> <text>`. `<ticket>` takes the same ticket ids the records use. The text can also come from `--file <path>` or standard input, for long answers. `--no-resume` records the answer only. The command:
  - fails if the ticket has no branch or no open Question;
  - commits the answer and appends the answer record;
  - checks the project's live status, and if a session is running it stops there and says the next `isengard run` will pick the ticket up;
  - otherwise starts a session for that one ticket, with the usual preconditions (base branch checked out, clean). If those fail, the answer stays recorded and the command says what to fix.
- **Readiness.** For a ready ticket whose branch exists, readiness reads the ticket's status on that branch:
  - `needs-info`: skipped, "waiting for an answer";
  - `ready-for-agent` with an answered Question and no newer open one: ready to resume;
  - anything else: skipped, "awaiting review", as today.

  A ticket to resume is not given a new branch. Blockers are unchanged: only `done` on the base branch unblocks.
- **Resuming.** The ticket's last `asked` run record names the role and its agent session id. The pipeline restarts at that role. Isengard resumes the session (`resumeSession`) in a new sandbox on the existing branch. If the provider can't resume, no session id was captured, or Sandcastle's resume precheck fails, the same role starts fresh with the answer prompt, and the run record says `fresh` and the reason. The roles after it run as usual. A resumed run can ask again.
- **Records, schema version 4.**
  - Run records gain the `asked` outcome, an optional `question` number, and `start`: `new`, `resumed` (with the session id) or `fresh` (with the reason).
  - Ticket records gain the `asked` outcome with `question`: its number, its text and the role that asked.
  - A new `answer` record: ticket, question number, the answer's text, when, and whether a resume was started.

  A Question is open when there is an `asked` ticket record without a later `answer` record for the same ticket and number. Versions 1 to 3 stay valid to read.
- **Session summary.** "Draft pull requests opened" is replaced by "Questions asked", listing each ticket and the first line of its Question.
- **Palantír.**
  - `/state` gains each project's open Questions from the records: ticket, title, role, Question text, branch, and when it was asked.
  - Council marks a ticket with an open Question.
  - A project's Realm lists its open Questions.
  - Isengard's map shows how many Questions are open across projects.
  - Opening a Question shows it in full, with the Answer box.
  - A new `POST /answer` endpoint takes the project, the ticket, the text and whether to resume. It runs `node_modules/.bin/isengard answer` in the project folder, detached for a resume, and returns what Isengard printed before the resume started, or its error.
  - The server checks that the project is one it lists and that the ticket has an open Question, and passes the text as an argument or on standard input, never through a shell.
  - The server still listens on localhost only. Palantír writes nothing itself (ADR 0003).
- **Demo mode** generates an open Question, an answered one being resumed, and one answered without resuming.
- **Release.** Isengard 0.4.0 is published following `docs/releasing.md`. palantir upgrades in the release ticket. Project A and Project B each get a `ready-for-human` upgrade ticket. Tickets that are already `ready-for-human` with a draft pull request stay as they are.

## Testing Decisions

- Tests check behaviour through the highest entry point available, not internal functions.
- **Fixtures come from real output.** Test records, ticket files with Questions and answers, and agent output are copied from, or checked against, what a real 0.4.0 run writes, with the home folder replaced (`/home/dev`). A ticket that parses real files is not done until it has been run against real data.
- **Isengard**: tested through the top-level `run()` and the new `answer()` entry point, with a fake agent that supports resume, a fake publisher and a temporary `ISENGARD_HOME`, like `engine/test/run.test.ts`. The tests check:
  - a run that writes a Question ends `asked`, with the retro skipped, no pull request, the branch kept and the following roles not run;
  - `isengard run` skips a ticket with an open Question and resumes an answered one from the role that asked, in the same session;
  - a fresh start, with its reason, when the session can't be resumed;
  - `answer` commits on the branch without changing the checkout, refuses a ticket with no open Question, records only when a session is running or `--no-resume` is given, and keeps the answer when the preconditions fail;
  - a resumed run that asks again;
  - a pull request opens when the resumed pipeline finishes;
  - version 4 records and the session summary.
- **Palantír**: tested through `/state` and `POST /answer` with Node's built-in test runner, a temporary `PROJECTS_DIR` and a temporary `ISENGARD_HOME`. `POST /answer` is tested against a stub `isengard` in the project's `node_modules/.bin` that records its arguments. The tests check open Questions per project, answered ones dropping out, an unknown project or ticket refused, a missing Isengard explained, and version 3 records still read.
- **The page** has no automated tests. Council, Realms, Isengard's map and the Answer box are reviewed by eye, in demo mode and against a real project's data (Palantír on a spare port, `PORT=4399`).
- **End to end**, once: real Claude Code on a throwaway git repo with a ticket that can't be finished without a decision. Answer it from Palantír, and check that the same session continued and that a pull request opens with the Question and answer in the ticket file.
- Prior art: `engine/test/run.test.ts`, `engine/test/retro.test.ts`, `engine/test/e2e.test.ts`, and the `/state` tests in `test/`.

## Out of Scope

- Dismissing or cancelling a Question without answering it, and stopping a run (idea #15).
- Starting tickets automatically when they become ready (idea #16), or several at once (idea #17).
- Notifications about new Questions outside Palantír.
- A Question asked during a retro.
- Rebasing a waiting ticket branch on a newer base branch before resuming.
- Converting old `ready-for-human` tickets and their draft pull requests.

## Further Notes

- A Question's text may name project details. It lives only in the project's own repository and in Isengard's records on the developer's machine, never in this repository.
- `POST /answer` is Palantír's first endpoint that acts on a project. Everything it does goes through Isengard's own command, so the rules for changing a project stay the same whether an answer comes from a terminal or from Palantír.
