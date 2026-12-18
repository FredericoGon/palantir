# 09: Upgrade numenor to 0.15.0 with the check

**What to build:** the numenor repository pins Isengard 0.15.0 exactly and lists `"check": ["npm run check"]` in its `.isengard/config.json`. See the spec's "Rollout". Needs a human: the work happens in another repository.

**Blocked by:** 07

**Status:** done

- [x] numenor pins 0.15.0 exactly
- [x] Its `.isengard/config.json` has `"check": ["npm run check"]`
- [x] `isengard run --dry-run` there loads the config without an error

## Comments
- Upgraded in a pull request, merged on 2026-12-18; `npm run check` and the dry run pass on the new version.
