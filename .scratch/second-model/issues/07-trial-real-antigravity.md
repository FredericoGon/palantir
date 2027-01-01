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

**Status:** done

- [x] Real `isengard plan` on Antigravity switches to the other model group when one group's quota is low, prints the switch line, and records `model` and `switchedFrom`.
- [x] Continuing a real Antigravity Gemini session on a Claude model and a Claude session on a Gemini model either succeeds cleanly in-session or falls back cleanly to a fresh session with `startReason`, and the real `agy` behaviour is noted under `## Comments`.
- [x] Palantír's Run dialog, Plan dialog, and ticket details render cleanly by eye both with the new fields and against an older Isengard without them.
- [x] Trial findings are recorded under `## Comments` with no private details, and the minor release is proposed under `docs/releasing.md` once the feature is merged.

## Comments

- `**Size:**` is omitted because this is a human verification ticket with no planned code changes; if the real Antigravity trial uncovers an unexpected CLI behaviour, open a small follow-up ticket before releasing.
- Remember `docs/releasing.md`: run the strict Git test command (`GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=safe.bareRepository GIT_CONFIG_VALUE_0=explicit npm test` in `engine/`) on a machine with `bwrap`, and wait for developer approval before tagging or pushing `isengard-v*`.

### Trial on 2027-01-01: Gemini to Claude

Run in a throwaway project with a build of `main` after ticket 06 and the real Antigravity sign-in. Gemini's weekly limit was at 5%; the Claude and GPT limits had just reset. The usual models were `gemini-4-neon-high` and the minimum was 10%.

- **Plan: passed.** `isengard plan` ran on `claude-opus-5-5-medium` instead of `gemini-4-neon-high`, printed the switch line, and recorded `model` and `switchedFrom`. `isengard quota`, as text and with `--json`, named the switch beforehand.
- **Changing model inside a conversation: passed, one run.** With the minimum lowered to 2%, the implementer ran on Gemini and asked a Question. With the minimum back at 10%, the answer continued on `claude-sonnet-5-5-medium`: `start: "resumed"`, the same session id, `switchedFrom` recorded, and the ticket ended `done`. Real `agy --model <new> --conversation <id>` accepted the change, so the fresh-session fallback was not needed and was not seen with the real tool.
- Claude said it did not remember a number that Gemini had chosen earlier. The request stored by Antigravity did contain the earlier conversation with that number, so the switch lost nothing.
- **Palantír: passed.** The Run, Run ready tickets and Plan confirmations, and the dialogs for choosing between two providers, showed the switch. The switched run showed both models and the reason. A project on Isengard 0.32.0, which has neither field, looked unchanged. No agent was started from Palantír.
- **Found and fixed:** a run's details closed by themselves within about 1.5 seconds, at the page's next redraw, too fast to read the reason for a switch. The flaw was older than this feature.

### Trial on 2027-01-01: Claude to Gemini

Run in a new throwaway project with the same build and the real Antigravity sign-in, before Gemini's weekly limit reset. Gemini was at 5% and the Claude and GPT group at 93%, so no real `minQuotaPercent` could hold back Claude and let Gemini through. **The Claude and GPT figures were therefore simulated:** for `isengard answer` only, a small script loaded into Isengard's process changed them to 1% in the reading of `agy usage --json`, with the minimum at 3%. Everything else was real, including Gemini's figures, the sandbox, and the unchanged `agy` with its models and the conversation.

- **Changing model inside a conversation: passed, one run.** The implementer ran on its usual `claude-sonnet-5-5-medium`, with real figures, and asked a Question. The answer continued on `gemini-4-neon-high`: the switch line was printed, `start: "resumed"`, the same session id, `switchedFrom` recorded, the check passed and the ticket ended `done`.
- Gemini repeated a number that Claude had chosen in its first reply and had not written in any commit, so the earlier conversation reached it.
- Real `agy` accepted the change in both directions, so the fresh-session fallback has not been seen with the real tool. Only the engine's tests cover it.
