# Spec: Role files

**Status:** ready-for-agent

Idea #20, first of its two features (the planner is the second). Decisions behind it: ADR 0010 (roles are Markdown files with a fixed shape), ADR 0002 (roles belong to Isengard), ADR 0006 (every role does its own retro), ADR 0005 (records), and the terms Role, Role file, Retro, Lesson, Role lesson and Lesson review in `CONTEXT.md`.

## Problem Statement

Isengard's two roles, implementer and reviewer, are long strings inside `engine/src/roles.ts`, with their default settings in a separate table and the shared Question and retro texts as more strings beside them. A change to a role reads as a code diff, and a lesson review has no obvious place to put a lesson: the roles have different headings, and nothing says where "never do X" belongs. Nothing records which wording a run used, so when a role changes there is no way to tell which runs, retros and lessons came from the old text and which from the new.

The roles have also not caught up with what runs taught them. Seven role lessons wait in the lesson inbox, mostly about the implementer's shell habits and one about the reviewer. And in the last feature (Palantír actions), the reviewer changed nothing on most tickets while every real problem was found in the human review: a wrong package path, a browser refusing the clipboard, a cramped layout, a branch left behind by a stopped run. The reviewer checked the tests, not the real thing.

## Solution

Each role becomes a Markdown file in `engine/roles/`: front matter with its default agent settings, then the same six sections in the same order for every role (Purpose, Inputs, Steps, Must never, Done when, When to ask a Question). Parts every role shares, such as reading the project's own guidance and the Question rules, live in `engine/roles/shared/` and are included, never copied; the shared retro text moves there too. Isengard reads these files at run time and ships them in the npm package.

The implementer and reviewer are rewritten into this shape with the same meaning, taking in the role lessons from the inbox. The reviewer gains three checks: run the changed behaviour once against real data or real output where it can, check every assumption about the outside world against the real thing, and say exactly what a human must look at.

Every run record carries a short hash of the role text the run used, and Palantír shows it with the run. The lesson review skill points at the role files.

The change ships as Isengard 0.7.0, after one real run on each role. Palantír, Project A and Project B upgrade to it.

## User Stories

### Role files

1. As a maintainer, I want each role in its own Markdown file, so that a change to a role reads as prose in a pull request.
2. As a maintainer, I want a role's default provider, model and effort in the same file as its instructions, so that everything about the role is in one place.
3. As a maintainer, I want every role to have the same six sections in the same order, so that roles are easy to compare and a lesson has an obvious place to land.
4. As a maintainer, I want shared text (reading the project's guidance, the Question rules) in one file that roles include, so that a change to it reaches every role at once.
5. As a maintainer, I want the shared retro text in its own file next to the roles, so that lesson reviews edit files, not code.
6. As a maintainer, I want Isengard to refuse to start, naming the file and the problem, when a role file is malformed (a missing or misplaced section, an unknown front matter key, an include that doesn't exist), so that a broken role never reaches an agent.
7. As a maintainer, I want the role files shipped in the npm package and read from it, so that an installed Isengard uses exactly the roles of its version.
8. As a developer using Isengard, I want my project's `agents` settings to keep overriding a role's defaults as today, so that nothing changes in my config.

### The roles themselves

9. As a developer, I want the implementer and reviewer to mean the same as today after the move, apart from the changes below, so that runs behave as before.
10. As a developer, I want the implementer to avoid the shell mistakes its retros keep finding (guessed globs, repeated `cd` into a folder it is already in, quote-heavy one-liners), so that runs waste fewer commands.
11. As a developer, I want the retro to count only failures the work meant to cause (such as a test written to fail first) as expected, so that avoidable failures become lessons.
12. As a developer, I want the reviewer to re-run a failing test several times before calling it flaky, and ask whether the flake is real behaviour, so that real bugs aren't dismissed.
13. As a developer, I want the reviewer to run the changed behaviour once against real data or real output where it can, not only the tests, so that it finds what I would find in review.
14. As a developer, I want the reviewer to check every assumption the change makes about the outside world (package names, paths, another tool's output, browser or sandbox limits) against the real thing, so that code built on a wrong assumption doesn't pass.
15. As a developer, I want the reviewer to say exactly what a human must look at under `## Comments` when something needs eyes, so that my check is quick.

### Knowing which wording a run used

16. As a maintainer, I want every run record to carry a short hash of the role text the run used, so that results, retros and lessons can be traced to the wording behind them.
17. As a maintainer, I want the hash taken over the role's full text as the agent receives it (shared parts included), so that a change to shared text shows too.
18. As a developer, I want Palantír to show the hash with each run, so that I can see when a role changed between runs.
19. As a developer, I want older records without a hash to show as before, so that history still reads.

### Lesson review

20. As a maintainer, I want the lesson review skill to point at the role files and their sections, so that it proposes changes in the right place.

### Release

21. As a developer, I want the change released as Isengard 0.7.0 after one real run of each role, so that each project picks it up only when I upgrade it.
22. As a developer, I want Palantír, Project A and Project B upgraded to 0.7.0.

## Implementation Decisions

- **Files.** `engine/roles/implementer.md`, `engine/roles/reviewer.md`, and `engine/roles/shared/` with `guidance.md` (read the project's own guidance), `question.md` (the Question rules) and `retro.md` (the retro text). The engine's `package.json` `files` gains `roles`, and the engine reads them relative to its own package folder.
- **Front matter.** Between `---` lines at the top of a role file, one `key: value` per line. Allowed keys: `provider`, `model`, `effort`. Anything else is an error. These replace `ROLE_DEFAULTS`; a project's `agents` settings merge over them as today. `tools` and `mcpServers` stay project settings only.
- **Sections.** Level-2 headings, exactly these and in this order: `## Purpose`, `## Inputs`, `## Steps`, `## Must never`, `## Done when`, `## When to ask a Question`. A title line `# Role: <name>` comes first. A section may have level-3 subheadings.
- **Includes.** A line holding only `{{include <name>}}` is replaced with the file `shared/<name>.md`. Includes are one level deep. `## When to ask a Question` is `{{include question}}` in every role.
- **Loading.** Isengard reads and checks every role file when it loads the configuration, before any run, and fails with the file and the problem. The list of available roles is the list of role files. The assembled text replaces the `ROLES` strings; the run's ticket and spec details are appended as today.
- **Role hash.** The first 12 hex characters of the SHA-256 of the assembled role text (before the run's own details are appended). Run records gain `roleHash`, and their schema version goes to 6. Retro runs keep no hash of their own; a change to the retro text shows in the Isengard version.
- **Rewriting the roles.** The implementer's and reviewer's current instructions move into the six sections without changing their meaning. The new text from the lessons and the reviewer's three checks is added in the section it belongs to. Implementer, `## Steps` or `## Must never`: list a folder before using a glob in it; give commands absolute paths or a subshell, never a bare `cd` that a later call repeats; put multi-line or quote-heavy snippets in a script file instead of a one-liner. Reviewer, `## Steps`: re-run a failing test several times before deciding it is flaky, and ask whether the flake is real behaviour; run the changed behaviour once against real data or real output where it can; check each assumption about the outside world (package names, paths, another tool's output, browser or sandbox limits) against the real thing; under `## Comments`, say exactly what a human must look at. Retro text: only failures the work meant to cause are `expected`; any failure the agent could have avoided is a lesson, however small.
- **Palantír.** Reads version 6 records. Shows the hash, muted, in each run's summary line in Council, and in its tooltip in Realms. Records of version 5 and older show as before.
- **Lesson review skill.** `.claude/skills/lesson-review/SKILL.md` points at `engine/roles/<role>.md` and `engine/roles/shared/`, and asks for each change to name the section it goes in.
- **The lesson inbox** is on the maintainer's machine, not in this repo. This spec carries what the lessons say, worded generically. One lesson (Node's `fetch` cannot set the `Host` header in tests) is too narrow for a role and is left out. Once 0.7.0 is released, the maintainer moves the seven handled lessons to `lessons/done`.
- **Release.** Isengard 0.7.0 is published following `docs/releasing.md`. Palantír upgrades in the release ticket. Project A and Project B each get a `ready-for-human` upgrade ticket.

## Testing Decisions

- Tests check behaviour through the highest entry point available, not internal functions.
- **Isengard**:
  - The packaged role files load, assemble with their includes, and give the same prompt structure the sessions expect: through `buildPrompt` and a dry run, and through the package test that installs the packed tarball.
  - Malformed role files (a missing section, sections out of order, an unknown front matter key, a missing include) fail when the configuration loads, naming the file and the problem. Tests point the loader at a temporary roles folder.
  - Front matter defaults reach the agent settings, and a project's `agents` settings still win.
  - Run records are version 6 with a `roleHash` that changes when the role text or an included file changes and stays the same otherwise.
  - Versions 1 to 5 still read.
- **Palantír**, through `/state` with Node's built-in test runner: a version 6 record's hash is returned with its run, and older records read as before. Fixtures for version 6 records come from a real run of the engine built from `main` after the records ticket, with the home folder replaced by `/home/dev`.
- **The roles' wording** has no automated test beyond its shape. It is checked by one real run of each role before release.
- **The page** is checked by eye for the hash in Council and Realms (Palantír with `PORT=4399`).
- Prior art: `engine/test/project-config.test.ts`, `engine/test/package.test.ts`, `engine/test/run.test.ts`, and the `/state` tests in `test/`.

## Out of Scope

- The planner, fixer (#62) and merger (#63) roles.
- A tester role.
- Projects writing or overriding role text (ADR 0002).
- A hash for the retro text.
- Flow 1's voices (#52, #18).
- Changing how the lesson review groups lessons or how many changes it proposes.

## Further Notes

- The role files are the first thing a lesson review edits after this, so the new texts should be short and plain: one instruction per bullet, no repetition between sections.
- `tools` and `mcpServers` defaults per role can be added to the front matter later, when a role needs them (the planner may).
