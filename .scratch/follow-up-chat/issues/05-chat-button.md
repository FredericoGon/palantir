# 05: Chat about a run from Palantír

**What to build:** the activity panel gets a **Chat about this run** button. It confirms with the approximate size and a choice of model, then opens the chat in the developer's terminal. See "The button" in `.scratch/follow-up-chat/spec.md`, and ADR 0009.

- **`/state`:** each run gains `conversation`, its id or null.
- **`GET /chat-list`** returns the project's own `isengard chat <ticket> --list --json`, with the same refusals as `GET /activity`. `GET /fix-list` is a close example.
- **`POST /chat`** takes the project, the ticket, the conversation and perhaps a model. It asks for the list again and refuses anything not in it. It then opens the project's own `isengard chat <ticket> --conversation <id> --model <model>` with the terminal function from ticket 01.
- **The button** is greyed out with the reason while the run or its retro is going, when the conversation can't be opened, and when the project's Isengard is too old. The version it needs is the next minor version after the one in `engine/package.json`.
- **The confirmation** says when the tokens are sent: with the first message for Claude Code, on opening for Antigravity. It also says when an earlier chat is continued, and when Isengard is working in the project and shares the quota.
- **No terminal set:** the confirmation copies the command instead, quoted for a shell.
- **Demo:** the button only says that the demo has no conversation to open.
- **Docs:** `README.md` explains the button.

Covers stories 13, 14 and 17, and stories 6, 7, 10, 11 and 12 in the page.

**Blocked by:** 01, 03

**Status:** ready-for-agent

- [ ] In the tests, small scripts stand in for the terminal and for the project's Isengard; no test opens a real one
- [ ] The terminal gets the program and its arguments as separate entries, and starts in the project's folder
- [ ] A conversation or model that isn't in the list, an unknown project or ticket, and a request from another site are refused, and nothing is started
- [ ] The button's state and reason are right in each case above, including a run without a record and an older Isengard
- [ ] The confirmation's text is right for both providers, for an unknown size, for a continued chat and for a project being worked in
- [ ] The copied command is quoted correctly for a path with a space and a single quote
- [ ] Text from the list is shown as text, never as HTML
- [ ] `npm test` at the root passes
