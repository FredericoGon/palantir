# 02: Try the glossary with Docker on macOS

**What to build:** nothing in code. A human tries ticket 01 on a Mac with Docker, because the first real use depends on it and nobody has tried mounting a single file there. See "Testing Decisions" in `.scratch/shared-glossary/spec.md`.

- Use Isengard built from the base branch after ticket 01 is merged, a throwaway project set to `"sandbox": "docker"`, and a made-up glossary in a second folder.
- Set `ISENGARD_HOME` to a scratch folder.
- If Docker must first be allowed to share the glossary's folder, add that to `docs/agents/docker-sandbox.md`.

Covers story 9.

**Blocked by:** 01

**Status:** wontfix

- [ ] The agent reads the glossary
- [ ] Writing to it from the sandbox fails, and the file on the Mac is unchanged
- [ ] An edit made on the Mac, not committed, shows in the next run
- [ ] With the file missing, the run stops with the message from ticket 01
- [ ] What was found is noted under `## Comments`, and `docs/agents/docker-sandbox.md` is updated if a setting was needed

## Comments

- It doesn't block ticket 03. If it fails, the fix becomes a new ticket that blocks the release.
- 2026-12-23: the developer decided not to hold the release for this check. It waits for a Mac in #200, with the other checks that need one. If it fails, the fix goes in a patch release.
- 2026-12-27, rehearsal with Docker on Linux (Colima), with 0.25.0: the agent read the glossary and used its made-up terms. In a separate container with the same kind of read-only mount, writing to it failed and the file on the host was unchanged. An uncommitted edit and a missing file were not tried. The boxes stay open, because a Mac shares files with Docker in another way.
- 2026-12-29: closed without the check. Docker won't be used on the Mac, which runs with `no-sandbox`, so the boxes stay unticked.
