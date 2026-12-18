# 11: Upgrade Project A to 0.15.0

**What to build:** Project A pins Isengard 0.15.0 exactly, with no `check`: it has no check script. See the spec's "Rollout". Needs a human: the work happens in another repository.

**Blocked by:** 07

**Status:** done

- [x] Project A pins 0.15.0 exactly
- [x] Its `.isengard/config.json` has no `check`
- [x] `isengard run --dry-run` there loads the config without an error

## Comments
- Upgraded in a pull request, merged on 2026-12-18; its typecheck, tests and the dry run pass on the new version.
