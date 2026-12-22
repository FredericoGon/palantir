# 07: Check Docker before `run`, `plan`, `merge` and `fix`

**What to build:** with `"sandbox": "docker"`, Isengard checks the Docker engine, the image and the Claude Code token before it starts an agent, and stops with a message saying what is missing and how to fix it. See part 5 of `.scratch/first-trial-fixes/spec.md`; this ticket covers the checks and `run`, `plan`, `merge` and `fix`. `answer` and `watch` are ticket 08.

- **Module:** a new adapter, for example `engine/src/adapters/docker-ready.ts`, returns the first problem as a message, or undefined when Docker is ready. Every Docker command goes through a runner that tests replace (a command option, in the style of the existing `providerRefusal`), with a 10-second timeout per command; a timeout counts as the engine not answering. Message wording that needs no I/O may live in `engine/src/core/`.
- **The checks, in this order, stopping at the first problem:**
  1. **The engine answers** (for example `docker info`). Otherwise the message says to start Docker.
  2. **The image exists.** Its name is Sandcastle's `defaultImageName`, exported by `@ai-hero/sandcastle/sandboxes/docker`, called with the project's root directory. Otherwise the message gives the build command from `docs/agents/docker-sandbox.md`, with the real image name filled in: `docker build --build-arg AGENT_UID=$(id -u) --build-arg AGENT_GID=$(id -g) -t <image> .sandcastle`.
  3. **The image was built for this user.** The image's user ID differs from the current user's: the same build command.
  4. **A Claude Code token is set,** when the provider is `claude-code`. `CLAUDE_CODE_OAUTH_TOKEN` or `ANTHROPIC_API_KEY` must have a value by Sandcastle's own rule: the name is in `.sandcastle/.env`, with a value there or, when empty there, in the environment. The message names the file and the two variables, never a value.
- **When:** only with `"sandbox": "docker"`, once an agent is about to start and before any branch is cut or token spent. A dry run, or a run with nothing to do, skips it. Other sandboxes run no Docker command.
- **`run`, `plan`, `merge` and `fix`** stop with the message. No ticket is marked failed and no run record is written.
- The checks look only at what is there. Whether the token still works is not tested.
- **Docs:** `engine/README.md` describes the checks; `docs/agents/docker-sandbox.md` says what Isengard now checks by itself.

Covers story 6 (for `run`, `plan`, `merge` and `fix`).

**Blocked by:** None (can start immediately)

**Status:** done

- [x] A stopped engine, and a Docker command that times out, give a message that says to start Docker
- [x] A missing image, and an image built for another user ID, give the build command with the real image name
- [x] A missing token, with the provider `claude-code`, gives a message naming `.sandcastle/.env`, `CLAUDE_CODE_OAUTH_TOKEN` and `ANTHROPIC_API_KEY`; a name in the file with an empty value there counts as set only when the environment has a value
- [x] No message contains a token value
- [x] On each problem, `run`, `plan`, `merge` and `fix` start no agent, cut no branch and write no run record or ticket record
- [x] A dry run, a run with nothing to do and a project with another sandbox run no Docker command
- [x] `engine/README.md` and `docs/agents/docker-sandbox.md` describe the checks
- [x] Tests cover each of the four problems and each case above through the commands with a fake Docker runner, fake agents and a scratch `ISENGARD_HOME`; none needs a real Docker engine; `npm run check` in `engine/` passes

## Comments

- Read `docs/agents/lessons.md` first: new modules go in `engine/src/core/` or `engine/src/adapters/`, and code that runs commands belongs in `adapters/`.
- In `run`, `checkProvider` today runs before the ready tickets are found (`runClaimed` in `engine/src/session.ts`). The Docker check must come after Isengard knows there is a ticket to run, so that a run with nothing to do skips it, and before any branch is cut.
- Decision: the user-ID check reads the image's configured user the way Sandcastle's own "UID mismatch" check does (its Docker module compares the numeric part of the image's `Config.User` with the expected UID, and lets a non-numeric user pass). Match that rule, so Isengard never refuses an image Sandcastle would accept.
- Decision: the token check reads `.sandcastle/.env` in the project's root directory, as Sandcastle does; check Sandcastle's own reading of that file for the exact rule before you write it.
- Decision: the refusal is thrown as an error, as `checkProvider` does, so the commands' existing "refused, nothing started" path handles it. Ticket 08 relies on that shape.
- Decision: the runner is async (`dockerRunner` option on `run`, `plan`, `merge` and `fix`; the real one is `runDocker` in `engine/src/adapters/docker-ready.ts`, `execFile` with a 10-second timeout). An `image inspect` that times out also counts as the engine not answering; one that fails otherwise counts as a missing image.
- Decision: `merge` checks Docker only when the branch is behind, since only then does a merger start; a merge that needs no agent runs no Docker command. In `run` the check comes right after the provider checks of the taken tickets, so a run with nothing to do skips it, and the token is checked when any taken ticket runs on `claude-code`.
- Decision: `answer` and `watch` don't forward `dockerRunner` yet; that is ticket 08.
- For the human: no Docker engine was available where this was written (`docker` is not installed), so only the "not answering" path ran against the real command. The `image inspect --format {{.Config.User}}` output and a missing image were only faked, following Sandcastle's own `checkImageUid`. The by-hand checks in the spec (Docker stopped, image missing, a working run) cover this.
