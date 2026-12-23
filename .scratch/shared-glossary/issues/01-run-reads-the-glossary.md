# 01: A run's agents can read the shared glossary

**What to build:** a project sets `glossary` in `.isengard/config.json` to the path of one file, and the pipeline roles of `isengard run` can read that file, as it is on disk, but not change it. When the file isn't there, the run stops before any agent starts. See parts 1 to 4 of `.scratch/shared-glossary/spec.md`, and ADR 0020.

- **Setting:** `glossary` is an optional, non-empty string. A relative path starts at the project folder where the command runs, not at a ticket's worktree. `config.local.json` replaces it. Loading the config doesn't check that the file exists.
- **Check:** where `run` checks Docker today, and before that check, with every sandbox: the path must lead to a regular file that can be read. The message gives the path as written, the full path it led to, and the two fixes from the spec. A dry run, or a run with nothing to do, skips it.
- **Sandbox:** `buildSandbox` in `engine/src/agents.ts` adds one read-only mount for the file, at the same full path as on the host, with links resolved first. This covers `bwrap`, `docker`, `podman` and `seatbelt`, and keeps the two Antigravity mounts. `no-sandbox` gets none.
- **Prompt:** the Context part that `buildPrompt` in `engine/src/roles.ts` writes for a ticket gains the lines listed in part 4 of the spec. The role files don't change.
- **Docs:** `engine/README.md` describes the key, the check and what agents see.
- New logic goes in small modules under `engine/src/core` and `engine/src/adapters`, not in `runTicket`.

Covers stories 1, 2, 3, 4, 5 and 8 for `run`, and the build of story 9.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] A wrong type and an empty string are refused when the config loads; `config.local.json` replaces the committed value
- [x] A relative path, an absolute path and a path through a link each lead to the right file
- [x] With a missing file, or a folder in its place, `run` names both paths and the two fixes, starts no agent, cuts no branch and writes no run record
- [x] A dry run, a run with nothing to do and a command that starts no agent work without the file
- [x] Tests cover the mount's two paths and its read-only flag for the four sandboxes, the Antigravity mounts, and no mount with `no-sandbox` or without the setting
- [x] In a real `bwrap` sandbox (skipped where `bwrap` isn't available), the file can be read and not written, an uncommitted edit made before the run is visible, and a neighbouring file in the other repo is not
- [x] The implementer's and the reviewer's prompts hold the lines; without the setting, prompts are unchanged word for word
- [x] `engine/README.md` is updated; the tests and `npm run check` in `engine/` pass

## Comments

- `buildSandbox` accepts an optional `SandboxFactories` map so unit tests verify the mount options passed to all four sandboxes (`bwrap`, `docker`, `podman`, `seatbelt`), Antigravity's mounts, and `no-sandbox` on any OS without module mocking, alongside the real `bwrap` sandbox tests in `engine/test/glossary-sandbox.test.ts`.
- `engine/src/adapters/glossary.ts` exports `GlossaryNotReadyError`, `glossaryProblem` and `checkGlossary` in the same shape as `adapters/docker-ready.ts` so ticket 03 can reuse them for `plan`, `merge`, `fix`, `answer` and `watch`.
