# 03: Check the claim on macOS

**What to build:** nothing, unless the check fails. Isengard reads when a process started with `ps` on macOS and from `/proc` on Linux. Only the Linux way has been run. If macOS gave no start time, a claim would still work, but after a reboot a reused process id could make Isengard refuse for no reason. If it gave a different time for the same process, a live session could be overtaken.

**Blocked by:** 01

**Status:** done

- [x] `npm test` passes in `engine/` on a Mac, including the tests of the claim's process check
- [x] While `isengard run` waits or works on a Mac, `.isengard/claim.json` has a `processStart` that isn't `null`, and a second `isengard run` from another terminal is refused
- [x] After `kill -9` of that run, the next `isengard run` prints the takeover line

## Comments

- Checked on a Mac on 2026-12-15, on `main` at 2a05b36 (Node 26.7.0, npm 11.19.0). No change to the claim was needed:
  - All the process checks pass: the same start time on every read, also under another locale and time zone, and none for a process that has ended.
  - With `isengard run` waiting at the provider question, `claim.json` had a `processStart`, and a second `isengard run` was refused. After `kill -9`, the next one printed the takeover line.
- The whole engine suite did not pass there at first: 99 tests failed, for two reasons in the tests themselves. Their fake agents used `sed -i`, which macOS reads differently (98 tests, all passing once `sed` was replaced), and one test read only one of the two formats `npm pack --json` prints. Both are fixed in the tests, and the suite has passed on the Mac since.
- Found while fixing the tests, on Linux: when several commands took over the same stale claim at once, one of them could create its claim between the removal of the old one and the new one's arrival. Still only one won, but it did not print the takeover line (10 of 200 tries). The claim is now replaced in one step (0 of 200).
- The root `npm test` needed a change on the Mac too: it now names the test files instead of the `test/` folder.
