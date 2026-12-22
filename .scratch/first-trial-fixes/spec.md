# Spec: five small fixes from a first trial on a new project

**Status:** ready-for-planner

It builds on ADR 0002 (roles belong to Isengard), ADR 0006 (retros), ADR 0007 (Questions), ADR 0008 (the watch) and ADR 0016 (the check). It uses the terms Question, Answer, Check, Check fix-up, Retro, Project lesson, Setup issue, Lesson inbox and Watch in `CONTEXT.md`.

## Problem Statement

A developer ran Isengard for the first time on a project with its own conventions, in a Docker sandbox. The tickets got done, but five things cost extra runs or cleanup by hand:

1. **Status after an answer.** The implementer finished a ticket after an answered Question, but its status never became `done`. No pull request opened, and a second run was needed.
2. **Ticket keys.** The project starts every commit and pull request title with a ticket key, such as `PRJ-123: `. None of the 3 pull request titles had it, and 8 of 9 commits missed it.
3. **Project lessons.** Two of three pull requests carried an unrequested edit to the project's guidance file, written by a retro. The developer removed both by hand.
4. **Pull request text.** A reviewer could not tell which checks had run, or whether they were the project's CI.
5. **Docker setup.** A stopped Docker engine, a missing image and a missing token each surfaced late, with an unclear message.

## Solution

1. Agents are told that Isengard changed the status line when the answer was recorded, and to set it to `done` whatever it says.
2. A project can set `ticketKey`. Pull request titles then start with the key, and agents are told to start their commit messages with it.
3. A project can set `projectLessons` to `inbox`. Retros then leave the project's files alone, and project lessons go to the lesson inbox.
4. A pull request lists the check commands and their results, and says they are not the project's CI.
5. With the Docker sandbox, Isengard checks the engine, the image and the token before it starts anything.

A project that sets neither new key keeps today's titles, commits and lessons.

## User Stories

1. As a developer, I answer a Question and get a pull request from the run that follows, without a second run.
2. As a developer whose project uses ticket keys, I set the key's pattern once, and every pull request title starts with the key.
3. As a developer, I see a warning when an agent's commit misses the key, so I can fix it before merging.
4. As a developer, I can keep retros from editing my project's guidance, and still read their lessons in my lesson inbox.
5. As a reviewer, I can see in the pull request which commands passed in the sandbox, and that CI is separate.
6. As a developer, when Docker isn't ready, I am told what is missing and how to fix it before any tokens are spent.

## Implementation Decisions

### 1. Status after an answered Question

- **Cause:** recording an answer sets the status from `needs-info` back to `ready-for-agent` (`withAnswer` in `engine/src/tickets.ts`). The resumed agent still remembers `needs-info`. In the trial it replaced that exact text, which matched nothing.
- `buildAnswerPrompt` in `engine/src/roles.ts` says that Isengard changed the status line, names the value it has now, and tells the agent to set the final status whatever the current value is, then read the line back. The plan version says the same about the spec's status and `planned`.
- `engine/roles/implementer.md`, "Done when", says the same in general: set the line whatever its current value, then check it.
- Isengard still never sets `done` itself. That stays the agent's statement that the work is finished.

### 2. Ticket keys

- **New optional key `ticketKey`** in `.isengard/config.json`: a regular expression, as a non-empty string, for example `"PRJ-\\d+"`. An invalid expression, or one that matches empty text, is refused when the config loads.
- **Where the key comes from:** the first match in the feature's folder name, ignoring case and written in capitals. The feature `prj-123-export` gives `PRJ-123`.
- **Pull request titles:** `<key>: <ticket title>`, for example `PRJ-123: 01: Export as CSV`. The key replaces the feature name. This covers the normal and the `check-failed` pull request. A plan's title becomes `<key>: <feature>: tickets`.
- **Commit messages:** when there is a key, the Context part of every role's prompt says to start every commit message on the branch with `<key>: `, retro commits included. The implementer's and planner's role files say that this prefix comes before the title they already ask for.
- **Isengard's own commit** that records an answer gets the prefix too.
- **Warning:** after each role and its retro, Isengard prints one warning naming the new commits that miss the prefix. Merge commits don't count. It never changes a commit or the ticket's outcome.
- **No match:** when the pattern doesn't match the feature name, titles and prompts stay as they are today, and Isengard prints one warning for the ticket.

### 3. Project lessons

- **New optional key `projectLessons`:** `"commit"` (the default, today's behaviour) or `"inbox"`.
- With `inbox`, the retro prompt ends with an extra instruction: do not edit or commit any project file, and only report project lessons. Every reported project lesson goes to the lesson inbox.
- This holds for every retro: pipeline roles, check fix-ups, the planner, the merger and the fixer.
- If a retro commits anyway, its lessons still go to the inbox and Isengard warns that the branch holds a retro commit. It doesn't remove the commit.
- **For every project,** `engine/roles/shared/retro.md` says that a problem caused by the sandbox is a `setup-issue`, not a `project-lesson`. Examples: a stale build file, a container limit, or cut-off output. It also says to report a cause nobody confirmed as a guess.
- `CONTEXT.md`: the Project lesson entry mentions the setting.

### 4. Check results in the pull request

- When the ticket has a check record, the pull request body gains a short list with each command of the last attempt and its result: passed, failed or timed out. It says when the check passed only after a fix-up.
- One sentence says that these commands ran in Isengard's sandbox before the pull request opened, and are not the project's CI.
- The `check-failed` body uses the same list in place of its list of failing commands. It keeps its explanation and its pointer to the local ticket record.
- Command output never goes in the body (ADR 0016).
- Without a `check`, and for plans, the body doesn't change.

### 5. Docker checks before a run

- **When:** only with `"sandbox": "docker"`, once an agent is about to start and before any branch is cut or token spent. It covers `run`, `answer`, `plan`, `merge`, `fix` and `watch`. A dry run, or a run with nothing to do, skips it.
- **What, in this order,** stopping at the first problem:
  1. **The engine answers.** Otherwise the message says to start Docker.
  2. **The image exists.** Its name is the one Sandcastle uses (`defaultImageName`, exported by its Docker module). Otherwise the message gives the build command from `docs/agents/docker-sandbox.md`, with the real image name filled in.
  3. **The image was built for this user.** A different user ID gives the same build command.
  4. **A Claude Code token is set,** when the provider is `claude-code`. `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY` must have a value by Sandcastle's own rule: the name is in `.sandcastle/.env`, with a value there or, when empty there, in the environment. The message names the file and the variables, never a value.
- Each Docker command has a 10-second timeout, and a timeout counts as the engine not answering.
- **`run`, `plan`, `merge` and `fix`** stop with the message. No ticket is marked failed and no run record is written.
- **`answer`** still records the answer, then says why nothing started, as it does today when the wrong branch is checked out.
- **`watch`** keeps running, starts nothing, prints the message and tries again at its next check. The tickets don't count as attempted.
- The checks look only at what is there. Whether the token still works is not tested.

### Where the code goes

`runTicket` in `engine/src/session.ts` is already over the project's complexity limits. New logic goes in small modules under `engine/src/core` (titles, key, pull request text) and `engine/src/adapters` (Docker), called from there.

### Documentation

- `engine/README.md`: both new keys, the pull request list and the Docker checks.
- `docs/agents/docker-sandbox.md`: what Isengard now checks by itself.

## Testing Decisions

The main seam is the commands, as in the existing engine tests: a throwaway git repo, fake agents and a fake publisher. Nothing needs a real Docker engine; the Docker commands go through a runner that tests replace.

- **Status:** a resumed run's prompt names the current status and the final one, for a ticket and for a spec.
- **Key:** titles for a normal, a `check-failed` and a plan pull request; the prefix in the prompts and in the answer commit; a commit without it (warning, same outcome); no match (today's title and a warning); no `ticketKey` (titles and prompts unchanged); an invalid pattern.
- **Lessons:** with `inbox`, a lesson reaches the inbox and the prompt forbids edits, for a pipeline role, the merger and the fixer; a retro that commits anyway; the default is unchanged; an unknown value is refused.
- **Pull request text:** passed, fixed, failed, timed out, no `check`, and no output in any of them.
- **Docker:** each of the four problems, each naming its fix; no token value in any message; no agent started, no branch cut and no run record; `answer` keeps the answer; a watch starts the ticket at the next check once Docker is ready; other sandboxes run no Docker command.
- **By hand, before the release:** one run with Docker stopped, one with the image missing, and one that works.

## Out of Scope

- A free-form title template. `<key>: <title>` covers the known case.
- Rewriting commits that miss the key, or failing a ticket over them.
- Isengard setting `done` itself, or asking the agent again.
- Project-specific commands before a run. `setup` already runs in the sandbox before any agent and stops at the first failure.
- Showing CI results in Palantír or linking to them. `isengard merge` already refuses while checks are pending or failed.
- The same checks for Podman and the other sandboxes.
- One pull request for a whole feature. It needs its own discussion and decision record.
- A clean build folder for the check. The cause of the trial's corrupt build file is not known yet.
- A step-by-step guide to a first run, which is better written once these checks exist.

## Release and Upgrades

Ships in the next minor version of Isengard. The release notes name the two new keys, the Docker checks and the new pull request text. No existing project needs a config change, and this repo keeps `projectLessons` at `commit`, because `docs/agents/lessons.md` relies on it.
