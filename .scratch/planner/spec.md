# Spec: Planner

**Status:** ready-for-agent

Idea #20, second of its two features (role files was the first). Decisions behind it: ADR 0010 (roles are files, only a human starts the planner, tickets arrive through a pull request), ADR 0002 (roles belong to Isengard), ADR 0006 (every role does its own retro), ADR 0007 (Questions and answers), ADR 0009 (Palantír's actions are Isengard commands), and the terms Feature, Spec checklist, Planner, Question and Answer in `CONTEXT.md`.

## Problem Statement

Splitting a spec into tickets is the last step of Flow 1, done interactively with the developer. It is the part of Flow 1 that costs the most tokens while the developer is at the keyboard, and it counts against the same usage limit as the rest of their day. The developer wants that work to run when they choose, for example overnight, like implementation already does.

Isengard can't do it today: it only finds tickets, and has no role that writes them. Nothing says what a spec must contain to be split without the developer in the room, so a planner working alone would have to guess where a spec is thin.

## Solution

Isengard gains a third role, the planner, which splits one spec into tickets from the spec and the codebase alone. A spec whose status is `ready-for-planner` waits until the developer starts the planner for it by name, with `isengard plan <feature>` or Palantír's Plan button. Nothing else ever plans: `isengard run` and the watch only take tickets.

The planner writes the ticket files and sets the spec to `planned` on a plan branch. A reviewer run then checks the split, and Isengard opens a pull request with the tickets. They reach the base branch only when the developer merges it, and nothing runs on them until the developer clicks Run or starts a watch.

When the spec isn't enough to split, the planner asks a Question on the spec instead of guessing. The developer answers it as they answer a ticket's Question, and the planner continues. The answer stays in the spec. The planner's retro records what was missing as a role lesson, and a spec checklist shipped with Isengard says what a spec must contain, so Flow 1 can write specs that don't need Questions.

The change ships as Isengard 0.8.0. Palantír, Project A and Project B upgrade to it, and each project plans one small spec with it as its trial.

## User Stories

### Starting the planner

1. As a developer, I want to mark a spec `ready-for-planner` when I've written it, so that Isengard knows it's waiting to be split.
2. As a developer, I want `isengard tickets` and Palantír to list specs waiting to be planned, so that I see what I can start.
3. As a developer, I want to start the planner for one spec by name (`isengard plan <feature>`), so that I decide when its tokens are spent.
4. As a developer, I want a Plan button in Palantír on each spec waiting to be planned, so that I can start it without a terminal.
5. As a developer, I want `isengard run` and the watch never to plan, so that nothing starts on a spec without my choice.
6. As a developer, I want `isengard plan` to refuse, saying why, when the spec isn't `ready-for-planner`, already has tickets, already has a plan branch, or a session is running in the project, so that I don't plan the same spec twice or clash with another session.
7. As a developer, I want a planning session to show in Palantír and stop with `isengard stop` like any other session, so that I can watch and end it the same way.

### What the planner does

8. As a developer, I want the planner to work only from the spec, the codebase and the ticket rules in its role file, so that a plan doesn't depend on anything on my machine.
9. As a developer, I want tickets in the format the other roles already read (title, **What to build**, **Blocked by**, **Status** `ready-for-agent`, an acceptance checklist), numbered in order with blockers within the feature, so that implementers can take them as they are.
10. As a developer, I want each ticket to be a thin tracer bullet that ends in one reviewable pull request, so that every PR stays small.
11. As a developer, I want the planner to follow the project's own `docs/agents/issue-tracker.md` where it differs from the default rules, so that a project's conventions win.
12. As a developer, I want the planner to mark a ticket `ready-for-human` when only a human can do it (a release, work in another repository), so that agents never pick it up.
13. As a developer, I want the planner to set the spec's status to `planned` in the same commit as the tickets, so that the spec says where it stands once merged.
14. As a developer, I want the planner to run on Opus with medium effort by default, so that the split gets the judgement it needs, and my project's `agents` settings to still override it.

### Checking and delivering the plan

15. As a developer, I want a reviewer run to check the split before the pull request opens (every user story covered by a ticket, blockers that make sense, each ticket small enough, the format right), so that a bad split is caught before I read it.
16. As a developer, I want the tickets delivered in a pull request titled `<feature>: tickets`, so that I review and merge them like any other change.
17. As a developer, I want the plan's runs to have run records, role hashes and retros like a ticket's, so that planning shows up in the same history and teaches the same way.

### When the spec isn't enough

18. As a developer, I want the planner to ask a Question on the spec instead of guessing, with the spec set to `needs-info`, so that I fill the gap rather than review a guessed plan.
19. As a developer, I want to answer it with `isengard answer <feature>` or from Palantír, as I answer a ticket's Question, so that there is one way to answer.
20. As a developer, I want the answer written into the spec and the planner to continue from it, so that the spec ends up complete.
21. As a developer, I want the planner's retro to record what the spec was missing as a role lesson, so that a lesson review can grow the spec checklist.
22. As a developer, I want a spec checklist shipped with Isengard that says what a spec must contain to be planned, so that Flow 1 can write specs that need no Questions.

### Release

23. As a developer, I want the change released as Isengard 0.8.0 after one real plan on a throwaway project, so that each project picks it up only when I upgrade it.
24. As a developer, I want Palantír, Project A and Project B upgraded to 0.8.0, each planning one small spec as its trial.

## Implementation Decisions

- **The planner role file.** `engine/roles/planner.md` in the shape of ADR 0010: front matter `provider: claude-code`, `model: opus`, `effort: medium`, then the six sections, with `## When to ask a Question` as `{{include question}}`. Its Steps carry the ticket rules in plain words: read the spec, `CONTEXT.md`, the ADRs it names and the code it touches; split into tracer-bullet tickets, each one pull request; the ticket format and numbering (`issues/<NN>-<slug>.md`, two digits from `01`); `Blocked by` names only earlier tickets of the same feature, or `None (can start immediately)`; `ready-for-human` for work only a human can do; the spec's status set to `planned`; one commit. It reads the project's `docs/agents/issue-tracker.md` where one exists, and it wins where it differs. Its Must never: write or change code, change the spec beyond its status line and `## Questions`, read anything outside the project, or guess where the spec is silent.
- **The spec checklist.** `engine/roles/shared/spec-checklist.md`, included by the planner (so its text counts in the planner's role hash) and shipped in the package, where Flow 1 can read it in any project at `node_modules/@fredericogon/isengard/roles/shared/spec-checklist.md`. It starts from what the specs that worked had: a problem statement, the solution, numbered user stories, implementation decisions naming the files, modules, formats and commands that change, testing decisions with their entry points and fixtures, what's out of scope, and the release and upgrades when there are any. The planner checks a spec against it before splitting, and asks a Question for anything missing that the split depends on.
- **Reviewing a plan.** The reviewer role file gains a `### Reviewing a plan` subsection in `## Steps`: when its input is a plan rather than a ticket, it checks that every user story is covered by at least one ticket, that the blockers form no cycle and name only earlier tickets, that each ticket is small enough for one pull request, that each ticket's acceptance criteria are checkable, and that the files follow the format. It fixes what it can on the plan branch, as it does for a ticket, or asks a Question on the spec.
- **Spec statuses.** A spec's `Status:` line takes `ready-for-planner`, `needs-info` or `planned`, alongside the existing values. A spec is ready to plan when its status is `ready-for-planner` and its feature folder has no `issues/` folder.
- **`isengard plan <feature>`.** A new command that runs one planning session for one feature: the pipeline `["planner", "reviewer"]`, on the branch `sandcastle/<feature>/plan`, in a Sandcastle worktree like a ticket's. It refuses with the reason when the spec isn't ready to plan, the plan branch already exists, or a session is running in the project. It writes live status as a session does, so `isengard stop` (and `--now`) work on it. `isengard run` and `isengard watch` never pick up specs.
- **Records.** A plan's runs and its outcome are written like a ticket's, with `ticket` set to `<feature>/plan` and the role's `roleHash`. Run records keep schema version 6; `<feature>/plan` is a new form of ticket id that readers must accept. `isengard retry <feature>/plan` clears a failed or stopped plan as it does a ticket.
- **The pull request.** When the pipeline ends with commits and no open Question, Isengard opens the pull request with the existing publisher: title `<feature>: tickets`, a body listing the tickets with their blockers, and the usual attribution. No draft.
- **Questions on a spec.** The planner (or the reviewer) asks by setting the spec's status to `needs-info` and adding `### Question <n>` under `## Questions` at the end of `spec.md`, committed on the plan branch, exactly as a ticket's Question. `isengard answer <feature>` (no ticket number) finds the open Question on the plan branch, writes the answer under it, sets the spec back to `ready-for-planner`, and continues the pipeline from the role that asked, resuming its agent session where it can, as for tickets. The existing Question and answer functions in `engine/src/tickets.ts` are reused for spec files.
- **`isengard tickets`.** Each feature gains `specStatus` (the spec's status line) and `plan`: `ready` (ready to plan), `waiting-for-answer`, `answered`, `awaiting-review` (plan branch with an open pull request), `planned`, or `null` when the spec isn't waiting to be planned. The JSON's `schemaVersion` goes to 2. The text output lists specs waiting to be planned in their own group at the top.
- **Palantír.**
  - Reads `isengard tickets --json` version 2, and still reads version 1.
  - Shows a feature waiting to be planned with a Plan button, which posts the new action `plan` (`POST /action`, needs Isengard 0.8.0, run detached like `run-ticket`, confirmed first like the other actions). It refuses the action for a feature not ready to plan.
  - Shows a spec's open Question with the same Answer box as a ticket's; `POST /answer` accepts a feature name in place of a ticket.
  - Shows plan runs under their feature, labelled "plan", with the planner's character, in Council and Realms.
- **README.** The engine README documents `isengard plan`, the spec statuses, the plan branch and pull request, Questions on a spec, the spec checklist, and the `tickets` JSON version 2.

## Testing Decisions

- Tests check behaviour through the highest entry point available, not internal functions.
- **Isengard**, with the fake agents and local bare remotes the existing session tests use:
  - The planner role file loads and passes the shape check; its default settings are Opus and medium effort, and a project's `agents` settings win.
  - `isengard plan <feature>` refuses for each case in user story 6, with the reason.
  - A plan session with a fake planner that writes tickets ends in a pull request titled `<feature>: tickets` from `sandcastle/<feature>/plan`, with run records for the planner and the reviewer under `<feature>/plan`.
  - A fake planner that asks a Question leaves the spec `needs-info` on the plan branch with no pull request; `isengard answer <feature>` writes the answer, sets the spec back to `ready-for-planner`, and continues from the planner.
  - `isengard run` and the watch leave a `ready-for-planner` spec alone.
  - `isengard tickets --json` reports each `plan` state, and version 2.
  - `isengard stop` ends a plan session, and `isengard retry <feature>/plan` clears it.
  - The package test finds `roles/planner.md` and `roles/shared/spec-checklist.md` in the packed tarball.
- **Palantír**, with Node's built-in test runner and fixtures copied from real output of the engine built from `main` after the engine tickets (home folder replaced by `/home/dev`):
  - `/tickets` returns version 2 features with their plan state, and version 1 still reads.
  - `POST /action` with `plan` starts the project's Isengard with `plan <feature>`, and refuses a feature not ready to plan or an Isengard older than 0.8.0.
  - `POST /answer` with a feature answers a spec's Question.
  - `/state` shows plan runs under their feature.
- **The planner's wording** is checked by one real plan of a small spec on a throwaway project before release, reviewed by a human for the split's quality.
- **The page** is checked by eye for the Plan button, a spec's Question and plan runs (Palantír with `PORT=4399`).
- Prior art: `engine/test/run.test.ts`, `engine/test/questions.test.ts`, `engine/test/answer.test.ts`, `engine/test/tickets.test.ts`, `engine/test/role-files.test.ts`, `engine/test/package.test.ts`, and `test/action.test.mjs`, `test/answer.test.mjs`, `test/tickets.test.mjs`.

## Out of Scope

- Planning from `isengard run`, the watch, or any schedule.
- Re-planning a feature that already has tickets, or adding tickets to one.
- The fixer (#62) and the merger (#63).
- Turning lessons into checklist entries automatically: that stays a lesson review.
- Changing Flow 1's skills on the developer's machine; the developer points them at the checklist.
- Ideas (GitHub issues) becoming specs.

## Further Notes

- The checklist starts small and grows from the planner's retros through lesson reviews. A spec missing an item it doesn't need for the split is fine.
- Once 0.8.0 is out, Flow 1 ends at "spec committed with `ready-for-planner`" instead of at writing tickets.
