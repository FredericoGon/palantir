# 06: Answer a Question from Palantír

**What to build:** The opened Question gets an Answer box with "Answer and resume" (the default) and "Answer only". A new `POST /answer` endpoint takes the project, the ticket, the text and whether to resume. It checks that the project is one Palantír lists and that the ticket has an open Question, then runs the project's own `node_modules/.bin/isengard answer` in the project folder, never a global copy or `npx`, and never through a shell. The text goes on standard input. A resume is started detached, and the endpoint returns what Isengard printed before the session started, or its error. Palantír then follows the resume through the live status and records as usual. When the project has no Isengard installed, the box explains why it can't answer. The server still listens on localhost only, and Palantír writes nothing itself (ADR 0003).

**Blocked by:** 04, 05

**Status:** done

- [x] Both buttons call `isengard answer`, with `--no-resume` for "Answer only"
- [x] `POST /answer` refuses an unknown project, a ticket without an open Question, and empty text, and runs nothing
- [x] Isengard is run from the project's `node_modules/.bin`, with the text on standard input and no shell
- [x] A resume runs detached; the page shows Isengard's message or error straight away, then the resume through the live status
- [x] A project without Isengard installed gets an explanation instead of an Answer box
- [x] The server listens on localhost only
- [x] Tested through `POST /answer` against a stub `isengard` in a temporary project's `node_modules/.bin` that records its arguments and input
- [x] Checked by eye: one real Question answered from Palantír (`PORT=4399`), resumed in the same session

## Comments

- `POST /answer` waits for Isengard's output until it prints its `Resuming <ticket>.` line (or exits), then replies and leaves the detached resume running; its output is still drained so it never blocks. `--no-resume` waits for exit.
- `/state` gains `isengardInstalled` per project; the Answer box shows an explanation instead when it is false. Demo projects show "nothing to answer".
- The page skips its 1.5s redraw while the answer textarea has focus, and keeps drafts and replies across redraws.
- The stub `isengard` in tests is hand-made (it only records arguments and input, which is what the ticket asks for). Not run against a real Isengard here.
- To check by eye: start Palantír with `PORT=4399` against a project whose Isengard 0.4.0 is installed and has a real open Question, answer it with "Answer and resume", and confirm the message appears at once and the resume shows in the live status in the same session.

**Checked by eye on 2026-12-09.** In a throwaway project with Isengard installed, real Claude Code asked a Question about a contradiction between the spec and `CONTEXT.md`. It was answered from Palantír with "Answer and resume" (`PORT=4399`). The Realm showed "answered · resuming" at once and the live status showed the implementer running. The records show the `answer` with `resumed: true`, then a run with `start: resumed` in the same agent session, which followed the answer and marked the ticket done.

Fixed on this branch after that check:

- **Cross-site requests.** `POST /answer` read any body as JSON, so a page on another site could answer, and resume, a Question with a form-style `text/plain` request that browsers send without a preflight. It now accepts only `content-type: application/json` (which makes other sites' browsers preflight, and the server never approves one), a `Host` of localhost, 127.0.0.1 or [::1] on Palantír's port (against DNS rebinding), and an `Origin`, when there is one, from the same. Tested for each case.
- **Isengard's reply vanished.** Once answered, the Question is no longer open, so its box and Isengard's reply went at the next redraw. The reply now stays under the ticket's "answered" line for as long as the page is open. Checked by eye with a stub Isengard.
