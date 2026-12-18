# 12: One real ticket through the check

**What to build:** one real ticket runs in a project with the gate, after the upgrades. See the spec's "Rollout" ("Then one real ticket in a project with the gate"). Needs a human: real agent runs in a real project.

**Blocked by:** 08, 09, 10, 11

**Status:** done

- [x] A real ticket in this repo, numenor or Project B ran through `isengard run` with `check` set
- [x] Its ticket record has a `check` whose commands, exit codes and durations match what ran, and its pull request is normal or draft as the outcome says
- [x] Palantír shows the ticket's check marker
- [x] Anything that went wrong is filed as an idea, without private details

## Comments

- Ran on 2026-12-18 with this repo's own `check`: `.scratch/ticket-run-count/issues/01-ran-n-times.md`, pull request #145. The record's `check` has both commands, each run once with exit code 0 (about 79 s and 14 s), outcome `passed`, no command output; the pull request was a normal one. Palantír showed "check: passed" on the ticket. Nothing went wrong, so no idea was filed. The `fixed` and `failed` outcomes were covered by the release trial (ticket 07).
