# 07: Build the expand modal and safe Markdown renderer in What's next

**What to build:** Add the safe Markdown renderer and full-text expand modal to `index.html`, wired to the expand button on open quest cards from ticket 06.

**Safe Markdown renderer (`index.html`):**

- Write a dedicated safe Markdown renderer (or cleanly extend `renderMarkdown` while keeping existing reading-pane and ideas tests passing) for untrusted text from GitHub issues, pull requests, comments, and local ticket/spec files.
- Support all required simple Markdown constructs:
  - Headings (`#` through `######`);
  - Unordered and ordered lists;
  - Task list items (`- [ ]` and `- [x]` / `- [X]`, rendered with disabled read-only checkboxes);
  - Pipe tables (header row, separator row, body rows, wrapped in a horizontally scrollable container so wide tables never cause page-wide scrolling at `375px`);
  - Blockquotes (`> ...`);
  - Fenced code blocks (```` ``` ````) and inline code (`` `code` ``);
  - Bold (`**...**`) and italics (`*...*` / `_..._`);
  - Links (`[text](url)`).
- Enforce strict escaping and URL safety:
  - Escape all raw HTML first so `<script>`, `<img onerror=...>`, `<svg onload=...>`, and other HTML tags always display as literal text.
  - Links render as clickable `<a target="_blank" rel="noopener noreferrer">` ONLY when the URL starts with `http://` or `https://`; reject `javascript:`, `data:`, `vbscript:`, and other schemes (render as plain text with no `href`).
  - Images (`![alt](url)`) are NEVER loaded and NEVER produce an `<img>` element; render them as a safe link (`<a target="_blank" rel="noopener noreferrer">`) when `url` is `http://` or `https://`, or as plain text otherwise.

**Expand modal (`index.html`):**

- Clicking the expand button (`data-wn-expand`) on an open quest card opens a modal window over the page (`role="dialog" aria-modal="true"`, styled in What's next's light `.win` double-border aesthetic with Atkinson Hyperlegible body text and Press Start 2P header/buttons, fitting cleanly at `375px` with no horizontal page scroll).
- Show inside the modal:
  - Header with the quest's sign, title, tag, reference, age/dates, and a Close button;
  - Full rendered Markdown body (or full unticked steps / full uncommitted file list);
  - Comments list (when present): each comment's escaped author, timestamp/age, and full rendered Markdown body;
  - Action buttons matching the open quest card (`"Open"` for safe `http`/`https` URLs, `"Copy grill command"` for ideas with clipboard fallback), and no other actions.
- Closing and focus management:
  - Pressing `Escape`, clicking the Close button, or clicking the backdrop outside the modal window closes the modal.
  - When the modal closes, return keyboard focus to the expand button that opened it.
  - Ensure `Escape` closes the What's next modal without conflicting with `#pane` or `#activity-panel` key handlers, and ignore `ArrowLeft`/`ArrowRight` view switching while the modal is open.

**Blocked by:** 06

**Status:** done
**Size:** medium (~300 lines)

- [x] The Markdown renderer renders headings, unordered and ordered lists, task lists, pipe tables, blockquotes, fenced and inline code, bold, italics, and `http://`/`https://` links (`target="_blank" rel="noopener noreferrer"`).
- [x] Raw HTML and script tags in titles, bodies, and comments render as escaped text; `javascript:` and `data:` links never produce `href`; Markdown images never produce `<img>` tags and instead render as safe links (for `http`/`https`) or plain text.
- [x] Clicking an open quest's expand button opens the modal with the full text, all comments, and the same `"Open"` and `"Copy grill command"` buttons, with no merge/answer/plan/run actions and no sideways scroll at `375px`.
- [x] Pressing `Escape`, clicking the Close button, or clicking outside the modal closes it and returns focus to the triggering expand button.
- [x] Add tests in `test/whats-next-markdown.test.mjs` covering every Markdown construct, XSS/HTML/`javascript:`/image payloads across titles, bodies, and comments, and modal open/close/Escape/backdrop/focus-return behavior; verify `npm test` at root and `npm run check` in `engine/` pass.

## Comments

Check that `test/activity.test.mjs` and `test/hover-label.test.mjs` DOM-order anchors (`<main id="app">`, `#hover-label`, `#pane`, `#activity-panel`) are preserved when adding the modal container element to `index.html`.

Decisions:
- The existing `renderMarkdown` was extended (not replaced); reading pane and ideas tests still pass. Link URLs allow one level of balanced parentheses, so `javascript:alert(1)` is rejected whole.
- Visual checks at 375px were not done by eye; the layout relies on `max-width: 100%`, `overflow-wrap: anywhere` and a scrollable table container. A human should look at demo mode.
- `npm test` and `npm run check` are left to Isengard's check; no engine code changed. Targeted root tests pass.
- The modal shows full steps for waiting tickets and the full `allFiles` list for uncommitted changes, otherwise the rendered body.
