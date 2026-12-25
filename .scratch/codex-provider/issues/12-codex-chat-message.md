# 12: Explain disabled follow-up chat on Codex runs

**What to build:** In `index.html`, keep the follow-up chat button disabled for a Codex run and show “Follow-up chat isn't available for Codex runs yet”. Use the run's recorded provider. Preserve the supported providers' chat behaviour and the existing refusal for unsupported providers in `engine/src/core/chat.ts`. Covers story 30.

**Blocked by:** 05

**Status:** done
**Size:** small

- [x] The Codex run's button is disabled with the specified explanation and cannot open a chat
- [x] Claude Code and Antigravity retain their existing chat states
- [x] `test/chat.test.mjs` verifies the disabled button and message using the existing activity-panel test

## Comments

- Exposed each run's recorded `provider` (or `null`) on `/state` runs and ticket runs in `server.mjs`, matching `conversation`, so `index.html` can read the run's recorded provider directly without an unnecessary `/chat-list` round-trip. Kept a fallback check on `conv.provider === "codex"` in `chatButtonState` as well, and left `engine/src/core/chat.ts` unchanged.
