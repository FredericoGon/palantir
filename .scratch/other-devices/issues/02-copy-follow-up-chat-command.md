# 02: Offer the follow-up chat command on another device

**What to build:** In the activity panel in `index.html`, use the `otherDevice` boolean from `/state` to hide the whole run-log terminal row, including its **Open in terminal** button and **Copy command** fallback. Keep the activity and the chat list visible. Use `activityTerminalHtml`, `renderActivityTerminal` and `handleTerminalAction` as the entry points for the log controls.

For **Chat about this run**, update both `chatConfirmHtml` and `handleChatAction` so another device always gets **Copy command**, including with a valid or invalid terminal setting. Explain that the command must run on the computer running Palantír, including when connected over SSH. Reuse `chatCommandFor` and the existing clipboard and manual-copy path, preserving the selected conversation and model and the way the command is quoted. Locally, keep the configured terminal launch and the existing copy option when no terminal is configured. Ticket 01 supplies the server-side refusal for remote window launches.

**Blocked by:** 01

**Status:** done
**Size:** small (~140 lines)

- [x] On a listed address the activity panel shows activity and chat controls with no run-log terminal button or copy command, with and without a configured terminal. Local log controls still offer terminal opening or copying according to the terminal setting.
- [x] Clicking **Chat about this run** on a listed address displays **Copy command** and the instruction to run it on Palantír's computer. A valid or invalid terminal setting does not affect that path. Copying produces the command for the chosen conversation and model, with the selectable manual fallback when copying is refused, and sends no POST to `/chat`.
- [x] Local chat still opens the configured terminal or copies the command according to the terminal setting. Chat availability still follows the existing run and provider checks on either device.
- [x] Exercise the panel in both modes with `loadPanelEnv` in `test/terminal.test.mjs` and `loadChatPanelEnv` in `test/chat.test.mjs`. Check terminal visibility and both chat paths, including failed clipboard access and the absence of a remote launch request. Run those focused tests and the project's check (`npm test` at the root and `npm run check` in `engine/`).

## Comments

The panel uses `/state.otherDevice` to hide the run-log controls and to select the existing chat copy flow. The confirmation explains where to run the command over SSH. The panel tests cover configured, unconfigured, and invalid terminal settings on another device, alongside the local paths. All 53 focused tests, the engine check, and all 345 root tests passed.
