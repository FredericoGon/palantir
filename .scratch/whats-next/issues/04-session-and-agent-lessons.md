# 04: Read session lessons and agent lessons in GET /whats-next

**What to build:** Extend `whats-next.mjs` (and pass `isengardHome` and `expandHome` from `server.mjs`) to populate the `lessons` section of `GET /whats-next` from the configured `sessionLessons` folder and Isengard's lesson inbox.

Parse the optional `sessionLessons` setting from `palantir.config.json` on each request (re-read without a restart):

- When omitted (`undefined`), set `lessons.session` to `null` so the session lessons part is hidden.
- When present, require a plain object with a non-empty string `folder` (`~` expanded via `expandHome`) and a non-empty string `command` (the text to copy). If invalid (for example `null`, non-object, missing/non-string/empty `folder` or `command`), return `lessons.session = { error: "..." }` with an actionable message so that part displays the error while the rest of What's next keeps working.
- When valid, read `*.md` files directly inside `folder`. If the folder does not exist or cannot be read, return `lessons.session` with `count: 0`, empty lists, `command`, and a clear `warning` (a missing session lessons folder is a warning).

Always read Agent lessons (`lessons.agent`) from `join(isengardHome(), "lessons", "inbox")` (honouring `ISENGARD_HOME`, falling back to `~/.isengard`), with `command: "/lesson-review"` and a note that it runs in a chat in Palantír's own repo. A missing lesson inbox folder means zero lessons with no warning. Never write to or modify either folder.

Parse each Markdown lesson file cleanly:

- Normalize `\r\n` line endings; parse optional YAML front matter (`--- ... ---`), handling both JSON-quoted values (as `engine/src/home.ts` writes) and plain unquoted YAML strings.
- **Title:** front matter `summary` field (when non-empty), else the first Markdown heading (`^#{1,6}\s+(.+)$`), else the file name (without `.md`).
- **Date:** front matter `started` field (when valid), else the first dated line in the file's text, else `null`. A dated line starts with an ISO date or timestamp (`YYYY-MM-DD` or `YYYY-MM-DDTHH:MM...`), optionally after a list marker, such as `- 2026-01-15 Project A: what happened`. Look for it after the front matter. A date in the middle of a sentence is not a dated line.
- **Kind:** front matter `kind` field (non-empty string), else `"other"`.

For each lesson part (`session` when configured and valid, and `agent`), return:

- `count`: total Markdown files;
- `kinds`: array of `{ kind, count }` ordered by count descending (then kind ascending for determinism);
- `mostCommonKind`: the first kind in `kinds` (or `null` when `count === 0`);
- `oldestAt`: ISO timestamp/date of the oldest dated lesson (or `null` when none have dates);
- `items`: array of `{ file, title, kind, date }` (for the scroll pile and the closed `"Read the scrolls"` list);
- `command`, `note` (for agent lessons), `warning`, and `error`.

**Blocked by:** 01

**Status:** done
**Size:** medium (~250 lines)

- [x] Lesson titles follow the exact fallback order (`summary` front matter -> first `#` heading -> file name), and lesson dates follow the exact fallback order (`started` front matter -> first dated line in text -> `null`). An earlier date in the middle of a sentence is ignored in favour of a later line that starts with a date.
- [x] Each part reports accurate total `count`, `kinds` with counts, `mostCommonKind`, `oldestAt`, and `items` without modifying any files.
- [x] Omitting `sessionLessons` sets `lessons.session` to `null`; an invalid `sessionLessons` setting sets `lessons.session.error` while `lessons.agent` and `projects` still succeed; changing `sessionLessons` in `palantir.config.json` takes effect on the next request without restarting; `~` in `folder` is expanded.
- [x] A missing `sessionLessons.folder` produces a warning on `lessons.session`, an empty folder produces count `0` with no warning, and a missing Isengard lesson inbox produces count `0` with no warning.
- [x] Agent lessons read from `ISENGARD_HOME/lessons/inbox` and return command `"/lesson-review"` with the note that it runs in a chat in Palantír's own repo.
- [ ] Add HTTP tests in `test/whats-next-lessons.test.mjs` using scrubbed real lesson shapes (matching `test/fixtures/retros/isengard-home/lessons/inbox/`) and made-up fixtures covering every title/date source, kinds, empty folder, missing folder, missing setting, invalid setting, `~` expansion, and live config reload; verify `npm test` at root and `npm run check` in `engine/` pass.

## Comments

Put lesson parsing in focused helper functions (or a small sibling helper imported by `whats-next.mjs`) so this ticket merges cleanly alongside tickets 02 and 03.

Lesson items are ordered by file name. Dates keep their ISO spelling and are compared as timestamps to find the oldest lesson. An individual Markdown file that cannot be read still counts, with its file name as the title and a warning for the lesson part. Requests with the same session setting share an in-flight read.

The reviewer added coverage for dates followed by punctuation and for inline comments after plain or JSON-quoted front matter values. A throwaway HTTP trial used a fresh lesson from Isengard's writer and verified that an overlapping request picked up the updated session setting.

The targeted What's next tests passed. The final acceptance criterion awaits Isengard's full `npm run check` in `engine/` and `npm test` at the root.
