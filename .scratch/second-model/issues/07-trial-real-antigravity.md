# 07: Trial second-model switching with real Antigravity before release

**What to build:** Perform the developer's real-Antigravity trial before release (from the spec's Testing Decisions) to verify behaviours that a fake agent cannot prove.

1. Build the candidate engine with `npm run build` in `engine/`.
2. In a throwaway git repository (with `ISENGARD_HOME` set to a scratch folder as `docs/agents/working-on-palantir.md` describes, or using the existing Antigravity login without touching a real project's records), run a real `isengard plan` on Antigravity while one model group's quota is below `minQuotaPercent` (for example by raising `minQuotaPercent` above one group's real reading while the other group stays above it). Confirm the planner switches to the other model group, prints the one-line switch message, and records `model` and `switchedFrom` in `.isengard/runs.jsonl`.
3. Continue a real Antigravity Gemini session on a Claude model, and a real Antigravity Claude session on a Gemini model (for example via a check fix-up or an answered Question while the quota threshold forces a model switch). Observe whether real `agy --model <new> --conversation <id>` accepts the model change or refuses and triggers Isengard's fresh-session fallback with `start: "fresh"` and `startReason`.
4. Start Palantír from the worktree with `PORT=4399 npm start` and inspect by eye:
   - the Run and Plan dialogs showing Antigravity's switches before confirming;
   - a switched run's model and reason in ticket details;
   - an older-Isengard project without `switches` or `switchedFrom`, confirming it looks unchanged.
5. Record the trial findings under `## Comments` (keeping all private details and real project names out of the repo), set this ticket's status to `done` on its branch, and follow `docs/releasing.md` to propose the minor release.

**Blocked by:** 04, 05, 06

**Status:** ready-for-human

- [ ] Real `isengard plan` on Antigravity switches to the other model group when one group's quota is low, prints the switch line, and records `model` and `switchedFrom`.
- [ ] Continuing a real Antigravity Gemini session on a Claude model and a Claude session on a Gemini model either succeeds cleanly in-session or falls back cleanly to a fresh session with `startReason`, and the real `agy` behaviour is noted under `## Comments`.
- [ ] Palantír's Run dialog, Plan dialog, and ticket details render cleanly by eye both with the new fields and against an older Isengard without them.
- [ ] Trial findings are recorded under `## Comments` with no private details, and the minor release is proposed under `docs/releasing.md` once the feature is merged.

## Comments

- `**Size:**` is omitted because this is a human verification ticket with no planned code changes; if the real Antigravity trial uncovers an unexpected CLI behaviour, open a small follow-up ticket before releasing.
- Remember `docs/releasing.md`: run the strict Git test command (`GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=safe.bareRepository GIT_CONFIG_VALUE_0=explicit npm test` in `engine/`) on a machine with `bwrap`, and wait for developer approval before tagging or pushing `isengard-v*`.
