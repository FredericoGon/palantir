# 15: Palantír's Fix dialog lists the comments

**What to build:** the Fix dialog shows what the fixer will get before the developer spends tokens: the comments to be sent, the skipped ones with their reasons, and whether the failing check will be sent, from `isengard fix <ticket> --list --json` (ticket 11). See the spec's "Palantír" (**List**, **Dialog**). Read the Palantír lessons in `docs/agents/lessons.md` first.

- **`GET /fix-list?project=<id>&ticket=<id>`** in `server.mjs` runs `isengard fix <ticket> --list --json` in the project and returns its result. It accepts only known projects and valid ticket ids, as the actions do. When the command exits non-zero, it returns its message as an error (ticket 11 exits so when there is no list to show).
- **The dialog** (`index.html`), when it opens, asks `/fix-list` and shows:
  - the comments to be sent, each with its kind, place (path and line, "outdated" when so), author and text;
  - the skipped ones, each with its reason (`other-author`, `isengard`, `resolved`, `handled`) in words;
  - whether the failing check output will be sent;
  - the note box from ticket 14.
- Comment text is escaped and shown as plain text, never as HTML or Markdown.
- The start button is off while there is nothing to fix (`refusal` is `"nothing-to-fix"`) and the note is empty; typing a note turns it on.
- Any other refusal, or an error from `/fix-list`, replaces the list, and the start button stays off.

Covers story 35, and stories 36 and 37 within the list.

**Blocked by:** 14

**Status:** done

- [x] `GET /fix-list` returns the `--list --json` object for a known project and valid ticket id, refuses anything else, and returns the command's message when it fails
- [x] The dialog lists the comments to be sent, the skipped ones with their reasons, and whether the check output goes, with the note box
- [x] Comment text is escaped and shown as plain text
- [x] The start button is off while `refusal` is `"nothing-to-fix"` and the note is empty, and on once a note is typed
- [x] Another refusal or an error replaces the list
- [x] Root tests cover the endpoint and its validation, the dialog's list from a saved `--list --json` object, escaping of comment text with HTML in it, the start button's state, and a refusal replacing the list; `npm test` at the root passes

## Comments

- Decision: the saved `--list --json` object for the root tests is the engine's own output, not written by hand: produce it by running `isengard fix --list --json` (built after ticket 11) on the real responses of ticket 08's fixtures, through the fake `gh` of ticket 09, and save it under `test/fixtures/fixer/` with a README saying how it was made. An agent can't call GitHub from the sandbox.
- Decision: the fixture `test/fixtures/fixer/fix-list.json` is the engine's own `fix f/01 --list --json` output (run from `engine/src`), with a fake `gh` serving the real anonymised responses in `engine/test/fixtures/review-comments/` (ticket 08). It has `resolved` and `isengard` skips only; tests change a copy for `other-author` and `handled`. Its README says how it was made.
- Decision: the dialog fetches `/fix-list` when it opens, fills the list above the note box (so a typed note stays), and keeps the start button off until the list is shown. The demo uses a built-in list. Looking at the dialog by eye is left to the trial (ticket 16).
- Review: looked at the dialog in a browser with a stand-in project (21 comments, HTML in a comment, nothing to fix). A start stays pending while the note is edited, so it can't be sent twice, and a long list scrolls inside the dialog, so the note box and buttons stay in view.
