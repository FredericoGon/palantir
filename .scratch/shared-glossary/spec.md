# Spec: agents read a glossary kept in another repo

**Status:** planned

It builds on ADR 0020 (agents read a shared glossary in place), ADR 0006 (retros), ADR 0007 (Questions) and ADR 0016 (the check). It uses the terms Shared glossary, Glossary suggestion, Retro, Lesson inbox, Lesson review, Question and Watch in `CONTEXT.md`.

## Problem Statement

Some developers keep one glossary for several projects, in a repo of its own. Each project holds only a pointer to it. An agent runs in a sandbox that shows it nothing but its own project, so the pointer leads nowhere. The agent then works without the shared terms and picks its own words, and nothing tells the developer.

## Solution

A project adds one line to its Isengard config that says where the glossary is. Every role can then read that file, as it is on disk, and none can change it. When a role finds a term missing or wrong, its retro reports a glossary suggestion, which waits in the lesson inbox for the developer. When the file isn't there, Isengard says so and starts nothing.

A project without the setting works exactly as before.

## User Stories

1. As a developer, I set the glossary's path once per project, so that every role uses the shared terms.
2. As a developer whose machine keeps its repos elsewhere, I override the path for that machine only.
3. As a developer, I edit the glossary during a discovery session, and the next run sees the edit without a commit or a copy.
4. As a developer, I am told before any tokens are spent when the glossary isn't where the config says.
5. As a developer, I can trust that no agent changes the glossary, because it belongs to several projects.
6. As a developer, I find every glossary suggestion in my lesson inbox, even when the retro also committed a project lesson.
7. As a developer, I see glossary suggestions apart from role lessons in a lesson review, and decide on each one.
8. As a developer whose project has its own `CONTEXT.md`, I see its terms win over the shared ones, and I hear about the disagreement.
9. As a developer using Docker on macOS, I get the same behaviour as with the other sandboxes.

## Implementation Decisions

### 1. The setting

- **New optional key `glossary`** in `.isengard/config.json`: a non-empty string, the path of one file. For example `"glossary": "../reference-repo/glossary.md"`.
- A relative path starts at the project folder where the command runs, never at a ticket's worktree or at the watch's own checkout (`.isengard/base/`). An absolute path works too, and suits `config.local.json`. `~` is not expanded.
- `config.local.json` replaces it, as it does every other key.
- Another type or an empty string is refused when the config loads. Whether the file exists is checked later (section 2), so that commands which start no agent keep working without it.

### 2. A check before a run

- **When:** at the same points as the Docker checks (`checkDocker` and `dockerProblem` in `engine/src/adapters/docker-ready.ts`): an agent is about to start, and no branch is cut or token spent yet. It covers `run`, `answer`, `plan`, `merge`, `fix` and `watch`, with every sandbox. It comes before the Docker checks, because it is instant.
- **What:** the path leads to a regular file that can be read. Otherwise the message gives the path as written in the config, the full path it led to, and the two fixes: get the file, or set `glossary` in `config.local.json`.
- **With `docker`, also that the container can see the file.** Right after the Docker checks, a short-lived container from the project's image, with the file mounted read-only through `--mount type=bind`, checks that it is a regular file. `--mount` fails when Docker can't see the file, while `-v`, which Sandcastle uses, puts an empty folder there without an error. This happens where Docker runs in a virtual machine that shares only some folders. The message names the full path and the two fixes: share its folder with Docker, or move the file into a shared folder.
- **Each command reacts as it does when Docker isn't ready:** `run`, `plan`, `merge` and `fix` stop without a failed ticket or a run record; `answer` records the answer, then says why nothing started; `watch` keeps running and tries again at its next check.

### 3. The sandbox

- `buildSandbox` in `engine/src/agents.ts` takes the glossary's full path and adds one read-only mount for that file. Its three callers (`session.ts`, `merge.ts`, `adapters/fix-run.ts`) pass it.
- Links in the path are resolved first. With `bwrap` and `seatbelt` the file appears in the sandbox at the same full path as on the host, because both require that.
- With Docker and Podman it appears at `/home/agent/shared-glossary.md`, whatever its name on the host. Sandcastle refuses to mount a single file outside the sandbox's home folder there.
- With `bwrap` and Antigravity, the mount is added to the two that are already there.
- With `no-sandbox` there is no mount. The agent reads the file directly, and only the prompt tells it not to edit.
- Nothing else from the other repo is visible in the sandboxes that hide the host's files.

### 4. What the agents are told

- When `glossary` is set, the Context part of every role's prompt (`buildPrompt` in `engine/src/roles.ts`) gains a few lines, also for the planner, the merger, the fixer, and a run after an answer:
  - the glossary's full path as the agent sees it in its sandbox (section 3), and to use its vocabulary;
  - to search it for the terms the work needs when it is long, rather than read it all;
  - that the project's own `CONTEXT.md` wins where the two disagree;
  - never to edit it, and never to write its path in a file, a commit message or a pull request;
  - to ask a Question only when it contradicts the ticket and a wrong guess would be costly.
- The role files don't change, so a project without the setting keeps today's prompts, word for word.

### 5. Glossary suggestions

- **New retro finding kind `glossary-suggestion`,** next to `project-lesson`, `role-lesson` and `setup-issue` (`FindingKind` in `engine/src/records.ts`, `KINDS` in `engine/src/retro.ts`, `HomeKind` in `engine/src/home.ts`). It is not a verdict for a failed command.
- When `glossary` is set, the retro prompt gains an extra text (next to `retroExtra` in `engine/src/core/project-lessons.ts`): report a term that is missing, unclear, or at odds with `CONTEXT.md` or the ticket. The summary names the term; the detail gives the proposed wording and why. Don't write it into the project.
- It always goes to the lesson inbox, whatever `projectLessons` says and whether or not the retro committed. `keepsBackLesson` already holds back only project lessons, and a test keeps it that way.
- Without the setting, the retro prompt doesn't change. A suggestion reported anyway is accepted and goes to the inbox.

### 6. Lesson review

- `.claude/skills/lesson-review/SKILL.md` lists files of the new kind apart, with their project. The developer applies the ones they accept to the glossary themselves.
- The review never edits a glossary. When the developer says a suggestion is dealt with, whether applied or turned down, its file moves to `lessons/done/`.
- Suggestions never enter the review's pull request.

### 7. Palantír

- `index.html` shows the new kind on a run as "glossary suggestion", through `KIND_WORDS`, with a chip colour of its own. The demo data gains one.
- The lesson inbox count already includes every file in the inbox, so it doesn't change.

### 8. Documentation

- `engine/README.md`: the key, the check, what agents see, and where suggestions go.
- `docs/agents/docker-sandbox.md`: that Docker must be allowed to share the glossary's folder, if the trial on macOS shows that it matters.

New logic goes in small modules under `engine/src/core` (prompt text) and `engine/src/adapters` (the file check), because `runTicket` in `engine/src/session.ts` is already over the project's complexity limits.

## Testing Decisions

The main seam is the commands, as in the existing engine tests: a throwaway git repo, fake agents and a fake publisher. The glossary is a made-up file in a second temporary folder.

- **Setting:** a wrong type and an empty string are refused; the local file replaces the committed value.
- **Path:** a relative path leads to the same file for a ticket's worktree and for a watch; an absolute path and a link work.
- **Check:** a missing file, and a folder instead of a file: the message names both paths, no agent starts, no branch is cut and no run record is written. `answer` keeps the answer. A watch starts the ticket at the next check once the file is there. A command that starts no agent works without the file.
- **A file Docker can't see:** with a stand-in for the `docker` command, as in the Docker checks' tests, no agent starts, no branch is cut and no run record is written.
- **Sandbox:** the mount's two paths and its read-only flag for `bwrap`, `docker`, `podman` and `seatbelt`; Sandcastle's real `docker()` and `podman()` accept the mount (building them needs no running engine); both Antigravity mounts still there; no mount without the setting or with `no-sandbox`.
- **Real `bwrap`:** the file can be read and not written, an uncommitted edit made before the run is visible, and a neighbouring file in the other repo is not. It is skipped where `bwrap` isn't available, like today's sandbox tests.
- **Prompts:** the lines are there for all five roles and after an answer; without the setting, prompts are unchanged.
- **Suggestions:** one reaches the inbox from a retro that also committed a project lesson, for a pipeline role, the merger and the fixer, with `projectLessons` at `commit` and at `inbox`; the project lesson is still held back as today.
- **By eye:** the new chip in Palantír's demo, in light and dark.
- **By hand, on macOS with Docker, before the release:** the agent reads the file, a write fails, and an edit made on the Mac shows in the next run.

## Out of Scope

- Sharing anything but one glossary file: folders, code, other documents, or several glossaries.
- Following a project's glossary map, or looking for glossary files by name.
- Isengard fetching, updating or committing in the glossary's repo.
- Applying suggestions, or finding duplicates among them.
- Showing the text of suggestions in Palantír beyond a run's findings.
- Changing how a project's own `CONTEXT.md` is read or written.
- Refreshing the glossary in a sandbox that is already running. Some editors save by replacing the file, so an edit is only sure to show in the next sandbox.

## Release and Upgrades

Ships in a minor version of Isengard, after the feature branches of `.scratch/feature-branches/`, which change the same commands. No project needs a config change. A project that sets `glossary` needs the new version on every machine that runs it.

An older Palantír shows the new kind by its raw name, so Palantír needs no upgrade first.

The macOS trial with Docker comes early, right after the setting, the check and the mount exist, because the first real use depends on it.
