# 08: This repo runs its own check

**What to build:** this repository's own Isengard config gains `"check": ["cd engine && npm run check", "npm test"]` in `.isengard/config.json`, and `docs/agents/working-on-palantir.md` says so in "Running Isengard here". See the spec's "Documentation" and "Rollout".

This repo runs Isengard from its own build, so after this merges the developer runs `npm run build` in `engine/` (or `npm install` at the root) for the gate to take effect.

**Blocked by:** 07

**Status:** ready-for-agent

- [ ] `.isengard/config.json` has `"check": ["cd engine && npm run check", "npm test"]`, and nothing else in it changes
- [ ] `docs/agents/working-on-palantir.md` says that Isengard runs these commands in the sandbox before it opens a ticket's pull request, and that a failing check gets one fix-up and otherwise a draft pull request
- [ ] `npm run isengard -- run --dry-run` at the root loads the config without an error
- [ ] `npm run check`, `npm run typecheck` and `npm test` pass in `engine/`, and `npm test` passes at the root
