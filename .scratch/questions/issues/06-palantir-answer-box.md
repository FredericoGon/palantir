# 06: Answer a Question from Palantír

**What to build:** The opened Question gets an Answer box with "Answer and resume" (the default) and "Answer only". A new `POST /answer` endpoint takes the project, the ticket, the text and whether to resume. It checks that the project is one Palantír lists and that the ticket has an open Question, then runs the project's own `node_modules/.bin/isengard answer` in the project folder, never a global copy or `npx`, and never through a shell. The text goes on standard input. A resume is started detached, and the endpoint returns what Isengard printed before the session started, or its error. Palantír then follows the resume through the live status and records as usual. When the project has no Isengard installed, the box explains why it can't answer. The server still listens on localhost only, and Palantír writes nothing itself (ADR 0003).

**Blocked by:** 04, 05

**Status:** ready-for-agent

- [ ] Both buttons call `isengard answer`, with `--no-resume` for "Answer only"
- [ ] `POST /answer` refuses an unknown project, a ticket without an open Question, and empty text, and runs nothing
- [ ] Isengard is run from the project's `node_modules/.bin`, with the text on standard input and no shell
- [ ] A resume runs detached; the page shows Isengard's message or error straight away, then the resume through the live status
- [ ] A project without Isengard installed gets an explanation instead of an Answer box
- [ ] The server listens on localhost only
- [ ] Tested through `POST /answer` against a stub `isengard` in a temporary project's `node_modules/.bin` that records its arguments and input
- [ ] Checked by eye: one real Question answered from Palantír (`PORT=4399`), resumed in the same session
