# 01: Gradle's downloads last between commands in `bwrap`

**What to build:** in every `bwrap` sandbox, `GRADLE_USER_HOME` is `/home/agent/.gradle`, so Gradle keeps its own distribution and the project's dependencies from one command to the next. It comes from idea #307.

Sandcastle's `bwrap` runs each command in a new sandbox and keeps only `$HOME` (`/home/agent`) between them. Java takes its home from the user database instead of `$HOME`, so Gradle writes to a folder that is empty again for the next command. Isengard already solves this for Maven with a start-up file (`engine/src/adapters/ready-sandbox.ts`). Gradle's wrapper reads no such file, but both the wrapper and Gradle read `GRADLE_USER_HOME`.

Measured with Gradle 9.9.4 and a project with one dependency:

| Sandbox | First build | Second build | Offline build | Kept |
|---|---|---|---|---|
| `bwrap` today | 25.1 s | 25.3 s | fails | nothing |
| `bwrap` with the variable | 25.7 s | 3.8 s | 3.7 s | 149 MB |
| `docker` today | 26.9 s | 1.0 s | 0.9 s | 150 MB |

- **Where:** set it in the options that `engine/src/agents.ts` gives Sandcastle's `bwrap`, for every provider and also for the sandbox without an agent (a merge's check). Put it in one place, so that a new provider gets it too.
- **Only `bwrap`:** Docker and Podman already keep Gradle's folder, and the others are left as they are. `no-sandbox` must never get it.
- **`.sandcastle/.env`:** Isengard's value wins over one set there, as `CLAUDE_CODE_SHELL` does. The README says so.
- **Not covered:** a cache shared between sandboxes (idea #306). Each new sandbox still starts with none.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] Unit tests: the `bwrap` options hold `GRADLE_USER_HOME` for Claude Code, Codex, Antigravity and the sandbox without an agent, next to what each has today
- [x] Unit tests: `docker`, `podman`, `seatbelt` and `no-sandbox` don't get it
- [x] A test with a real `bwrap` sandbox, skipped where `bwrap` is missing like Maven's: a file written to `$GRADLE_USER_HOME` in one command is there in the next, in `setup` and afterwards, and the developer's own `~/.gradle` isn't touched. It downloads nothing
- [x] `engine/README.md`: the section on Maven's downloads covers Gradle too, and no longer says that Gradle isn't covered
- [x] The tests and `npm run check` in `engine/` pass

## Comments

The Gradle test reuses Maven's real sandbox fixture and gives the host process a temporary home. A marker from `.sandcastle/.env` verifies that Sandcastle reads the file while Isengard's Gradle home takes precedence. The package privacy test recognizes the exact Gradle cache path inside the sandbox.

The reviewer added a second sandbox to the regression test to verify that each new sandbox starts with an empty Gradle cache.

`npm run check` in `engine/` and `npm test` at the repository root passed.
