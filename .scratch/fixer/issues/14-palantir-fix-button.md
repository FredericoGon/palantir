# 14: Palantír's Fix button starts a fix with a note

**What to build:** a Fix button in Palantír that opens a dialog with a note box and starts `isengard fix` on the ticket, passing the note through a private file. A refusal comes back to the page. See the spec's "Palantír" (**Fix button**, **Dialog**, **Starting**, **The note**) and ADR 0009. Read `docs/agents/working-on-palantir.md` and the Palantír lessons in `docs/agents/lessons.md` first. Ticket 15 adds the list of comments to the dialog.

**The button** (`index.html`):

- Beside Merge wherever Palantír shows a ticket's open pull request, and also on `check-failed` tickets, whose draft has no Merge button.
- Offered only while nothing is alive in the project (no live session, as for the other actions), and only with Isengard 0.17.0 or later: `fix: "0.17.0"` in `ACTION_NEEDS` in both `server.mjs` and `index.html`.

**The dialog** (`index.html`): modelled on the provider dialog. It names the ticket and its pull request, has a box for the note, and a start button. A refusal from the start replaces the dialog's content, so a click never silently does nothing.

**Starting** (`server.mjs`):

- The action `fix` goes through the existing `POST /action` endpoint and its own-page check, accepting only known projects and valid ticket ids, as the other actions do.
- It starts detached, with the merger's longer wait (`MERGE_WAIT_MS`), so that refusals come back to the page.
- The note goes in the request body, never in a URL. When it isn't empty, the server writes it to a new file with mode 0600 in a private temporary directory (`mkdtemp`) and passes `--note-file <path>`, never `--note`, since process arguments can be seen by other users. It removes the directory once the start has been answered or the process has ended, whichever is first. The note isn't logged.
- The arguments are `["fix", ticket]` plus `--note-file <path>` when there is a note.

Covers stories 34, 36 and 37.

**Blocked by:** 13

**Status:** ready-for-human

- [x] The Fix button shows beside Merge on tickets with an open pull request and on `check-failed` tickets, only while nothing is alive in the project, and only with Isengard 0.17.0 or later in both files' `ACTION_NEEDS`
- [x] The dialog has a note box and a start button, and shows a refusal from the start in the page
- [x] `POST /action` with `fix` accepts only known projects and valid ticket ids, passes the own-page check, and starts `isengard fix <ticket>` detached with the merger's wait
- [x] A note goes to `--note-file` in a new mode-0600 file inside a private temporary directory, never to `--note` or a URL, and is never logged
- [x] The directory is removed once the start has been answered or the process has ended, whichever is first; no note means no file and no `--note-file`
- [x] Root tests in `test/action.test.mjs` (or `test/fix.test.mjs`) cover the action's arguments with and without a note, the validation, the note file's mode and its removal, the version gate, and the button's placement; `npm test` at the root passes

## Comments

- This repo runs Isengard from its own build, which reports version 0.16.0 until the release bumps it (ticket 16), so the button is hidden here until then. Check it on the demo and with the version gate's tests; the trial in ticket 16 checks it live.
- Decision: the note box sends nothing when it is empty or only whitespace, matching the engine's rule that such a note counts as none.
- Blocked by 13 because both change the ticket chips and demo data in `index.html`, and to keep Palantír after Questions in the spec's order.
- Decision: the Fix button is not offered on a plan's pull request (`<feature>/plan`), since plans can't be fixed yet.
- Decision: the server removes the note's folder in the same step that answers the start (after the start's wait, or when the process ends first), before replying.
- Review: the dialog was opened in a browser, against a stand-in Isengard 0.17.0 that refuses and on the demo. The note box, the start, the refusal in the dialog and the note file's removal all work.
- Review: a refusal was lost when the dialog was closed during the start, so it now stays on the project's card too. The dialog says that the fix is starting, names a `check-failed` ticket's draft from the ticket list, and an overlong note gets its own message.
