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
- Per Answer 1: `glossarySandboxPath` in `engine/src/core/glossary.ts` maps `docker` and `podman` to `/home/agent/shared-glossary.md` (whatever the host filename) and keeps the resolved host path for `bwrap`, `seatbelt` and `no-sandbox`. Both `buildSandbox` and `runTicket` use it so the mount and `# Context` prompt agree, and `engine/test/glossary.test.ts` exercises Sandcastle's real `docker()` and `podman()` constructors alongside the factory tests.

## Questions

### Question 1

- **What**: Which `sandboxPath` should Isengard use when mounting the shared glossary file in `docker` and `podman` (and name in the agent's `# Context` prompt for those sandboxes), given that `@ai-hero/sandcastle@0.15.0` forbids single-file mounts outside `/home/agent` in `docker()` and `podman()`?
- **Why**: The spec (section 3) and ticket 01 require `buildSandbox` to mount the single glossary file at the same full path as on the host for `bwrap`, `docker`, `podman` and `seatbelt`. The new unit tests passed only because they injected fake `SandboxFactories`. Testing against the real `@ai-hero/sandcastle@0.15.0` `docker()` and `podman()` constructors shows both call `processFileMountParents(userMounts, "/home/agent")` synchronously (`mountUtils.ts`) and immediately throw whenever a single file's `sandboxPath` parent directory is outside `/home/agent`:
  `Cannot mount file to '<hostPath>': parent directory '<parent>' is outside the sandbox home directory ('/home/agent'). Mount the parent directory instead, or rebuild the image with '<parent>' pre-created.`
  Meanwhile, `bwrap()` and `seatbelt()` call `resolveIdentityMounts`, which throws unless `sandboxPath === hostPath`. Because a host glossary path on macOS or Linux is outside `/home/agent`, no single `sandboxPath` satisfies both pairs of sandboxes on unforked Sandcastle (ADR 0001). Changing `sandboxPath` for `docker`/`podman` also changes the path passed to `buildPrompt` (here and in ticket 03), contradicting section 3 of the spec.
- **Options**:
  1. **(Recommended)** For `docker` and `podman`, mount the single file inside `/home/agent/` (e.g. `/home/agent/.isengard/<basename>`, or directly `/home/agent/shared-glossary.md` to skip Sandcastle's `exec --user 0:0 mkdir -p && chown` step) and pass that sandbox path to `buildPrompt`, while keeping the resolved host path for `bwrap`, `seatbelt` and `no-sandbox`; also add unit tests calling the real `docker()` and `podman()` constructors (no daemon needed). Works immediately with unforked `@ai-hero/sandcastle@0.15.0`, preserves single-file isolation (ADR 0020) and unblocks ticket 02 on macOS; trade-off is that `docker`/`podman` agents see a container path rather than the host path (small adjustment to spec sections 3–4 and reused by ticket 03).
  2. Keep `sandboxPath === hostPath` for all four sandboxes and first change `@ai-hero/sandcastle` upstream (ADR 0001) so `docker()` and `podman()` accept single-file mounts outside `/home/agent`, then bump Sandcastle here. Preserves the exact spec design across all sandboxes; trade-off is blocking ticket 01, ticket 02 (Docker on macOS) and the feature until an upstream Sandcastle release lands.
  3. Mount the glossary's parent directory in `docker` and `podman` instead of the single file. Avoids `processFileMountParents`; trade-off is exposing neighbouring files from the other repo, contradicting ADR 0020 and the spec.

**Answer** (2026-12-23):

Option 1. With docker and podman, mount the glossary read-only at the fixed path /home/agent/shared-glossary.md, whatever its name on the host. With bwrap and seatbelt keep the same full path as on the host. The prompt must name the path as the agent sees it in its sandbox: /home/agent/shared-glossary.md with docker and podman, the host path with bwrap, seatbelt and no-sandbox. Sections 3 and 4 of the spec on main now say this; the copy on this branch is older, so follow this answer where they differ. Add tests that pass the mount to Sandcastle's real docker() and podman() constructors, not only to injected factories, so a refused path fails the test; building them needs no running engine. Update the engine README and finish the open mount-test box.
