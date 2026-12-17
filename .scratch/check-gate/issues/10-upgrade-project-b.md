# 10: Upgrade Project B to 0.15.0 with the check

**What to build:** Project B pins Isengard 0.15.0 exactly and lists `"check": ["npm run check"]` in its `.isengard/config.json`. See the spec's "Rollout". Needs a human: the work happens in another repository.

**Blocked by:** 07

**Status:** ready-for-human

- [ ] Project B pins 0.15.0 exactly
- [ ] Its `.isengard/config.json` has `"check": ["npm run check"]`
- [ ] `isengard run --dry-run` there loads the config without an error
