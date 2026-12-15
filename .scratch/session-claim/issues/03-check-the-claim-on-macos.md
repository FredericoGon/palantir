# 03: Check the claim on macOS

**What to build:** nothing, unless the check fails. Isengard reads when a process started with `ps` on macOS and from `/proc` on Linux. Only the Linux way has been run. If macOS gave no start time, a claim would still work, but after a reboot a reused process id could make Isengard refuse for no reason. If it gave a different time for the same process, a live session could be overtaken.

**Blocked by:** 01

**Status:** ready-for-human

- [ ] `npm test` passes in `engine/` on a Mac, including the tests of the claim's process check
- [ ] While `isengard run` waits or works on a Mac, `.isengard/claim.json` has a `processStart` that isn't `null`, and a second `isengard run` from another terminal is refused
- [ ] After `kill -9` of that run, the next `isengard run` prints the takeover line
