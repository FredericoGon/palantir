# 11: Upgrade Project A to 0.15.0

**What to build:** Project A pins Isengard 0.15.0 exactly, with no `check`: it has no check script. See the spec's "Rollout". Needs a human: the work happens in another repository.

**Blocked by:** 07

**Status:** ready-for-human

- [ ] Project A pins 0.15.0 exactly
- [ ] Its `.isengard/config.json` has no `check`
- [ ] `isengard run --dry-run` there loads the config without an error
