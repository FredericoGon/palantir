# 01: The Run and Plan dialogs show quota times in local time

**What to build:** in Palantír's Run and Plan dialogs, every quota time is in local time and easy to read, as it is in the terminal since Isengard 0.26.1. It comes from idea #324.

Today the dialogs print the times as Isengard sends them, in UTC with milliseconds: `resets 2026-12-27T16:52:36.000Z, read 2026-12-27T15:07:00.000Z`. The paused and low-quota messages on the same page already use `fmtResetTime`, which gives `17:52` for today and `2026-12-28 08:05` for any other day.

- **Where:** `quotaHtml` in `index.html`. It writes three times: "resets", "read" and "last seen". Use `fmtResetTime` for all three, without a second formatter.
- **Missing or unreadable time:** a reset time that is missing or isn't a date shows "reset unknown", as a missing one does today. A "read" or "last seen" time that is missing or isn't a date is left out, with its words.
- **Unchanged:** the quota data itself, `server.mjs`, the engine, and the suggestion's reason, which Isengard already writes in local time.

**Blocked by:** None (can start immediately)

**Status:** done

- [x] Both dialogs show "resets", "read" and "last seen" as `HH:MM` for today and `YYYY-MM-DD HH:MM` for another day, in local time
- [x] Tests cover the three times, for today and for another day, and pass in any time zone. At least one runs in a time zone other than UTC and fails on the old code
- [x] Tests cover a missing and an unreadable value for each of the three, and no "Invalid Date" or empty "read" or "last seen" is shown
- [x] A test covers that a "no sign-in" reason shown under the suggestion isn't repeated in full in the provider's quota line, unless an existing test already does
- [x] `npm test` passes at the root

## Comments

The dialogs use one clock reading per quota list so all three fields agree on which local day is today. The regression test fixes the clock near a UTC date boundary in Asia/Kolkata. The existing Run dialog test covers the sign-in reason.

The renderer also passed against `isengard quota --json` output produced from saved limit events. All 11 engine checks and 268 root tests passed.
