# Spec: One session at a time in a project

**Status:** ready-for-agent

Idea #114. The decision behind it is ADR 0013 (a session claims its project). It builds on ADR 0003 (Isengard is the only writer), ADR 0005 (live status), ADR 0007 (Questions), ADR 0008 (the watch) and ADR 0009 (Palantír's actions), and uses the terms Session, Claim, Watch and Live status in `CONTEXT.md`.

## Problem Statement

A developer can start a second `isengard run` while a session is at work in the same project. Nothing stops them, and it does real damage:

- Both sessions can work on the same ticket. Each works out its ready tickets once, at the start, so the second takes a ticket the first still has queued.
- The session that ends first removes the worktree under the other's agent.
- The two overwrite each other's live status, so Palantír can show the project as idle while agents are working, and `isengard stop` can signal the wrong session.

`isengard plan`, `merge`, `watch` and `answer` do look for a running session, but only once, before they write their own status. A second session can start in between. For `isengard run` that gap can last minutes, while it waits for the developer to choose a provider.

## Solution

A project has at most one session or watch at a time. Each claims the project before it does anything else and gives the claim up when it ends. Any other command that would start one refuses, starts nothing and says who holds the project.

A claim left by a crash never needs clearing by hand: the next command sees that the process is gone, says so in one line and carries on.

## What was checked

Checked on 2026-12-14 with Isengard 0.13.0 and fake agents, in a throwaway project with two ready tickets. Session B was started 3 seconds after session A.

- B skipped ticket 01, at work in A, as "already exists, awaiting review", and took ticket 02. A then started ticket 02 as well, on the same branch and in the same worktree.
- B finished ticket 02 and removed the worktree. A's agent failed because its working directory no longer existed. Ticket 02 ended with an open pull request from B and a later `failed` record from A.
- The live status switched between the two sessions and read `ended` while A was still working.

This corrects idea #114, which says a second run does no harm to the ticket.

## User Stories

1. As a developer, I want `isengard run` to refuse while a session is running in the project, so that two agents never work on the same branch.
2. As a developer, I want this to hold even when two commands start at the same moment, so that a double click in Palantír can't cause an overlap.
3. As a developer, I want the project held from the moment my run starts, so that I'm not refused after I've chosen a provider.
4. As a developer, I want the refusal to name the process, the command, when it started and the ticket at work, so that I know whether to wait or stop it.
5. As a developer, I want the refusal to say when a run hasn't started a ticket yet, so that I can find the terminal where it's waiting for me.
6. As a developer, I want `isengard stop` to end a run that is waiting for a provider choice, so that a forgotten terminal doesn't block the project.
7. As a developer, I want the next command to work after a crash or a reboot without clearing anything by hand.
8. As a developer, I want to be told when the last session didn't end properly, so that I know to look at what it left.
9. As a developer, I want a paused session or a sleeping computer to keep its hold on the project, so that nothing overtakes it and then runs beside it.
10. As a developer, I want `isengard run --dry-run` to refuse during a session, so that I don't read a misleading list.
11. As a developer, I want a dry run never to hold the project, so that a preview can't block real work.
12. As a developer, I want to answer a ticket's Question during a session, so that my answer is recorded and the ticket is resumed later.
13. As a developer, I want an answer on a spec refused during a session, as today, because nothing would resume the plan later.
14. As a developer running a watch, I want it to hold the project between checks too, so that nothing starts just before the next check.
15. As a developer running a watch, I want its own sessions and resumed merges to work as they do today.
16. As a developer, I want `isengard tickets`, `quota`, `retry` and `stop` to work at any time.
17. As a Palantír user, I want Run, Plan, Merge and Start watch to show Isengard's refusal, as they do for other refusals.

## Implementation Decisions

### The claim

- **What it is.** One file in the project's Isengard folder, separate from the live status. It holds a schema version, the process id, when that process started, the command (`run`, `plan`, `merge`, `watch` or `answer`) and when the claim was taken. It holds no paths, hostnames or user names.
- **Taking it is atomic.** The file appears complete or not at all, and only if none was there, so of two commands exactly one gets the claim. It is never rewritten.
- **Giving it up.** The claim is removed when the session or watch ends: normally, with an error, after a refusal, or on Ctrl-C, including when something ends the process at once. A process removes only its own claim.
- **Stale claims.** A claim is stale when its process is gone, or when the process with that id started at a different time than the claim says. A process that exists but belongs to another user is not gone. If the start time can't be read, a process with that id counts as the holder. A claim that can't be read is stale, because a claim is never left half written.
- **The process start time.** It must give the same answer for the same process every time it is read, whatever the locale, time zone or later changes to the clock, on Linux and macOS.
- **Taking over.** The next command that claims replaces a stale claim and prints one line: `The last session (pid <n>, isengard <command>) ended without finishing; carrying on.` When several commands find the same stale claim, exactly one gets the project. Deleting the file and creating a new one is not enough: a slower command could delete the winner's new claim.
- **The age of the live status plays no part.** A session that has been silent for hours keeps its claim while its process exists.

### Who claims

| Command | Claims | While another holds the project |
| --- | --- | --- |
| `run` | yes | refuses |
| `run --dry-run` | no | refuses |
| `plan`, `merge`, `watch` | yes | refuses |
| `answer` on a ticket | for the resume | records the answer, starts nothing |
| `answer` on a spec | for the resume | refuses, writing nothing |
| `answer --no-resume` | no | records the answer |
| `tickets`, `quota`, `retry`, `stop`, `login` | no | work as usual |

- **When.** A command claims after checking its arguments and reading the configuration, and before it works out readiness, fetches, asks for a provider or looks up a pull request. So a project that is busy is the first reason a command gives, ahead of one like "not ready", which could be misleading during a session.
- **`answer`.** It checks that there is an open Question first, and claims before it commits the answer, so that whether it will resume is settled before the answer is recorded.
- **Work under a claim.** A watch's sessions, a merge that a run or a watch resumes, and the session `answer` starts all work under the claim already held. The holder passes it to them. A matching process id is never taken as permission, so a second, separate start in the same process is refused.
- **A watch** holds one claim from start to stop, between checks included.
- **A dry run** only looks. It refuses when the claim is live. It ignores a stale claim, without removing it or printing the takeover line.

### What the developer sees

- **A session holds the project:** ``A session is running in this project (pid <n>, isengard <command>, since <time>, <what>). Wait for it or run `isengard stop`.`` `<what>` is `working on <ticket>`, read from the live status when that status belongs to the holder, and otherwise `no ticket started yet`.
- **A watch holds the project:** ``A watch is running in this project (pid <n>, since <time>). Stop it with `isengard stop` first.``
- `<time>` is the local date and time. Refusals exit 1, as today.
- **`answer` on a ticket** keeps today's two lines: the watch will resume the ticket at its next check, or the next `isengard run` will pick it up.
- **`isengard stop`** finds its target from the claim. A run that hasn't started a ticket ends at the first signal, starts nothing and gives up its claim. Ctrl-C at the provider question does the same. From the first ticket on, stopping works as today.

### What changes around it

- Whether a project is busy, or has a watch alive, comes from the claim everywhere in Isengard, including in `isengard tickets`. The live status still says what the session is doing, and its format doesn't change.
- Palantír doesn't change. It doesn't read the claim, and shows a refusal as it shows any other.
- The claim's rules go in the engine's `core` layer, with the file and the process checks behind ports in `adapters`, as the hexagonal page of the coding standards describes. Existing modules stay where they are.
- The engine README describes the claim, the refusals, what happens after a crash, and stopping a waiting run. Its passages that say a running session is found in `status.json` are corrected.
- It ships with the next Isengard release; it doesn't get one of its own.

## Testing Decisions

- **The main seam is the commands**, called as the existing tests call them: a throwaway git repo, fake agents and a fake publisher. Tests check what a developer can see: what is refused and with which words, which tickets ran, and whether the project is free afterwards.
- **Real processes where they matter.** Several processes claim at the same moment, both with no claim and over the same stale one, and exactly one wins each time. Another test kills a holder and checks that the next command takes over. `isengard stop`'s tests already use a child process.
- **The staleness rules** are tested in `core` with a fake process check: gone, same id with another start time, owned by another user, start time unknown, unreadable claim. The real adapter is checked against this process and an ended child.
- **The overlap from "What was checked"** becomes a test: with two ready tickets and a session at work on the first, a second `isengard run` is refused, and each ticket runs once.
- Existing tests that fake a running session by writing the live status are changed to hold a claim.

## Out of Scope

- Running several tickets at once.
- Showing in Palantír that a run is waiting for a provider choice.
- Sessions in two checkouts of the same repo, or on two machines. A claim covers one project folder, as the live status does.
- A session started by an older Isengard, which takes no claim. Upgrade a project while nothing is running in it.
- Repairing what a crashed session left, such as its branch or worktree.
- A command that clears a claim by hand.
