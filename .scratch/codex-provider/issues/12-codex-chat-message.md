# 12: Explain disabled follow-up chat on Codex runs

**What to build:** In `index.html`, keep the follow-up chat button disabled for a Codex run and show “Follow-up chat isn't available for Codex runs yet”. Use the run's recorded provider. Preserve the supported providers' chat behaviour and the existing refusal for unsupported providers in `engine/src/core/chat.ts`. Covers story 30.

**Blocked by:** 05

**Status:** ready-for-agent
**Size:** small

- [ ] The Codex run's button is disabled with the specified explanation and cannot open a chat
- [ ] Claude Code and Antigravity retain their existing chat states
- [ ] `test/chat.test.mjs` verifies the disabled button and message using the existing activity-panel test
