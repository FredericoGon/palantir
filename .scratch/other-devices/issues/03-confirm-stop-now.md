# 03: Confirm Stop now before interrupting an agent

**What to build:** In `index.html`, handle `stop-now` in `confirmText` so the existing `[data-act]` click handler asks before sending the action, on every device. The prompt says the agent working now is interrupted at once and names **Stop after this ticket** as the gentler choice. Use the same `/action` request after acceptance. Keep **Stop after this ticket** immediate.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent
**Size:** small (~40 lines)

- [ ] **Stop now** shows the confirmation on every device and sends one `stop-now` action after acceptance. Cancelling sends no request and leaves the action available.
- [ ] **Stop after this ticket** sends the `stop` action with no confirmation.
- [ ] Use `clickAction` in `test/action.test.mjs` to exercise accepting and cancelling **Stop now** and clicking **Stop after this ticket**. Assert the prompt and outgoing requests through the actual click handler. Run the focused root test and the project's check (`npm test` at the root and `npm run check` in `engine/`).
