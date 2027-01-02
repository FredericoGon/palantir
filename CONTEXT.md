# Palantír and Isengard

Tools for running AI coding agents on a project's tickets and watching them work. Isengard runs the agents; Palantír is the window onto them.

## Products

**Isengard**:
The engine that picks ready tickets and runs roles on them, built on Sandcastle. Works on its own, without Palantír.
_Avoid_: orchestrator, runner

**Palantír**:
The visual interface onto Isengard's runs across projects, from which a human can also act on them.
_Avoid_: dashboard, viewer

## Work

**Idea**:
A line or short paragraph in a project's backlog, kept as a GitHub issue labelled `idea`, not yet grilled. Agents never run it. It becomes a feature once its spec is written.
_Avoid_: ticket, story

**Feature**:
A folder holding one spec and the tickets split from it. Its spec's status says where it stands: `ready-for-planner` when the spec is written and waits for a human to start the planner, `needs-info` when the planner asked a Question on the spec, and `planned` once its tickets are written.

**Spec checklist**:
What a spec must contain for the planner to split it into tickets without outside information. Flow 1 follows it when writing a spec, and lessons from the planner's retros can add to it.

**Ticket**:
One unit of work belonging to a feature, small enough for a single pull request.
_Avoid_: task, issue

**Ready ticket**:
A ticket marked ready for an agent whose blocking tickets are all done tickets.

**Base branch**:
The branch a project's finished work ends up on, such as `main`.
_Avoid_: real base, target branch

**Feature branch**:
A branch that collects one feature's spec, tickets and code, so that they reach the base branch together in one pull request. Each ticket still has its own ticket branch and its own pull request, into the feature branch. Not every project uses them.
_Avoid_: ticket branch (that holds one ticket's work), integration branch

**Final pull request**:
The one pull request that brings a finished feature branch to the base branch. The developer opens it, and whoever decides for the project merges it.
_Avoid_: feature pull request, release pull request

**Done ticket**:
A ticket marked done on the branch its pull request goes to, meaning that pull request has been merged. That is the feature branch when the feature has one, and the base branch otherwise.

**Awaiting review**:
A ticket marked done on its own unmerged ticket branch, with its pull request open for a human to review.
_Avoid_: closed, finished

**Fixed**:
How a fix ends when the fixer has dealt with every comment it was given, by changing the code or by explaining why no change was needed, and the check did not fail. The ticket is awaiting review again.
_Avoid_: look again (there, the human had already accepted the pull request), done

**Kept branch**:
Where a ticket stands when its last attempt failed or stopped without finishing after committing: its branch is kept, with no pull request. A retry starts it over, and its commits go to a failed-branch ref.
_Avoid_: awaiting review (there is no pull request to review)

**Look again**:
Where a ticket stands when the merger had to change code the human has not seen: its updated pull request is open, with a comment saying what was resolved and how, and it waits for the human to accept it once more.
_Avoid_: re-review, needs approval

**Check**:
The project's own check commands, listed under `check` in its Isengard config, that Isengard runs in the ticket's sandbox before it opens a pull request. A failing check gets one fix-up by the last role; if it still fails, the pull request opens as a draft and the ticket ends `check-failed`. Isengard also runs it when it brings an accepted branch up to date; if it still fails after the merger tried, nothing is pushed or merged.
_Avoid_: CI, gate (in prose), verify

**Check fix-up**:
The one extra run of the last role, resuming its session, that Isengard starts when the check fails.
_Avoid_: retry

**Analysis**:
The project's own commands, listed under `analysis` in its Isengard config, that send a change to the project's code analyzer. Isengard runs them after the check, in a sandbox with no agent, before it pushes a ticket's work, a fix or the merger's code, and before it opens or refreshes the final pull request. Agents never run it. Not every project has one.
_Avoid_: scan, quality gate, final check, check (that is the one agents run too)

**Analysis fix-up**:
An extra run of the last role, resuming its session, that Isengard starts when the analyzer refuses the change. A ticket or a fix gets at most two.
_Avoid_: retry, check fix-up (that one is for the check)

**Package cache**:
The packages a project's `setup` and check download, kept on the developer's machine so that each sandbox doesn't download them again. Isengard fills it from the base branch, with no agent. Each sandbox gets its own copy, and agents never change the original.
_Avoid_: cache (alone; providers also count cached tokens), shared cache

**Failed-branch ref**:
A local git ref under `refs/isengard/failed/` that keeps the commits of a ticket branch Isengard removed so the ticket could start over. Never pushed.
_Avoid_: backup branch

**Paused**:
Where a ticket or a plan stands when its branch already holds work and a limit kept the next role from starting or finishing. The work is kept, and the pipeline continues from that role, on the same provider, once the limit resets. A ticket whose first role never started isn't paused, only skipped.
_Avoid_: failed, waiting (a ticket waits for an answer to a Question)

## Agents

**Role**:
A job description an agent takes on for a run, such as implementer or reviewer: its instructions, model and tools. Roles belong to Isengard and are the same in every project; a project chooses which roles to use but does not rewrite them.
_Avoid_: agent type, character

**Role file**:
One role's description, kept as a Markdown file in Isengard: front matter with its default agent settings, then the same sections in the same order for every role (Purpose, Inputs, Steps, Must never, Done when, When to ask a Question). Each run records a short hash of the role file it ran with.
_Avoid_: prompt, persona

**Shared glossary**:
A glossary that several projects use, kept in a repo of its own. A project names it in its Isengard config, and every role can read it but never change it. Where it disagrees with the project's own `CONTEXT.md`, the project's file wins.
_Avoid_: glossary map (that is a project's pointer to it), mounted glossary

**Provider**:
The coding tool whose agents a run uses, such as Claude Code, Antigravity or Codex. A ticket or a plan stays on one provider from start to finish.
_Avoid_: engine, backend

**Primary provider**:
The first provider a project lists. The watch always uses it for new tickets, because nobody is asked about them.

**Reserve provider**:
A provider a project keeps for last: Isengard suggests it for a ticket or a plan, and takes it for the merger, only when none of the project's other providers can run. A human can still choose it for any of them. The primary provider can also be a reserve provider; the watch then still uses it.
_Avoid_: fallback provider (Isengard never switches provider by itself)

**Limit**:
One cap a provider sets on how much can be used over a period, such as five hours or a week, with a time when it resets. A provider can have separate limits for different groups of models.

**Quota**:
What is left on all of a provider's limits. It can be unknown, and an unknown quota never stops a run.

**Model group**:
The models of one provider that share the same limits. Antigravity has two: Gemini models, and Claude and GPT models.

**Second model**:
The model from Antigravity's other model group that a role runs on when the quota of its usual model is low or used up. The provider stays the same.
_Avoid_: fallback model, backup model

**Planner**:
The role that splits a spec into tickets, from the spec and the codebase alone. Only a human starts it, one spec at a time, and its tickets reach the base branch only through a pull request the human merges.

**Fixer**:
The role that addresses a human's review comments, and their note if they gave one, on a ticket's open pull request, on the same ticket branch. Only a human starts it, one ticket at a time. The human reviews the pull request again afterwards.

**Note**:
What a human types when starting the fixer, on top of or instead of comments on the pull request. It holds for that one fix, stays on the human's own machine and is never quoted in public.
_Avoid_: comment (a comment is on the pull request), instruction

**Merger**:
The role that solves what stops an accepted pull request from merging: a conflict with the feature branch, or the base branch when the feature has none, or a check that broke when the two came together. Isengard brings the branch up to date and runs the check itself, and starts the merger only when one of those fails. In a project with no check, the merger runs whenever the branch is behind. Only a human starts a merge, by accepting one ticket's pull request. When the merger had to change code the human has not seen, the human looks again and accepts once more.

**Reviewer's report**:
What the reviewer says about a ticket when it finishes: whether the work is ready for the human or what to look at first, and how each acceptance criterion was checked or why it wasn't. Isengard puts it at the top of the pull request. It covers the code as it was at one commit, and it only informs: it never makes a pull request a draft or stops a merge.
_Avoid_: retro (that looks at how the work went), check (that is the project's own commands), final check

**Reviewer rework rate**:
The share of comparable finished tickets where the reviewer committed a change.

**Typical reviewer correction size**:
How many lines the reviewer typically changes on comparable finished tickets where it committed a change.

**Private detail**:
Something that must not be published with a project: a password or key in any project, and in a public one also a person's name, another project's name or a detail of somebody's work. The reviewer looks for them before anything is pushed and asks a Question when it finds one, without repeating it.
_Avoid_: secret (that is only a password or key), leak

**Retro**:
The last step of every run: the role looks back at its own work, both what went wrong and how efficiently it got there, and works out why each failed command failed, to find what should change so future runs go better. Every role does its own retro; there is no separate retro role.
_Avoid_: postmortem, review (a review checks the code; a retro checks how the work went)

**Lesson**:
Something a retro found that should change how future runs go.

**Lesson inbox**:
The place on a human's own machine where role lessons and glossary suggestions wait to be reviewed. Never part of a project's repo.

**Session lesson**:
A lesson from a human's own working session with an agent, outside Isengard. It waits in a folder of its own on that human's machine, apart from the lesson inbox.

**Lesson review**:
A step a human starts that gathers role lessons from the lesson inbox, rewords them generically and proposes changes to Isengard's role descriptions, one for each clear pattern, for the human to approve. It also lists the glossary suggestions, and changes no glossary.

**Project lesson**:
A lesson that only holds for one project, such as a quirk of its build. The retro writes it into the project's own guidance on the ticket branch, so it is reviewed in the ticket's pull request. When the ticket limits which files may change, the retro only reports it, and it goes to the lesson inbox instead. A project that sets `projectLessons` to `inbox` keeps retros out of its files: they only report project lessons, and every one goes to the lesson inbox.

**Role lesson**:
A lesson that holds for a role in any project, including that the role's description should say more about something. It goes to the lesson inbox, and a lesson review may turn it into a change to that role's description.

**Glossary suggestion**:
A change a role proposes to the shared glossary, such as a missing term or one that disagrees with the project's own `CONTEXT.md`. It names the term, the proposed wording and why. It always goes to the lesson inbox, and only the developer applies it.
_Avoid_: project lesson (that one can be written into the project)

**Setup issue**:
Something a retro found that only a human can fix, on their machine or in the project's Isengard setup, such as a missing tool, a credential or sandbox access. It is not a lesson: it waits on the human's own machine until they deal with it, and is never part of a project's repo.

**Run**:
One execution of one role on one ticket, in its own sandbox.

**Activity**:
What an agent says and does during a run, in order, as it happens.
_Avoid_: log (that is only the file Sandcastle writes)

**Pipeline**:
The ordered roles a ticket goes through, such as implementer then reviewer.

**Run record**:
Isengard's account of one run: what ran, on which ticket, with which model, how it ended, why it failed if it did, and how many tokens it used.
_Avoid_: log

**Ticket record**:
Isengard's account of how a ticket's pipeline ended in a session: its outcome and its pull request, if one was opened. Written once the pipeline ends, after the ticket's run records.

**Session**:
One stretch of Isengard working in a project, from start to end: an `isengard run` with the ready tickets it found, the ones it skipped and why, and the tickets it works through in turn; or the planning of one feature, or the fixing or merging of one pull request. A project has at most one session at a time.

**Claim**:
A session's or a watch's hold on its project, taken before it does anything else and given up when it ends, so that no other can start meanwhile. A watch holds one claim for as long as it is alive, and its sessions work under it. A claim is stale when the process that took it is gone; the next session or watch takes it over.
_Avoid_: lock, reservation

**Watch**:
A long-running `isengard watch` in one project that fetches the remote every few minutes and runs each ticket that has become ready, one at a time, as ordinary sessions. It works from its own checkout of the remote base branch, or of one feature branch, never the developer's. It continues a paused ticket once the limit resets, and retries a ticket whose first role ran into a limit once. Any other ticket whose last attempt failed, committed nothing or stopped it leaves alone until the ticket changes on the remote or a human runs `isengard retry`. It starts at most a set number of tickets a day.
_Avoid_: daemon, auto-run

**Live status**:
Isengard's account of a session while it runs: which ticket and role are at work, what's queued and what was skipped. It's kept up to date during the session and replaced each time, unlike records, which are only ever appended.
_Avoid_: heartbeat, state file

**Question**:
What an agent writes into its ticket when it stops because only a human can unblock it: a decision, a contradiction, or something to fix such as a missing credential. Any role can ask. Asking ends the run and leaves the ticket waiting for an answer, with no pull request opened.
_Avoid_: escalation, blocker

**Answer**:
A human's reply to a Question, given through Isengard and written under the Question in the ticket. Once there is an answer, Isengard continues the ticket's pipeline from the role that asked, in a new run that resumes the asking run's agent session where it can.

**Follow-up chat**:
A conversation a human opens with the agent of a finished run, to ask it why it did what it did. It works on a copy, so nothing said in it reaches Isengard's later runs, and the agent can read files but change nothing.
_Avoid_: Question (that is an agent asking a human), resume (that continues the original), session

## Interface

**Place**:
The Middle-earth map a project is shown on in Palantír. Isengard is not a place: its map shows Isengard itself.
_Avoid_: realm, location

**What's next**:
The view in Palantír for choosing what to pick up now: lessons to review, ideas to grill and loose ends, by project. It never repeats the tickets and plans shown in the other views; it only says how many of them wait for the human.
_Avoid_: backlog (the ideas are only one part), dashboard, to-do list

**Loose end**:
Something left open in a project that no ticket or plan in the other views covers: a pull request, an open issue that isn't an idea, or work not yet on GitHub. In a project without Isengard, its unfinished tickets are loose ends too.
