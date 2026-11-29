# Isengard v1: one engine for running agents on tickets

**Status:** ready-for-agent

## Problem Statement

A developer runs Sandcastle agents on tickets in several projects, but each project carries its own hand-written orchestrator script. One (called Project A here) has a TypeScript script with a single implementer; the other (Project B) has a different TypeScript script, a Python ticket helper and an implementer followed by a reviewer. The two already disagree on small rules (what happens to a blocked ticket, how a ticket gets marked done), every new project means writing or copying a third script, and an improvement made in one project never reaches the others. They also want to use the same way of working on work projects, which rules out anything tied to their personal projects.

There is no record of what each run did, which model it used or how many tokens it spent, so there is nothing to learn from and nothing for Palantír to show beyond what it can guess from Sandcastle's log text.

## Solution

Isengard: one engine, installed in each project as a pinned dependency, that replaces the per-project scripts. A project describes itself in a small committed config file: its base branch, which roles its pipeline uses, how the sandbox is set up, and any changes to the roles' agent settings. The command `isengard run` finds the ready tickets in the project's `.scratch/` folder, runs the pipeline on each in its own sandbox and branch, and opens a pull request for each ticket that ends up done (a draft pull request for one that got blocked). `isengard run --dry-run` lists what it would do and changes nothing.

Roles belong to Isengard (ADR 0002): Isengard ships generic implementer and reviewer roles that work in any project, and projects choose which to use and can change their agent settings, never their instructions. Project-specific guidance stays in the project's own docs, which every role reads.

Every run leaves a run record: which ticket and role, which provider and model, when it started and ended, how it ended, how many tokens it used, and the branch, commits and pull request it produced.

v1 ends with palantir, Project A and Project B all running on Isengard and their old scripts deleted.

## User Stories

### Running tickets

1. As a developer, I want to run one command in any project to work through its ready tickets, so that I no longer keep an orchestrator script in every project.
2. As a developer, I want a dry run that lists the ready tickets and the branch each would get, so that I can check what Isengard will do before it spends any tokens.
3. As a developer, I want a ticket to count as ready only when its status is `ready-for-agent` and every ticket it is blocked by is a done ticket on the base branch, so that agents only build on reviewed, merged code.
4. As a developer, I want a ticket that is awaiting review (its branch already exists, locally or on the remote) to be skipped, so that Isengard never redoes work whose pull request is still open.
5. As a developer, I want a ticket whose blocker cannot be found to be treated as not ready, with a warning naming the missing blocker, so that a typo in `Blocked by:` doesn't start work too early.
6. As a developer, I want tickets taken one at a time in a stable order (by feature, then ticket number), so that runs are predictable.
7. As a developer, I want to limit how many tickets one invocation works through, so that I can control how much one session spends.
8. As a developer, I want Isengard to refuse to start unless I'm on the base branch with no uncommitted changes to tracked files, so that ticket branches are always cut from the committed base.
9. As a developer, I want both ticket formats in use today (`**Status:** x`, `Status: x`, `**Status**: x`, and the same for `Blocked by:`) to be understood, so that existing tickets work without edits.
10. As a developer, I want `Blocked by: None (can start immediately)` and lists such as `01, 03` to both be understood, so that tickets written by `/to-tickets` work as they are.
11. As a developer, I want each ticket to get its own branch named after its feature and ticket, so that every ticket becomes its own small pull request.
12. As a developer, I want the branch name pattern to keep today's `sandcastle/<feature>/<NN>-<slug>` by default, so that tickets already awaiting review in migrated projects are still recognised.
13. As a developer, I want a failure on one ticket to be reported and then Isengard to move on to the next, so that one broken ticket doesn't stop the session.
14. As a developer, I want a summary at the end listing the pull requests opened and the tickets skipped with their reasons, so that I know what to review.

### Pipeline

15. As a developer, I want a ticket's roles to run one after another in the same sandbox, so that the reviewer sees exactly what the implementer left behind.
16. As a developer, I want a role to run only if the role before it committed, so that a reviewer isn't started on an empty branch.
17. As a developer, I want a ticket that ends up `done` on its branch to get a pull request against the base branch, so that I can review it.
18. As a developer, I want a ticket that the agent could not finish (commits made but status not `done`) to get a draft pull request saying so and pointing to the explanation in the ticket, so that I notice stuck agents.
19. As a developer, I want a ticket where no role committed anything to get no pull request and no leftover branch, with the outcome recorded, so that it can be tried again later.
20. As a developer, I want Isengard to read the ticket's final status from its branch rather than trusting what the agent says, so that the outcome reflects what was actually committed.
21. As a developer, I want the pull request title to name the feature and the ticket title, and the body to point to the ticket file, so that pull requests are easy to scan.
22. As a developer, I want Isengard to push the branch only when it opens a pull request, so that nothing is published for a ticket that produced nothing.

### Roles

23. As a developer, I want Isengard to ship an implementer role and a reviewer role that work in any project and any language, so that a new project needs no prompt writing.
24. As a developer, I want the implementer role to work test-first, update the ticket's acceptance criteria and status, and commit the code and the ticket together, so that every pull request carries its own record of what was done.
25. As a developer, I want the implementer role to mark the ticket `ready-for-human` and explain why under `## Comments` when it cannot finish, so that blocked work is explained in the ticket itself.
26. As a developer, I want the reviewer role to review the branch's changes against the ticket, the spec and the project's own standards and commit any refinements, so that I review code that has already had one careful pass.
27. As a developer, I want every role to read the project's own guidance (`CLAUDE.md` or `AGENTS.md`, `CONTEXT.md`, `docs/adr/`, `docs/agents/`, and any coding standards they point to), so that project-specific rules apply without changing the role.
28. As a developer, I want every role to find the project's check and test commands from the project itself rather than assuming npm, so that roles work in Python, Java and other projects.
29. As a developer, I want the roles to be given the ticket, its feature's spec and the branch names, so that the agent starts with what it needs.
30. As a developer, I want each role to come with default agent settings (provider and model), so that a project can use a role without configuring it.
31. As a developer, I want a project to change any of a role's agent settings (provider, model, effort, tools, MCP servers), so that a work project can follow its own rules on providers and tools.
32. As a developer, I want a project to be unable to replace a role's instructions, so that improvements to a role reach every project (ADR 0002).
33. As a developer, I want a pipeline naming a role Isengard doesn't have to be rejected before anything runs, with the list of available roles, so that typos fail fast.
34. As a developer, I want role names to stay compatible with Palantír's characters (implementer, reviewer and so on), so that runs keep showing up as the right Fellowship member.

### Project config

35. As a developer, I want each project's Isengard settings in one committed config file, so that the project's setup is reviewed and versioned with its code.
36. As a developer, I want sensible defaults (base branch `main`, pipeline of implementer then reviewer, bwrap sandbox), so that a minimal config is a few lines.
37. As a developer, I want to choose the sandbox from the ones Sandcastle offers, so that a project can use Docker or Podman where bwrap isn't available.
38. As a developer, I want to set the commands that prepare the sandbox and the files copied into it (for example installing dependencies or copying `node_modules`), so that any project's toolchain can be set up.
39. As a developer, I want a config with mistakes (unknown keys, wrong types) to be rejected with a clear message before anything runs, so that I don't find out halfway through a session.
40. As a developer, I want no secrets in the config, with agent credentials still coming from Sandcastle's own environment handling, so that the config is safe to commit.

### Run records

41. As a developer, I want every run to leave a run record, so that I can see afterwards what happened in each run.
42. As a developer, I want a run record to say which project, ticket and role it was, and which provider and model ran it, so that I can compare roles and models.
43. As a developer, I want a run record to give start and end times and the outcome (`done`, `blocked`, `no-commits` or `failed`), so that I can see how runs end.
44. As a developer, I want a run record to give input, output and cache tokens, so that I can track spending per run and, by adding them up, per ticket.
45. As a developer, I want tokens recorded as unknown, not zero, when the provider doesn't report them, so that missing data isn't mistaken for a free run.
46. As a developer, I want a run record to give the branch, commits and pull request link, so that I can go from a record to the work.
47. As a developer, I want a record written even when a run fails, so that failures are counted too.
48. As a developer, I want run records kept out of git automatically, without editing the project's `.gitignore`, so that they never end up in a commit.
49. As a developer, I want run records stored in a stable, versioned format, so that Palantír and later features can rely on them.
50. As a developer, I want run records stored inside each project, so that a tool scanning a projects folder (as Palantír does) finds them.

### Installing and portability

51. As a developer, I want Isengard installed in each project as a pinned dependency, so that a new release can't change how a project runs until I upgrade it.
52. As a developer, I want to use a local, unpublished copy of Isengard while developing it, so that I can try changes in a project before releasing them.
53. As a developer, I want nothing about my projects (names, paths, accounts) in Isengard's code, so that it can be public and used at work (ADR 0001).
54. As a developer, I want Isengard to work in projects that aren't JavaScript projects, needing only Node to run Isengard itself, so that Project B and work projects are covered.

### Migration

55. As a developer, I want palantir itself to be the first project on Isengard, replacing the temporary script used to build v1, so that Isengard is used on its own repo.
56. As a developer, I want Project A and Project B moved onto Isengard and their old scripts and ticket helper deleted, so that there is one engine.
57. As a developer, I want a migration to count as finished only when `isengard run --dry-run` lists the same ready tickets the old script did and one real ticket has gone all the way to a pull request, so that I know nothing was lost.
58. As a developer, I want Project B's coding standards moved into its own project docs where the reviewer role finds them, so that they still apply after its review prompt is gone.

## Implementation Decisions

- **Where it lives.** Isengard is a TypeScript package in its own folder of the palantir repo, next to Palantír's UI, which stays zero-dependency and unchanged in v1 (ADR 0001). It is published to npm under a scoped name and depends on `@ai-hero/sandcastle` as an unmodified, pinned dependency. Anything Sandcastle lacks goes upstream, never into a fork.
- **Command line.** `isengard run` with `--dry-run` and a maximum-tickets option. It exits non-zero on a config error or a failed preflight check (not on the base branch, uncommitted changes to tracked files), and zero after a session even if some tickets failed; failures appear in the summary and the run records.
- **Modules.** Each one is deep with a small interface:
  - **Config**: reads and validates the project's committed config file, fills in defaults and merges each role's default agent settings with the project's changes. Settings are limited to: base branch, branch name pattern, pipeline (ordered role names), per-role agent settings, sandbox choice, sandbox setup commands, files to copy into the sandbox and maximum tickets. Unknown keys are an error.
  - **Ticket source**: lists features and tickets from `.scratch/`, parses title, status and `Blocked by:`, and answers "which tickets are ready". It is an interface with one implementation in v1, local markdown, so other trackers can be added later without touching the rest. Ticket identity is `<feature>/<NN>`. Readiness: status `ready-for-agent`, every blocker `done` on the base branch, and no existing ticket branch locally or on the remote. It also answers "what is this ticket's status on a given branch".
  - **Role catalogue**: the roles Isengard ships (implementer, reviewer), each a generic description plus default agent settings, and the assembly of a role's prompt from its description and the run's details (ticket path, feature, spec, ticket branch, base branch). The role descriptions are written fresh and generically from today's two projects' prompts, with every project-specific detail (npm commands, `RALPH:` commit prefixes, specific folders) removed. They are the only source of role instructions.
  - **Pipeline runner**: for one ticket, creates a Sandcastle sandbox on the ticket branch cut from the base branch, runs each role in order while the previous role committed, closes the sandbox, reads the ticket's final status from the branch and decides the outcome: `done` (status `done`), `blocked` (commits but another status), `no-commits` (nothing committed; the empty branch is removed) or `failed` (an error). It writes a run record for every role it ran.
  - **Publisher**: pushes the ticket branch and opens a pull request, or a draft pull request for a `blocked` outcome. An interface with one implementation in v1 that uses git and the `gh` CLI.
  - **Run records**: appends one record per run to a log file inside the project's `.isengard/` folder. The records folder contains its own ignore file so its contents never reach git, whatever the project's `.gitignore` says.
  - **Session**: the top-level `run` entry point that ties these together: preflight checks, ready tickets, the pipeline for each up to the maximum, publishing and the final summary. The CLI is a thin wrapper around it.
- **Project layout.** Isengard's per-project files live in a `.isengard/` folder: the committed config file and the gitignored run records. Sandcastle keeps writing its own logs and worktrees under `.sandcastle/`, which Palantír already reads.
- **Run record shape.** One JSON object per line, with a schema version, project, ticket identity, ticket path, role, provider, model, start and end time, outcome, tokens (input, output, cache read, cache write; each may be `null` when unknown), branch, commit hashes and pull request URL (`null` when none). Tokens come from Sandcastle's per-iteration usage, which today Sandcastle only reports for Claude Code. Ticket totals are added up by readers, not stored.
- **Ticket status vocabulary.** The five triage statuses plus the final status `done` (see `docs/agents/triage-labels.md`). Agents edit the ticket file themselves; Isengard never asks the agent for its status, it reads the committed file on the branch.
- **No interaction yet.** Agents run unattended. There is no way to answer an agent mid-run in v1; a blocked agent leads to a draft pull request.
- **One at a time.** Tickets run one after another in a single session.
- **Building v1.** Until Isengard can run itself, palantir uses a temporary copy of an existing project's orchestrator script to run Sandcastle agents on this spec's tickets. Palantir switches to Isengard as its first migration and the temporary script is deleted.

## Testing Decisions

- **One seam: the top-level `run` entry point.** Tests call it, with and without dry run, against a temporary git repo containing real `.scratch/` tickets and a real Isengard config, and check only what's visible from outside: which tickets were picked, the branches and commits created, ticket statuses on those branches, the pull requests requested and the run records written.
- **Three fakes, all at the edges:**
  - **Agent**: a fake Sandcastle agent provider (Sandcastle's `AgentProvider` is a public interface) that runs a small script per scenario: edit the ticket to `done` and commit, mark it `ready-for-human` and commit, commit nothing, or fail.
  - **Sandbox**: Sandcastle's built-in no-sandbox provider.
  - **Publisher**: a local bare repo as the remote, plus a fake publisher that records which pull requests and draft pull requests would have been opened instead of calling `gh`.
- **Everything else is real in tests**: ticket parsing and readiness, config validation and merging, role loading and prompt assembly, the pipeline rules and run record writing.
- **Good tests** describe behaviour a developer would recognise ("a ticket blocked by an unmerged ticket is not picked", "a blocked agent gets a draft PR", "a failed run still writes a record with unknown tokens"), not internal function calls. Each acceptance-relevant user story above should be traceable to at least one test.
- **One opt-in end-to-end test** runs a real Claude Code agent in a real bwrap sandbox on a tiny throwaway repo. It is skipped unless explicitly enabled, because it costs tokens and needs credentials.
- **Tooling**: Vitest, as Sandcastle uses. Prior art: Sandcastle's own test suite, which tests through fake and test sandbox providers in the same way. Palantír's UI has no tests and needs none for v1.

## Out of Scope

- Any change to Palantír's interface, including reading run records (the next feature after v1).
- Retros, lessons, the lesson inbox and lesson review.
- Questions and resuming an agent's session with a human's answer.
- Palantír actions (start, stop, resume, viewing specs and tickets).
- `isengard watch` and starting tickets automatically when they become ready.
- Running several tickets at once.
- Discovery roles and anything to do with Flow 1.
- Ticket sources other than local markdown, and publishers other than GitHub via `gh`.
- Cost or price estimates.
- Per-ticket model choice (such as a `Model:` line in a ticket).
- Roles beyond implementer and reviewer.

## Further Notes

- Publishing the package to npm needs an npm account and a scoped package name, which is a step for the maintainer; until then projects use a local copy (user story 52).
- The current branch naming (`sandcastle/...`) is kept as the default only so that migrated projects recognise their open pull requests; it can change later once nothing depends on it.
- Palantír maps a run's role from the first word of Sandcastle's run name, so Isengard should keep naming Sandcastle runs after the role (with the ticket appended), as both current scripts do.
- Decisions behind this spec: `CONTEXT.md` (vocabulary) and ADRs 0001 (one repo, unforked Sandcastle), 0002 (roles belong to Isengard) and 0003 (Isengard is the only writer, which applies once Palantír gains actions).
